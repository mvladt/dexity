import { config } from '../config.js';

const MODEL = 'deepseek-flash';
const REASONING_EFFORT = 'low';
// max_output_tokens — параметр DeepSeek Responses API (https://api-docs.deepseek.com/guides/responses_api).
const MAX_OUTPUT_TOKENS = 32000;
const TOOLS = [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }];

export interface DeepSeekEvent {
  type: string;
  [key: string]: any;
}

export class DeepSeekHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: string,
  ) {
    super(`DeepSeek HTTP ${status}`);
  }
}

export async function* streamResponse(params: {
  instructions: string;
  input: unknown[];
  signal: AbortSignal;
}): AsyncGenerator<DeepSeekEvent> {
  const response = await fetch(`${config.DEEPSEEK_BASE_URL.replace(/\/+$/, '')}/responses`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.DEEPSEEK_API_KEY}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      model: MODEL,
      instructions: params.instructions,
      input: params.input,
      tools: TOOLS,
      reasoning: { effort: REASONING_EFFORT },
      max_output_tokens: MAX_OUTPUT_TOKENS,
      stream: true,
    }),
    signal: params.signal,
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new DeepSeekHttpError(response.status, body);
  }
  if (!response.body) throw new Error('DeepSeek response has no body');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // { stream: true } корректно склеивает UTF-8 символы, разрезанные между чанками.
      buffer += decoder.decode(value, { stream: true });

      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, '');
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        yield JSON.parse(data) as DeepSeekEvent;
      }
    }

    buffer += decoder.decode();
    const rest = buffer.trim();
    if (rest.startsWith('data:')) {
      const data = rest.slice(5).trim();
      if (data && data !== '[DONE]') yield JSON.parse(data) as DeepSeekEvent;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
