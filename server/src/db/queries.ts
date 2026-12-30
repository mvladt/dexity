import type { Plan } from '../../../shared/types.js';
import { sqlite } from './client.js';

export interface UserRow {
  id: number;
  email: string;
  plan: Plan;
}

export interface SessionRow {
  userId: number;
  email: string;
  plan: Plan;
  expiresAt: number;
  renewedAt: number;
}

export interface UsageRow {
  costUsd: number;
  createdAt: number;
}

export interface LoginCodeRow {
  email: string;
  codeHash: string;
  expiresAt: number;
  attempts: number;
}

export interface ChatRow {
  id: number;
  userId: number;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface MessageRow {
  id: number;
  chatId: number;
  role: 'user' | 'assistant';
  content: string;
  output: string | null;
  createdAt: string;
}

const CHAT_COLUMNS = `id, user_id AS userId, title, created_at AS createdAt, updated_at AS updatedAt`;
const MESSAGE_COLUMNS = `id, chat_id AS chatId, role, content, output, created_at AS createdAt`;

// ── Users и сессии ──────────────────────────────────────────

export function getUserByEmail(email: string): UserRow | undefined {
  return sqlite
    .prepare(`SELECT id, email, plan FROM users WHERE email = ?`)
    .get(email) as unknown as UserRow | undefined;
}

export function createUser(email: string): UserRow {
  return sqlite
    .prepare(`INSERT INTO users (email) VALUES (?) RETURNING id, email, plan`)
    .get(email) as unknown as UserRow;
}

export function insertSession(
  tokenHash: string,
  userId: number,
  expiresAt: number,
  renewedAt: number,
): void {
  sqlite
    .prepare(`INSERT INTO sessions (token_hash, user_id, expires_at, renewed_at) VALUES (?, ?, ?, ?)`)
    .run(tokenHash, userId, expiresAt, renewedAt);
}

export function getSessionByHash(tokenHash: string): SessionRow | undefined {
  return sqlite
    .prepare(
      `SELECT s.user_id AS userId, u.email, u.plan, s.expires_at AS expiresAt, s.renewed_at AS renewedAt
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash) as unknown as SessionRow | undefined;
}

export function deleteSessionByHash(tokenHash: string): void {
  sqlite.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
}

export function deleteExpiredSessions(now: number): void {
  sqlite.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run(now);
}

export function updateSessionExpiry(tokenHash: string, expiresAt: number, renewedAt: number): void {
  sqlite
    .prepare(`UPDATE sessions SET expires_at = ?, renewed_at = ? WHERE token_hash = ?`)
    .run(expiresAt, renewedAt, tokenHash);
}

// ── Коды входа и лимиты писем ───────────────────────────────

export function getLoginCode(nonceHash: string): LoginCodeRow | undefined {
  return sqlite
    .prepare(
      `SELECT email, code_hash AS codeHash, expires_at AS expiresAt, attempts
       FROM login_codes WHERE nonce_hash = ?`,
    )
    .get(nonceHash) as unknown as LoginCodeRow | undefined;
}

export function insertLoginCode(
  nonceHash: string,
  email: string,
  codeHash: string,
  expiresAt: number,
): void {
  sqlite
    .prepare(
      `INSERT INTO login_codes (nonce_hash, email, code_hash, expires_at, attempts)
       VALUES (?, ?, ?, ?, 0)`,
    )
    .run(nonceHash, email, codeHash, expiresAt);
}

export function updateLoginCodeAttempts(nonceHash: string, attempts: number): void {
  sqlite.prepare(`UPDATE login_codes SET attempts = ? WHERE nonce_hash = ?`).run(attempts, nonceHash);
}

export function deleteLoginCode(nonceHash: string): void {
  sqlite.prepare(`DELETE FROM login_codes WHERE nonce_hash = ?`).run(nonceHash);
}

export function deleteExpiredLoginCodes(now: number): void {
  sqlite.prepare(`DELETE FROM login_codes WHERE expires_at <= ?`).run(now);
}

export function getLastEmailSendAt(email: string): number | undefined {
  const row = sqlite
    .prepare(`SELECT MAX(sent_at) AS last FROM email_sends WHERE email = ?`)
    .get(email) as { last: number | null };
  return row.last ?? undefined;
}

export function countEmailSendsSince(email: string, since: number): number {
  const row = sqlite
    .prepare(`SELECT COUNT(*) AS count FROM email_sends WHERE email = ? AND sent_at > ?`)
    .get(email, since) as { count: number };
  return row.count;
}

export function countAllSendsSince(since: number): number {
  const row = sqlite
    .prepare(`SELECT COUNT(*) AS count FROM email_sends WHERE sent_at > ?`)
    .get(since) as { count: number };
  return row.count;
}

export function reserveEmailSend(email: string, sentAt: number): number {
  const row = sqlite
    .prepare(`INSERT INTO email_sends (email, sent_at) VALUES (?, ?) RETURNING id`)
    .get(email, sentAt) as { id: number };
  return row.id;
}

export function clearEmailSendAddress(id: number): void {
  sqlite.prepare(`UPDATE email_sends SET email = '' WHERE id = ?`).run(id);
}

export function deleteEmailSendsBefore(cutoff: number): void {
  sqlite.prepare(`DELETE FROM email_sends WHERE sent_at < ?`).run(cutoff);
}

// ── Расход на LLM ────────────────────────────────────────────

export function insertUsage(userId: number, costUsd: number, createdAt: number): void {
  sqlite
    .prepare(`INSERT INTO usage_events (user_id, cost_usd, created_at) VALUES (?, ?, ?)`)
    .run(userId, costUsd, createdAt);
}

export function deleteUsageBefore(cutoff: number): void {
  sqlite.prepare(`DELETE FROM usage_events WHERE created_at <= ?`).run(cutoff);
}

export function getUserUsageSince(userId: number, since: number): number {
  const row = sqlite
    .prepare(
      `SELECT COALESCE(SUM(cost_usd), 0) AS total FROM usage_events
       WHERE user_id = ? AND created_at > ?`,
    )
    .get(userId, since) as { total: number };
  return row.total;
}

export function getTotalUsageSince(since: number): number {
  const row = sqlite
    .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS total FROM usage_events WHERE created_at > ?`)
    .get(since) as { total: number };
  return row.total;
}

export function getUserUsageRowsSince(userId: number, since: number): UsageRow[] {
  return sqlite
    .prepare(
      `SELECT cost_usd AS costUsd, created_at AS createdAt FROM usage_events
       WHERE user_id = ? AND created_at > ? ORDER BY created_at ASC`,
    )
    .all(userId, since) as unknown as UsageRow[];
}

// ── Чаты и сообщения (все запросы фильтруются по владельцу) ─

export function listChats(userId: number): ChatRow[] {
  return sqlite
    .prepare(`SELECT ${CHAT_COLUMNS} FROM chats WHERE user_id = ? ORDER BY updated_at DESC`)
    .all(userId) as unknown as ChatRow[];
}

export function createChat(userId: number, title: string): ChatRow {
  return sqlite
    .prepare(`INSERT INTO chats (user_id, title) VALUES (?, ?) RETURNING ${CHAT_COLUMNS}`)
    .get(userId, title) as unknown as ChatRow;
}

export function renameChat(id: number, userId: number, title: string): ChatRow | undefined {
  return sqlite
    .prepare(
      `UPDATE chats SET title = ? WHERE id = ? AND user_id = ? RETURNING ${CHAT_COLUMNS}`,
    )
    .get(title, id, userId) as unknown as ChatRow | undefined;
}

export function deleteChat(id: number, userId: number): boolean {
  const result = sqlite.prepare(`DELETE FROM chats WHERE id = ? AND user_id = ?`).run(id, userId);
  return result.changes > 0;
}

export function getChatId(id: number, userId: number): number | undefined {
  const row = sqlite
    .prepare(`SELECT id FROM chats WHERE id = ? AND user_id = ?`)
    .get(id, userId) as { id: number } | undefined;
  return row?.id;
}

export function touchChat(id: number, userId: number): void {
  sqlite
    .prepare(`UPDATE chats SET updated_at = datetime('now') WHERE id = ? AND user_id = ?`)
    .run(id, userId);
}

export function retitleChat(id: number, userId: number, title: string): void {
  sqlite
    .prepare(`UPDATE chats SET title = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?`)
    .run(title, id, userId);
}

export function listMessages(chatId: number, userId: number): MessageRow[] {
  return sqlite
    .prepare(
      `SELECT m.id, m.chat_id AS chatId, m.role, m.content, m.output, m.created_at AS createdAt
       FROM messages m
       JOIN chats c ON c.id = m.chat_id
       WHERE m.chat_id = ? AND c.user_id = ?
       ORDER BY m.id ASC`,
    )
    .all(chatId, userId) as unknown as MessageRow[];
}

export function insertUserMessage(chatId: number, userId: number, content: string): number {
  const row = sqlite
    .prepare(
      `INSERT INTO messages (chat_id, role, content)
       SELECT ?, 'user', ?
       WHERE EXISTS (SELECT 1 FROM chats WHERE id = ? AND user_id = ?)
       RETURNING id`,
    )
    .get(chatId, content, chatId, userId) as { id: number } | undefined;
  if (!row) throw new Error('Chat not found');
  return row.id;
}

export function deleteUserMessage(id: number, userId: number): void {
  sqlite
    .prepare(
      `DELETE FROM messages
       WHERE id = ? AND role = 'user'
         AND EXISTS (SELECT 1 FROM chats c WHERE c.id = messages.chat_id AND c.user_id = ?)`,
    )
    .run(id, userId);
}

export function insertAssistantMessage(
  chatId: number,
  userId: number,
  output: string,
): { id: number; createdAt: string } {
  const row = sqlite
    .prepare(
      `INSERT INTO messages (chat_id, role, output)
       SELECT ?, 'assistant', ?
       WHERE EXISTS (SELECT 1 FROM chats WHERE id = ? AND user_id = ?)
       RETURNING id, created_at AS createdAt`,
    )
    .get(chatId, output, chatId, userId) as
    | { id: number; createdAt: string }
    | undefined;
  if (!row) throw new Error('Chat not found');
  return row;
}
