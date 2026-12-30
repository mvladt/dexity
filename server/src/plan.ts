import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Plan } from '../../shared/types.js';

const PLANS: Plan[] = ['free', 'pro'];

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const [emailArg, planArg] = process.argv.slice(2);
if (!emailArg || !planArg) {
  fail('Использование: npm run plan -- user@example.com free|pro');
}
if (!PLANS.includes(planArg as Plan)) {
  fail(`Неверный тариф «${planArg}». Допустимо: free, pro`);
}
const plan = planArg as Plan;
const email = emailArg.trim().toLowerCase();
if (!z.string().email().max(254).safeParse(email).success) {
  fail(`Некорректная почта: ${emailArg}`);
}

const databasePath = process.env.DATABASE_PATH;
if (!databasePath) fail('DATABASE_PATH не задан (проверьте .env)');

const db = new DatabaseSync(databasePath);
let updated = false;
try {
  const row = db
    .prepare(`UPDATE users SET plan = ? WHERE email = ? RETURNING id`)
    .get(plan, email) as { id: number } | undefined;
  updated = row !== undefined;
} catch (err) {
  db.close();
  fail(`Не удалось обновить тариф: ${err instanceof Error ? err.message : String(err)}`);
}
db.close();

if (!updated) fail(`Пользователь ${email} не найден`);
console.log(`Тариф пользователя ${email} изменён на ${plan}`);
