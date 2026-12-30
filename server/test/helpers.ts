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

export function sessionCookie(res: Response): string {
  const raw = res.headers.get('set-cookie');
  if (!raw) throw new Error('Ответ без Set-Cookie');
  return raw.split(';')[0];
}
