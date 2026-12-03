import { computeExpiresAt, lastDays, localParts, pickGroup, type GroupLike, type GroupStatus } from '../shared/rules';
import { timeZone, type Env } from './env';

export interface LinkRow {
  id: number;
  slug: string;
  name: string;
  created_at: number;
  no_group_alerted_at: number | null;
}

export interface GroupRow extends GroupLike {
  link_id: number;
  current_qr_id: number | null;
  created_at: number;
  qr_image_id: number | null;
  /** 1 when the original screenshot is in R2, 0 when the code was added from a pasted link. */
  qr_has_image: number | null;
}

const GROUP_SELECT = `
  SELECT g.id, g.link_id, g.name, g.status, g.position, g.current_qr_id, g.created_at,
         q.id AS qr_image_id, (q.r2_key IS NOT NULL) AS qr_has_image, q.url AS qr_url, q.uploaded_at AS qr_uploaded_at, q.expires_at AS qr_expires_at
  FROM groups g LEFT JOIN qr_images q ON q.id = g.current_qr_id`;

export async function listLinks(db: D1Database): Promise<LinkRow[]> {
  return (await db.prepare('SELECT * FROM links ORDER BY id').all<LinkRow>()).results;
}

export async function getLinkBySlug(db: D1Database, slug: string): Promise<LinkRow | null> {
  return db.prepare('SELECT * FROM links WHERE slug = ?').bind(slug).first<LinkRow>();
}

export async function getLink(db: D1Database, id: number): Promise<LinkRow | null> {
  return db.prepare('SELECT * FROM links WHERE id = ?').bind(id).first<LinkRow>();
}

export async function listGroups(db: D1Database, linkId?: number): Promise<GroupRow[]> {
  const sql = `${GROUP_SELECT} ${linkId == null ? '' : 'WHERE g.link_id = ?'} ORDER BY g.link_id, g.position, g.id`;
  const stmt = linkId == null ? db.prepare(sql) : db.prepare(sql).bind(linkId);
  return (await stmt.all<GroupRow>()).results;
}

export async function getGroup(db: D1Database, id: number): Promise<GroupRow | null> {
  return db.prepare(`${GROUP_SELECT} WHERE g.id = ?`).bind(id).first<GroupRow>();
}

export async function currentGroup(db: D1Database, link: LinkRow, now: number): Promise<GroupRow | null> {
  return pickGroup(await listGroups(db, link.id), now);
}

export async function createLink(db: D1Database, slug: string, name: string, now: number): Promise<LinkRow> {
  return (await db.prepare('INSERT INTO links (slug, name, created_at) VALUES (?, ?, ?) RETURNING *').bind(slug, name, now).first<LinkRow>())!;
}

export async function createGroup(db: D1Database, linkId: number, name: string, now: number): Promise<GroupRow> {
  const max = await db.prepare('SELECT COALESCE(MAX(position), -1) AS m FROM groups WHERE link_id = ?').bind(linkId).first<{ m: number }>();
  const row = await db
    .prepare('INSERT INTO groups (link_id, name, status, position, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id')
    .bind(linkId, name, 'active', (max?.m ?? -1) + 1, now)
    .first<{ id: number }>();
  return (await getGroup(db, row!.id))!;
}

export async function setGroupStatus(db: D1Database, id: number, status: GroupStatus): Promise<void> {
  await db.prepare('UPDATE groups SET status = ? WHERE id = ?').bind(status, id).run();
}

/** Reorder groups of a link. `ids` must be exactly the link's group ids. */
export async function reorderGroups(db: D1Database, linkId: number, ids: number[]): Promise<string | null> {
  const existing = (await listGroups(db, linkId)).map((g) => g.id).sort((a, b) => a - b);
  const given = [...ids].sort((a, b) => a - b);
  if (existing.length !== given.length || existing.some((v, i) => v !== given[i])) return 'group_ids must list every group of this link exactly once';
  await db.batch(ids.map((id, i) => db.prepare('UPDATE groups SET position = ? WHERE id = ? AND link_id = ?').bind(i, id, linkId)));
  return null;
}

export interface SaveQrInput {
  groupId: number;
  url: string;
  image?: { bytes: Uint8Array; type: string };
  now: number;
}

/** Store a new QR for a group: original image to R2, decoded link to D1. Re-activates expired groups automatically. */
export async function saveQr(env: Env, input: SaveQrInput) {
  const group = await getGroup(env.DB, input.groupId);
  if (!group) throw new Error('group not found');
  const uploadedAt = input.now;
  const expiresAt = computeExpiresAt(uploadedAt);
  let r2Key: string | null = null;
  if (input.image) {
    r2Key = `qr/${group.id}/${uploadedAt}-${crypto.randomUUID().slice(0, 8)}`;
    await env.IMAGES.put(r2Key, input.image.bytes, { httpMetadata: { contentType: input.image.type } });
  }
  const row = await env.DB.prepare(
    `INSERT INTO qr_images (group_id, url, group_name, uploaded_at, expires_at, r2_key, content_type, size)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  )
    .bind(group.id, input.url, group.name, uploadedAt, expiresAt, r2Key, input.image?.type ?? null, input.image?.bytes.length ?? null)
    .first<{ id: number }>();
  await env.DB.prepare('UPDATE groups SET current_qr_id = ? WHERE id = ?').bind(row!.id, group.id).run();
  return { id: row!.id, url: input.url, uploaded_at: uploadedAt, expires_at: expiresAt };
}

export type Counter = 'views' | 'fetches';

export async function bump(env: Env, linkId: number, groupId: number, counter: Counter, now: number): Promise<void> {
  const day = localParts(now, timeZone(env)).day;
  await env.DB.prepare(
    `INSERT INTO daily_views (link_id, group_id, day, ${counter}) VALUES (?, ?, ?, 1)
     ON CONFLICT (link_id, group_id, day) DO UPDATE SET ${counter} = ${counter} + 1`,
  )
    .bind(linkId, groupId, day)
    .run();
}

export interface StatRow {
  link_id: number;
  group_id: number;
  today_views: number;
  week_views: number;
  total_views: number;
  today_fetches: number;
  week_fetches: number;
  total_fetches: number;
}

/** Views/fetches per (link, group): today, last 7 local days, all time. */
export async function stats(env: Env, now: number, linkId?: number): Promise<StatRow[]> {
  const days = lastDays(now, timeZone(env), 7);
  const today = days[days.length - 1];
  const sql = `SELECT link_id, group_id,
      SUM(CASE WHEN day = ?1 THEN views ELSE 0 END) AS today_views,
      SUM(CASE WHEN day >= ?2 THEN views ELSE 0 END) AS week_views,
      SUM(views) AS total_views,
      SUM(CASE WHEN day = ?1 THEN fetches ELSE 0 END) AS today_fetches,
      SUM(CASE WHEN day >= ?2 THEN fetches ELSE 0 END) AS week_fetches,
      SUM(fetches) AS total_fetches
    FROM daily_views ${linkId == null ? '' : 'WHERE link_id = ?3'} GROUP BY link_id, group_id`;
  const stmt = env.DB.prepare(sql);
  const bound = linkId == null ? stmt.bind(today, days[0]) : stmt.bind(today, days[0], linkId);
  return (await bound.all<StatRow>()).results;
}

export async function dailySeries(env: Env, linkId: number, now: number, n: number) {
  const days = lastDays(now, timeZone(env), n);
  const rows = (
    await env.DB.prepare('SELECT day, SUM(views) AS views, SUM(fetches) AS fetches FROM daily_views WHERE link_id = ? AND day >= ? GROUP BY day')
      .bind(linkId, days[0])
      .all<{ day: string; views: number; fetches: number }>()
  ).results;
  const by = new Map(rows.map((r) => [r.day, r]));
  return days.map((day) => ({ day, views: by.get(day)?.views ?? 0, fetches: by.get(day)?.fetches ?? 0 }));
}

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  return (await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>())?.value ?? null;
}

export async function setSetting(db: D1Database, key: string, value: string): Promise<void> {
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind(key, value).run();
}
