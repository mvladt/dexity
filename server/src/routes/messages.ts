import type { FastifyPluginAsync } from 'fastify';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import type { Message, SSEEvent } from '../../../shared/types.js';
import {
  getChatId,
  listMessages,
  insertUserMessage,
  insertAssistantMessage,
  touchChat,
  retitleChat,
  type MessageRow,
} from '../db/queries.js';
import {
  streamResponse,
  DeepSeekHttpError,
  type DeepSeekEvent,
} from '../services/llm.js';
import {
  itemToPart,
  outputToParts,
  reasoningText,
  messageText,
  messageAnnotations,
  type DeepSeekItem,
} from '../services/parts.js';
import { config } from '../config.js';

const chatIdSchema = z.coerce.number().int().positive();
const streamBodySchema = z.object({
  content: z.string().min(1).max(10_000),
  timeZone: z.string().max(64).optional(),
});

type ErrorCode = Extract<SSEEvent, { type: 'error' }>['code'];

class StreamFailedError extends Error {
  constructor(public readonly detail: unknown) {
    super('DeepSeek response failed');
  }
}

function isValidTimeZone(tz?: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// Текущая дата без времени: instructions не меняется в течение дня, поэтому
// кэш префикса DeepSeek работает между запросами.
function buildInstructions(timeZone?: string): string {
  const tz = isValidTimeZone(timeZone) ? timeZone! : 'Europe/Moscow';
  const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeZone: tz }).format(new Date());
  return `Текущая дата: ${date}. Часовой пояс пользователя: ${tz}. Отвечай на языке пользователя.`;
}

function buildTitle(content: string): string {
  const text = content.trim().replace(/\s+/g, ' ');
  if (text.length <= 50) return text;
  const cut = text.lastIndexOf(' ', 50);
  return (cut > 0 ? text.slice(0, cut) : text.slice(0, 50)) + '…';
}

function parseOutput(json: string | null): DeepSeekItem[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function rowToMessage(row: MessageRow): Message {
  if (row.role === 'user') {
    return {
      id: row.id,
      chatId: row.chatId,
      role: 'user',
      parts: [{ type: 'text', text: row.content, citations: [] }],
      createdAt: row.createdAt,
    };
  }
  return {
    id: row.id,
    chatId: row.chatId,
    role: 'assistant',
    parts: outputToParts(parseOutput(row.output)),
    createdAt: row.createdAt,
  };
}

function historyToInput(rows: MessageRow[]): unknown[] {
  const input: unknown[] = [];
  for (const row of rows) {
    if (row.role === 'user') {
      input.push({ role: 'user', content: row.content });
    } else {
      input.push(...parseOutput(row.output));
    }
  }
  return input;
}

function writeSSE(raw: ServerResponse, event: SSEEvent) {
  if (raw.destroyed || raw.writableEnded) return;
  try {
    raw.write(`data: ${JSON.stringify(event)}\n\n`);
  } catch {
    // соединение уже закрыто
  }
}

function mapError(err: unknown): { code: ErrorCode; message: string; log: Record<string, unknown> } {
  if (err instanceof DeepSeekHttpError) {
    const detail = err.body.slice(0, 500);
    if (err.status === 429) {
      return {
        code: 'rate_limit',
        message: 'Слишком много запросов, попробуйте позже',
        log: { status: err.status, detail },
      };
    }
    if (err.status === 400 && /Content Exists Risk/i.test(err.body)) {
      return {
        code: 'moderation',
        message: 'Запрос отклонён модерацией',
        log: { status: err.status, detail },
      };
    }
    return {
      code: 'server',
      message: 'Сервис временно недоступен, попробуйте позже',
      log: { status: err.status, detail },
    };
  }

  if (err instanceof StreamFailedError) {
    return {
      code: 'server',
      message: 'Сервис временно недоступен, попробуйте позже',
      log: { detail: err.detail },
    };
  }

  return {
    code: 'server',
    message: 'Сервис временно недоступен, попробуйте позже',
    log: { error: err instanceof Error ? err.message : String(err) },
  };
}

// Собирает частичный output для сохранения при обрыве/«Стоп» в форме, которую
// DeepSeek принимает обратно в input на следующем ходу.
function buildPartialOutput(
  items: Map<number, DeepSeekItem>,
  accText: Map<number, string>,
  accAnnotations: Map<number, any[]>,
): DeepSeekItem[] {
  const output: DeepSeekItem[] = [];
  for (const idx of [...items.keys()].sort((a, b) => a - b)) {
    const item = items.get(idx)!;
    if (item.type === 'reasoning') {
      const text = accText.get(idx) ?? reasoningText(item);
      if (!text) continue;
      output.push({
        ...item,
        status: 'completed',
        content: [{ type: 'reasoning_text', text }],
        summary: Array.isArray(item.summary) ? item.summary : [],
      });
    } else if (item.type === 'message') {
      const text = accText.get(idx) ?? messageText(item);
      if (!text) continue;
      const finalAnnotations = messageAnnotations(item);
      const annotations = finalAnnotations.length ? finalAnnotations : (accAnnotations.get(idx) ?? []);
      output.push({
        ...item,
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text, annotations, logprobs: [] }],
        phase: item.phase ?? 'final_answer',
      });
    } else {
      output.push(item);
    }
  }
  return output;
}

const messagesRoute: FastifyPluginAsync = async (fastify) => {
  fastify.get('/api/chats/:chatId/messages', async (request, reply) => {
    const idResult = chatIdSchema.safeParse((request.params as { chatId: string }).chatId);
    if (!idResult.success) return reply.status(400).send({ error: 'Invalid chatId' });

    if (getChatId(idResult.data) === undefined) return reply.status(404).send({ error: 'Chat not found' });

    return reply.send(listMessages(idResult.data).map(rowToMessage));
  });

  fastify.post('/api/chats/:chatId/messages/stream', async (request, reply) => {
    const idResult = chatIdSchema.safeParse((request.params as { chatId: string }).chatId);
    if (!idResult.success) return reply.status(400).send({ error: 'Invalid chatId' });
    const chatId = idResult.data;

    const bodyResult = streamBodySchema.safeParse(request.body);
    if (!bodyResult.success) return reply.status(400).send({ error: 'Invalid request' });
    const userContent = bodyResult.data.content;
    const timeZone = bodyResult.data.timeZone;

    if (getChatId(chatId) === undefined) return reply.status(404).send({ error: 'Chat not found' });

    const history = listMessages(chatId);

    // Повтор после ошибки: висячий вопрос пользователя уже в истории — не
    // вставляем его второй раз и не дублируем во входе DeepSeek.
    const last = history.at(-1);
    const isRetry = last?.role === 'user' && last.content === userContent;
    const userMessagesBefore = history.filter((m) => m.role === 'user').length - (isRetry ? 1 : 0);

    if (!isRetry) {
      insertUserMessage(chatId, userContent);
    }

    const input = historyToInput(history);
    if (!isRetry) input.push({ role: 'user', content: userContent });

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': config.CORS_ORIGIN ?? '*',
    });
    reply.hijack();

    const pingInterval = setInterval(() => {
      if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.write(': ping\n\n');
    }, 15_000);

    const abort = new AbortController();
    let finished = false;
    const onClose = () => {
      if (!finished) abort.abort();
    };
    reply.raw.on('close', onClose);
    request.raw.on('close', onClose);
    request.raw.on('aborted', onClose);

    const items = new Map<number, DeepSeekItem>();
    const accText = new Map<number, string>();
    const accAnnotations = new Map<number, any[]>();

    let saved = false;
    async function persistAssistant(
      output: DeepSeekItem[],
    ): Promise<{ message: Message; chatTitle?: string } | null> {
      if (saved || output.length === 0) return null;
      const inserted = insertAssistantMessage(chatId, JSON.stringify(output));
      saved = true;
      touchChat(chatId);

      let chatTitle: string | undefined;
      if (userMessagesBefore === 0) {
        chatTitle = buildTitle(userContent);
        retitleChat(chatId, chatTitle);
      }

      return {
        message: {
          id: inserted.id,
          chatId,
          role: 'assistant',
          parts: outputToParts(output),
          createdAt: inserted.createdAt,
        },
        ...(chatTitle ? { chatTitle } : {}),
      };
    }

    function ensureItem(outputIndex: number, event: DeepSeekEvent): DeepSeekItem {
      let item = items.get(outputIndex);
      if (item) return item;
      if (event.type.startsWith('response.reasoning_text')) {
        item = { type: 'reasoning', status: 'in_progress', content: [], summary: [] };
      } else {
        item = {
          type: 'message',
          status: 'in_progress',
          role: 'assistant',
          content: [{ type: 'output_text', text: '', annotations: [], logprobs: [] }],
        };
      }
      items.set(outputIndex, item);
      accText.set(outputIndex, '');
      accAnnotations.set(outputIndex, []);
      const part = itemToPart(item);
      if (part) writeSSE(reply.raw, { type: 'part', index: outputIndex, part });
      return item;
    }

    try {
      let finalOutput: DeepSeekItem[] | null = null;

      for await (const event of streamResponse({
        instructions: buildInstructions(timeZone),
        input,
        signal: abort.signal,
      })) {
        if (abort.signal.aborted) break;

        if (event.type === 'response.output_item.added') {
          const idx = Number(event.output_index);
          const item = event.item as DeepSeekItem;
          items.set(idx, item);
          if (item.type === 'reasoning') {
            accText.set(idx, reasoningText(item));
          } else if (item.type === 'message') {
            accText.set(idx, messageText(item));
            accAnnotations.set(idx, messageAnnotations(item));
          }
          const part = itemToPart(item);
          if (part) writeSSE(reply.raw, { type: 'part', index: idx, part });
        } else if (event.type === 'response.reasoning_text.delta') {
          const idx = Number(event.output_index);
          ensureItem(idx, event);
          const delta = String(event.delta ?? '');
          accText.set(idx, (accText.get(idx) ?? '') + delta);
          writeSSE(reply.raw, { type: 'delta', index: idx, delta });
        } else if (event.type === 'response.output_text.delta') {
          const idx = Number(event.output_index);
          ensureItem(idx, event);
          const delta = String(event.delta ?? '');
          accText.set(idx, (accText.get(idx) ?? '') + delta);
          writeSSE(reply.raw, { type: 'delta', index: idx, delta });
        } else if (event.type === 'response.output_text.annotation.added') {
          const idx = Number(event.output_index);
          const list = accAnnotations.get(idx) ?? [];
          if (event.annotation) list.push(event.annotation);
          accAnnotations.set(idx, list);
          const item = items.get(idx);
          if (item?.type === 'message') {
            const updated: DeepSeekItem = {
              ...item,
              content: [
                {
                  type: 'output_text',
                  text: accText.get(idx) ?? messageText(item),
                  annotations: list,
                  logprobs: [],
                },
              ],
            };
            const part = itemToPart(updated);
            if (part) writeSSE(reply.raw, { type: 'part', index: idx, part });
          }
        } else if (event.type === 'response.output_item.done') {
          const idx = Number(event.output_index);
          const item = event.item as DeepSeekItem;
          items.set(idx, item);
          if (item.type === 'reasoning') {
            accText.set(idx, reasoningText(item));
          } else if (item.type === 'message') {
            accText.set(idx, messageText(item));
            accAnnotations.set(idx, messageAnnotations(item));
          }
          const part = itemToPart(item);
          if (part) writeSSE(reply.raw, { type: 'part', index: idx, part });
        } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
          finalOutput = Array.isArray(event.response?.output) ? event.response.output : [];
          break;
        } else if (event.type === 'response.failed' || event.type === 'error') {
          throw new StreamFailedError(event.response?.error ?? event.error ?? event);
        }
      }

      if (abort.signal.aborted) return;
      if (!finalOutput || finalOutput.length === 0) {
        throw new Error('DeepSeek returned empty output');
      }

      const persisted = await persistAssistant(finalOutput);
      if (persisted) {
        writeSSE(reply.raw, {
          type: 'done',
          message: persisted.message,
          ...(persisted.chatTitle ? { chatTitle: persisted.chatTitle } : {}),
        });
      }
    } catch (err) {
      if (abort.signal.aborted) return;
      const mapped = mapError(err);
      request.log.error(mapped.log, 'DeepSeek stream failed');
      writeSSE(reply.raw, { type: 'error', code: mapped.code, message: mapped.message });
    } finally {
      clearInterval(pingInterval);
      if (abort.signal.aborted && !saved) {
        const partial = buildPartialOutput(items, accText, accAnnotations);
        if (partial.length > 0) {
          try {
            await persistAssistant(partial);
          } catch (err) {
            request.log.error(
              { error: err instanceof Error ? err.message : String(err) },
              'Failed to persist partial answer on abort',
            );
          }
        }
      }
      finished = true;
      reply.raw.off('close', onClose);
      request.raw.off('close', onClose);
      request.raw.off('aborted', onClose);
      if (!reply.raw.writableEnded) reply.raw.end();
    }
  });
};

export default messagesRoute;
