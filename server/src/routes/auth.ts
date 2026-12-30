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
  LOGIN_COOKIE,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  buildClearLoginCookie,
  buildClearSessionCookie,
  buildLoginCookie,
  buildSessionCookie,
  createLoginCode,
  createLoginNonce,
  hashCode,
  hashToken,
  normalizeEmail,
  parseCookie,
  safeEqualHex,
} from '../services/auth.js';
import {
  clearEmailSendAddress,
  countAllSendsSince,
  countEmailSendsSince,
  createUser,
  deleteEmailSendsBefore,
  deleteExpiredLoginCodes,
  deleteExpiredSessions,
  deleteLoginCode,
  deleteSessionByHash,
  getLastEmailSendAt,
  getLoginCode,
  getUserByEmail,
  insertLoginCode,
  insertSession,
  reserveEmailSend,
  updateLoginCodeAttempts,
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
      deleteEmailSendsBefore(now - HOUR_MS);
      deleteExpiredLoginCodes(now);

      const hourAgo = now - HOUR_MS;
      const last = getLastEmailSendAt(email);
      const tooSoon = last !== undefined && now - last < CODE_RESEND_INTERVAL_MS;
      const emailHourly = countEmailSendsSince(email, hourAgo) >= EMAIL_LIMIT_PER_HOUR;

      const currentNonce = parseCookie(request.headers.cookie, LOGIN_COOKIE);
      const currentNonceHash = currentNonce ? hashToken(currentNonce) : null;

      if (tooSoon || emailHourly) {
        const existing = currentNonceHash ? getLoginCode(currentNonceHash) : undefined;
        const hasActiveCode =
          existing !== undefined &&
          existing.email === email &&
          existing.expiresAt > now &&
          existing.attempts < CODE_MAX_ATTEMPTS;
        if (hasActiveCode) {
          return reply.send({ ok: true, alreadySent: true });
        }
        const error = tooSoon
          ? 'Код уже отправлен, попробуйте через минуту'
          : 'Слишком много писем на этот адрес, попробуйте позже';
        return reply.status(429).send({ error, code: 'rate_limited' });
      }

      if (countAllSendsSince(hourAgo) >= GLOBAL_EMAIL_LIMIT_PER_HOUR) {
        return reply.status(429).send({
          error: 'Сервис временно ограничил отправку писем, попробуйте позже',
          code: 'rate_limited',
        });
      }

      const code = createLoginCode();
      const nonce = createLoginNonce();
      const nonceHash = hashToken(nonce);
      // Резервируем отправку до ожидания SMTP: параллельный запрос увидит лимит.
      // При ошибке адрес в строке обнуляется (лимит сервиса учитывает попытку,
      // а лимиты адреса — нет, поэтому повтор возможен сразу).
      const sendId = reserveEmailSend(email, now);
      try {
        await ctx.sendCode(email, code);
      } catch (err) {
        clearEmailSendAddress(sendId);
        const mailErr = (err ?? {}) as { code?: unknown; responseCode?: unknown };
        request.log.error(
          { code: mailErr.code, responseCode: mailErr.responseCode },
          'Failed to send login code',
        );
        return reply
          .status(502)
          .send({ error: 'Письмо не отправилось, попробуйте ещё раз', code: 'email_failed' });
      }

      if (currentNonceHash) deleteLoginCode(currentNonceHash);
      insertLoginCode(nonceHash, email, hashCode(code), now + CODE_TTL_MS);
      reply.header('Set-Cookie', buildLoginCookie(nonce));
      return reply.send({ ok: true });
    });

    fastify.post('/api/auth/login', async (request, reply) => {
      const now = ctx.now();
      deleteExpiredSessions(now);

      const nonce = parseCookie(request.headers.cookie, LOGIN_COOKIE);
      const expired = () =>
        reply.status(400).send({ error: 'Код истёк, запросите новый', code: 'code_expired' });
      if (!nonce) return expired();

      const nonceHash = hashToken(nonce);
      // Ниже нет await: чтение и изменение кода идут одним синхронным блоком,
      // поэтому параллельные запросы не обходят лимит попыток и не гасят код дважды.
      const row = getLoginCode(nonceHash);
      if (!row) return expired();
      if (row.expiresAt <= now) {
        deleteLoginCode(nonceHash);
        return expired();
      }
      if (row.attempts >= CODE_MAX_ATTEMPTS) {
        return reply
          .status(400)
          .send({ error: 'Слишком много попыток, запросите новый код', code: 'too_many_attempts' });
      }

      const code = typeof (request.body as { code?: unknown } | null)?.code === 'string'
        ? ((request.body as { code: string }).code).trim()
        : '';
      const valid = /^\d{6}$/.test(code) && safeEqualHex(row.codeHash, hashCode(code));
      if (!valid) {
        const attempts = row.attempts + 1;
        updateLoginCodeAttempts(nonceHash, attempts);
        if (attempts >= CODE_MAX_ATTEMPTS) {
          return reply
            .status(400)
            .send({ error: 'Слишком много попыток, запросите новый код', code: 'too_many_attempts' });
        }
        return reply.status(400).send({ error: 'Неверный код', code: 'invalid_code' });
      }

      deleteLoginCode(nonceHash);

      const email = row.email;
      let user = getUserByEmail(email);
      if (!user) user = createUser(email);

      const token = randomBytes(32).toString('base64url');
      insertSession(hashToken(token), user.id, now + SESSION_TTL_MS, now);
      reply.header('Set-Cookie', [buildClearLoginCookie(), buildSessionCookie(token)]);
      return reply.send({ email: user.email });
    });

    fastify.post('/api/auth/logout', async (request, reply) => {
      const token = parseCookie(request.headers.cookie, SESSION_COOKIE);
      if (token) {
        deleteSessionByHash(hashToken(token));
        reply.header('Set-Cookie', buildClearSessionCookie());
      }
      return reply.send({ ok: true });
    });

    fastify.get('/api/auth/me', { preHandler: authPreHandler }, async (request, reply) => {
      return reply.send({ email: request.user.email });
    });
  };
}
