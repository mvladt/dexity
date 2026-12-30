import { config } from './config.js';
import { sqlite } from './db/client.js';
import { migrate } from './db/migrate.js';
import { deleteExpiredSessions } from './db/queries.js';
import { buildApp } from './app.js';

migrate(sqlite);
deleteExpiredSessions(Date.now());

const fastify = await buildApp();

try {
  await fastify.listen({ port: config.PORT, host: '127.0.0.1' });
} catch (err) {
  fastify.log.error(err);
  process.exit(1);
}
