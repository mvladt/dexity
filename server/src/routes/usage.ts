import type { FastifyPluginAsync } from 'fastify';
import type { UsageInfo } from '../../../shared/types.js';
import { getUsageInfo } from '../services/usage.js';

export function createUsageRoute(ctx: { now: () => number }): FastifyPluginAsync {
  return async (fastify) => {
    fastify.get('/api/usage', async (request, reply) => {
      const info: UsageInfo = getUsageInfo(request.user.id, request.user.plan, ctx.now());
      return reply.send(info);
    });
  };
}
