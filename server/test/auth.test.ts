import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setupTestEnv, sessionCookie } from './helpers.ts';

const tmpDir = setupTestEnv();

let now = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const sent: { email: string; code: string }[] = [];
let failNextSend = false;

const sendCode = async (email: string, code: string) => {
  if (failNextSend) {
    failNextSend = false;
    throw new Error('SMTP недоступен');
  }
  sent.push({ email, code });
};

const { buildApp } = await import('../src/app.js');
const { migrate } = await import('../src/db/migrate.js');
const { sqlite } = await import('../src/db/client.js');

migrate(sqlite);
const app = await buildApp({ sendCode, now: () => now });
await app.listen({ port: 0, host: '127.0.0.1' });
const appPort = (app.server.address() as { port: number }).port;
const BASE = `http://127.0.0.1:${appPort}`;

after(async () => {
  await app.close();
  sqlite.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function post(pathname: string, body: unknown, cookie?: string) {
  return fetch(`${BASE}${pathname}`, {
    method: 'POST',
    headers: { ...JSON_HEADERS, ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
}

async function get(pathname: string, cookie?: string) {
  return fetch(`${BASE}${pathname}`, {
    headers: cookie ? { Cookie: cookie } : {},
  });
}

async function requestCode(rawEmail: string) {
  const res = await post('/api/auth/code', { email: rawEmail });
  assert.equal(res.status, 200);
  return sent.at(-1)!;
}

async function login(rawEmail: string) {
  const entry = await requestCode(rawEmail);
  const res = await post('/api/auth/login', { email: rawEmail, code: entry.code });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { email: string };
  return { email: body.email, cookie: sessionCookie(res), res };
}

function userSessions(email: string) {
  const user = sqlite
    .prepare(`SELECT id FROM users WHERE email = ?`)
    .get(email) as { id: number } | undefined;
  if (!user) return [];
  return sqlite
    .prepare(`SELECT expires_at AS expiresAt, renewed_at AS renewedAt FROM sessions WHERE user_id = ?`)
    .all(user.id) as unknown as { expiresAt: number; renewedAt: number }[];
}

test('вход нового и существующего пользователя, регистр адреса ведёт в тот же аккаунт', async () => {
  now += 2 * HOUR;
  const entry = await requestCode('  New.User@Example.COM  ');
  assert.equal(entry.email, 'new.user@example.com');

  const res = await post('/api/auth/login', {
    email: 'NEW.USER@example.com',
    code: entry.code,
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { email: 'new.user@example.com' });

  const rawCookie = res.headers.get('set-cookie')!;
  assert.match(rawCookie, /HttpOnly/);
  assert.match(rawCookie, /SameSite=Lax/);
  assert.match(rawCookie, /Path=\//);
  assert.match(rawCookie, /Max-Age=1209600/);
  assert.doesNotMatch(rawCookie, /Secure/);

  const cookie = sessionCookie(res);
  const me = await get('/api/auth/me', cookie);
  assert.equal(me.status, 200);
  assert.deepEqual(await me.json(), { email: 'new.user@example.com' });

  now += 61_000;
  const second = await login('NEW.USER@EXAMPLE.COM');
  assert.equal(second.email, 'new.user@example.com');

  const count = sqlite
    .prepare(`SELECT COUNT(*) AS count FROM users WHERE lower(email) = ?`)
    .get('new.user@example.com') as { count: number };
  assert.equal(count.count, 1);
});

test('неверный, просроченный и повторно использованный код', async () => {
  now += 2 * HOUR;
  const email = 'codes@example.com';
  const entry = await requestCode(email);
  const wrong = entry.code === '000000' ? '111111' : '000000';

  const wrongRes = await post('/api/auth/login', { email, code: wrong });
  assert.equal(wrongRes.status, 400);
  assert.equal(((await wrongRes.json()) as { code: string }).code, 'invalid_code');

  const okRes = await post('/api/auth/login', { email, code: entry.code });
  assert.equal(okRes.status, 200);

  const reused = await post('/api/auth/login', { email, code: entry.code });
  assert.equal(reused.status, 400);
  assert.equal(((await reused.json()) as { code: string }).code, 'invalid_code');

  now += 61_000;
  const expiring = await requestCode(email);
  now += 10 * 60 * 1000 + 1;
  const expired = await post('/api/auth/login', { email, code: expiring.code });
  assert.equal(expired.status, 400);
  assert.equal(((await expired.json()) as { code: string }).code, 'code_expired');

  now += 61_000;
  const older = await requestCode(email);
  now += 61_000;
  const latest = await requestCode(email);

  const oldCodeRes = await post('/api/auth/login', { email, code: older.code });
  assert.equal(oldCodeRes.status, 400);
  assert.equal(((await oldCodeRes.json()) as { code: string }).code, 'invalid_code');

  const latestRes = await post('/api/auth/login', { email, code: latest.code });
  assert.equal(latestRes.status, 200);
});

test('после 5 неверных попыток нужен новый код, параллельные запросы не обходят лимит', async () => {
  now += 2 * HOUR;
  const email = 'attempts@example.com';
  const entry = await requestCode(email);
  const wrong = entry.code === '000000' ? '111111' : '000000';

  const responses = await Promise.all(
    Array.from({ length: 5 }, () => post('/api/auth/login', { email, code: wrong })),
  );
  const bodies = await Promise.all(
    responses.map(async (res) => {
      assert.equal(res.status, 400);
      return (await res.json()) as { code: string };
    }),
  );
  for (const body of bodies) {
    assert.ok(['invalid_code', 'too_many_attempts'].includes(body.code));
  }
  assert.ok(bodies.some((b) => b.code === 'too_many_attempts'));

  const correctAfter = await post('/api/auth/login', { email, code: entry.code });
  assert.equal(correctAfter.status, 400);
  assert.equal(((await correctAfter.json()) as { code: string }).code, 'too_many_attempts');

  now += 61_000;
  const fresh = await requestCode(email);
  const ok = await post('/api/auth/login', { email, code: fresh.code });
  assert.equal(ok.status, 200);
});

test('лимиты отправки: 60 секунд, 5 в час на адрес и 100 в час на сервис', async () => {
  now += 2 * HOUR;
  const email = 'limits@example.com';
  const t0 = now;

  await requestCode(email);
  const sentAfterFirst = sent.length;

  const tooSoon = await post('/api/auth/code', { email });
  assert.equal(tooSoon.status, 429);
  assert.equal(((await tooSoon.json()) as { code: string }).code, 'rate_limited');
  assert.equal(sent.length, sentAfterFirst);

  for (let i = 0; i < 4; i++) {
    now += 60_001;
    await requestCode(email);
  }
  assert.equal(sent.length, sentAfterFirst + 4);

  now += 60_001;
  const sixth = await post('/api/auth/code', { email });
  assert.equal(sixth.status, 429);
  assert.equal(((await sixth.json()) as { code: string }).code, 'rate_limited');

  now = t0 + HOUR + 1;
  await requestCode(email);

  now += 2 * HOUR;
  for (let i = 0; i < 100; i++) {
    await requestCode(`bulk${i}@example.com`);
  }
  const overGlobal = await post('/api/auth/code', { email: 'bulk100@example.com' });
  assert.equal(overGlobal.status, 429);
  assert.equal(((await overGlobal.json()) as { code: string }).code, 'rate_limited');
});

test('неудачная отправка не запускает паузу и не сохраняет код', async () => {
  now += 2 * HOUR;
  const email = 'failure@example.com';
  const sentBefore = sent.length;
  failNextSend = true;

  const failed = await post('/api/auth/code', { email });
  assert.equal(failed.status, 502);
  assert.equal(((await failed.json()) as { code: string }).code, 'email_failed');
  assert.equal(sent.length, sentBefore);

  const retry = await requestCode(email);
  assert.equal(sent.length, sentBefore + 1);
  assert.equal(retry.email, email);

  const loginRes = await post('/api/auth/login', { email, code: retry.code });
  assert.equal(loginRes.status, 200);
});

test('выход удаляет сессию и cookie', async () => {
  now += 2 * HOUR;
  const { email, cookie } = await login('logout@example.com');

  assert.equal((await get('/api/auth/me', cookie)).status, 200);
  assert.equal(userSessions(email).length, 1);

  const res = await post('/api/auth/logout', {}, cookie);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie')!, /Max-Age=0/);

  assert.equal((await get('/api/auth/me', cookie)).status, 401);
  assert.equal(userSessions(email).length, 0);

  const noCookie = await post('/api/auth/logout', {});
  assert.equal(noCookie.status, 200);
});

test('сессия живёт 14 дней, продлевается не чаще раза в сутки и удаляется после истечения', async () => {
  now += 2 * HOUR;
  const renewEmail = 'renew@example.com';
  const { cookie } = await login(renewEmail);
  assert.equal(userSessions(renewEmail).length, 1);

  now += 13 * DAY;
  const r1 = await get('/api/auth/me', cookie);
  assert.equal(r1.status, 200);
  assert.ok(r1.headers.get('set-cookie'), 'ожидалось продление cookie');
  const renewedAt = now;
  const session = userSessions(renewEmail)[0];
  assert.equal(session.renewedAt, renewedAt);
  assert.equal(session.expiresAt, renewedAt + 14 * DAY);

  now += 12 * HOUR;
  const r2 = await get('/api/auth/me', cookie);
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('set-cookie'), null);

  now += 13 * DAY;
  const r3 = await get('/api/auth/me', cookie);
  assert.equal(r3.status, 200);
  assert.ok(r3.headers.get('set-cookie'));

  now += 14 * DAY + 1;
  assert.equal((await get('/api/auth/me', cookie)).status, 401);
  assert.equal(userSessions(renewEmail).length, 0);

  const cleanupEmail = 'cleanup@example.com';
  const first = await login(cleanupEmail);
  now += 15 * DAY;
  const second = await login(cleanupEmail);
  assert.equal(userSessions(cleanupEmail).length, 1);
  assert.equal((await get('/api/auth/me', first.cookie)).status, 401);
  assert.equal((await get('/api/auth/me', second.cookie)).status, 200);
});

test('все защищённые маршруты без cookie отвечают 401', async () => {
  const cases: { path: string; method: string; body?: unknown }[] = [
    { path: '/api/auth/me', method: 'GET' },
    { path: '/api/chats', method: 'GET' },
    { path: '/api/chats', method: 'POST', body: {} },
    { path: '/api/chats/1', method: 'PATCH', body: { title: 'x' } },
    { path: '/api/chats/1', method: 'DELETE' },
    { path: '/api/chats/1/messages', method: 'GET' },
    { path: '/api/chats/1/messages/stream', method: 'POST', body: { content: 'x' } },
  ];

  for (const c of cases) {
    const res = await fetch(`${BASE}${c.path}`, {
      method: c.method,
      headers: c.body ? JSON_HEADERS : {},
      body: c.body ? JSON.stringify(c.body) : undefined,
    });
    assert.equal(res.status, 401, `${c.method} ${c.path}`);
  }

  const badCookie = await get('/api/auth/me', 'dexity_session=invalid');
  assert.equal(badCookie.status, 401);

  const logout = await post('/api/auth/logout', {});
  assert.equal(logout.status, 200);

  const codePublic = await post('/api/auth/code', { email: 'bad' });
  assert.equal(codePublic.status, 400);
  const loginPublic = await post('/api/auth/login', { email: 'bad', code: '000000' });
  assert.equal(loginPublic.status, 400);
});
