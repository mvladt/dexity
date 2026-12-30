import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { setupTestEnv, sessionCookie, findSetCookie, cookieHeader } from './helpers.ts';

const tmpDir = setupTestEnv();

let now = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const sent: { email: string; code: string }[] = [];
let failNextSend = false;
let sendDelayMs = 0;

const sendCode = async (email: string, code: string) => {
  if (sendDelayMs > 0) await new Promise((r) => setTimeout(r, sendDelayMs));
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

function loginCookieFrom(res: Response): { raw: string; header: string } | undefined {
  const raw = findSetCookie(res, 'dexity_login');
  return raw ? { raw, header: cookieHeader(raw) } : undefined;
}

async function requestCodeRaw(rawEmail: string, cookie?: string) {
  const res = await post('/api/auth/code', { email: rawEmail }, cookie);
  return { res, login: loginCookieFrom(res) };
}

async function requestCode(rawEmail: string, cookie?: string) {
  const { res, login } = await requestCodeRaw(rawEmail, cookie);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { ok: boolean; alreadySent?: boolean };
  const entry = sent.at(-1)!;
  return { email: entry.email, code: entry.code, login, res, body };
}

async function login(rawEmail: string) {
  const entry = await requestCode(rawEmail);
  assert.ok(entry.login);
  const res = await post('/api/auth/login', { code: entry.code }, entry.login.header);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { email: string };
  return { email: body.email, cookie: sessionCookie(res), res, login: entry.login };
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

function codeAttempts(loginHeader: string): number | undefined {
  const nonce = loginHeader.slice('dexity_login='.length);
  const nonceHash = createHash('sha256').update(nonce).digest('hex');
  const row = sqlite
    .prepare(`SELECT attempts FROM login_codes WHERE nonce_hash = ?`)
    .get(nonceHash) as { attempts: number } | undefined;
  return row?.attempts;
}

test('вход нового и существующего пользователя, регистр адреса ведёт в тот же аккаунт', async () => {
  now += 2 * HOUR;
  const { res: codeRes, login: loginCookie } = await requestCodeRaw('  New.User@Example.COM  ');
  assert.equal(codeRes.status, 200);
  assert.deepEqual(await codeRes.json(), { ok: true });

  const entry = sent.at(-1)!;
  assert.equal(entry.email, 'new.user@example.com');
  assert.ok(loginCookie);
  assert.match(loginCookie.raw, /^dexity_login=/);
  assert.match(loginCookie.raw, /HttpOnly/);
  assert.match(loginCookie.raw, /SameSite=Lax/);
  assert.match(loginCookie.raw, /Path=\//);
  assert.match(loginCookie.raw, /Max-Age=600/);
  assert.doesNotMatch(loginCookie.raw, /Secure/);

  const res = await post('/api/auth/login', { code: entry.code }, loginCookie.header);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { email: 'new.user@example.com' });

  const rawSession = findSetCookie(res, 'dexity_session')!;
  assert.match(rawSession, /HttpOnly/);
  assert.match(rawSession, /SameSite=Lax/);
  assert.match(rawSession, /Path=\//);
  assert.match(rawSession, /Max-Age=1209600/);
  assert.doesNotMatch(rawSession, /Secure/);

  const clearedLogin = findSetCookie(res, 'dexity_login')!;
  assert.match(clearedLogin, /Max-Age=0/);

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
  const { login: loginCookie } = await requestCodeRaw(email);
  assert.ok(loginCookie);
  const entry = sent.at(-1)!;
  const wrong = entry.code === '000000' ? '111111' : '000000';

  const wrongRes = await post('/api/auth/login', { code: wrong }, loginCookie.header);
  assert.equal(wrongRes.status, 400);
  assert.equal(((await wrongRes.json()) as { code: string }).code, 'invalid_code');

  const okRes = await post('/api/auth/login', { code: entry.code }, loginCookie.header);
  assert.equal(okRes.status, 200);

  const reused = await post('/api/auth/login', { code: entry.code }, loginCookie.header);
  assert.equal(reused.status, 400);
  assert.equal(((await reused.json()) as { code: string }).code, 'code_expired');

  now += 61_000;
  const expiring = await requestCodeRaw(email);
  assert.equal(expiring.res.status, 200);
  const expiringCode = sent.at(-1)!.code;
  now += 10 * 60 * 1000 + 1;
  const expired = await post('/api/auth/login', { code: expiringCode }, expiring.login!.header);
  assert.equal(expired.status, 400);
  assert.equal(((await expired.json()) as { code: string }).code, 'code_expired');

  now += 61_000;
  const first = await requestCodeRaw(email);
  assert.equal(first.res.status, 200);
  const firstCode = sent.at(-1)!.code;
  now += 61_000;
  const second = await requestCodeRaw(email, first.login!.header);
  assert.equal(second.res.status, 200);
  const secondCode = sent.at(-1)!.code;
  assert.notEqual(second.login!.header, first.login!.header);

  const oldCodeRes = await post('/api/auth/login', { code: firstCode }, first.login!.header);
  assert.equal(oldCodeRes.status, 400);
  assert.equal(((await oldCodeRes.json()) as { code: string }).code, 'code_expired');

  const latestRes = await post('/api/auth/login', { code: secondCode }, second.login!.header);
  assert.equal(latestRes.status, 200);
});

test('чужие неверные попытки не мешают войти владельцу кода, запрос кода из другого браузера не ломает выданный', async () => {
  now += 2 * HOUR;
  const email = 'owner@example.com';
  const owner = await requestCodeRaw(email);
  assert.equal(owner.res.status, 200);
  const ownerCode = sent.at(-1)!.code;

  const ownerAttempts = codeAttempts(owner.login!.header);
  assert.equal(ownerAttempts, 0);

  const attackerNoCookie = await post('/api/auth/login', { code: '000000' });
  assert.equal(attackerNoCookie.status, 400);
  assert.equal(((await attackerNoCookie.json()) as { code: string }).code, 'code_expired');

  const blockedAttackerCode = await post('/api/auth/code', { email });
  assert.equal(blockedAttackerCode.status, 429);

  now += 61_000;
  const attacker = await requestCodeRaw(email);
  assert.equal(attacker.res.status, 200);
  assert.ok(attacker.login);
  assert.notEqual(attacker.login.header, owner.login!.header);

  const attackerCode = sent.at(-1)!.code;
  const wrong = attackerCode === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) {
    const res = await post('/api/auth/login', { code: wrong }, attacker.login.header);
    assert.equal(res.status, 400);
  }
  const attackerBlocked = await post('/api/auth/login', { code: attackerCode }, attacker.login.header);
  assert.equal(attackerBlocked.status, 400);
  assert.equal(((await attackerBlocked.json()) as { code: string }).code, 'too_many_attempts');

  const ownerLogin = await post('/api/auth/login', { code: ownerCode }, owner.login!.header);
  assert.equal(ownerLogin.status, 200);
  assert.deepEqual(await ownerLogin.json(), { email });
});

test('alreadySent: тот же браузер и тот же адрес; другой браузер или другой адрес получают 429', async () => {
  now += 2 * HOUR;
  const email = 'already@example.com';
  const first = await requestCodeRaw(email);
  assert.equal(first.res.status, 200);
  assert.ok(first.login);
  const sentAfterFirst = sent.length;

  const again = await post('/api/auth/code', { email }, first.login.header);
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { ok: true, alreadySent: true });
  assert.equal(sent.length, sentAfterFirst);
  assert.equal(findSetCookie(again, 'dexity_login'), undefined);

  const otherBrowser = await post('/api/auth/code', { email });
  assert.equal(otherBrowser.status, 429);
  assert.equal(((await otherBrowser.json()) as { code: string }).code, 'rate_limited');
  assert.equal(sent.length, sentAfterFirst);

  const otherEmail = 'already-other@example.com';
  const otherBrowserOtherEmail = await requestCodeRaw(otherEmail);
  assert.equal(otherBrowserOtherEmail.res.status, 200);
  const sentAfterOther = sent.length;
  assert.equal(sentAfterOther, sentAfterFirst + 1);

  const sameBrowserOtherEmail = await post('/api/auth/code', { email: otherEmail }, first.login.header);
  assert.equal(sameBrowserOtherEmail.status, 429);
  assert.equal(((await sameBrowserOtherEmail.json()) as { code: string }).code, 'rate_limited');
  assert.equal(sent.length, sentAfterOther);
});

test('после 5 неверных попыток нужен новый код, параллельные запросы не обходят лимит', async () => {
  now += 2 * HOUR;
  const email = 'attempts@example.com';
  const entry = await requestCodeRaw(email);
  assert.equal(entry.res.status, 200);
  assert.ok(entry.login);
  const code = sent.at(-1)!.code;
  const wrong = code === '000000' ? '111111' : '000000';

  const responses = await Promise.all(
    Array.from({ length: 20 }, () =>
      post('/api/auth/login', { code: wrong }, entry.login!.header),
    ),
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
  assert.equal(codeAttempts(entry.login.header), 5);

  const correctAfter = await post('/api/auth/login', { code }, entry.login.header);
  assert.equal(correctAfter.status, 400);
  assert.equal(((await correctAfter.json()) as { code: string }).code, 'too_many_attempts');

  now += 61_000;
  const fresh = await requestCodeRaw(email, entry.login.header);
  assert.equal(fresh.res.status, 200);
  const freshCode = sent.at(-1)!.code;
  const ok = await post('/api/auth/login', { code: freshCode }, fresh.login!.header);
  assert.equal(ok.status, 200);
});

test('одновременные /code на один адрес при медленной отправке дают ровно одно письмо', async () => {
  now += 2 * HOUR;
  const email = 'race-code@example.com';
  const before = sent.length;
  sendDelayMs = 50;

  const responses = await Promise.all(
    Array.from({ length: 5 }, () => post('/api/auth/code', { email })),
  );
  sendDelayMs = 0;

  const statuses = responses.map((res) => res.status).sort();
  assert.deepEqual(statuses, [200, 429, 429, 429, 429]);
  assert.equal(sent.length - before, 1);
});

test('лимиты отправки: 60 секунд, 5 в час на адрес и 100 в час на сервис', async () => {
  now += 2 * HOUR;
  const email = 'limits@example.com';
  const t0 = now;

  const first = await requestCodeRaw(email);
  assert.equal(first.res.status, 200);
  assert.ok(first.login);
  let currentLogin = first.login;
  const sentAfterFirst = sent.length;

  const tooSoon = await post('/api/auth/code', { email });
  assert.equal(tooSoon.status, 429);
  assert.equal(((await tooSoon.json()) as { code: string }).code, 'rate_limited');
  assert.equal(sent.length, sentAfterFirst);

  for (let i = 0; i < 4; i++) {
    now += 60_001;
    const next = await requestCodeRaw(email, currentLogin.header);
    assert.equal(next.res.status, 200);
    assert.ok(next.login);
    currentLogin = next.login;
  }
  assert.equal(sent.length, sentAfterFirst + 4);

  now += 60_001;
  const already = await post('/api/auth/code', { email }, currentLogin.header);
  assert.equal(already.status, 200);
  assert.deepEqual(await already.json(), { ok: true, alreadySent: true });
  assert.equal(sent.length, sentAfterFirst + 4);

  const sixth = await post('/api/auth/code', { email });
  assert.equal(sixth.status, 429);
  assert.equal(((await sixth.json()) as { code: string }).code, 'rate_limited');

  now = t0 + HOUR + 1;
  const afterWindow = await requestCodeRaw(email);
  assert.equal(afterWindow.res.status, 200);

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

  const cleared = sqlite
    .prepare(`SELECT COUNT(*) AS count FROM email_sends WHERE email = ''`)
    .get() as { count: number };
  assert.ok(cleared.count >= 1);

  const retry = await requestCodeRaw(email);
  assert.equal(retry.res.status, 200);
  assert.ok(retry.login);
  assert.equal(sent.length, sentBefore + 1);
  assert.equal(sent.at(-1)!.email, email);

  const loginRes = await post('/api/auth/login', { code: sent.at(-1)!.code }, retry.login.header);
  assert.equal(loginRes.status, 200);
});

test('100 неудачных отправок исчерпывают общий лимит', async () => {
  now += 2 * HOUR;
  for (let i = 0; i < 100; i++) {
    failNextSend = true;
    const res = await post('/api/auth/code', { email: `fail-bulk${i}@example.com` });
    assert.equal(res.status, 502);
  }
  const overGlobal = await post('/api/auth/code', { email: 'after-failures@example.com' });
  assert.equal(overGlobal.status, 429);
  assert.equal(((await overGlobal.json()) as { code: string }).code, 'rate_limited');
});

test('выход удаляет сессию и cookie', async () => {
  now += 2 * HOUR;
  const { email, cookie } = await login('logout@example.com');

  assert.equal((await get('/api/auth/me', cookie)).status, 200);
  assert.equal(userSessions(email).length, 1);

  const res = await post('/api/auth/logout', {}, cookie);
  assert.equal(res.status, 200);
  assert.match(findSetCookie(res, 'dexity_session')!, /Max-Age=0/);

  assert.equal((await get('/api/auth/me', cookie)).status, 401);
  assert.equal(userSessions(email).length, 0);

  const noCookie = await post('/api/auth/logout', {});
  assert.equal(noCookie.status, 200);
  assert.equal(noCookie.headers.get('set-cookie'), null);

  const loginOnly = await post('/api/auth/logout', {}, 'dexity_login=something');
  assert.equal(loginOnly.status, 200);
  assert.equal(loginOnly.headers.get('set-cookie'), null);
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

test('в production cookie с флагом Secure', () => {
  const script = `
    process.env.NODE_ENV = 'production';
    process.env.DEEPSEEK_API_KEY = 'test-key';
    process.env.DATABASE_PATH = './unused.sqlite3';
    process.env.SMTP_USER = 'user@example.com';
    process.env.SMTP_PASSWORD = 'pass';
    const { buildSessionCookie, buildLoginCookie } = await import('./src/services/auth.js');
    console.log(buildSessionCookie('token'));
    console.log(buildLoginCookie('nonce'));
  `;
  const output = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', script],
    { cwd: process.cwd(), encoding: 'utf8' },
  );
  const lines = output.trim().split('\n');
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.match(line, /HttpOnly/);
    assert.match(line, /SameSite=Lax/);
    assert.match(line, /; Secure/);
  }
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
    { path: '/api/usage', method: 'GET' },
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
