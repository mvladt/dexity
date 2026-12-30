import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function setupTestEnv(): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexity-test-'));
  process.env.NODE_ENV = 'test';
  process.env.PORT = '3001';
  process.env.DEEPSEEK_API_KEY = 'test-key';
  process.env.DATABASE_PATH = path.join(tmpDir, 'test.sqlite3');
  delete process.env.DEEPSEEK_BASE_URL;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASSWORD;
  return tmpDir;
}

export function findSetCookie(res: Response, name: string): string | undefined {
  return res.headers.getSetCookie().find((cookie) => cookie.startsWith(`${name}=`));
}

export function cookieHeader(rawCookie: string): string {
  return rawCookie.split(';')[0];
}

export function sessionCookie(res: Response): string {
  const raw = findSetCookie(res, 'dexity_session');
  if (!raw) throw new Error('Ответ без Set-Cookie сессии');
  return cookieHeader(raw);
}
