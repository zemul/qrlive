// Minimal stateless MCP server over Streamable HTTP (JSON responses, no SSE).
// Spec: https://modelcontextprotocol.io/specification/2025-06-18/basic/transports
import { GROUP_STATUSES, displayStatus, pickGroup, type GroupStatus } from '../shared/rules';
import { resolveUpload } from '../shared/upload';
import type { TokenScope } from './auth';
import { checkNoGroup } from './cron';
import { dailySeries, getGroup, getLinkBySlug, getSetting, listGroups, listLinks, reorderGroups, saveQr, setGroupStatus, stats } from './db';
import type { Env } from './env';
import { checkImage, readQr } from './image';

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'qrlive', version: '0.1.0' };

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  write?: boolean;
  run: (env: Env, args: Record<string, unknown>, now: number, waitUntil: (p: Promise<unknown>) => void) => Promise<unknown>;
}

class ToolError extends Error {}

function str(args: Record<string, unknown>, k: string): string {
  const v = args[k];
  if (typeof v !== 'string' || !v) throw new ToolError(`"${k}" is required`);
  return v;
}

function int(args: Record<string, unknown>, k: string): number {
  const v = Number(args[k]);
  if (!Number.isInteger(v)) throw new ToolError(`"${k}" must be an integer`);
  return v;
}

async function linkOrThrow(env: Env, slug: string) {
  const l = await getLinkBySlug(env.DB, slug);
  if (!l) throw new ToolError(`live code "${slug}" not found`);
  return l;
}

function iso(ms: number | null): string | null {
  return ms == null ? null : new Date(ms).toISOString();
}

const TOOLS: Tool[] = [
  {
    name: 'list_links',
    description: 'List every live code (活码) with its groups: status, order, current QR link, expiry, and which group is being served now.',
    inputSchema: { type: 'object', properties: {} },
    async run(env, _a, now) {
      const [links, groups] = await Promise.all([listLinks(env.DB), listGroups(env.DB)]);
      return links.map((l) => {
        const gs = groups.filter((g) => g.link_id === l.id);
        const cur = pickGroup(gs, now);
        return {
          slug: l.slug,
          name: l.name,
          current_group_id: cur?.id ?? null,
          groups: gs.map((g) => ({
            id: g.id,
            name: g.name,
            position: g.position,
            status: displayStatus(g, now),
            stored_status: g.status,
            url: g.qr_url,
            source: g.qr_url ? (g.qr_has_image ? 'image' : 'link') : null,
            uploaded_at: iso(g.qr_uploaded_at),
            expires_at: iso(g.qr_expires_at),
          })),
        };
      });
    },
  },
  {
    name: 'get_stats',
    description: 'View statistics for a live code: per group views/fetches today, last 7 days, all time, plus a daily series.',
    inputSchema: {
      type: 'object',
      properties: { slug: { type: 'string' }, days: { type: 'integer', minimum: 1, maximum: 90, default: 14 } },
      required: ['slug'],
    },
    async run(env, a, now) {
      const l = await linkOrThrow(env, str(a, 'slug'));
      const days = Math.min(90, Math.max(1, Number(a.days ?? 14) || 14));
      const groups = await listGroups(env.DB, l.id);
      const rows = await stats(env, now, l.id);
      return {
        slug: l.slug,
        groups: rows.map((r) => ({ ...r, group_id: r.group_id || null, group_name: groups.find((g) => g.id === r.group_id)?.name ?? null })),
        daily: await dailySeries(env, l.id, now, days),
      };
    },
  },
  {
    name: 'set_group_status',
    description: 'Mark a group as full (已满), disabled (停用) or active (在用). Serving switches to the next usable group automatically.',
    inputSchema: {
      type: 'object',
      properties: { group_id: { type: 'integer' }, status: { type: 'string', enum: GROUP_STATUSES } },
      required: ['group_id', 'status'],
    },
    write: true,
    async run(env, a, now, waitUntil) {
      const id = int(a, 'group_id');
      const status = str(a, 'status') as GroupStatus;
      if (!GROUP_STATUSES.includes(status)) throw new ToolError('status must be active, full or disabled');
      if (!(await getGroup(env.DB, id))) throw new ToolError('group not found');
      await setGroupStatus(env.DB, id, status);
      waitUntil(checkNoGroup(env, now, (await getSetting(env.DB, 'admin_url')) ?? undefined));
      return { ok: true, group_id: id, status };
    },
  },
  {
    name: 'reorder_groups',
    description: 'Set the serving order of groups in a live code. group_ids must list every group of the live code, first = highest priority.',
    inputSchema: {
      type: 'object',
      properties: { slug: { type: 'string' }, group_ids: { type: 'array', items: { type: 'integer' } } },
      required: ['slug', 'group_ids'],
    },
    write: true,
    async run(env, a) {
      const l = await linkOrThrow(env, str(a, 'slug'));
      if (!Array.isArray(a.group_ids)) throw new ToolError('group_ids must be an array');
      const err = await reorderGroups(env.DB, l.id, a.group_ids.map(Number));
      if (err) throw new ToolError(err);
      return { ok: true };
    },
  },
  {
    name: 'upload_qr',
    description:
      'Set a new WeChat group QR for a group. Pass either `url` (the https://weixin.qq.com/g/... link, cheapest) or `image_base64` (PNG/JPEG screenshot, decoded on the server), or both (they must match). Only WeChat group links are accepted. Expires 7 days after upload.',
    inputSchema: {
      type: 'object',
      properties: {
        group_id: { type: 'integer' },
        url: { type: 'string', description: 'WeChat group link, https://weixin.qq.com/g/...' },
        image_base64: { type: 'string', description: 'PNG or JPEG bytes, base64 (data: URL prefix allowed). Large screenshots may exceed the free-plan CPU limit; prefer `url` or crop.' },
      },
      required: ['group_id'],
    },
    write: true,
    async run(env, a, now, waitUntil) {
      const id = int(a, 'group_id');
      if (!(await getGroup(env.DB, id))) throw new ToolError('group not found');
      const provided = typeof a.url === 'string' ? a.url : undefined;
      let image: { bytes: Uint8Array; type: string } | undefined;
      let decoded: string | null | undefined;
      if (typeof a.image_base64 === 'string' && a.image_base64) {
        const b64 = a.image_base64.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
        let bytes: Uint8Array;
        try {
          bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        } catch {
          throw new ToolError('image_base64 is not valid base64');
        }
        const chk = checkImage(bytes);
        if (!chk.ok) throw new ToolError(chk.error);
        try {
          decoded = readQr(bytes);
        } catch (e) {
          throw new ToolError(e instanceof Error ? e.message : String(e));
        }
        image = { bytes, type: chk.type };
      }
      const r = resolveUpload(decoded, provided);
      if (!r.ok) throw new ToolError(r.error);
      const saved = await saveQr(env, { groupId: id, url: r.url, image, now });
      waitUntil(checkNoGroup(env, now));
      return { ok: true, group_id: id, url: r.url, source: r.source, uploaded_at: iso(saved.uploaded_at), expires_at: iso(saved.expires_at) };
    },
  },
];

type JsonRpc = { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: Record<string, unknown> };

function rpcResult(id: JsonRpc['id'], result: unknown) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}
function rpcError(id: JsonRpc['id'], code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

async function handleOne(env: Env, scope: TokenScope, msg: JsonRpc, now: number, waitUntil: (p: Promise<unknown>) => void) {
  const visible = TOOLS.filter((t) => scope === 'write' || !t.write);
  switch (msg.method) {
    case 'initialize': {
      const requested = String(msg.params?.protocolVersion ?? '');
      return rpcResult(msg.id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: 'qrlive manages WeChat group live QR codes. Use list_links first to find slugs and group ids.',
      });
    }
    case 'ping':
      return rpcResult(msg.id, {});
    case 'tools/list':
      return rpcResult(msg.id, { tools: visible.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const name = String(msg.params?.name ?? '');
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return rpcError(msg.id, -32602, `unknown tool: ${name}`);
      if (tool.write && scope !== 'write') return rpcResult(msg.id, { isError: true, content: [{ type: 'text', text: 'this token is read-only' }] });
      try {
        const out = await tool.run(env, (msg.params?.arguments ?? {}) as Record<string, unknown>, now, waitUntil);
        return rpcResult(msg.id, { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: Array.isArray(out) ? { items: out } : out });
      } catch (e) {
        if (e instanceof ToolError) return rpcResult(msg.id, { isError: true, content: [{ type: 'text', text: e.message }] });
        throw e;
      }
    }
    default:
      return rpcError(msg.id, -32601, `method not found: ${msg.method}`);
  }
}

export async function handleMcp(req: Request, env: Env, scope: TokenScope, now: number, waitUntil: (p: Promise<unknown>) => void): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json(rpcError(null, -32700, 'parse error'), { status: 400 });
  }
  const batch = Array.isArray(body) ? (body as JsonRpc[]) : [body as JsonRpc];
  const out: unknown[] = [];
  for (const m of batch) {
    if (!m || typeof m !== 'object' || typeof m.method !== 'string') {
      out.push(rpcError(null, -32600, 'invalid request'));
      continue;
    }
    // Notifications (no id) get no response.
    if (m.id === undefined) continue;
    out.push(await handleOne(env, scope, m, now, waitUntil));
  }
  if (out.length === 0) return new Response(null, { status: 202 });
  return Response.json(Array.isArray(body) ? out : out[0]);
}
