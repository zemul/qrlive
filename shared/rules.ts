// Pure business rules shared by the Worker and the admin app.
// Everything here is side-effect free so it can be unit-tested directly.

export const QR_VALID_DAYS = 7;
export const DAY_MS = 24 * 60 * 60 * 1000;
/** Remind when a QR code has less than this much time left. */
export const EXPIRING_SOON_MS = DAY_MS;

export type GroupStatus = 'active' | 'full' | 'disabled';
export const GROUP_STATUSES: readonly GroupStatus[] = ['active', 'full', 'disabled'];

export interface GroupLike {
  id: number;
  name: string;
  status: GroupStatus;
  position: number;
  /** Current QR link text, e.g. https://weixin.qq.com/g/xxxx; null if never uploaded. */
  qr_url: string | null;
  /** Epoch ms. */
  qr_uploaded_at: number | null;
  /** Epoch ms. */
  qr_expires_at: number | null;
}

/** Expiry of a group QR code: upload time + 7 days. */
export function computeExpiresAt(uploadedAt: number): number {
  return uploadedAt + QR_VALID_DAYS * DAY_MS;
}

export function isExpired(g: Pick<GroupLike, 'qr_expires_at'>, now: number): boolean {
  return g.qr_expires_at == null || g.qr_expires_at <= now;
}

/** A group can be served when it is active, has a QR code and the code has not expired. */
export function isUsable(g: GroupLike, now: number): boolean {
  return g.status === 'active' && !!g.qr_url && !isExpired(g, now);
}

/** Pick the first usable group in admin-defined order (position asc, id asc as tie breaker). */
export function pickGroup<T extends GroupLike>(groups: readonly T[], now: number): T | null {
  const sorted = [...groups].sort((a, b) => a.position - b.position || a.id - b.id);
  return sorted.find((g) => isUsable(g, now)) ?? null;
}

/** Status shown in the UI: "expired" is derived, never stored. */
export type DisplayStatus = GroupStatus | 'expired' | 'no_qr';
export function displayStatus(g: GroupLike, now: number): DisplayStatus {
  if (g.status !== 'active') return g.status;
  if (!g.qr_url) return 'no_qr';
  if (isExpired(g, now)) return 'expired';
  return 'active';
}

// ---------------------------------------------------------------------------
// WeChat group QR link validation

/**
 * WeChat group QR codes encode `https://weixin.qq.com/g/<id>`.
 * Accept http/https, the bare host, and an optional trailing slash; reject
 * personal QR codes (/r/), mini programs, look-alike hosts, query strings, etc.
 */
const WECHAT_GROUP_RE = /^https?:\/\/weixin\.qq\.com\/g\/([A-Za-z0-9_-]{4,128})\/?$/;

export function parseWechatGroupUrl(text: string): string | null {
  const t = text.trim();
  const m = WECHAT_GROUP_RE.exec(t);
  if (!m) return null;
  return `https://weixin.qq.com/g/${m[1]}`;
}

export function isWechatGroupUrl(text: string): boolean {
  return parseWechatGroupUrl(text) !== null;
}

// ---------------------------------------------------------------------------
// Reminders

export type GroupReminderKind = 'expiring' | 'expired' | 'missing_qr';

export interface GroupReminder {
  kind: GroupReminderKind;
  groupId: number;
  groupName: string;
  expiresAt: number | null;
}

/**
 * Daily reminder for a single group, or null.
 * - full / disabled groups never remind.
 * - expired (and not replaced): remind every day until replaced / marked full / disabled.
 * - less than one day left: remind.
 * - active but never uploaded: remind (it needs a code to be useful).
 */
export function groupReminder(g: GroupLike, now: number): GroupReminder | null {
  if (g.status !== 'active') return null;
  const base = { groupId: g.id, groupName: g.name, expiresAt: g.qr_expires_at };
  if (!g.qr_url || g.qr_expires_at == null) return { kind: 'missing_qr', ...base };
  if (g.qr_expires_at <= now) return { kind: 'expired', ...base };
  if (g.qr_expires_at - now < EXPIRING_SOON_MS) return { kind: 'expiring', ...base };
  return null;
}

/**
 * Whether to send the "no usable group" alert for a link right now.
 * It fires as soon as the condition is detected and only once per incident;
 * `alertedAt` is cleared when a usable group comes back.
 */
export function shouldAlertNoGroup(hasUsableGroup: boolean, alertedAt: number | null): boolean {
  return !hasUsableGroup && alertedAt == null;
}

/** Local date (YYYY-MM-DD) and hour in a given IANA time zone. */
export function localParts(now: number, timeZone: string): { day: string; hour: number } {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(fmt.formatToParts(new Date(now)).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

/**
 * The cron runs hourly. The daily digest goes out on the first run at or after
 * the configured local hour, once per local day.
 */
export function isDigestDue(now: number, timeZone: string, reminderHour: number, lastDigestDay: string | null): boolean {
  const { day, hour } = localParts(now, timeZone);
  return hour >= reminderHour && lastDigestDay !== day;
}

/** Last N local days ending today, oldest first. */
export function lastDays(now: number, timeZone: string, n: number): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(localParts(now - i * DAY_MS, timeZone).day);
  return out;
}

export function formatRemaining(ms: number, lang: 'zh' | 'en'): string {
  if (ms <= 0) return lang === 'zh' ? '已过期' : 'expired';
  const h = Math.floor(ms / 3600000);
  const d = Math.floor(h / 24);
  if (lang === 'zh') return d >= 1 ? `${d} 天 ${h % 24} 小时` : h >= 1 ? `${h} 小时` : `${Math.max(1, Math.floor(ms / 60000))} 分钟`;
  return d >= 1 ? `${d}d ${h % 24}h` : h >= 1 ? `${h}h` : `${Math.max(1, Math.floor(ms / 60000))}m`;
}

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export function isValidSlug(s: string): boolean {
  return SLUG_RE.test(s);
}
