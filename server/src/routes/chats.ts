import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { listChats, createChat, renameChat, deleteChat } from '../db/queries.js';

const chatIdSchema = z.coerce.number().int().positive();
// Первый вопрос чата: из него получается название. Лимит тот же, что у вопроса в потоке.
const createBodySchema = z.object({ content: z.string().max(10_000).optional() });
const renameBodySchema = z.object({ title: z.string().min(1).max(200) });

function buildTitle(content: string): string {
  const text = content.trim().replace(/\s+/g, ' ');
  if (text.length <= 50) return text;
  const cut = text.lastIndexOf(' ', 50);
  return (cut > 0 ? text.slice(0, cut) : text.slice(0, 50)) + '…';
}

const chatsRoute: FastifyPluginAsync = async (fastify) => {
  fastify.get('/api/chats', async (request, reply) => {
    return reply.send(listChats(request.user.id));
  });

  fastify.post('/api/chats', async (request, reply) => {
    const result = createBodySchema.safeParse(request.body);
    if (!result.success) {
      return reply.status(400).send({ error: 'Invalid request' });
    }
    const title = buildTitle(result.data.content ?? '') || 'Новый чат';
    return reply.status(201).send(createChat(request.user.id, title));
  });

  fastify.patch('/api/chats/:chatId', async (request, reply) => {
    const idResult = chatIdSchema.safeParse((request.params as { chatId: string }).chatId);
    if (!idResult.success) return reply.status(400).send({ error: 'Invalid chatId' });

    const bodyResult = renameBodySchema.safeParse(request.body);
    if (!bodyResult.success) return reply.status(400).send({ error: 'Invalid request' });

    const updated = renameChat(idResult.data, request.user.id, bodyResult.data.title);
    if (!updated) return reply.status(404).send({ error: 'Chat not found' });
    return reply.send(updated);
  });

  fastify.delete('/api/chats/:chatId', async (request, reply) => {
    const idResult = chatIdSchema.safeParse((request.params as { chatId: string }).chatId);
    if (!idResult.success) return reply.status(400).send({ error: 'Invalid chatId' });

    if (!deleteChat(idResult.data, request.user.id)) {
      return reply.status(404).send({ error: 'Chat not found' });
    }
    return reply.send({ ok: true });
  });
};

export default chatsRoute;
