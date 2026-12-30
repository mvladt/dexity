import { useAuthStore } from '../stores/authStore';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
  }
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (res.status === 401) {
    useAuthStore.getState().clearAuth();
    if (window.location.pathname !== '/login') {
      window.location.href = '/login';
    }
    throw new ApiError('Требуется вход', 401, 'unauthorized');
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    throw new ApiError(body.error ?? `HTTP ${res.status}`, res.status, body.code);
  }
  return res.json() as Promise<T>;
}

function headers(withContentType = true): HeadersInit {
  return withContentType ? { 'Content-Type': 'application/json' } : {};
}

export const api = {
  get: <T>(path: string) =>
    fetch(path, { headers: headers(false), credentials: 'same-origin' }).then((r) =>
      handleResponse<T>(r),
    ),

  post: <T>(path: string, body: unknown) =>
    fetch(path, {
      method: 'POST',
      headers: headers(),
      credentials: 'same-origin',
      body: JSON.stringify(body),
    }).then((r) => handleResponse<T>(r)),

  patch: <T>(path: string, body: unknown) =>
    fetch(path, {
      method: 'PATCH',
      headers: headers(),
      credentials: 'same-origin',
      body: JSON.stringify(body),
    }).then((r) => handleResponse<T>(r)),

  delete: <T>(path: string) =>
    fetch(path, { method: 'DELETE', headers: headers(false), credentials: 'same-origin' }).then(
      (r) => handleResponse<T>(r),
    ),
};
