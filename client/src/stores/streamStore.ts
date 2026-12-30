import { create } from 'zustand';
import { streamMessages } from '../services/stream';
import { useChatStore } from './chatStore';
import type { Part, SSEEvent } from '../types';

type ErrorCode = Extract<SSEEvent, { type: 'error' }>['code'];

interface StreamStore {
  streaming: boolean;
  parts: Part[];
  error: { code: ErrorCode; message: string } | null;
  startStream: (chatId: number, content: string) => Promise<void>;
  cancel: () => void;
}

let abortController: AbortController | null = null;

const INITIAL = { parts: [] as Part[] };

function hasPartial(parts: Part[]): boolean {
  return parts.some(
    (p) =>
      p.type === 'search' ||
      p.type === 'read' ||
      ((p.type === 'text' || p.type === 'thinking') && p.text !== ''),
  );
}

export const useStreamStore = create<StreamStore>()((set, get) => ({
  streaming: false,
  ...INITIAL,
  error: null,

  cancel: () => {
    abortController?.abort();
    abortController = null;

    const chatId = useChatStore.getState().activeChat?.id;
    const parts = get().parts.filter(
      (p): p is Part =>
        !!p && !((p.type === 'search' || p.type === 'read') && p.status === 'loading'),
    );
    if (chatId && hasPartial(parts)) {
      useChatStore.getState().appendMessage({
        id: Date.now(),
        chatId,
        role: 'assistant',
        parts,
        createdAt: new Date().toISOString(),
      });
    }

    set({ streaming: false, ...INITIAL, error: null });
  },

  startStream: async (chatId, content) => {
    abortController = new AbortController();
    set({ streaming: true, ...INITIAL, error: null });
    const { appendMessage, patchChatTitle } = useChatStore.getState();

    await streamMessages(chatId, content, {
      signal: abortController.signal,

      onPart: (index, part) =>
        set((s) => {
          const parts = [...s.parts];
          parts[index] = part;
          return { parts };
        }),

      onDelta: (index, delta) =>
        set((s) => {
          const current = s.parts[index];
          if (!current) return s;
          if (current.type !== 'thinking' && current.type !== 'text') return s;
          const parts = [...s.parts];
          parts[index] = { ...current, text: current.text + delta };
          return { parts };
        }),

      onDone: (message, chatTitle) => {
        appendMessage(message);
        if (chatTitle) patchChatTitle(chatId, chatTitle);
        set({ streaming: false, ...INITIAL, error: null });
      },

      onError: (code, message) => {
        set({ streaming: false, ...INITIAL, error: { code, message } });
      },
    });

    abortController = null;
  },
}));
