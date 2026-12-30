import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexity-plan-'));
const dbPath = path.join(tmpDir, 'test.sqlite3');

const { migrate } = await import('../src/db/migrate.ts');
const db = new DatabaseSync(dbPath);
migrate(db);
db.prepare(`INSERT INTO users (email) VALUES (?)`).run('user@example.com');
db.close();

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const distPlan = path.resolve('dist/server/src/plan.js');

function runPlan(args: string[]) {
  return spawnSync(process.execPath, [distPlan, ...args], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_PATH: dbPath },
    encoding: 'utf8',
  });
}

function getPlan(email: string): string | undefined {
  const check = new DatabaseSync(dbPath);
  try {
    const row = check.prepare(`SELECT plan FROM users WHERE email = ?`).get(email) as
      | { plan: string }
      | undefined;
    return row?.plan;
  } finally {
    check.close();
  }
}

test('команда на собранном dist переключает тариф и сообщает об ошибках', () => {
  assert.ok(fs.existsSync(distPlan), 'нужна сборка dist перед тестом');

  const toPro = runPlan(['user@example.com', 'pro']);
  assert.equal(toPro.status, 0, toPro.stderr);
  assert.match(toPro.stdout, /изменён на pro/);
  assert.equal(getPlan('user@example.com'), 'pro');

  const toFree = runPlan(['user@example.com', 'free']);
  assert.equal(toFree.status, 0, toFree.stderr);
  assert.match(toFree.stdout, /изменён на free/);
  assert.equal(getPlan('user@example.com'), 'free');

  const missing = runPlan(['nobody@example.com', 'pro']);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /не найден/);

  const badPlan = runPlan(['user@example.com', 'gold']);
  assert.notEqual(badPlan.status, 0);
  assert.match(badPlan.stderr, /Неверный тариф/);

  const missingArgs = runPlan([]);
  assert.notEqual(missingArgs.status, 0);
  assert.match(missingArgs.stderr, /Использование/);
});

test('npm run plan работает по адресу из package.json', () => {
  const npm = spawnSync('npm', ['run', 'plan', '--', 'user@example.com', 'pro'], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_PATH: dbPath },
    encoding: 'utf8',
  });
  assert.equal(npm.status, 0, `${npm.stdout}\n${npm.stderr}`);
  assert.equal(getPlan('user@example.com'), 'pro');
});
