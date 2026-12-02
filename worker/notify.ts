import { getSetting, setSetting } from './db';
import type { Env } from './env';

export type Channel = 'bark' | 'telegram' | 'email';
export const CHANNELS: Channel[] = ['bark', 'telegram', 'email'];

export function channelConfigured(env: Env, ch: Channel): boolean {
  if (ch === 'bark') return !!env.BARK_URL;
  if (ch === 'telegram') return !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID);
  return !!(env.EMAIL_API_KEY && env.EMAIL_FROM && env.EMAIL_TO);
}

/** Admin toggle stored in D1; defaults to on. A channel sends only when configured AND enabled. */
export async function channelEnabled(db: D1Database, ch: Channel): Promise<boolean> {
  return (await getSetting(db, `notify_${ch}`)) !== '0';
}

export async function setChannelEnabled(db: D1Database, ch: Channel, on: boolean): Promise<void> {
  await setSetting(db, `notify_${ch}`, on ? '1' : '0');
}

export async function channelStates(env: Env) {
  return Promise.all(CHANNELS.map(async (ch) => ({ channel: ch, configured: channelConfigured(env, ch), enabled: await channelEnabled(env.DB, ch) })));
}

export interface Message {
  title: string;
  body: string;
  /** Admin URL to open from the notification. */
  url?: string;
}

async function ensureOk(res: Response, what: string): Promise<void> {
  if (!res.ok) throw new Error(`${what} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

async function sendBark(env: Env, m: Message): Promise<void> {
  const res = await fetch(env.BARK_URL!.replace(/\/+$/, ''), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: m.title, body: m.body, group: 'qrlive', ...(m.url ? { url: m.url } : {}) }),
  });
  await ensureOk(res, 'Bark');
}

async function sendTelegram(env: Env, m: Message): Promise<void> {
  const text = `${m.title}\n\n${m.body}${m.url ? `\n\n${m.url}` : ''}`;
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
  });
  await ensureOk(res, 'Telegram');
}

/** Generic JSON mail API. The default URL and payload shape match Resend (`POST /emails`). */
async function sendEmail(env: Env, m: Message): Promise<void> {
  const res = await fetch(env.EMAIL_API_URL || 'https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.EMAIL_API_KEY}` },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: env.EMAIL_TO!.split(',').map((s) => s.trim()).filter(Boolean),
      subject: m.title,
      text: `${m.body}${m.url ? `\n\n${m.url}` : ''}`,
    }),
  });
  await ensureOk(res, 'Email');
}

const SENDERS: Record<Channel, (env: Env, m: Message) => Promise<void>> = { bark: sendBark, telegram: sendTelegram, email: sendEmail };

export interface SendResult {
  channel: Channel;
  ok: boolean;
  skipped?: 'not_configured' | 'disabled';
  error?: string;
}

/** Send to every configured + enabled channel. Never throws. */
export async function notify(env: Env, m: Message, only?: Channel[]): Promise<SendResult[]> {
  return Promise.all(
    (only ?? CHANNELS).map(async (ch): Promise<SendResult> => {
      if (!channelConfigured(env, ch)) return { channel: ch, ok: false, skipped: 'not_configured' };
      if (!(await channelEnabled(env.DB, ch))) return { channel: ch, ok: false, skipped: 'disabled' };
      try {
        await SENDERS[ch](env, m);
        return { channel: ch, ok: true };
      } catch (e) {
        console.error(`notify ${ch} failed`, e);
        return { channel: ch, ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
}
