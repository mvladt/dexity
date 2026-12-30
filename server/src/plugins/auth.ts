import type { FastifyRequest, FastifyReply } from 'fastify';
import type { Plan } from '../../../shared/types.js';
import {
  SESSION_COOKIE,
  SESSION_RENEW_INTERVAL_MS,
  SESSION_TTL_MS,
  buildSessionCookie,
  hashToken,
  parseCookie,
} from '../services/auth.js';
import {
  deleteSessionByHash,
  getSessionByHash,
  updateSessionExpiry,
} from '../db/queries.js';

export interface AuthContext {
  now: () => number;
}

export interface AuthUser {
  id: number;
  email: string;
  plan: Plan;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser;
  }
}

export function createAuthPreHandler(ctx: AuthContext) {
  return async function authPreHandler(request: FastifyRequest, reply: FastifyReply) {
    const token = parseCookie(request.headers.cookie, SESSION_COOKIE);
    if (!token) {
      return reply.status(401).send({ error: 'Требуется вход', code: 'unauthorized' });
    }

    const tokenHash = hashToken(token);
    const session = getSessionByHash(tokenHash);
    if (!session) {
      return reply.status(401).send({ error: 'Требуется вход', code: 'unauthorized' });
    }

    const now = ctx.now();
    if (session.expiresAt <= now) {
      deleteSessionByHash(tokenHash);
      return reply.status(401).send({ error: 'Сессия истекла', code: 'unauthorized' });
    }

    if (now - session.renewedAt >= SESSION_RENEW_INTERVAL_MS) {
      updateSessionExpiry(tokenHash, now + SESSION_TTL_MS, now);
      reply.header('Set-Cookie', buildSessionCookie(token));
    }

    request.user = { id: session.userId, email: session.email, plan: session.plan };
  };
}
