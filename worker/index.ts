import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { GROUP_STATUSES, displayStatus, isValidSlug, pickGroup, type GroupStatus } from '../shared/rules';
import { resolveUpload } from '../shared/upload';
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  checkApiToken,
  checkSession,
  clearLoginFailures,
  createApiToken,
  createSession,
  deleteAllSessions,
  deleteSession,
  hashPassword,
  isSetUp,
  loginLocked,
  recordLoginFailure,
  timingSafeEqual,
  verifyPassword,
  type TokenScope,
} from './auth';
import { checkNoGroup, runDigest, scheduled } from './cron';
import {
  bump,
  createGroup,
  createLink,
  currentGroup,
  dailySeries,
  getGroup,
  getLink,
  getLinkBySlug,
  getSetting,
  listGroups,
  listLinks,
  reorderGroups,
  saveQr,
  setGroupStatus,
  setSetting,
  stats,
  type GroupRow,
  type LinkRow,
} from './db';
import { reminderHour, timeZone, type Env } from './env';
import { checkImage } from './image';
import { handleMcp } from './mcp';
import { CHANNELS, channelStates, notify, setChannelEnabled, type Channel } from './notify';
import { placeholderPng, qrPng } from './png';
import { publicPage } from './page';

type AppEnv = { Bindings: Env; Variables: { scope: TokenScope } };
const app = new Hono<AppEnv>();
const now = () => Date.now();

const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());

function groupJson(g: GroupRow, at: number) {
  return {
    id: g.id,
    name: g.name,
    status: g.status,
    display_status: displayStatus(g, at),
    position: g.position,
    url: g.qr_url,
    qr_image_id: g.qr_image_id,
    qr_source: g.qr_url ? (g.qr_has_image ? 'image' : 'link') : null,
    uploaded_at: g.qr_uploaded_at,
    expires_at: g.qr_expires_at,
  };
}

// ---------------------------------------------------------------------------
// Public API (token)

async function requireToken(c: Context<AppEnv>, next: () => Promise<void>) {
  const scope = await checkApiToken(c.env.DB, c.req.header('authorization'), now());
  if (!scope) return c.json({ error: 'unauthorized' }, 401, { 'www-authenticate': 'Bearer' });
  c.set('scope', scope);
  await next();
}

app.use('/api/v1/*', requireToken);

app.get('/api/v1/links/:slug/current', async (c) => {
  const at = now();
  const link = await getLinkBySlug(c.env.DB, c.req.param('slug'));
  if (!link) return c.json({ error: 'not_found' }, 404);
  const g = await currentGroup(c.env.DB, link, at);
  c.executionCtx.waitUntil(bump(c.env, link.id, g?.id ?? 0, 'fetches', at));
  return c.json(
    {
      slug: link.slug,
      available: !!g,
      group: g ? { id: g.id, name: g.name, url: g.qr_url, uploaded_at: iso(g.qr_uploaded_at), expires_at: iso(g.qr_expires_at) } : null,
    },
    200,
    { 'cache-control': 'no-store' },
  );
});

app.post('/api/v1/links/:slug/view', async (c) => {
  const at = now();
  const link = await getLinkBySlug(c.env.DB, c.req.param('slug'));
  if (!link) return c.json({ error: 'not_found' }, 404);
  // Optional body {group_id}: the group the caller actually displayed (it may have cached /current).
  let groupId: number | null = null;
  try {
    const b = (await c.req.json()) as { group_id?: unknown };
    if (Number.isInteger(b?.group_id)) groupId = b.group_id as number;
  } catch {
    /* empty body is fine */
  }
  if (groupId != null) {
    const g = await getGroup(c.env.DB, groupId);
    if (!g || g.link_id !== link.id) groupId = null;
  }
  if (groupId == null) groupId = (await currentGroup(c.env.DB, link, at))?.id ?? 0;
  await bump(c.env, link.id, groupId, 'views', at);
  return c.json({ ok: true, group_id: groupId || null });
});

// ---------------------------------------------------------------------------
// Public pages (no auth): backup + self-test

app.get('/g/:name', async (c) => {
  const at = now();
  const name = c.req.param('name');
  const isPng = name.endsWith('.png');
  const link = await getLinkBySlug(c.env.DB, isPng ? name.slice(0, -4) : name);
  if (!link) return c.text('not found', 404);
  const g = await currentGroup(c.env.DB, link, at);
  c.executionCtx.waitUntil(bump(c.env, link.id, g?.id ?? 0, isPng ? 'fetches' : 'views', at));
  if (isPng) {
    const headers = { 'content-type': 'image/png', 'cache-control': 'public, max-age=30', 'x-qrlive-group': g ? String(g.id) : 'none' };
    return g ? c.body(qrPng(g.qr_url!), 200, headers) : c.body(placeholderPng(), 404, headers);
  }
  return c.html(publicPage(link, g, c.req.header('accept-language') ?? ''), 200, { 'cache-control': 'no-store' });
});

// ---------------------------------------------------------------------------
// MCP

app.get('/mcp', (c) => c.redirect('/#/tokens'));
app.post('/mcp', requireToken, async (c) => handleMcp(c.req.raw, c.env, c.get('scope'), now(), (p) => c.executionCtx.waitUntil(p)));
app.delete('/mcp', (c) => c.body(null, 405));

// ---------------------------------------------------------------------------
// Admin API (session cookie)

const admin = new Hono<AppEnv>();

// CSRF: the session cookie is SameSite=Strict; additionally reject cross-origin writes.
admin.use('*', async (c, next) => {
  if (c.req.method !== 'GET') {
    const origin = c.req.header('origin');
    if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: 'bad_origin' }, 403);
  }
  await next();
});

function sessionCookie(c: Context<AppEnv>, token: string) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Strict',
    path: '/',
    maxAge: SESSION_TTL_MS / 1000,
  });
}

admin.get('/status', async (c) => {
  const setUp = await isSetUp(c.env.DB);
  return c.json({ setup: setUp, setup_token_configured: !!c.env.SETUP_TOKEN, authed: setUp && (await checkSession(c.env.DB, getCookie(c, SESSION_COOKIE), now())) });
});

admin.post('/setup', async (c) => {
  if (await isSetUp(c.env.DB)) return c.json({ error: 'already_set_up' }, 409);
  if (!c.env.SETUP_TOKEN) return c.json({ error: 'setup_token_missing' }, 400);
  const { token, password } = await c.req.json<{ token?: string; password?: string }>();
  if (!token || !timingSafeEqual(token, c.env.SETUP_TOKEN)) return c.json({ error: 'bad_setup_token' }, 403);
  if (!password || password.length < 8) return c.json({ error: 'password_too_short' }, 400);
  await setSetting(c.env.DB, 'password_hash', await hashPassword(password));
  await setSetting(c.env.DB, 'admin_url', new URL(c.req.url).origin);
  sessionCookie(c, await createSession(c.env.DB, now()));
  return c.json({ ok: true });
});

admin.post('/login', async (c) => {
  const at = now();
  if (await loginLocked(c.env.DB, at)) return c.json({ error: 'too_many_attempts' }, 429);
  const hash = await getSetting(c.env.DB, 'password_hash');
  const { password } = await c.req.json<{ password?: string }>();
  if (!hash || !password || !(await verifyPassword(password, hash))) {
    await recordLoginFailure(c.env.DB, at);
    return c.json({ error: 'bad_password' }, 401);
  }
  await clearLoginFailures(c.env.DB);
  await setSetting(c.env.DB, 'admin_url', new URL(c.req.url).origin);
  sessionCookie(c, await createSession(c.env.DB, at));
  return c.json({ ok: true });
});

admin.post('/logout', async (c) => {
  await deleteSession(c.env.DB, getCookie(c, SESSION_COOKIE));
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  return c.json({ ok: true });
});

// Everything below requires a session.
admin.use('*', async (c, next) => {
  if (!(await checkSession(c.env.DB, getCookie(c, SESSION_COOKIE), now()))) return c.json({ error: 'unauthorized' }, 401);
  await next();
});

admin.post('/password', async (c) => {
  const { current, next } = await c.req.json<{ current?: string; next?: string }>();
  const hash = await getSetting(c.env.DB, 'password_hash');
  if (!hash || !current || !(await verifyPassword(current, hash))) return c.json({ error: 'bad_password' }, 401);
  if (!next || next.length < 8) return c.json({ error: 'password_too_short' }, 400);
  await setSetting(c.env.DB, 'password_hash', await hashPassword(next));
  await deleteAllSessions(c.env.DB);
  sessionCookie(c, await createSession(c.env.DB, now()));
  return c.json({ ok: true });
});

admin.get('/overview', async (c) => {
  const at = now();
  const [links, groups, st] = await Promise.all([listLinks(c.env.DB), listGroups(c.env.DB), stats(c.env, at)]);
  const statFor = (linkId: number, groupId: number) => {
    const r = st.find((s) => s.link_id === linkId && s.group_id === groupId);
    return { today: r?.today_views ?? 0, week: r?.week_views ?? 0, total: r?.total_views ?? 0, fetches_today: r?.today_fetches ?? 0, fetches_week: r?.week_fetches ?? 0, fetches_total: r?.total_fetches ?? 0 };
  };
  return c.json({
    now: at,
    links: links.map((l) => {
      const gs = groups.filter((g) => g.link_id === l.id);
      const linkStats = st.filter((s) => s.link_id === l.id);
      return {
        id: l.id,
        slug: l.slug,
        name: l.name,
        current_group_id: pickGroup(gs, at)?.id ?? null,
        stats: {
          today: linkStats.reduce((n, s) => n + s.today_views, 0),
          week: linkStats.reduce((n, s) => n + s.week_views, 0),
          total: linkStats.reduce((n, s) => n + s.total_views, 0),
          fetches_today: linkStats.reduce((n, s) => n + s.today_fetches, 0),
          fetches_week: linkStats.reduce((n, s) => n + s.week_fetches, 0),
          fetches_total: linkStats.reduce((n, s) => n + s.total_fetches, 0),
        },
        groups: gs.map((g) => ({ ...groupJson(g, at), stats: statFor(l.id, g.id) })),
      };
    }),
  });
});

admin.get('/links/:id/daily', async (c) => {
  const link = await getLink(c.env.DB, Number(c.req.param('id')));
  if (!link) return c.json({ error: 'not_found' }, 404);
  return c.json(await dailySeries(c.env, link.id, now(), 14));
});

async function linkInput(c: Context<AppEnv>): Promise<{ slug: string; name: string } | Response> {
  const { slug, name } = await c.req.json<{ slug?: string; name?: string }>();
  const s = (slug ?? '').trim().toLowerCase();
  if (!isValidSlug(s)) return c.json({ error: 'bad_slug' }, 400);
  if (!name?.trim()) return c.json({ error: 'name_required' }, 400);
  return { slug: s, name: name.trim().slice(0, 60) };
}

admin.post('/links', async (c) => {
  const input = await linkInput(c);
  if (input instanceof Response) return input;
  if (await getLinkBySlug(c.env.DB, input.slug)) return c.json({ error: 'slug_taken' }, 409);
  return c.json(await createLink(c.env.DB, input.slug, input.name, now()));
});

admin.patch('/links/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const input = await linkInput(c);
  if (input instanceof Response) return input;
  const other = await getLinkBySlug(c.env.DB, input.slug);
  if (other && other.id !== id) return c.json({ error: 'slug_taken' }, 409);
  await c.env.DB.prepare('UPDATE links SET slug = ?, name = ? WHERE id = ?').bind(input.slug, input.name, id).run();
  return c.json({ ok: true });
});

admin.delete('/links/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const groups = await listGroups(c.env.DB, id);
  await deleteGroupImages(c.env, groups.map((g) => g.id));
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM qr_images WHERE group_id IN (SELECT id FROM groups WHERE link_id = ?)').bind(id),
    c.env.DB.prepare('DELETE FROM groups WHERE link_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM daily_views WHERE link_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM links WHERE id = ?').bind(id),
  ]);
  return c.json({ ok: true });
});

async function deleteGroupImages(env: Env, groupIds: number[]) {
  for (const gid of groupIds) {
    const keys = (await env.DB.prepare('SELECT r2_key FROM qr_images WHERE group_id = ? AND r2_key IS NOT NULL').bind(gid).all<{ r2_key: string }>()).results;
    if (keys.length) await env.IMAGES.delete(keys.map((k) => k.r2_key));
  }
}

admin.post('/links/:id/groups', async (c) => {
  const link = await getLink(c.env.DB, Number(c.req.param('id')));
  if (!link) return c.json({ error: 'not_found' }, 404);
  const { name } = await c.req.json<{ name?: string }>();
  if (!name?.trim()) return c.json({ error: 'name_required' }, 400);
  return c.json(groupJson(await createGroup(c.env.DB, link.id, name.trim().slice(0, 60), now()), now()));
});

admin.post('/links/:id/order', async (c) => {
  const { group_ids } = await c.req.json<{ group_ids?: number[] }>();
  if (!Array.isArray(group_ids)) return c.json({ error: 'group_ids_required' }, 400);
  const err = await reorderGroups(c.env.DB, Number(c.req.param('id')), group_ids.map(Number));
  return err ? c.json({ error: err }, 400) : c.json({ ok: true });
});

admin.patch('/groups/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const g = await getGroup(c.env.DB, id);
  if (!g) return c.json({ error: 'not_found' }, 404);
  const { name, status } = await c.req.json<{ name?: string; status?: GroupStatus }>();
  if (name !== undefined) {
    if (!name.trim()) return c.json({ error: 'name_required' }, 400);
    await c.env.DB.prepare('UPDATE groups SET name = ? WHERE id = ?').bind(name.trim().slice(0, 60), id).run();
  }
  if (status !== undefined) {
    if (!GROUP_STATUSES.includes(status)) return c.json({ error: 'bad_status' }, 400);
    await setGroupStatus(c.env.DB, id, status);
    c.executionCtx.waitUntil(checkNoGroup(c.env, now(), new URL(c.req.url).origin));
  }
  return c.json({ ok: true });
});

admin.delete('/groups/:id', async (c) => {
  const id = Number(c.req.param('id'));
  await deleteGroupImages(c.env, [id]);
  await c.env.DB.batch([c.env.DB.prepare('DELETE FROM qr_images WHERE group_id = ?').bind(id), c.env.DB.prepare('DELETE FROM groups WHERE id = ?').bind(id)]);
  c.executionCtx.waitUntil(checkNoGroup(c.env, now(), new URL(c.req.url).origin));
  return c.json({ ok: true });
});

/**
 * Upload: multipart with `url` (decoded in the browser with jsQR, or pasted as text) and an optional `file`
 * (the original screenshot). Without a file the code is stored as "added from a link" and nothing goes to R2.
 */
admin.post('/groups/:id/qr', async (c) => {
  const id = Number(c.req.param('id'));
  if (!(await getGroup(c.env.DB, id))) return c.json({ error: 'not_found' }, 404);
  const form = await c.req.formData();
  const r = resolveUpload(undefined, String(form.get('url') ?? ''));
  if (!r.ok) return c.json({ error: 'not_wechat_group' }, 400);
  const file = form.get('file');
  let image: { bytes: Uint8Array; type: string } | undefined;
  if (file instanceof File && file.size > 0) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const chk = checkImage(bytes);
    if (!chk.ok) return c.json({ error: 'bad_image', detail: chk.error }, 400);
    image = { bytes, type: chk.type };
  }
  const saved = await saveQr(c.env, { groupId: id, url: r.url, image, now: now() });
  c.executionCtx.waitUntil(checkNoGroup(c.env, now(), new URL(c.req.url).origin));
  return c.json({ ...saved, source: image ? 'image' : 'link' });
});

admin.get('/groups/:id/history', async (c) => {
  const rows = await c.env.DB.prepare('SELECT id, url, group_name, uploaded_at, expires_at, size, (r2_key IS NOT NULL) AS has_image FROM qr_images WHERE group_id = ? ORDER BY uploaded_at DESC LIMIT 20')
    .bind(Number(c.req.param('id')))
    .all();
  return c.json(rows.results);
});

/** Original screenshot, admin only. */
admin.get('/images/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT r2_key, content_type FROM qr_images WHERE id = ?').bind(Number(c.req.param('id'))).first<{ r2_key: string | null; content_type: string | null }>();
  if (!row?.r2_key) return c.json({ error: 'not_found' }, 404);
  const obj = await c.env.IMAGES.get(row.r2_key);
  if (!obj) return c.json({ error: 'not_found' }, 404);
  return c.body(obj.body, 200, { 'content-type': row.content_type ?? 'application/octet-stream', 'cache-control': 'private, max-age=3600' });
});

/** Re-rendered QR (same as /g/<slug>.png but for any group), for checking in the admin. */
admin.get('/groups/:id/qr.png', async (c) => {
  const g = await getGroup(c.env.DB, Number(c.req.param('id')));
  if (!g?.qr_url) return c.json({ error: 'not_found' }, 404);
  return c.body(qrPng(g.qr_url), 200, { 'content-type': 'image/png', 'cache-control': 'private, no-store' });
});

admin.get('/tokens', async (c) => {
  return c.json((await c.env.DB.prepare('SELECT id, name, scope, prefix, created_at, last_used_at FROM api_tokens ORDER BY id DESC').all()).results);
});

admin.post('/tokens', async (c) => {
  const { name, scope } = await c.req.json<{ name?: string; scope?: TokenScope }>();
  if (!name?.trim()) return c.json({ error: 'name_required' }, 400);
  if (scope !== 'read' && scope !== 'write') return c.json({ error: 'bad_scope' }, 400);
  return c.json(await createApiToken(c.env.DB, name.trim().slice(0, 60), scope, now()));
});

admin.delete('/tokens/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM api_tokens WHERE id = ?').bind(Number(c.req.param('id'))).run();
  return c.json({ ok: true });
});

admin.get('/settings', async (c) => {
  return c.json({
    channels: await channelStates(c.env),
    timezone: timeZone(c.env),
    reminder_hour: reminderHour(c.env),
    lang: c.env.LANG === 'en' ? 'en' : 'zh',
    origin: new URL(c.req.url).origin,
  });
});

admin.post('/settings/channels/:ch', async (c) => {
  const ch = c.req.param('ch') as Channel;
  if (!CHANNELS.includes(ch)) return c.json({ error: 'bad_channel' }, 400);
  const { enabled } = await c.req.json<{ enabled?: boolean }>();
  await setChannelEnabled(c.env.DB, ch, !!enabled);
  return c.json({ ok: true });
});

admin.post('/notify/test', async (c) => {
  const { channel } = await c.req.json<{ channel?: Channel }>().catch(() => ({ channel: undefined }));
  const zh = c.env.LANG !== 'en';
  const results = await notify(
    c.env,
    { title: zh ? 'qrlive 测试通知' : 'qrlive test notification', body: zh ? '如果你收到这条消息，提醒渠道已经配置好了。' : 'If you can read this, the channel works.', url: new URL(c.req.url).origin },
    channel && CHANNELS.includes(channel) ? [channel] : undefined,
  );
  return c.json({ results });
});

admin.post('/notify/digest', async (c) => {
  return c.json(await runDigest(c.env, now(), true, new URL(c.req.url).origin));
});

app.route('/admin/api', admin);

app.notFound(async (c) => {
  if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/admin/api/')) return c.json({ error: 'not_found' }, 404);
  return c.env.ASSETS.fetch(c.req.raw);
});

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: 'internal_error' }, 500);
});

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(scheduled(env, Date.now()));
  },
} satisfies ExportedHandler<Env>;

export type { LinkRow };
