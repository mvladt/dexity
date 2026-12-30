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

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexity-test-'));
process.env.NODE_ENV = 'test';
process.env.PORT = '3001';
process.env.DEEPSEEK_API_KEY = 'test-key';
process.env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${fakePort}`;
process.env.DATABASE_PATH = path.join(tmpDir, 'test.sqlite3');
delete process.env.SMTP_USER;
delete process.env.SMTP_PASSWORD;

const sentCodes: string[] = [];
let now = Date.now();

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

let cookie = '';

async function login() {
  const email = 'user@example.com';
  const codeRes = await fetch(`${BASE}/api/auth/code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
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
    headers: { 'Content-Type': 'application/json', Cookie: loginCookie },
    body: JSON.stringify({ code }),
  });
  assert.equal(loginRes.status, 200);
  cookie = loginRes.headers
    .getSetCookie()
    .find((c) => c.startsWith('dexity_session='))!
    .split(';')[0];
}

await login();

async function api(pathname: string, init: RequestInit = {}) {
  return fetch(`${BASE}${pathname}`, {
    ...init,
    headers: {
      Cookie: cookie,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
}

async function createChat(): Promise<{ id: number }> {
  const res = await api('/api/chats', { method: 'POST', body: JSON.stringify({}) });
  assert.equal(res.status, 201);
  return res.json();
}

function streamChat(chatId: number, content: string, signal?: AbortSignal) {
  return fetch(`${BASE}/api/chats/${chatId}/messages/stream`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'Content-Type': 'application/json',
    },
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

async function sendSSE(res: http.ServerResponse, events: any[], split = false) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const buf = ssePayload(events);
  if (!split) {
    res.end(buf);
    return;
  }
  // Режем поток посреди UTF-8 символа (внутри «Привет») и ещё раз в середине.
  const p = buf.indexOf(Buffer.from('Привет'));
  const cut1 = p >= 0 ? p + 1 : Math.min(5, buf.length - 1);
  const cut2 = Math.floor(buf.length / 2);
  const cuts = [...new Set([cut1, cut2, buf.length])].sort((a, b) => a - b);
  let prev = 0;
  for (const cut of cuts) {
    res.write(buf.subarray(prev, cut));
    prev = cut;
    await sleep(5);
  }
  res.end();
}

const output1 = [
  {
    type: 'reasoning',
    id: 'r1',
    status: 'completed',
    content: [{ type: 'reasoning_text', text: 'Привет размышление' }],
    summary: [],
  },
  {
    type: 'web_search_call',
    id: 's1',
    status: 'completed',
    kind: 'deep_search',
    action: {
      type: 'search',
      queries: ['запрос один', 'запрос два'],
      sources: [
        { type: 'url', url: 'https://a.example/page#1', title: 'A', snippet: 'секретный сниппет' },
        { type: 'url', url: 'https://b.example/x#2', title: 'B', snippet: 'не показывать' },
      ],
    },
  },
  {
    type: 'web_search_call',
    id: 's2',
    status: 'completed',
    kind: 'deep_search',
    action: { type: 'open_page', url: 'https://c.example/doc' },
    page: { url: 'https://c.example/doc#1', title: 'Doc', published_at: null },
  },
  {
    type: 'reasoning',
    id: 'r2',
    status: 'completed',
    content: [{ type: 'reasoning_text', text: 'Итог' }],
    summary: [],
  },
  {
    type: 'message',
    id: 'm1',
    status: 'completed',
    role: 'assistant',
    phase: 'final_answer',
    content: [
      {
        type: 'output_text',
        text: 'Ответ про Привет.',
        annotations: [
          { type: 'url_citation', url: 'https://a.example/page#1', title: 'A', start_index: 0, end_index: 5 },
        ],
        logprobs: [],
      },
    ],
  },
];

const events1 = [
  {
    type: 'response.output_item.added',
    output_index: 0,
    item: { type: 'reasoning', id: 'r1', status: 'in_progress', content: [], summary: [] },
  },
  { type: 'response.reasoning_text.delta', output_index: 0, delta: 'Привет ' },
  { type: 'response.reasoning_text.delta', output_index: 0, delta: 'размышление' },
  { type: 'response.output_item.done', output_index: 0, item: output1[0] },
  {
    type: 'response.output_item.added',
    output_index: 1,
    item: {
      type: 'web_search_call',
      id: 's1',
      status: 'in_progress',
      kind: 'deep_search',
      action: { type: 'search', queries: ['запрос один', 'запрос два'] },
    },
  },
  { type: 'response.web_search_call.in_progress', output_index: 1, item_id: 's1' },
  { type: 'response.web_search_call.completed', output_index: 1, item_id: 's1' },
  { type: 'response.output_item.done', output_index: 1, item: output1[1] },
  {
    type: 'response.output_item.added',
    output_index: 2,
    item: {
      type: 'web_search_call',
      id: 's2',
      status: 'in_progress',
      kind: 'deep_search',
      action: { type: 'open_page', url: 'https://c.example/doc' },
    },
  },
  { type: 'response.output_item.done', output_index: 2, item: output1[2] },
  {
    type: 'response.output_item.added',
    output_index: 3,
    item: { type: 'reasoning', id: 'r2', status: 'in_progress', content: [], summary: [] },
  },
  { type: 'response.reasoning_text.delta', output_index: 3, delta: 'Итог' },
  { type: 'response.output_item.done', output_index: 3, item: output1[3] },
  {
    type: 'response.output_item.added',
    output_index: 4,
    item: { type: 'message', id: 'm1', status: 'in_progress', role: 'assistant', content: [], phase: 'final_answer' },
  },
  { type: 'response.output_text.delta', output_index: 4, delta: 'Ответ ' },
  { type: 'response.output_text.delta', output_index: 4, delta: 'про Привет.' },
  {
    type: 'response.output_text.annotation.added',
    output_index: 4,
    annotation: output1[4].content[0].annotations[0],
  },
  { type: 'response.output_item.done', output_index: 4, item: output1[4] },
  { type: 'response.completed', response: { id: 'resp1', status: 'completed', output: output1 } },
];

const expectedParts1 = [
  { type: 'thinking', text: 'Привет размышление' },
  {
    type: 'search',
    status: 'success',
    queries: ['запрос один', 'запрос два'],
    sources: [
      { url: 'https://a.example/page', title: 'A' },
      { url: 'https://b.example/x', title: 'B' },
    ],
  },
  { type: 'read', status: 'success', url: 'https://c.example/doc', title: 'Doc' },
  { type: 'thinking', text: 'Итог' },
  {
    type: 'text',
    text: 'Ответ про Привет.',
    citations: [{ url: 'https://a.example/page', title: 'A', start: 0, end: 5 }],
  },
];

const output2 = [
  {
    type: 'message',
    id: 'm2',
    status: 'completed',
    role: 'assistant',
    phase: 'final_answer',
    content: [{ type: 'output_text', text: 'Второй ответ.', annotations: [], logprobs: [] }],
  },
];

const events2 = [
  {
    type: 'response.output_item.added',
    output_index: 0,
    item: { type: 'message', id: 'm2', status: 'in_progress', role: 'assistant', content: [], phase: 'final_answer' },
  },
  { type: 'response.output_text.delta', output_index: 0, delta: 'Второй ответ.' },
  { type: 'response.output_item.done', output_index: 0, item: output2[0] },
  { type: 'response.completed', response: { id: 'resp2', status: 'completed', output: output2 } },
];

test('поток превращается в части, история в той же форме, второй запрос получает output без изменений', async () => {
  const chat = await createChat();

  queue.push((_req, res) => sendSSE(res, events1, true));
  const res1 = await streamChat(chat.id, 'Первый вопрос');
  assert.equal(res1.status, 200);
  const events = await collectSSE(res1);

  const partIndexes = events.filter((e) => e.type === 'part').map((e) => e.index);
  for (const i of [0, 1, 2, 3, 4]) assert.ok(partIndexes.includes(i), `нет part для индекса ${i}`);
  assert.ok(events.some((e) => e.type === 'delta' && e.index === 0 && e.delta));
  assert.ok(events.some((e) => e.type === 'delta' && e.index === 4 && e.delta));
  assert.ok(!JSON.stringify(events).includes('секретный сниппет'));

  const done = events.find((e) => e.type === 'done');
  assert.ok(done);
  assert.deepEqual(done.message.parts, expectedParts1);
  assert.equal(done.message.role, 'assistant');
  assert.equal(done.message.chatId, chat.id);

  const historyRes = await api(`/api/chats/${chat.id}/messages`);
  const history = await historyRes.json();
  assert.equal(history.length, 2);
  assert.deepEqual(history[0].parts, [{ type: 'text', text: 'Первый вопрос', citations: [] }]);
  assert.deepEqual(history[1].parts, done.message.parts);
  assert.equal(history[1].id, done.message.id);

  const firstReq = requests[0];
  assert.equal(firstReq.model, 'deepseek-flash');
  assert.equal(firstReq.stream, true);
  assert.deepEqual(firstReq.reasoning, { effort: 'low' });
  assert.deepEqual(firstReq.tools, [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }]);
  assert.match(firstReq.instructions, /Europe\/Moscow/);
  assert.deepEqual(firstReq.input, [{ role: 'user', content: 'Первый вопрос' }]);

  queue.push((_req, res) => sendSSE(res, events2));
  const res2 = await streamChat(chat.id, 'Второй вопрос');
  await collectSSE(res2);

  const secondReq = requests[1];
  assert.deepEqual(secondReq.input, [
    { role: 'user', content: 'Первый вопрос' },
    ...output1,
    { role: 'user', content: 'Второй вопрос' },
  ]);
});

test('«Стоп» сохраняет частичный ответ и следующий ход получает его обратно', async () => {
  const chat = await createChat();

  queue.push(async (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const partialEvents = [
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'reasoning', id: 'pr1', status: 'in_progress', content: [], summary: [] },
      },
      { type: 'response.reasoning_text.delta', output_index: 0, delta: 'Думаю' },
      {
        type: 'response.output_item.added',
        output_index: 1,
        item: {
          type: 'web_search_call',
          id: 'ps1',
          status: 'in_progress',
          kind: 'deep_search',
          action: { type: 'search', queries: ['частичный поиск'] },
        },
      },
      {
        type: 'response.output_item.added',
        output_index: 2,
        item: {
          type: 'message',
          id: 'pm1',
          status: 'in_progress',
          role: 'assistant',
          content: [],
          phase: 'final_answer',
        },
      },
      { type: 'response.output_text.delta', output_index: 2, delta: 'Начало ответа' },
    ];
    for (const e of partialEvents) {
      res.write(`data: ${JSON.stringify(e)}\n\n`);
      await sleep(10);
    }
    await new Promise<void>((resolve) => {
      res.on('close', resolve);
      setTimeout(resolve, 300);
    });
    if (!res.writableEnded) res.end();
  });

  const ctrl = new AbortController();
  const res = await streamChat(chat.id, 'Стоп вопрос', ctrl.signal);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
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

  let history: any[] = [];
  for (let i = 0; i < 100; i++) {
    const r = await api(`/api/chats/${chat.id}/messages`);
    history = await r.json();
    if (history.length === 2) break;
    await sleep(10);
  }
  assert.equal(history.length, 2);
  assert.deepEqual(history[1].parts, [
    { type: 'thinking', text: 'Думаю' },
    { type: 'text', text: 'Начало ответа', citations: [] },
  ]);

  queue.push((_req, r) => sendSSE(r, events2));
  const res2 = await streamChat(chat.id, 'Следующий вопрос');
  await collectSSE(res2);

  const nextInput = requests.at(-1).input;
  assert.deepEqual(nextInput[0], { role: 'user', content: 'Стоп вопрос' });
  assert.equal(nextInput[1].type, 'reasoning');
  assert.equal(nextInput[1].content[0].text, 'Думаю');
  assert.equal(nextInput[2].type, 'message');
  assert.equal(nextInput[2].content[0].text, 'Начало ответа');
  assert.ok(!nextInput.some((x: any) => x.type === 'web_search_call'));
  assert.deepEqual(nextInput.at(-1), { role: 'user', content: 'Следующий вопрос' });
});

test('429 показывает понятную ошибку, а повтор не дублирует вопрос', async () => {
  const chat = await createChat();

  queue.push((_req, res) => {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Rate limit' } }));
  });
  const res1 = await streamChat(chat.id, 'Повторяемый вопрос');
  const events1 = await collectSSE(res1);
  const err = events1.find((e) => e.type === 'error');
  assert.ok(err);
  assert.equal(err.code, 'rate_limit');
  assert.match(err.message, /много запросов/);

  const afterError = await (await api(`/api/chats/${chat.id}/messages`)).json();
  assert.equal(afterError.length, 1);
  assert.equal(afterError[0].role, 'user');

  queue.push((_req, res) => sendSSE(res, events2));
  const res2 = await streamChat(chat.id, 'Повторяемый вопрос');
  const retryEvents = await collectSSE(res2);
  assert.ok(retryEvents.some((e) => e.type === 'done'));

  const retryReq = requests.at(-1);
  assert.equal(
    retryReq.input.filter((x: any) => x.role === 'user' && x.content === 'Повторяемый вопрос').length,
    1,
  );

  const afterRetry = await (await api(`/api/chats/${chat.id}/messages`)).json();
  assert.equal(afterRetry.length, 2);
  assert.equal(afterRetry.filter((m: any) => m.role === 'user').length, 1);
});

test('отказ модерации возвращает ошибку и удаляет вопрос из чата', async () => {
  const chat = await createChat();

  queue.push((_req, res) => {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Content Exists Risk' } }));
  });
  const res = await streamChat(chat.id, 'Запрещённый вопрос');
  const events = await collectSSE(res);
  const err = events.find((e) => e.type === 'error');
  assert.ok(err);
  assert.equal(err.code, 'moderation');
  assert.match(err.message, /модерац/);

  const afterReject = await (await api(`/api/chats/${chat.id}/messages`)).json();
  assert.equal(afterReject.length, 0);

  queue.push((_req, r) => sendSSE(r, events2));
  const res2 = await streamChat(chat.id, 'Нормальный вопрос');
  const nextEvents = await collectSSE(res2);
  assert.ok(nextEvents.some((e) => e.type === 'done'));

  const nextReq = requests.at(-1);
  assert.deepEqual(nextReq.input, [{ role: 'user', content: 'Нормальный вопрос' }]);

  const history = await (await api(`/api/chats/${chat.id}/messages`)).json();
  assert.equal(history.length, 2);
  assert.equal(history[0].parts[0].text, 'Нормальный вопрос');
  assert.ok(!JSON.stringify(history).includes('Запрещённый вопрос'));
});

test('продление сессии приходит и в ответе потока', async () => {
  const chat = await createChat();
  now += 25 * 60 * 60 * 1000;
  queue.push((_req, res) => sendSSE(res, events2));
  const res = await streamChat(chat.id, 'Проверка продления');
  assert.equal(res.status, 200);
  const extended = res.headers
    .getSetCookie()
    .find((c) => c.startsWith('dexity_session='));
  assert.ok(extended, 'ожидалась продлённая cookie сессии');
  assert.match(extended, /Max-Age=1209600/);
  const events = await collectSSE(res);
  assert.ok(events.some((e) => e.type === 'done'));
});

test('название чата получается из первого вопроса при создании и не меняется после ответа', async () => {
  const create = async (content?: string): Promise<{ id: number; title: string }> => {
    const res = await api('/api/chats', { method: 'POST', body: JSON.stringify({ content }) });
    assert.equal(res.status, 201);
    return res.json();
  };

  assert.equal((await create()).title, 'Новый чат');
  assert.equal((await create('   ')).title, 'Новый чат');
  assert.equal(
    (await create('Расскажи подробно,\n  как устроен протокол QUIC и чем он отличается от TCP')).title,
    'Расскажи подробно, как устроен протокол QUIC и чем…',
  );

  const chat = await create('Короткий вопрос');
  queue.push((_req, res) => sendSSE(res, events2));
  await collectSSE(await streamChat(chat.id, 'Другой текст'));
  const chats = (await (await api('/api/chats')).json()) as { id: number; title: string }[];
  assert.equal(chats.find((c) => c.id === chat.id)?.title, 'Короткий вопрос');
});
