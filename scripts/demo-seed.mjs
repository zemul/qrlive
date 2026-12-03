// Print SQL that fills a local D1 with fictional demo data (used for README screenshots).
// Usage: node scripts/demo-seed.mjs [zh|en] > /tmp/seed.sql && npx wrangler d1 execute DB --local --file /tmp/seed.sql
const lang = process.argv[2] === 'en' ? 'en' : 'zh';
const now = Date.now();
const H = 3600_000, D = 24 * H;
const names = lang === 'zh'
  ? { a: 'AI 订阅交流群', g: (n) => `AI 交流 ${n} 群`, b: '周末读书会', bg: (n) => `读书会 ${n} 群` }
  : { a: 'AI Subscriptions', g: (n) => `AI Chat #${n}`, b: 'Weekend Book Club', bg: (n) => `Book Club #${n}` };
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const sql = [
  'DELETE FROM daily_views; DELETE FROM qr_images; DELETE FROM groups; DELETE FROM links;',
  `INSERT INTO links (id, slug, name, created_at) VALUES (1, 'ai', ${q(names.a)}, ${now - 40 * D}), (2, 'book', ${q(names.b)}, ${now - 20 * D});`,
];
const groups = [
  // id, link, name, status, position, uploadedAgo (null = none)
  [1, 1, names.g(1), 'full', 0, 3 * D],
  [2, 1, names.g(2), 'active', 1, 2 * D - 3 * H],
  [3, 1, names.g(3), 'active', 2, 6 * D + 6 * H],
  [4, 1, names.g(4), 'active', 3, null],
  [5, 2, names.bg(1), 'active', 0, 9 * D],
  [6, 2, names.bg(2), 'disabled', 1, 12 * D],
];
for (const [id, link, name, status, pos, ago] of groups) {
  sql.push(`INSERT INTO groups (id, link_id, name, status, position, created_at) VALUES (${id}, ${link}, ${q(name)}, '${status}', ${pos}, ${now - 30 * D});`);
  if (ago != null) {
    const up = now - ago;
    // group 3 was added from a pasted link (no screenshot in R2); the others from screenshots
    const r2 = id === 3 ? 'NULL' : `'demo/${id}.png'`;
    sql.push(`INSERT INTO qr_images (id, group_id, url, group_name, uploaded_at, expires_at, r2_key, content_type) VALUES (${id}, ${id}, 'https://weixin.qq.com/g/Demo${id}AbCdEfGhIjK', ${q(name)}, ${up}, ${up + 7 * D}, ${r2}, 'image/png');`);
    sql.push(`UPDATE groups SET current_qr_id = ${id} WHERE id = ${id};`);
  }
}
const fmt = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
const views = { 1: [41, 38, 52, 47, 0, 0, 0], 2: [0, 0, 0, 12, 63, 58, 37], 5: [9, 6, 8, 4, 0, 0, 0] };
for (const [gid, arr] of Object.entries(views)) {
  const link = Number(gid) === 5 ? 2 : 1;
  arr.forEach((v, i) => {
    if (v) sql.push(`INSERT INTO daily_views (link_id, group_id, day, views, fetches) VALUES (${link}, ${gid}, '${fmt(now - (6 - i) * D)}', ${v}, ${v * 3 + 5});`);
  });
}
sql.push(`INSERT INTO daily_views (link_id, group_id, day, views, fetches) VALUES (1, 1, '${fmt(now - 30 * D)}', 812, 2400);`);
console.log(sql.join('\n'));
