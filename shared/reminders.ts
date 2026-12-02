import { formatRemaining, groupReminder, pickGroup, type GroupLike, type GroupReminder } from './rules';

export interface LinkWithGroups<G extends GroupLike = GroupLike> {
  id: number;
  slug: string;
  name: string;
  groups: G[];
}

export interface Digest {
  noGroup: { slug: string; name: string }[];
  groups: (GroupReminder & { slug: string; linkName: string })[];
}

/** Everything that needs attention today. Empty digest = nothing to send. */
export function collectDigest(links: LinkWithGroups[], now: number): Digest {
  const d: Digest = { noGroup: [], groups: [] };
  for (const l of links) {
    if (!pickGroup(l.groups, now)) d.noGroup.push({ slug: l.slug, name: l.name });
    for (const g of l.groups) {
      const r = groupReminder(g, now);
      if (r) d.groups.push({ ...r, slug: l.slug, linkName: l.name });
    }
  }
  return d;
}

export function digestIsEmpty(d: Digest): boolean {
  return d.noGroup.length === 0 && d.groups.length === 0;
}

export type Lang = 'zh' | 'en';

export function formatDigest(d: Digest, now: number, lang: Lang): { title: string; body: string } {
  const zh = lang === 'zh';
  const lines: string[] = [];
  for (const l of d.noGroup) lines.push(zh ? `⛔ 活码「${l.name}」(${l.slug}) 没有可用的群` : `⛔ Live code "${l.name}" (${l.slug}) has no usable group`);
  for (const g of d.groups) {
    const who = zh ? `「${g.linkName}」/ ${g.groupName}` : `"${g.linkName}" / ${g.groupName}`;
    if (g.kind === 'expired') lines.push(zh ? `❌ ${who}：群码已过期，请上传新码` : `❌ ${who}: QR code expired, upload a new one`);
    else if (g.kind === 'expiring')
      lines.push(zh ? `⏰ ${who}：群码 ${formatRemaining(g.expiresAt! - now, 'zh')}后过期` : `⏰ ${who}: QR code expires in ${formatRemaining(g.expiresAt! - now, 'en')}`);
    else lines.push(zh ? `📷 ${who}：还没有上传群码` : `📷 ${who}: no QR code uploaded yet`);
  }
  const n = d.noGroup.length + d.groups.length;
  return { title: zh ? `qrlive：${n} 项需要处理` : `qrlive: ${n} item(s) need attention`, body: lines.join('\n') };
}

export function formatNoGroupAlert(link: { slug: string; name: string }, lang: Lang): { title: string; body: string } {
  return lang === 'zh'
    ? { title: `qrlive：「${link.name}」没有可用的群`, body: `活码 ${link.slug} 下所有群都已满、停用或群码过期，现在没有群可以展示。请上传新群码或加一个新群。` }
    : { title: `qrlive: "${link.name}" has no usable group`, body: `Every group under ${link.slug} is full, disabled or expired. Upload a new QR code or add a group.` };
}
