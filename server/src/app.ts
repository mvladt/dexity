import Fastify from 'fastify';
import { config } from './config.js';
import { createAuthPreHandler } from './plugins/auth.js';
import { createAuthRoutes } from './routes/auth.js';
import chatsRoute from './routes/chats.js';
import messagesRoute from './routes/messages.js';
import { createUsageRoute } from './routes/usage.js';
import { createSendCode, type SendCode } from './services/mail.js';

export interface BuildAppOptions {
  sendCode?: SendCode;
  now?: () => number;
}

export async function buildApp(options: BuildAppOptions = {}) {
  const isDev = config.NODE_ENV === 'development';
  const fastify = Fastify({
    logger: config.NODE_ENV === 'test' ? false : { level: isDev ? 'debug' : 'info' },
    bodyLimit: 102_400,
  });

  const ctx = {
    now: options.now ?? Date.now,
    sendCode: options.sendCode ?? createSendCode(fastify.log),
  };

  fastify.register(createAuthRoutes(ctx));

  fastify.register(async (app) => {
    app.addHook('preHandler', createAuthPreHandler(ctx));
    app.register(chatsRoute);
    app.register(messagesRoute, { now: ctx.now });
    app.register(createUsageRoute(ctx));
  });

  return fastify;
}
