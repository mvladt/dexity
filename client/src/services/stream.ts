import type { Message, Part, SSEEvent } from '../types';
import { useAuthStore } from '../stores/authStore';

const BASE = import.meta.env.VITE_API_URL ?? '';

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
  const token = useAuthStore.getState().token;
  const signal = callbacks.signal;

  let res: Response;
  try {
    res = await fetch(`${BASE}/api/chats/${chatId}/messages/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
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
      useAuthStore.getState().clearToken();
      window.location.href = '/login';
      callbacks.onError('server', 'Unauthorized');
    } else if (res.status === 404) {
      callbacks.onError('server', 'Chat not found');
    } else {
      callbacks.onError('server', 'Network error');
    }
    return;
  }

  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';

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
  }
}
