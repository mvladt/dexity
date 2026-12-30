import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../services/api';
import { streamMessages } from '../services/stream';
import type { Chat, Message, Part } from '../types';

interface State {
  chatId: number | null;
  loading: boolean;
  messages: Message[];
  // Ответ в процессе; null — ничего не стримится.
  reply: { parts: Part[]; startedAt: string } | null;
  error: { text: string; retry: () => void } | null;
}

// Одна сессия — один открытый чат. Всё, что приходит для прошлой сессии,
// отбрасывается, поэтому ответы разных чатов не смешиваются.
interface Session {
  chatId: number | null;
  loading: boolean;
  stream: AbortController | null;
}

interface Callbacks {
  onCreated: (chat: Chat) => void;
  onReplyEnd: () => void;
  onNotFound: () => void;
}

function emptyState(chatId: number | null): State {
  return { chatId, loading: chatId !== null, messages: [], reply: null, error: null };
}

function localMessage(chatId: number, role: Message['role'], parts: Part[]): Message {
  // Отрицательный id не пересекается с id из базы.
  return { id: -performance.now(), chatId, role, parts, createdAt: new Date().toISOString() };
}

// Что из прерванного ответа стоит оставить на экране.
function isFinished(part: Part): boolean {
  if (part.type === 'thinking' || part.type === 'text') return part.text !== '';
  return part.status !== 'loading';
}

export function useConversation({ onCreated, onReplyEnd, onNotFound }: Callbacks) {
  const [state, setState] = useState<State>(() => emptyState(null));
  const current = useRef<Session | null>(null);

  // Уход со страницы (выход из аккаунта) останавливает ответ.
  useEffect(() => () => current.current?.stream?.abort(), []);

  const load = (session: Session) => {
    setState(emptyState(session.chatId));
    api
      .get<Message[]>(`/api/chats/${session.chatId}/messages`)
      .then((messages) => {
        if (current.current !== session) return;
        session.loading = false;
        setState((s) => ({ ...s, loading: false, messages }));
      })
      .catch((err) => {
        if (current.current !== session) return;
        if (err instanceof ApiError && (err.status === 404 || err.status === 400)) {
          onNotFound();
          return;
        }
        setState((s) => ({
          ...s,
          loading: false,
          error: { text: 'Не удалось загрузить чат', retry: () => load(session) },
        }));
      });
  };

  const abortReply = () => {
    const session = current.current;
    if (!session?.stream) return;
    session.stream.abort();
    session.stream = null;
    // Сервер сохраняет оборванный ответ и называет чат уже после разрыва соединения,
    // поэтому список чатов перечитываем не сразу.
    setTimeout(onReplyEnd, 1000);
  };

  // Открывает чат; ответ в прошлом чате останавливается, сервер сохраняет написанное.
  const open = (chatId: number | null) => {
    if (current.current?.chatId === chatId) return;
    abortReply();
    const session: Session = { chatId, loading: chatId !== null, stream: null };
    current.current = session;
    if (chatId === null) setState(emptyState(null));
    else load(session);
  };

  const run = (session: Session, chatId: number, content: string) => {
    const controller = new AbortController();
    session.stream = controller;
    setState((s) => ({
      ...s,
      reply: { parts: [], startedAt: new Date().toISOString() },
      error: null,
    }));

    const apply = (update: (s: State) => State) => {
      if (current.current === session && !controller.signal.aborted) setState(update);
    };
    const applyParts = (update: (parts: Part[]) => void) =>
      apply((s) => {
        if (!s.reply) return s;
        const parts = [...s.reply.parts];
        update(parts);
        return { ...s, reply: { ...s.reply, parts } };
      });
    const finish = (update: (s: State) => State) => {
      if (controller.signal.aborted) return;
      apply(update);
      session.stream = null;
      onReplyEnd();
    };

    void streamMessages(chatId, content, {
      signal: controller.signal,
      onPart: (index, part) =>
        applyParts((parts) => {
          parts[index] = part;
        }),
      onDelta: (index, delta) =>
        applyParts((parts) => {
          const part = parts[index];
          if (part?.type === 'thinking' || part?.type === 'text') {
            parts[index] = { ...part, text: part.text + delta };
          }
        }),
      onDone: (message) =>
        finish((s) => ({ ...s, reply: null, messages: [...s.messages, message] })),
      onError: (_code, text) =>
        finish((s) => ({
          ...s,
          reply: null,
          // Сервер узнаёт повтор и не дублирует вопрос (см. messages.ts, isRetry).
          error: {
            text,
            retry: () => {
              if (!session.stream) run(session, chatId, content);
            },
          },
        })),
    });
  };

  // false — вопрос не принят, и поле ввода вернёт черновик.
  const send = async (content: string): Promise<boolean> => {
    const session = current.current;
    if (!session || session.loading || session.stream) return false;

    // Чат создаётся с первым вопросом, чтобы не копить пустые.
    if (session.chatId === null) {
      const chat = await api.post<Chat>('/api/chats', { content });
      if (current.current !== session) {
        void api.delete(`/api/chats/${chat.id}`);
        return false;
      }
      session.chatId = chat.id;
      setState((s) => ({ ...s, chatId: chat.id }));
      onCreated(chat);
    }

    const chatId = session.chatId;
    const question = localMessage(chatId, 'user', [{ type: 'text', text: content, citations: [] }]);
    setState((s) => ({ ...s, messages: [...s.messages, question] }));
    run(session, chatId, content);
    return true;
  };

  const stop = () => {
    if (!current.current?.stream) return;
    abortReply();
    setState((s) => {
      const parts = s.reply?.parts.filter((p) => p && isFinished(p)) ?? [];
      const messages =
        parts.length > 0 && s.chatId !== null
          ? [...s.messages, localMessage(s.chatId, 'assistant', parts)]
          : s.messages;
      return { ...s, reply: null, messages };
    });
  };

  return { state, open, send, stop };
}
