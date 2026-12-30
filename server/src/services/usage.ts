import type { Plan, UsageInfo } from '../../../shared/types.js';
import { config } from '../config.js';
import { messageText, reasoningText, type DeepSeekItem } from './parts.js';
import {
  deleteUsageBefore,
  getTotalUsageSince,
  getUserUsageRowsSince,
  getUserUsageSince,
  insertUsage,
  type UsageRow,
} from '../db/queries.js';

// Цены DeepSeek Responses API за 1 млн токенов:
// https://api-docs.deepseek.com/quick_start/pricing
// Пиковую наценку ×2 не учитываем: лимит не должен зависеть от времени суток,
// а порог предохранителя выбран с запасом на пик.
const INPUT_USD_PER_MILLION = 0.15; // некэшированный вход
const CACHED_INPUT_USD_PER_MILLION = 0.003; // вход из кэша
const OUTPUT_USD_PER_MILLION = 0.6; // вывод, включая размышления

export const USAGE_WINDOW_MS = 5 * 60 * 60 * 1000;
export const MAX_CONCURRENT_STREAMS = 2;
// Допуск на ошибку двоичной арифметики при сравнении сумм с порогом.
const EPSILON_USD = 1e-12;

export interface TokenUsage {
  input_tokens?: number;
  input_tokens_details?: { cached_tokens?: number };
  output_tokens?: number;
}

export function usageCostUsd(usage: TokenUsage): number {
  const input = Number(usage.input_tokens ?? 0);
  const cached = Math.min(input, Number(usage.input_tokens_details?.cached_tokens ?? 0));
  const output = Number(usage.output_tokens ?? 0);
  return (
    ((input - cached) * INPUT_USD_PER_MILLION +
      cached * CACHED_INPUT_USD_PER_MILLION +
      output * OUTPUT_USD_PER_MILLION) /
    1_000_000
  );
}

// usage приходит только в response.completed/response.incomplete. Если ответ
// остановили или оборвали, usage нет — берём простую оценку сверху по объёму
// отправленного и полученного текста: один токен на два символа.
// Вход: instructions, вопросы, тексты прошлых message и JSON поисков текущего
// ответа (DeepSeek не переносит в контекст прошлые reasoning/поиск).
// Выход: только тексты reasoning и message текущего ответа.
export function estimateCostUsd(
  instructions: string,
  input: unknown[],
  outputItems: DeepSeekItem[],
): number {
  const inputParts = [instructions];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as DeepSeekItem;
    if (item.role === 'user' && typeof item.content === 'string') {
      inputParts.push(item.content);
    } else if (item.type === 'message') {
      inputParts.push(messageText(item));
    }
  }

  const searches = outputItems.filter((item) => item.type === 'web_search_call');
  if (searches.length > 0) inputParts.push(JSON.stringify(searches));

  let outputText = '';
  for (const item of outputItems) {
    if (item.type === 'reasoning') outputText += reasoningText(item);
    else if (item.type === 'message') outputText += messageText(item);
  }

  const inputTokens = Math.ceil(inputParts.join('').length / 2);
  const outputTokens = Math.ceil(outputText.length / 2);
  return (
    (inputTokens * INPUT_USD_PER_MILLION + outputTokens * OUTPUT_USD_PER_MILLION) / 1_000_000
  );
}

export function recordUsage(userId: number, costUsd: number, now: number): void {
  if (!(costUsd > 0)) return;
  insertUsage(userId, costUsd, now);
}

const activeStreams = new Map<number, number>();

export function tryAcquireStream(userId: number): boolean {
  const active = activeStreams.get(userId) ?? 0;
  if (active >= MAX_CONCURRENT_STREAMS) return false;
  activeStreams.set(userId, active + 1);
  return true;
}

export function releaseStream(userId: number): void {
  const active = activeStreams.get(userId) ?? 0;
  if (active <= 1) activeStreams.delete(userId);
  else activeStreams.set(userId, active - 1);
}

export function planLimitUsd(plan: Plan): number {
  return plan === 'pro' ? config.LIMIT_PRO_USD : config.LIMIT_FREE_USD;
}

function resetAtIso(rows: UsageRow[], spentUsd: number, limitUsd: number): string {
  let remaining = spentUsd;
  for (const row of rows) {
    remaining -= row.costUsd;
    if (remaining < limitUsd - EPSILON_USD) {
      return new Date(row.createdAt + USAGE_WINDOW_MS).toISOString();
    }
  }
  return new Date(rows.at(-1)!.createdAt + USAGE_WINDOW_MS).toISOString();
}

export type LimitCheck =
  | { ok: true }
  | { ok: false; type: 'limit'; resetAt: string }
  | { ok: false; type: 'unavailable' };

export function checkLimits(userId: number, plan: Plan, now: number): LimitCheck {
  const since = now - USAGE_WINDOW_MS;
  deleteUsageBefore(since);

  const spentUsd = getUserUsageSince(userId, since);
  const limitUsd = planLimitUsd(plan);
  if (spentUsd >= limitUsd - EPSILON_USD) {
    const rows = getUserUsageRowsSince(userId, since);
    return { ok: false, type: 'limit', resetAt: resetAtIso(rows, spentUsd, limitUsd) };
  }

  if (getTotalUsageSince(since) >= config.LIMIT_TOTAL_USD - EPSILON_USD) {
    return { ok: false, type: 'unavailable' };
  }

  return { ok: true };
}

export function getUsageInfo(userId: number, plan: Plan, now: number): UsageInfo {
  const since = now - USAGE_WINDOW_MS;
  deleteUsageBefore(since);

  const spentUsd = getUserUsageSince(userId, since);
  const limitUsd = planLimitUsd(plan);
  const exhausted = spentUsd >= limitUsd - EPSILON_USD;
  const resetAt = exhausted
    ? resetAtIso(getUserUsageRowsSince(userId, since), spentUsd, limitUsd)
    : null;
  // Небольшая поправка на ошибку двоичной арифметики (например, 0.011 / 0.05 * 100 = 21.999…).
  const percent = Math.min(100, Math.floor((spentUsd / limitUsd) * 100 + 1e-9));

  return { plan, percent, resetAt };
}
