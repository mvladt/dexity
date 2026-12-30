import { create } from 'zustand';

export interface AuthUser {
  email: string;
}

type AuthStatus = 'checking' | 'authenticated' | 'guest' | 'error';

interface AuthStore {
  user: AuthUser | null;
  status: AuthStatus;
  error: string | null;
  checkAuth: () => Promise<void>;
  setUser: (user: AuthUser) => void;
  clearAuth: () => void;
  logout: () => Promise<void>;
}

let pendingCheck: Promise<void> | null = null;

export const useAuthStore = create<AuthStore>()((set) => ({
  user: null,
  status: 'checking',
  error: null,

  checkAuth: () => {
    if (pendingCheck) return pendingCheck;
    set({ status: 'checking', error: null });
    pendingCheck = (async () => {
      try {
        const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
        if (res.status === 401) {
          set({ status: 'guest', user: null, error: null });
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { email: string };
        set({ status: 'authenticated', user: { email: body.email }, error: null });
      } catch {
        set({
          status: 'error',
          error: 'Не удалось проверить вход. Проверьте соединение и попробуйте ещё раз.',
        });
      } finally {
        pendingCheck = null;
      }
    })();
    return pendingCheck;
  },

  setUser: (user) => set({ user, status: 'authenticated', error: null }),

  clearAuth: () => set({ user: null, status: 'guest', error: null }),

  logout: async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } catch {
      // даже без сети выходим локально
    }
    set({ user: null, status: 'guest', error: null });
  },
}));
