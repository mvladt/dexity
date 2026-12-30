import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setupTestEnv, sessionCookie } from './helpers.ts';

const tmpDir = setupTestEnv();

const sent: { email: string; code: string }[] = [];
let now = 1_800_000_000_000;

const { buildApp } = await import('../src/app.js');
const { migrate } = await import('../src/db/migrate.js');
const { sqlite } = await import('../src/db/client.js');

migrate(sqlite);
const app = await buildApp({
  sendCode: async (email, code) => {
    sent.push({ email, code });
  },
  now: () => now,
});
await app.listen({ port: 0, host: '127.0.0.1' });
const appPort = (app.server.address() as { port: number }).port;
const BASE = `http://127.0.0.1:${appPort}`;

after(async () => {
  await app.close();
  sqlite.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function login(email: string): Promise<string> {
  const codeRes = await fetch(`${BASE}/api/auth/code`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email }),
  });
  assert.equal(codeRes.status, 200);
  const loginCookie = codeRes.headers
    .getSetCookie()
    .find((c) => c.startsWith('dexity_login='))!
    .split(';')[0];
  const code = sent.at(-1)!.code;
  const loginRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { ...JSON_HEADERS, Cookie: loginCookie },
    body: JSON.stringify({ code }),
  });
  assert.equal(loginRes.status, 200);
  return sessionCookie(loginRes);
}

async function call(
  cookie: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<Response> {
  return fetch(`${BASE}${pathname}`, {
    method,
    headers: {
      Cookie: cookie,
      ...(body ? JSON_HEADERS : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

test('два пользователя видят только свои чаты, чужой чат отвечает 404 по всем маршрутам', async () => {
  now += 2 * 60 * 60 * 1000;
  const ownerCookie = await login('owner@example.com');
  const otherCookie = await login('other@example.com');

  const created = await call(ownerCookie, 'POST', '/api/chats', { content: 'Мой чат' });
  assert.equal(created.status, 201);
  const chat = (await created.json()) as { id: number; title: string };

  const otherCreated = await call(otherCookie, 'POST', '/api/chats', { content: 'Чат другого' });
  assert.equal(otherCreated.status, 201);
  const otherChat = (await otherCreated.json()) as { id: number };

  const ownerList = (await (await call(ownerCookie, 'GET', '/api/chats')).json()) as {
    id: number;
    title: string;
  }[];
  assert.deepEqual(
    ownerList.map((c) => c.id),
    [chat.id],
  );

  const otherList = (await (await call(otherCookie, 'GET', '/api/chats')).json()) as {
    id: number;
  }[];
  assert.deepEqual(
    otherList.map((c) => c.id),
    [otherChat.id],
  );

  const missingId = 999_999;

  const foreignPatch = await call(otherCookie, 'PATCH', `/api/chats/${chat.id}`, {
    title: 'Взлом',
  });
  const missingPatch = await call(otherCookie, 'PATCH', `/api/chats/${missingId}`, {
    title: 'Взлом',
  });
  assert.equal(foreignPatch.status, 404);
  assert.equal(missingPatch.status, 404);
  assert.deepEqual(await foreignPatch.json(), await missingPatch.json());

  const foreignDelete = await call(otherCookie, 'DELETE', `/api/chats/${chat.id}`);
  const missingDelete = await call(otherCookie, 'DELETE', `/api/chats/${missingId}`);
  assert.equal(foreignDelete.status, 404);
  assert.equal(missingDelete.status, 404);
  assert.deepEqual(await foreignDelete.json(), await missingDelete.json());

  const foreignMessages = await call(otherCookie, 'GET', `/api/chats/${chat.id}/messages`);
  const missingMessages = await call(otherCookie, 'GET', `/api/chats/${missingId}/messages`);
  assert.equal(foreignMessages.status, 404);
  assert.equal(missingMessages.status, 404);
  assert.deepEqual(await foreignMessages.json(), await missingMessages.json());

  const foreignStream = await call(otherCookie, 'POST', `/api/chats/${chat.id}/messages/stream`, {
    content: 'Привет',
  });
  const missingStream = await call(
    otherCookie,
    'POST',
    `/api/chats/${missingId}/messages/stream`,
    { content: 'Привет' },
  );
  assert.equal(foreignStream.status, 404);
  assert.equal(missingStream.status, 404);
  assert.deepEqual(await foreignStream.json(), await missingStream.json());

  const ownerChats = (await (await call(ownerCookie, 'GET', '/api/chats')).json()) as {
    id: number;
    title: string;
  }[];
  assert.equal(ownerChats.find((c) => c.id === chat.id)?.title, 'Мой чат');

  const ownerMessages = await call(ownerCookie, 'GET', `/api/chats/${chat.id}/messages`);
  assert.equal(ownerMessages.status, 200);
  assert.deepEqual(await ownerMessages.json(), []);

  const renamed = await call(ownerCookie, 'PATCH', `/api/chats/${chat.id}`, {
    title: 'Новое имя',
  });
  assert.equal(renamed.status, 200);
  assert.equal(((await renamed.json()) as { title: string }).title, 'Новое имя');

  const deleted = await call(ownerCookie, 'DELETE', `/api/chats/${chat.id}`);
  assert.equal(deleted.status, 200);
  assert.equal((await call(ownerCookie, 'GET', `/api/chats/${chat.id}/messages`)).status, 404);
});
