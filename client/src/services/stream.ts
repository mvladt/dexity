import type { Message, Part, SSEEvent } from '../types';
import { useAuthStore } from '../stores/authStore';

type ErrorCode = Extract<SSEEvent, { type: 'error' }>['code'];

interface StreamCallbacks {
  onPart: (index: number, part: Part) => void;
  onDelta: (index: number, delta: string) => void;
  onDone: (message: Message, chatTitle?: string) => void;
  onError: (code: ErrorCode, message: string) => void;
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
      useAuthStore.getState().clearAuth();
      window.location.href = '/login';
      callbacks.onError('server', 'Требуется вход');
    } else if (res.status === 404) {
      callbacks.onError('server', 'Чат не найден');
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

          if (event.type === 'part') {
            callbacks.onPart(event.index, event.part);
          } else if (event.type === 'delta') {
            callbacks.onDelta(event.index, event.delta);
          } else if (event.type === 'done') {
            callbacks.onDone(event.message, event.chatTitle);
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
