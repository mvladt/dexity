import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body: any) => void | Promise<void>;

const queue: Handler[] = [];
const requests: any[] = [];

const fake = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  requests.push(body);
  const handler = queue.shift();
  if (!handler) {
    res.writeHead(500);
    res.end('no handler');
    return;
  }
  await handler(req, res, body);
});

await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
const fakePort = (fake.address() as { port: number }).port;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexity-limits-'));
process.env.NODE_ENV = 'test';
process.env.PORT = '3001';
process.env.DEEPSEEK_API_KEY = 'test-key';
process.env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${fakePort}`;
process.env.DATABASE_PATH = path.join(tmpDir, 'test.sqlite3');
process.env.LIMIT_FREE_USD = '0.01';
process.env.LIMIT_PRO_USD = '0.05';
process.env.LIMIT_TOTAL_USD = '0.08';
delete process.env.SMTP_USER;
delete process.env.SMTP_PASSWORD;

const HOUR = 60 * 60 * 1000;
const sentCodes: string[] = [];
let now = 1_800_000_000_000;

const { buildApp } = await import('../src/app.js');
const { migrate } = await import('../src/db/migrate.js');
const { sqlite } = await import('../src/db/client.js');

migrate(sqlite);
const app = await buildApp({
  sendCode: async (_email, code) => {
    sentCodes.push(code);
  },
  now: () => now,
});
await app.listen({ port: 0, host: '127.0.0.1' });
const appPort = (app.server.address() as { port: number }).port;
const BASE = `http://127.0.0.1:${appPort}`;

after(async () => {
  await app.close();
  await new Promise<void>((resolve) => fake.close(() => resolve()));
  sqlite.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const SSE_HEADERS = { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' };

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
  const code = sentCodes.at(-1)!;
  const loginRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { ...JSON_HEADERS, Cookie: loginCookie },
    body: JSON.stringify({ code }),
  });
  assert.equal(loginRes.status, 200);
  return loginRes.headers
    .getSetCookie()
    .find((c) => c.startsWith('dexity_session='))!
    .split(';')[0];
}

async function api(cookie: string, method: string, pathname: string, body?: unknown) {
  return fetch(`${BASE}${pathname}`, {
    method,
    headers: {
      Cookie: cookie,
      ...(body !== undefined ? JSON_HEADERS : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function createChat(cookie: string): Promise<{ id: number }> {
  const res = await api(cookie, 'POST', '/api/chats', {});
  assert.equal(res.status, 201);
  return res.json();
}

function streamChat(cookie: string, chatId: number, content: string, signal?: AbortSignal) {
  return fetch(`${BASE}/api/chats/${chatId}/messages/stream`, {
    method: 'POST',
    headers: { Cookie: cookie, ...JSON_HEADERS },
    body: JSON.stringify({ content, timeZone: 'Europe/Moscow' }),
    signal,
  });
}

async function collectSSE(res: Response): Promise<any[]> {
  const events: any[] = [];
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += value;
    const blocks = buf.split('\n\n');
    buf = blocks.pop() ?? '';
    for (const block of blocks) {
      for (const line of block.split('\n')) {
        if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)));
      }
    }
  }
  return events;
}

const ssePayload = (events: any[]) =>
  Buffer.from(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''));

function sendSSE(res: http.ServerResponse, events: any[]) {
  res.writeHead(200, SSE_HEADERS);
  res.end(ssePayload(events));
}

function completedEvents(usage: any, text = 'Ответ.') {
  const output = [
    {
      type: 'message',
      id: 'm1',
      status: 'completed',
      role: 'assistant',
      phase: 'final_answer',
      content: [{ type: 'output_text', text, annotations: [], logprobs: [] }],
    },
  ];
  return [
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: {
        type: 'message',
        id: 'm1',
        status: 'in_progress',
        role: 'assistant',
        content: [],
        phase: 'final_answer',
      },
    },
    { type: 'response.output_text.delta', output_index: 0, delta: text },
    { type: 'response.output_item.done', output_index: 0, item: output[0] },
    { type: 'response.completed', response: { id: 'r1', status: 'completed', output, usage } },
  ];
}

const TINY_USAGE = {
  input_tokens: 1,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens: 1,
};

function userId(email: string): number {
  const row = sqlite.prepare(`SELECT id FROM users WHERE email = ?`).get(email) as { id: number };
  return row.id;
}

function usageCount(id: number): number {
  const row = sqlite
    .prepare(`SELECT COUNT(*) AS count FROM usage_events WHERE user_id = ?`)
    .get(id) as { count: number };
  return row.count;
}

function lastCost(id: number): number | undefined {
  const row = sqlite
    .prepare(`SELECT cost_usd AS cost FROM usage_events WHERE user_id = ? ORDER BY id DESC LIMIT 1`)
    .get(id) as { cost: number } | undefined;
  return row?.cost;
}

test('оценка обрыва считает поиск входом, а история с поиском не раздувает стоимость', async () => {
  const { estimateCostUsd, usageCostUsd } = await import('../src/services/usage.js');

  const instructions = 'и'.repeat(260);
  const question = 'в'.repeat(40);
  const search = {
    type: 'web_search_call',
    id: 's1',
    status: 'completed',
    kind: 'deep_search',
    action: {
      type: 'search',
      queries: ['q'],
      sources: [{ type: 'url', url: 'https://a.example', title: 'A', snippet: '' }],
    },
  };
  const targetSearchJson = 23795;
  search.action.sources[0].snippet = 's'.repeat(
    targetSearchJson - JSON.stringify([search]).length,
  );
  assert.equal(JSON.stringify([search]).length, targetSearchJson);

  const currentOutput = [
    search,
    {
      type: 'reasoning',
      id: 'r1',
      status: 'completed',
      content: [{ type: 'reasoning_text', text: 'р'.repeat(2398) }],
      summary: [],
    },
    {
      type: 'message',
      id: 'm1',
      status: 'completed',
      role: 'assistant',
      phase: 'final_answer',
      content: [{ type: 'output_text', text: 'о'.repeat(70), annotations: [], logprobs: [] }],
    },
  ];
  const estimated = estimateCostUsd(
    instructions,
    [{ role: 'user', content: question }],
    currentOutput,
  );
  const real = usageCostUsd({
    input_tokens: 62507,
    input_tokens_details: { cached_tokens: 50176 },
    output_tokens: 1248,
  });
  assert.ok(
    estimated > real * 0.85 && estimated < real * 1.15,
    `estimated=${estimated} real=${real}`,
  );

  const pastSearch = {
    type: 'web_search_call',
    status: 'completed',
    action: {
      type: 'search',
      queries: ['q'],
      sources: [{ url: 'https://b.example', title: 'B', snippet: 'x'.repeat(100000) }],
    },
  };
  const pastReasoning = {
    type: 'reasoning',
    content: [{ type: 'reasoning_text', text: 'р'.repeat(100000) }],
  };
  const pastMessage = {
    type: 'message',
    content: [{ type: 'output_text', text: 'ответ 1', annotations: [], logprobs: [] }],
  };
  const currentMessage = [
    {
      type: 'message',
      content: [{ type: 'output_text', text: 'ответ 2', annotations: [], logprobs: [] }],
    },
  ];
  const withSearchHistory = estimateCostUsd(
    instructions,
    [
      { role: 'user', content: 'вопрос 1' },
      pastReasoning,
      pastSearch,
      pastMessage,
      { role: 'user', content: 'вопрос 2' },
    ],
    currentMessage,
  );
  const onlyTextHistory = estimateCostUsd(
    instructions,
    [
      { role: 'user', content: 'вопрос 1' },
      pastMessage,
      { role: 'user', content: 'вопрос 2' },
    ],
    currentMessage,
  );
  assert.equal(withSearchHistory, onlyTextHistory);
});

test('стоимость по usage, остановка и обрыв списываются, ошибка HTTP до потока — нет', async () => {
  now += 6 * HOUR;
  const email = 'cost@example.com';
  const cookie = await login(email);
  const id = userId(email);
  const chat = await createChat(cookie);

  queue.push((_req, res) =>
    sendSSE(
      res,
      completedEvents({
        input_tokens: 2000,
        input_tokens_details: { cached_tokens: 1000 },
        output_tokens: 1000,
      }),
    ),
  );
  const okRes = await streamChat(cookie, chat.id, 'Первый вопрос');
  assert.equal(okRes.status, 200);
  const okEvents = await collectSSE(okRes);
  assert.ok(okEvents.some((e) => e.type === 'done'));
  assert.equal(requests.at(-1).max_output_tokens, 32000);

  const expected = (1000 * 0.15 + 1000 * 0.003 + 1000 * 0.6) / 1_000_000;
  assert.ok(Math.abs(lastCost(id)! - expected) < 1e-12, `cost=${lastCost(id)}`);

  const usageRes = await api(cookie, 'GET', '/api/usage');
  assert.equal(usageRes.status, 200);
  const usageText = await usageRes.text();
  assert.ok(!usageText.includes('$'));
  const usage = JSON.parse(usageText);
  assert.deepEqual(Object.keys(usage).sort(), ['percent', 'plan', 'resetAt']);
  assert.equal(usage.plan, 'free');
  assert.equal(usage.percent, 7);
  assert.equal(usage.resetAt, null);

  const beforeError = usageCount(id);
  queue.push((_req, res) => {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Rate limit' } }));
  });
  const errorRes = await streamChat(cookie, chat.id, 'Ошибка до потока');
  const errorEvents = await collectSSE(errorRes);
  assert.ok(errorEvents.some((e) => e.type === 'error'));
  assert.equal(usageCount(id), beforeError);

  const beforeStop = usageCount(id);
  queue.push(async (_req, res) => {
    res.writeHead(200, SSE_HEADERS);
    const partial = [
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: {
          type: 'message',
          id: 'pm',
          status: 'in_progress',
          role: 'assistant',
          content: [],
          phase: 'final_answer',
        },
      },
      { type: 'response.output_text.delta', output_index: 0, delta: 'Начало ответа' },
    ];
    for (const e of partial) {
      res.write(`data: ${JSON.stringify(e)}\n\n`);
      await sleep(10);
    }
    await new Promise<void>((resolve) => {
      res.on('close', resolve);
      setTimeout(resolve, 500);
    });
    if (!res.writableEnded) res.end();
  });

  const ctrl = new AbortController();
  const stopRes = await streamChat(cookie, chat.id, 'Стоп вопрос', ctrl.signal);
  const reader = stopRes.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += value;
    if (buf.includes('Начало ответа')) {
      ctrl.abort();
      await reader.cancel().catch(() => {});
      break;
    }
  }
  for (let i = 0; i < 100 && usageCount(id) === beforeStop; i++) await sleep(10);
  assert.equal(usageCount(id), beforeStop + 1);
  assert.ok(lastCost(id)! > 0);

  const beforeCut = usageCount(id);
  queue.push(async (_req, res) => {
    res.writeHead(200, SSE_HEADERS);
    const partial = [
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: {
          type: 'message',
          id: 'cm',
          status: 'in_progress',
          role: 'assistant',
          content: [],
          phase: 'final_answer',
        },
      },
      { type: 'response.output_text.delta', output_index: 0, delta: 'Обрыв' },
    ];
    res.end(ssePayload(partial));
  });
  const cutRes = await streamChat(cookie, chat.id, 'Оборванный вопрос');
  const cutEvents = await collectSSE(cutRes);
  assert.ok(cutEvents.some((e) => e.type === 'error'));
  assert.equal(usageCount(id), beforeCut + 1);
  assert.ok(lastCost(id)! > 0);
});

test('лимит Free с точным resetAt снимается через 5 часов, у Pro порог выше, тариф действует сразу', async () => {
  now += 6 * HOUR;
  const emailA = 'free-a@example.com';
  const emailB = 'free-b@example.com';
  const cookieA = await login(emailA);
  const cookieB = await login(emailB);
  const idA = userId(emailA);
  const idB = userId(emailB);
  const chatA = await createChat(cookieA);
  const chatB = await createChat(cookieB);

  const t0 = now - 2 * HOUR;
  const t1 = now - HOUR;
  const insertUsage = sqlite.prepare(
    `INSERT INTO usage_events (user_id, cost_usd, created_at) VALUES (?, ?, ?)`,
  );
  insertUsage.run(idA, 0.004, t0);
  insertUsage.run(idA, 0.007, t1);

  const expectedReset = new Date(t0 + 5 * HOUR).toISOString();
  const usageARes = await api(cookieA, 'GET', '/api/usage');
  assert.deepEqual(await usageARes.json(), {
    plan: 'free',
    percent: 100,
    resetAt: expectedReset,
  });

  const requestsBefore = requests.length;
  const blocked = await streamChat(cookieA, chatA.id, 'Сверх лимита');
  assert.equal(blocked.status, 429);
  const blockedBody = (await blocked.json()) as { code: string; error: string; resetAt: string };
  assert.equal(blockedBody.code, 'limit');
  assert.equal(blockedBody.resetAt, expectedReset);
  assert.ok(blockedBody.error);
  assert.equal(requests.length, requestsBefore);
  assert.deepEqual(
    await (await api(cookieA, 'GET', `/api/chats/${chatA.id}/messages`)).json(),
    [],
  );

  queue.push((_req, res) =>
    sendSSE(res, completedEvents({ ...TINY_USAGE, output_tokens: 10000 })),
  );
  const okB = await streamChat(cookieB, chatB.id, 'Вопрос другого пользователя');
  assert.equal(okB.status, 200);
  assert.ok((await collectSSE(okB)).some((e) => e.type === 'done'));
  const usageBRes = await api(cookieB, 'GET', '/api/usage');
  assert.deepEqual(await usageBRes.json(), { plan: 'free', percent: 60, resetAt: null });

  now = t0 + 5 * HOUR;
  const usageAfterReset = await api(cookieA, 'GET', '/api/usage');
  assert.deepEqual(await usageAfterReset.json(), { plan: 'free', percent: 70, resetAt: null });
  queue.push((_req, res) => sendSSE(res, completedEvents(TINY_USAGE)));
  const okA = await streamChat(cookieA, chatA.id, 'После сброса окна');
  assert.equal(okA.status, 200);
  assert.ok((await collectSSE(okA)).some((e) => e.type === 'done'));

  const emailP = 'pro@example.com';
  const cookieP = await login(emailP);
  const idP = userId(emailP);
  const chatP = await createChat(cookieP);
  insertUsage.run(idP, 0.011, now);

  const freeBlocked = await streamChat(cookieP, chatP.id, 'Пока Free');
  assert.equal(freeBlocked.status, 429);
  assert.equal(((await freeBlocked.json()) as { code: string }).code, 'limit');

  sqlite.prepare(`UPDATE users SET plan = 'pro' WHERE id = ?`).run(idP);
  const proUsage = await api(cookieP, 'GET', '/api/usage');
  assert.deepEqual(await proUsage.json(), { plan: 'pro', percent: 22, resetAt: null });

  queue.push((_req, res) => sendSSE(res, completedEvents(TINY_USAGE)));
  const proOk = await streamChat(cookieP, chatP.id, 'Теперь Pro');
  assert.equal(proOk.status, 200);
  assert.ok((await collectSSE(proOk)).some((e) => e.type === 'done'));

  const usageBNow = await api(cookieB, 'GET', '/api/usage');
  assert.deepEqual(await usageBNow.json(), { plan: 'free', percent: 60, resetAt: null });
});

test('предохранитель срабатывает по сумме разных пользователей и снимается, история и вход работают', async () => {
  now += 6 * HOUR;
  const emailA = 'fuse-a@example.com';
  const emailB = 'fuse-b@example.com';
  const emailC = 'fuse-c@example.com';
  await login(emailA);
  await login(emailB);
  const cookieC = await login(emailC);
  const chatC = await createChat(cookieC);

  const insertUsage = sqlite.prepare(
    `INSERT INTO usage_events (user_id, cost_usd, created_at) VALUES (?, ?, ?)`,
  );
  insertUsage.run(userId(emailA), 0.04, now);
  insertUsage.run(userId(emailB), 0.04, now);

  const requestsBefore = requests.length;
  const blocked = await streamChat(cookieC, chatC.id, 'При предохранителе');
  assert.equal(blocked.status, 503);
  assert.deepEqual(await blocked.json(), {
    code: 'unavailable',
    error: 'Сервис временно недоступен, попробуйте позже',
  });
  assert.equal(requests.length, requestsBefore);
  assert.deepEqual(
    await (await api(cookieC, 'GET', `/api/chats/${chatC.id}/messages`)).json(),
    [],
  );

  const chatsRes = await api(cookieC, 'GET', '/api/chats');
  assert.equal(chatsRes.status, 200);
  const chats = (await chatsRes.json()) as { id: number }[];
  assert.ok(chats.some((c) => c.id === chatC.id));
  assert.equal((await api(cookieC, 'GET', '/api/auth/me')).status, 200);

  const cookieD = await login('fuse-d@example.com');
  const usageD = await api(cookieD, 'GET', '/api/usage');
  assert.equal(usageD.status, 200);
  assert.deepEqual(await usageD.json(), { plan: 'free', percent: 0, resetAt: null });

  now += 5 * HOUR + 1;
  queue.push((_req, res) => sendSSE(res, completedEvents(TINY_USAGE)));
  const ok = await streamChat(cookieC, chatC.id, 'После предохранителя');
  assert.equal(ok.status, 200);
  assert.ok((await collectSSE(ok)).some((e) => e.type === 'done'));
});

test('удаление чата не обнуляет расход', async () => {
  now += 6 * HOUR;
  const email = 'delete@example.com';
  const cookie = await login(email);
  const id = userId(email);
  const chat = await createChat(cookie);

  queue.push((_req, res) =>
    sendSSE(
      res,
      completedEvents({
        input_tokens: 0,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: 10000,
      }),
    ),
  );
  const streamRes = await streamChat(cookie, chat.id, 'Вопрос');
  assert.ok((await collectSSE(streamRes)).some((e) => e.type === 'done'));

  assert.deepEqual(await (await api(cookie, 'GET', '/api/usage')).json(), {
    plan: 'free',
    percent: 60,
    resetAt: null,
  });
  assert.equal(usageCount(id), 1);

  const deleted = await api(cookie, 'DELETE', `/api/chats/${chat.id}`);
  assert.equal(deleted.status, 200);
  assert.deepEqual(await (await api(cookie, 'GET', '/api/usage')).json(), {
    plan: 'free',
    percent: 60,
    resetAt: null,
  });
  assert.equal(usageCount(id), 1);
});

test('третий одновременный ответ отклоняется, место освобождается после завершения, «Стоп» и ошибки', async () => {
  now += 6 * HOUR;
  const cookie = await login('busy@example.com');
  const chat1 = await createChat(cookie);
  const chat2 = await createChat(cookie);

  function gatedResponse() {
    let markReceived!: () => void;
    const received = new Promise<void>((resolve) => (markReceived = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const handler: Handler = async (_req, res) => {
      markReceived();
      await gate;
      sendSSE(res, completedEvents(TINY_USAGE));
    };
    return { handler, received, release };
  }

  const g1 = gatedResponse();
  const g2 = gatedResponse();
  queue.push(g1.handler, g2.handler);
  const requestsBefore = requests.length;

  const p1 = streamChat(cookie, chat1.id, 'Первый одновременный');
  const p2 = streamChat(cookie, chat2.id, 'Второй одновременный');
  await Promise.all([g1.received, g2.received]);
  assert.equal(requests.length, requestsBefore + 2);

  const third = await streamChat(cookie, chat1.id, 'Третий');
  assert.equal(third.status, 429);
  assert.deepEqual(await third.json(), {
    code: 'busy',
    error: 'Дождитесь окончания предыдущего ответа',
  });
  assert.equal(requests.length, requestsBefore + 2);

  g1.release();
  g2.release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  const [ev1, ev2] = await Promise.all([collectSSE(r1), collectSSE(r2)]);
  assert.ok(ev1.some((e) => e.type === 'done'));
  assert.ok(ev2.some((e) => e.type === 'done'));

  await sleep(30);
  queue.push((_req, res) => sendSSE(res, completedEvents(TINY_USAGE)));
  const afterDone = await streamChat(cookie, chat1.id, 'После завершения');
  assert.equal(afterDone.status, 200);
  assert.ok((await collectSSE(afterDone)).some((e) => e.type === 'done'));

  let closed!: () => void;
  const fakeClosed = new Promise<void>((resolve) => (closed = resolve));
  queue.push(async (_req, res) => {
    res.writeHead(200, SSE_HEADERS);
    res.write(
      `data: ${JSON.stringify({
        type: 'response.output_item.added',
        output_index: 0,
        item: {
          type: 'message',
          id: 'ab',
          status: 'in_progress',
          role: 'assistant',
          content: [],
          phase: 'final_answer',
        },
      })}\n\n`,
    );
    res.write(
      `data: ${JSON.stringify({
        type: 'response.output_text.delta',
        output_index: 0,
        delta: 'Часть',
      })}\n\n`,
    );
    await new Promise<void>((resolve) => {
      res.on('close', resolve);
      setTimeout(resolve, 500);
    });
    closed();
    if (!res.writableEnded) res.end();
  });
  const ctrl = new AbortController();
  const abRes = await streamChat(cookie, chat1.id, 'Стоп одновременный', ctrl.signal);
  const reader = abRes.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += value;
    if (buf.includes('Часть')) {
      ctrl.abort();
      await reader.cancel().catch(() => {});
      break;
    }
  }
  await fakeClosed;
  await sleep(30);
  queue.push((_req, res) => sendSSE(res, completedEvents(TINY_USAGE)));
  const afterAbort = await streamChat(cookie, chat1.id, 'После стопа');
  assert.equal(afterAbort.status, 200);
  assert.ok((await collectSSE(afterAbort)).some((e) => e.type === 'done'));

  queue.push((_req, res) => {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Rate limit' } }));
  });
  const errRes = await streamChat(cookie, chat1.id, 'Ошибка');
  assert.ok((await collectSSE(errRes)).some((e) => e.type === 'error'));
  await sleep(30);
  queue.push((_req, res) => sendSSE(res, completedEvents(TINY_USAGE)));
  const afterError = await streamChat(cookie, chat1.id, 'После ошибки');
  assert.equal(afterError.status, 200);
  assert.ok((await collectSSE(afterError)).some((e) => e.type === 'done'));
});

test('/api/usage без сессии отвечает 401', async () => {
  const res = await fetch(`${BASE}/api/usage`);
  assert.equal(res.status, 401);
});
