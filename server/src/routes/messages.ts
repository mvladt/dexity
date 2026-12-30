import type { OutgoingHttpHeaders } from 'node:http';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { LimitErrorResponse, Message, SSEEvent } from '../../../shared/types.js';
import {
  getChatId,
  listMessages,
  insertUserMessage,
  deleteUserMessage,
  insertAssistantMessage,
  touchChat,
  retitleChat,
  type MessageRow,
} from '../db/queries.js';
import { DeepSeekHttpError } from '../services/llm.js';
import { outputToParts, type DeepSeekItem } from '../services/parts.js';
import {
  runResponseStream,
  partialOutputFromItems,
  writeSSE,
  StreamFailedError,
  type StreamOutcome,
} from '../services/response.js';
import {
  checkLimits,
  estimateCostUsd,
  recordUsage,
  releaseStream,
  tryAcquireStream,
  usageCostUsd,
} from '../services/usage.js';

const chatIdSchema = z.coerce.number().int().positive();
const streamBodySchema = z.object({
  content: z.string().min(1).max(10_000),
  timeZone: z.string().max(64).optional(),
});

type ErrorCode = Extract<SSEEvent, { type: 'error' }>['code'];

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

const messagesRoute: FastifyPluginAsync<{ now: () => number }> = async (fastify, options) => {
  const now = options.now;

  fastify.get('/api/chats/:chatId/messages', async (request, reply) => {
    const idResult = chatIdSchema.safeParse((request.params as { chatId: string }).chatId);
    if (!idResult.success) return reply.status(400).send({ error: 'Invalid chatId' });
    const userId = request.user.id;

    if (getChatId(idResult.data, userId) === undefined) {
      return reply.status(404).send({ error: 'Chat not found' });
    }

    return reply.send(listMessages(idResult.data, userId).map(rowToMessage));
  });

  fastify.post('/api/chats/:chatId/messages/stream', async (request, reply) => {
    const idResult = chatIdSchema.safeParse((request.params as { chatId: string }).chatId);
    if (!idResult.success) return reply.status(400).send({ error: 'Invalid chatId' });
    const chatId = idResult.data;
    const userId = request.user.id;

    const bodyResult = streamBodySchema.safeParse(request.body);
    if (!bodyResult.success) return reply.status(400).send({ error: 'Invalid request' });
    const userContent = bodyResult.data.content;
    const timeZone = bodyResult.data.timeZone;

    if (getChatId(chatId, userId) === undefined) {
      return reply.status(404).send({ error: 'Chat not found' });
    }

    if (!tryAcquireStream(userId)) {
      return reply.status(429).send({
        code: 'busy',
        error: 'Дождитесь окончания предыдущего ответа',
      } satisfies LimitErrorResponse);
    }

    try {
      const limit = checkLimits(userId, request.user.plan, now());
      if (!limit.ok) {
        if (limit.type === 'limit') {
          return reply.status(429).send({
            code: 'limit',
            error: 'Лимит исчерпан, попробуйте позже',
            resetAt: limit.resetAt,
          } satisfies LimitErrorResponse);
        }
        request.log.warn('Total spending limit reached');
        return reply.status(503).send({
          code: 'unavailable',
          error: 'Сервис временно недоступен, попробуйте позже',
        } satisfies LimitErrorResponse);
      }

      const history = listMessages(chatId, userId);

      // Повтор после ошибки: висячий вопрос пользователя уже в истории — не
      // вставляем его второй раз и не дублируем во входе DeepSeek.
      const last = history.at(-1);
      const isRetry = last?.role === 'user' && last.content === userContent;
      const userMessagesBefore =
        history.filter((m) => m.role === 'user').length - (isRetry ? 1 : 0);

      const userMessageId = isRetry ? last!.id : insertUserMessage(chatId, userId, userContent);

      const input = historyToInput(history);
      if (!isRetry) input.push({ role: 'user', content: userContent });

      const inheritedHeaders = Object.fromEntries(
        Object.entries(reply.getHeaders()).filter(([, value]) => value !== undefined),
      ) as OutgoingHttpHeaders;
      reply.raw.writeHead(200, {
        ...inheritedHeaders,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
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

      const instructions = buildInstructions(timeZone);
      const items = new Map<number, DeepSeekItem>();
      const outcome: StreamOutcome = { started: false, usage: null };
      let completedOutput: DeepSeekItem[] | null = null;
      let saved = false;
      let charged = false;

      const charge = () => {
        if (charged) return;
        charged = true;
        try {
          const costUsd = outcome.usage
            ? usageCostUsd(outcome.usage)
            : outcome.started
              ? estimateCostUsd(
                  instructions + JSON.stringify(input),
                  JSON.stringify(completedOutput ?? [...items.values()]),
                )
              : 0;
          recordUsage(userId, costUsd, now());
        } catch (err) {
          request.log.error(
            { error: err instanceof Error ? err.message : String(err) },
            'Failed to record usage',
          );
        }
      };

      async function persistAssistant(
        output: DeepSeekItem[],
      ): Promise<{ message: Message; chatTitle?: string } | null> {
        if (saved || output.length === 0) return null;
        const inserted = insertAssistantMessage(chatId, userId, JSON.stringify(output));
        saved = true;
        touchChat(chatId, userId);

        let chatTitle: string | undefined;
        if (userMessagesBefore === 0) {
          chatTitle = buildTitle(userContent);
          retitleChat(chatId, userId, chatTitle);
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

      try {
        const finalOutput = await runResponseStream({
          instructions,
          input,
          signal: abort.signal,
          raw: reply.raw,
          items,
          outcome,
        });
        completedOutput = finalOutput;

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
        if (mapped.code === 'moderation') {
          deleteUserMessage(userMessageId, userId);
        }
        request.log.error(mapped.log, 'DeepSeek stream failed');
        writeSSE(reply.raw, { type: 'error', code: mapped.code, message: mapped.message });
      } finally {
        charge();
        clearInterval(pingInterval);
        if (abort.signal.aborted && !saved) {
          const partial = partialOutputFromItems(items);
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
    } finally {
      releaseStream(userId);
    }
  });
};

export default messagesRoute;
