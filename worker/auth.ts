import { getSetting, setSetting } from './db';

const enc = new TextEncoder();
const PBKDF2_ITERATIONS = 100_000; // Workers cap PBKDF2 at 100k iterations
export const SESSION_COOKIE = 'qrlive_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomToken(bytes = 24): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256(s: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

export function timingSafeEqual(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < Math.max(ab.length, bb.length); i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return hex(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64url(salt)}$${await pbkdf2(password, salt, PBKDF2_ITERATIONS)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, iter, saltB64, hash] = stored.split('$');
  if (alg !== 'pbkdf2') return false;
  const salt = Uint8Array.from(atob(saltB64.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  return timingSafeEqual(await pbkdf2(password, salt, Number(iter)), hash);
}

export async function isSetUp(db: D1Database): Promise<boolean> {
  return (await getSetting(db, 'password_hash')) !== null;
}

export async function createSession(db: D1Database, now: number): Promise<string> {
  const token = randomToken(32);
  await db.prepare('INSERT INTO sessions (id_hash, created_at, expires_at) VALUES (?, ?, ?)').bind(await sha256(token), now, now + SESSION_TTL_MS).run();
  await db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now).run();
  return token;
}

export async function checkSession(db: D1Database, token: string | undefined, now: number): Promise<boolean> {
  if (!token) return false;
  const row = await db.prepare('SELECT expires_at FROM sessions WHERE id_hash = ?').bind(await sha256(token)).first<{ expires_at: number }>();
  return !!row && row.expires_at > now;
}

export async function deleteSession(db: D1Database, token: string | undefined): Promise<void> {
  if (token) await db.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(await sha256(token)).run();
}

export async function deleteAllSessions(db: D1Database): Promise<void> {
  await db.prepare('DELETE FROM sessions').run();
}

// --- simple login throttling: max 10 failures per 15 minutes -----------------
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;

export async function loginLocked(db: D1Database, now: number): Promise<boolean> {
  const raw = await getSetting(db, 'login_failures');
  if (!raw) return false;
  const { start, count } = JSON.parse(raw) as { start: number; count: number };
  return now - start < WINDOW_MS && count >= MAX_FAILURES;
}

export async function recordLoginFailure(db: D1Database, now: number): Promise<void> {
  const raw = await getSetting(db, 'login_failures');
  let st = raw ? (JSON.parse(raw) as { start: number; count: number }) : { start: now, count: 0 };
  if (now - st.start >= WINDOW_MS) st = { start: now, count: 0 };
  st.count++;
  await setSetting(db, 'login_failures', JSON.stringify(st));
}

export async function clearLoginFailures(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM settings WHERE key = 'login_failures'").run();
}

// --- API tokens ---------------------------------------------------------------
export type TokenScope = 'read' | 'write';

export async function createApiToken(db: D1Database, name: string, scope: TokenScope, now: number) {
  const token = `qrl_${randomToken(24)}`;
  const row = await db
    .prepare('INSERT INTO api_tokens (name, scope, token_hash, prefix, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id')
    .bind(name, scope, await sha256(token), token.slice(0, 8), now)
    .first<{ id: number }>();
  return { id: row!.id, token };
}

/** Resolve a Bearer token to its scope, or null. */
export async function checkApiToken(db: D1Database, header: string | undefined, now: number): Promise<TokenScope | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  if (!m) return null;
  const hash = await sha256(m[1]);
  const row = await db.prepare('SELECT id, scope, last_used_at FROM api_tokens WHERE token_hash = ?').bind(hash).first<{ id: number; scope: TokenScope; last_used_at: number | null }>();
  if (!row) return null;
  // Throttle last_used_at writes to once a minute.
  if (!row.last_used_at || now - row.last_used_at > 60_000) await db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').bind(now, row.id).run();
  return row.scope;
}
