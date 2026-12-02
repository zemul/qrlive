import { collectDigest, digestIsEmpty, formatDigest, formatNoGroupAlert, type Lang } from '../shared/reminders';
import { isDigestDue, localParts, pickGroup, shouldAlertNoGroup } from '../shared/rules';
import { getSetting, listGroups, listLinks, setSetting } from './db';
import { reminderHour, timeZone, type Env } from './env';
import { notify, type SendResult } from './notify';

export function lang(env: Env): Lang {
  return env.LANG === 'en' ? 'en' : 'zh';
}

async function loadAll(env: Env) {
  const [links, groups] = await Promise.all([listLinks(env.DB), listGroups(env.DB)]);
  return links.map((l) => ({ ...l, groups: groups.filter((g) => g.link_id === l.id) }));
}

/**
 * Immediate "no usable group" alerts. Runs every cron tick and right after an admin/MCP status change.
 * Sends once per incident; the marker is cleared when a group becomes usable again.
 */
export async function checkNoGroup(env: Env, now: number, adminUrl?: string): Promise<void> {
  for (const l of await loadAll(env)) {
    const usable = !!pickGroup(l.groups, now);
    if (shouldAlertNoGroup(usable, l.no_group_alerted_at)) {
      await notify(env, { ...formatNoGroupAlert(l, lang(env)), url: adminUrl });
      await env.DB.prepare('UPDATE links SET no_group_alerted_at = ? WHERE id = ?').bind(now, l.id).run();
    } else if (usable && l.no_group_alerted_at != null) {
      await env.DB.prepare('UPDATE links SET no_group_alerted_at = NULL WHERE id = ?').bind(l.id).run();
    }
  }
}

/** Daily digest of expiring / expired / missing codes. `force` bypasses the hour check (used by the admin "send now" button). */
export async function runDigest(env: Env, now: number, force = false, adminUrl?: string): Promise<{ sent: boolean; results?: SendResult[]; text?: string }> {
  const tz = timeZone(env);
  if (!force && !isDigestDue(now, tz, reminderHour(env), await getSetting(env.DB, 'last_digest_day'))) return { sent: false };
  if (!force) await setSetting(env.DB, 'last_digest_day', localParts(now, tz).day);
  const digest = collectDigest(await loadAll(env), now);
  if (digestIsEmpty(digest)) return { sent: false };
  const msg = formatDigest(digest, now, lang(env));
  return { sent: true, results: await notify(env, { ...msg, url: adminUrl }), text: msg.body };
}

export async function scheduled(env: Env, now: number): Promise<void> {
  const adminUrl = (await getSetting(env.DB, 'admin_url')) ?? undefined;
  await checkNoGroup(env, now, adminUrl);
  await runDigest(env, now, false, adminUrl);
}
