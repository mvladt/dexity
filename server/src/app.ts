import Fastify from 'fastify';
import { config } from './config.js';
import { authPreHandler } from './plugins/auth.js';
import authRoute from './routes/auth.js';
import chatsRoute from './routes/chats.js';
import messagesRoute from './routes/messages.js';

export async function buildApp() {
  const isDev = config.NODE_ENV === 'development';
  const fastify = Fastify({
    logger: config.NODE_ENV === 'test' ? false : { level: isDev ? 'debug' : 'info' },
    bodyLimit: 102_400,
  });

  if (isDev) {
    const cors = await import('@fastify/cors');
    await fastify.register(cors.default, { origin: config.CORS_ORIGIN });
  }

  fastify.register(authRoute);

  fastify.register(async (app) => {
    app.addHook('preHandler', authPreHandler);
    app.register(chatsRoute);
    app.register(messagesRoute);
  });

  return fastify;
}
