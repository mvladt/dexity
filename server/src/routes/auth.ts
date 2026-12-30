import { randomBytes } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { createAuthPreHandler, type AuthContext } from '../plugins/auth.js';
import type { SendCode } from '../services/mail.js';
import {
  CODE_MAX_ATTEMPTS,
  CODE_RESEND_INTERVAL_MS,
  CODE_TTL_MS,
  EMAIL_LIMIT_PER_HOUR,
  GLOBAL_EMAIL_LIMIT_PER_HOUR,
  HOUR_MS,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  buildClearSessionCookie,
  buildSessionCookie,
  createLoginCode,
  hashCode,
  hashToken,
  normalizeEmail,
  parseCookie,
  safeEqualHex,
} from '../services/auth.js';
import {
  countAllSendsSince,
  countEmailSendsSince,
  createUser,
  deleteEmailSend,
  deleteExpiredSessions,
  deleteLoginCode,
  deleteSessionByHash,
  getLastEmailSendAt,
  getLoginCode,
  getUserByEmail,
  insertSession,
  reserveEmailSend,
  updateLoginCodeAttempts,
  upsertLoginCode,
} from '../db/queries.js';

interface AuthRoutesContext extends AuthContext {
  sendCode: SendCode;
}

export function createAuthRoutes(ctx: AuthRoutesContext): FastifyPluginAsync {
  return async (fastify) => {
    const authPreHandler = createAuthPreHandler(ctx);

    fastify.post('/api/auth/code', async (request, reply) => {
      const email = normalizeEmail((request.body as { email?: unknown } | null)?.email);
      if (!email) {
        return reply.status(400).send({ error: 'Некорректная почта', code: 'invalid_email' });
      }

      const now = ctx.now();

      const last = getLastEmailSendAt(email);
      if (last !== undefined && now - last < CODE_RESEND_INTERVAL_MS) {
        return reply
          .status(429)
          .send({ error: 'Код уже отправлен, попробуйте через минуту', code: 'rate_limited' });
      }

      const hourAgo = now - HOUR_MS;
      if (countEmailSendsSince(email, hourAgo) >= EMAIL_LIMIT_PER_HOUR) {
        return reply.status(429).send({
          error: 'Слишком много писем на этот адрес, попробуйте позже',
          code: 'rate_limited',
        });
      }
      if (countAllSendsSince(hourAgo) >= GLOBAL_EMAIL_LIMIT_PER_HOUR) {
        return reply.status(429).send({
          error: 'Сервис временно ограничил отправку писем, попробуйте позже',
          code: 'rate_limited',
        });
      }

      const code = createLoginCode();
      // Резервируем отправку до ожидания SMTP: параллельный запрос увидит лимит.
      // При ошибке отправки резерв снимается, чтобы можно было повторить сразу.
      const sendId = reserveEmailSend(email, now);
      try {
        await ctx.sendCode(email, code);
      } catch (err) {
        deleteEmailSend(sendId);
        request.log.error(
          { error: err instanceof Error ? err.message : String(err) },
          'Failed to send login code',
        );
        return reply
          .status(502)
          .send({ error: 'Письмо не отправилось, попробуйте ещё раз', code: 'email_failed' });
      }

      upsertLoginCode(email, hashCode(code), now + CODE_TTL_MS, now);
      return reply.send({ ok: true });
    });

    fastify.post('/api/auth/login', async (request, reply) => {
      const body = (request.body ?? {}) as { email?: unknown; code?: unknown };
      const email = normalizeEmail(body.email);
      if (!email) {
        return reply.status(400).send({ error: 'Некорректная почта', code: 'invalid_email' });
      }

      const code = typeof body.code === 'string' ? body.code.trim() : '';
      if (!/^\d{6}$/.test(code)) {
        return reply.status(400).send({ error: 'Неверный код', code: 'invalid_code' });
      }

      // Ниже нет await: чтение и изменение кода идут одним синхронным блоком,
      // поэтому параллельные запросы не обходят лимит попыток и не гасят код дважды.
      const now = ctx.now();
      deleteExpiredSessions(now);

      const row = getLoginCode(email);
      if (!row) {
        return reply.status(400).send({ error: 'Неверный код', code: 'invalid_code' });
      }
      if (row.expiresAt <= now) {
        deleteLoginCode(email);
        return reply
          .status(400)
          .send({ error: 'Код истёк, запросите новый', code: 'code_expired' });
      }
      if (row.attempts >= CODE_MAX_ATTEMPTS) {
        return reply
          .status(400)
          .send({ error: 'Слишком много попыток, запросите новый код', code: 'too_many_attempts' });
      }

      if (!safeEqualHex(row.codeHash, hashCode(code))) {
        const attempts = row.attempts + 1;
        updateLoginCodeAttempts(email, attempts);
        if (attempts >= CODE_MAX_ATTEMPTS) {
          return reply
            .status(400)
            .send({ error: 'Слишком много попыток, запросите новый код', code: 'too_many_attempts' });
        }
        return reply.status(400).send({ error: 'Неверный код', code: 'invalid_code' });
      }

      deleteLoginCode(email);

      let user = getUserByEmail(email);
      if (!user) user = createUser(email);

      const token = randomBytes(32).toString('base64url');
      insertSession(hashToken(token), user.id, now + SESSION_TTL_MS, now);
      reply.header('Set-Cookie', buildSessionCookie(token));
      return reply.send({ email: user.email });
    });

    fastify.post('/api/auth/logout', async (request, reply) => {
      const token = parseCookie(request.headers.cookie, SESSION_COOKIE);
      if (token) deleteSessionByHash(hashToken(token));
      reply.header('Set-Cookie', buildClearSessionCookie());
      return reply.send({ ok: true });
    });

    fastify.get('/api/auth/me', { preHandler: authPreHandler }, async (request, reply) => {
      return reply.send({ email: request.user.email });
    });
  };
}
