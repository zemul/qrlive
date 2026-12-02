export interface Env {
  DB: D1Database;
  IMAGES: R2Bucket;
  ASSETS: Fetcher;

  // vars (wrangler.jsonc)
  /** IANA time zone used for daily stats and the reminder hour. Default Asia/Shanghai. */
  TIMEZONE?: string;
  /** Local hour (0-23) for the daily reminder digest. Default 10. */
  REMINDER_HOUR?: string;
  /** Notification language: zh (default) or en. */
  LANG?: string;

  // secrets
  /** One-time token used to set the admin password on first visit. */
  SETUP_TOKEN?: string;
  /** Bark push: full device URL, e.g. https://api.day.app/<device_key> */
  BARK_URL?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  /** Generic HTTP mail API, Resend-compatible. Defaults to https://api.resend.com/emails */
  EMAIL_API_URL?: string;
  EMAIL_API_KEY?: string;
  EMAIL_FROM?: string;
  /** Comma separated recipients. */
  EMAIL_TO?: string;
}

export function timeZone(env: Env): string {
  return env.TIMEZONE || 'Asia/Shanghai';
}

export function reminderHour(env: Env): number {
  const h = Number(env.REMINDER_HOUR ?? '10');
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 10;
}
