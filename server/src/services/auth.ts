import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';

export const SESSION_COOKIE = 'dexity_session';
export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const SESSION_RENEW_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_MAX_ATTEMPTS = 5;
export const CODE_RESEND_INTERVAL_MS = 60 * 1000;
export const EMAIL_LIMIT_PER_HOUR = 5;
export const GLOBAL_EMAIL_LIMIT_PER_HOUR = 100;
export const HOUR_MS = 60 * 60 * 1000;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function hashCode(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createLoginCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  const parsed = z.string().email().safeParse(normalized);
  return parsed.success ? parsed.data : null;
}

export function parseCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    return value || undefined;
  }
  return undefined;
}

function cookieSuffix(maxAgeSec: number): string {
  const secure = config.NODE_ENV === 'production' ? '; Secure' : '';
  return `; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secure}`;
}

export function buildSessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}${cookieSuffix(Math.floor(SESSION_TTL_MS / 1000))}`;
}

export function buildClearSessionCookie(): string {
  return `${SESSION_COOKIE}=${cookieSuffix(0)}`;
}
