// Стенд для e2e: настоящие сервер и собранный клиент, поддельные только DeepSeek и почта.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { preview } from 'vite';

const WEB_PORT = 4310;
const FAKE_PORT = 4311;

const codes = new Map<string, string>();
const failed = new Set<string>();

function answer(question: string) {
  const fact = 'Небо голубое из-за рассеяния света';
  const text = [
    `Ответ на вопрос: ${question}`,
    `${fact}.`,
    '| Цвет | Длина волны |\n| --- | --- |\n| голубой | 470 нм |',
    "```js\nconst sky = 'blue';\n```",
  ].join('\n\n');
  // Индексы цитаты — в Unicode code points, как у DeepSeek.
  const end = Array.from(text.slice(0, text.indexOf(fact) + fact.length)).length;
  const url = 'https://example.org/sky#1';
  return [
    {
      type: 'web_search_call',
      id: 'search',
      status: 'completed',
      action: {
        type: 'search',
        queries: ['почему небо голубое'],
        sources: [{ type: 'url', url, title: 'Цвет неба' }],
      },
    },
    {
      type: 'message',
      id: 'message',
      status: 'completed',
      role: 'assistant',
      content: [
        {
          type: 'output_text',
          text,
          annotations: [{ type: 'url_citation', url, title: 'Цвет неба', start_index: 0, end_index: end }],
        },
      ],
    },
  ];
}

const fake = http.createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url!, 'http://fake');
  // Тесты читают отсюда код входа вместо письма.
  if (pathname === '/code') return res.end(codes.get(searchParams.get('email')!));

  let body = '';
  for await (const chunk of req.setEncoding('utf8')) body += chunk;
  const question: string = JSON.parse(body).input.at(-1).content;

  // Вопрос со словом «Сбой» в первый раз получает 500.
  if (question.startsWith('Сбой') && !failed.has(question)) {
    failed.add(question);
    res.writeHead(500);
    return res.end();
  }

  const output = answer(question);
  const events = [
    ...output.map((item, i) => ({ type: 'response.output_item.done', output_index: i, item })),
    { type: 'response.completed', response: { output, usage: { input_tokens: 10, output_tokens: 10 } } },
  ];
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''));
});
await new Promise<void>((resolve) => fake.listen(FAKE_PORT, '127.0.0.1', resolve));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexity-e2e-'));
process.env.NODE_ENV = 'test';
process.env.DEEPSEEK_API_KEY = 'test-key';
process.env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${FAKE_PORT}`;
process.env.DATABASE_PATH = path.join(tmpDir, 'db.sqlite3');
delete process.env.SMTP_USER;
delete process.env.SMTP_PASSWORD;

// Импорт после env: конфиг читается при загрузке модуля.
const server = '../../server/dist/server/src';
const { buildApp } = await import(`${server}/app.js`);
const { migrate } = await import(`${server}/db/migrate.js`);
const { sqlite } = await import(`${server}/db/client.js`);

migrate(sqlite);
const app = await buildApp({
  sendCode: async (email: string, code: string) => void codes.set(email, code),
});
const api = await app.listen({ port: 0, host: '127.0.0.1' });

// Клиент отдаётся с той же CSP, что и на стенде.
const nginx = fs.readFileSync(path.join(import.meta.dirname, '../../nginx/dexity.conf'), 'utf8');
const csp = nginx.match(/add_header Content-Security-Policy\s+"([^"]+)"/)![1];

await preview({
  root: path.join(import.meta.dirname, '..'),
  preview: {
    host: '127.0.0.1',
    port: WEB_PORT,
    strictPort: true,
    headers: { 'Content-Security-Policy': csp },
    proxy: { '/api': api },
  },
});

process.on('SIGTERM', () => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  process.exit(0);
});
