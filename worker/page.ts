import type { GroupRow, LinkRow } from './db';

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** Mobile page for /g/<slug>: current group QR + name, or an empty state. */
export function publicPage(link: LinkRow, g: GroupRow | null, acceptLanguage: string): string {
  const zh = !/^en/i.test(acceptLanguage.trim());
  const t = zh
    ? { hint: '长按识别二维码进群', empty: '暂时没有可加入的群', emptySub: '请稍后再来看看', expires: '有效期至' }
    : { hint: 'Long-press the QR code to join', empty: 'No group to join right now', emptySub: 'Please check back later', expires: 'Valid until' };
  const expires = g?.qr_expires_at ? new Date(g.qr_expires_at).toLocaleString(zh ? 'zh-CN' : 'en-US', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const body = g
    ? `<img class="qr" src="/g/${esc(link.slug)}.png?g=${g.id}" alt="QR" width="300" height="300">
       <h2>${esc(g.name)}</h2>
       <p class="hint">${t.hint}</p>
       <p class="meta">${t.expires} ${esc(expires)}</p>`
    : `<div class="empty">∅</div><h2>${t.empty}</h2><p class="hint">${t.emptySub}</p>`;
  return `<!doctype html><html lang="${zh ? 'zh-CN' : 'en'}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(link.name)}</title>
<style>
  :root{color-scheme:light dark}
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",sans-serif;background:#f3f5f4;color:#1b1f1d;display:flex;min-height:100vh;align-items:center;justify-content:center}
  .card{background:#fff;border-radius:20px;padding:28px 24px 22px;margin:16px;max-width:360px;width:100%;text-align:center;box-shadow:0 6px 24px rgba(0,0,0,.06)}
  h1{font-size:15px;font-weight:600;color:#6b726f;margin:0 0 14px}
  h2{font-size:20px;margin:14px 0 6px}
  .qr{width:100%;max-width:300px;height:auto;image-rendering:pixelated;border-radius:8px}
  .hint{color:#07a35a;margin:4px 0;font-weight:500}
  .meta{color:#8b928f;font-size:13px;margin:8px 0 0}
  .empty{font-size:64px;color:#c8cdca;margin:24px 0 0}
  @media (prefers-color-scheme:dark){body{background:#111413;color:#e8ece9}.card{background:#1b1f1d;box-shadow:none}.qr{background:#fff;padding:6px}}
</style></head><body><main class="card"><h1>${esc(link.name)}</h1>${body}</main></body></html>`;
}
