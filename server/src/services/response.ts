import type { ServerResponse } from 'node:http';
import type { SSEEvent } from '../../../shared/types.js';
import { streamResponse } from './llm.js';
import type { TokenUsage } from './usage.js';
import {
  itemToPart,
  reasoningText,
  messageText,
  messageAnnotations,
  type DeepSeekItem,
} from './parts.js';

export class StreamFailedError extends Error {
  constructor(public readonly detail: unknown) {
    super('DeepSeek response failed');
  }
}

export function writeSSE(raw: ServerResponse, event: SSEEvent) {
  if (raw.destroyed || raw.writableEnded) return;
  try {
    raw.write(`data: ${JSON.stringify(event)}\n\n`);
  } catch {
    // соединение уже закрыто
  }
}

function normalizeItem(item: DeepSeekItem) {
  if (item.type === 'reasoning') {
    if (!Array.isArray(item.content)) item.content = [];
    if (!item.content.some((c: any) => c?.type === 'reasoning_text')) {
      item.content.push({ type: 'reasoning_text', text: '' });
    }
  } else if (item.type === 'message') {
    if (!Array.isArray(item.content)) item.content = [];
    if (!item.content.some((c: any) => c?.type === 'output_text')) {
      item.content.push({ type: 'output_text', text: '', annotations: [], logprobs: [] });
    }
  }
}

function textPartOf(item: DeepSeekItem): any | null {
  if (item.type === 'reasoning') {
    return item.content.find((c: any) => c?.type === 'reasoning_text') ?? null;
  }
  if (item.type === 'message') {
    return item.content.find((c: any) => c?.type === 'output_text') ?? null;
  }
  return null;
}

export interface StreamOutcome {
  started: boolean;
  usage: TokenUsage | null;
}

/** Читает поток DeepSeek, шлёт SSE клиенту и копит элементы output в items. */
export async function runResponseStream(params: {
  instructions: string;
  input: unknown[];
  signal: AbortSignal;
  raw: ServerResponse;
  items: Map<number, DeepSeekItem>;
  outcome: StreamOutcome;
}): Promise<DeepSeekItem[] | null> {
  const { instructions, input, signal, raw, items, outcome } = params;
  let finalOutput: DeepSeekItem[] | null = null;

  for await (const event of streamResponse({ instructions, input, signal })) {
    outcome.started = true;
    if (signal.aborted) break;

    if (event.type === 'response.output_item.added' || event.type === 'response.output_item.done') {
      const idx = Number(event.output_index);
      const item = event.item as DeepSeekItem;
      normalizeItem(item);
      items.set(idx, item);
      const part = itemToPart(item);
      if (part) writeSSE(raw, { type: 'part', index: idx, part });
    } else if (
      event.type === 'response.reasoning_text.delta' ||
      event.type === 'response.output_text.delta'
    ) {
      const idx = Number(event.output_index);
      const item = items.get(idx);
      if (!item) continue;
      const part = textPartOf(item);
      if (!part) continue;
      const delta = String(event.delta ?? '');
      part.text = (part.text ?? '') + delta;
      writeSSE(raw, { type: 'delta', index: idx, delta });
    } else if (event.type === 'response.output_text.annotation.added') {
      const idx = Number(event.output_index);
      const item = items.get(idx);
      if (!item || item.type !== 'message') continue;
      const part = textPartOf(item);
      if (!part) continue;
      if (!Array.isArray(part.annotations)) part.annotations = [];
      if (event.annotation) part.annotations.push(event.annotation);
      const mapped = itemToPart(item);
      if (mapped) writeSSE(raw, { type: 'part', index: idx, part: mapped });
    } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
      finalOutput = Array.isArray(event.response?.output) ? event.response.output : [];
      outcome.usage = event.response?.usage ?? null;
      break;
    } else if (event.type === 'response.failed' || event.type === 'error') {
      if (event.response?.usage) outcome.usage = event.response.usage;
      throw new StreamFailedError(
        event.response?.error ?? event.error ?? { type: event.type },
      );
    }
  }

  return finalOutput;
}

/** Частичный output для сохранения при обрыве в форме, принимаемой DeepSeek. */
export function partialOutputFromItems(items: Map<number, DeepSeekItem>): DeepSeekItem[] {
  const output: DeepSeekItem[] = [];
  for (const idx of [...items.keys()].sort((a, b) => a - b)) {
    const item = items.get(idx)!;

    if (item.type === 'reasoning') {
      if (!reasoningText(item)) continue;
      output.push({
        ...item,
        status: 'completed',
        summary: Array.isArray(item.summary) ? item.summary : [],
      });
    } else if (item.type === 'message') {
      const text = messageText(item);
      if (!text) continue;
      output.push({
        ...item,
        status: 'completed',
        role: 'assistant',
        content: [
          {
            type: 'output_text',
            text,
            annotations: messageAnnotations(item),
            logprobs: [],
          },
        ],
        phase: item.phase ?? 'final_answer',
      });
    } else if (item.type === 'web_search_call') {
      if (item.status !== 'completed' && item.status !== 'failed') continue;
      output.push(item);
    } else {
      output.push(item);
    }
  }
  return output;
}
