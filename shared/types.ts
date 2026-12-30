export interface Chat {
  id: number;
  userId: number;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface SearchSource {
  url: string;
  title: string;
}

export interface Citation {
  url: string;
  title: string;
  // Индексы приходят от DeepSeek как есть — в Unicode code points (не в UTF-16).
  start: number;
  end: number;
}

export type Part =
  | { type: 'thinking'; text: string }
  | {
      type: 'search';
      status: 'loading' | 'success' | 'error';
      queries: string[];
      sources: SearchSource[];
    }
  | { type: 'read'; status: 'loading' | 'success' | 'error'; url: string; title?: string }
  | { type: 'text'; text: string; citations: Citation[] };

export interface Message {
  id: number;
  chatId: number;
  role: 'user' | 'assistant';
  parts: Part[];
  createdAt: string;
}

export type SSEEvent =
  | { type: 'part'; index: number; part: Part }
  | { type: 'delta'; index: number; delta: string }
  | { type: 'done'; message: Message; chatTitle?: string }
  | { type: 'error'; code: 'rate_limit' | 'moderation' | 'server'; message: string };

export type Plan = 'free' | 'pro';

export interface UsageInfo {
  plan: Plan;
  percent: number;
  resetAt: string | null;
}

export type LimitErrorResponse =
  | { code: 'limit'; error: string; resetAt: string }
  | { code: 'busy'; error: string }
  | { code: 'unavailable'; error: string };
