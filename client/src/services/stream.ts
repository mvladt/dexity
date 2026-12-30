import type { LimitErrorResponse, Message, Part, SSEEvent } from '../types';
import { formatResetTime } from './time';

type ErrorCode = Extract<SSEEvent, { type: 'error' }>['code'];
export type RejectCode = LimitErrorResponse['code'] | 'moderation';

interface StreamCallbacks {
  onPart: (index: number, part: Part) => void;
  onDelta: (index: number, delta: string) => void;
  onDone: (message: Message) => void;
  onError: (code: ErrorCode, message: string) => void;
  // Вопрос принят и сохранён на сервере.
  onAccept: () => void;
  // Сервер вопрос не сохранил: лимит, предохранитель, занято или модерация.
  onReject: (message: string, code: RejectCode) => void;
  signal?: AbortSignal;
}

export async function streamMessages(
  chatId: number,
  content: string,
  callbacks: StreamCallbacks,
): Promise<void> {
  const signal = callbacks.signal;

  let res: Response;
  try {
    res = await fetch(`/api/chats/${chatId}/messages/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
      signal,
    });
  } catch {
    if (signal?.aborted) return;
    callbacks.onError('server', 'Сервис временно недоступен, попробуйте позже');
    return;
  }

  if (!res.ok) {
    if (res.status === 401) {
      window.location.href = '/login';
      return;
    }
    if (res.status === 404) {
      callbacks.onError('server', 'Чат не найден');
      return;
    }
    const body = (await res.json().catch(() => ({}))) as LimitErrorResponse | { code?: undefined };
    if (body.code === 'limit') {
      const time = formatResetTime(body.resetAt);
      callbacks.onReject(`Лимит исчерпан. Снова можно писать ${time}`, body.code);
    } else if (body.code) {
      callbacks.onReject(body.error, body.code);
    } else {
      callbacks.onError('server', 'Сервис временно недоступен, попробуйте позже');
    }
    return;
  }

  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  // Поток без done и error — обрыв: иначе ответ «печатался» бы вечно.
  let finished = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buf += value;
      const blocks = buf.split('\n\n');
      buf = blocks.pop() ?? '';

      for (const block of blocks) {
        for (const line of block.split('\n')) {
          if (!line.startsWith('data: ')) continue;
          let event: SSEEvent;
          try {
            event = JSON.parse(line.slice(6)) as SSEEvent;
          } catch {
            continue;
          }

          if (event.type === 'done' || event.type === 'error') finished = true;
          // Отклонённый модерацией вопрос сервер удаляет из чата.
          if (event.type === 'error' && event.code === 'moderation') {
            callbacks.onReject(event.message, event.code);
            continue;
          }
          callbacks.onAccept();

          if (event.type === 'part') {
            callbacks.onPart(event.index, event.part);
          } else if (event.type === 'delta') {
            callbacks.onDelta(event.index, event.delta);
          } else if (event.type === 'done') {
            callbacks.onDone(event.message);
          } else if (event.type === 'error') {
            callbacks.onError(event.code, event.message);
          }
        }
      }
    }
  } catch {
    if (signal?.aborted) return;
    callbacks.onError('server', 'Соединение прервано');
    return;
  }

  if (!finished && !signal?.aborted) callbacks.onError('server', 'Соединение прервано');
}
