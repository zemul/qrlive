// Helpers for the three ways to add a group QR: image (file / paste / drag-drop), or a pasted link.
import { parseWechatGroupUrl } from './rules';

/**
 * Find a WeChat group link inside pasted text (e.g. "Join us: https://weixin.qq.com/g/AbCd… ").
 * The match must stand on its own: no look-alike host prefix, and no query/fragment/extra path after it.
 * The result is normalized and validated by `parseWechatGroupUrl`.
 */
const IN_TEXT_RE = /(?:^|[\s"'<>()[\]{}（【「《“‘：:，,。;；、！!？])(https?:\/\/weixin\.qq\.com\/g\/[A-Za-z0-9_-]+\/?)(?=$|[\s"'<>()[\]{}）】」》”’，。、；：！？,;!])/;

export function findWechatGroupUrl(text: string): string | null {
  const m = IN_TEXT_RE.exec(text);
  return m ? parseWechatGroupUrl(m[1]) : null;
}

interface ItemLike {
  kind: string;
  type: string;
  getAsFile(): File | null;
}

/** First image in a paste / drop DataTransfer (items or files). */
export function pickImageFile(items: ArrayLike<ItemLike> | null | undefined, files?: ArrayLike<File> | null): File | null {
  for (const it of Array.from(items ?? [])) {
    if (it.kind === 'file' && it.type.startsWith('image/')) {
      const f = it.getAsFile();
      if (f) return f;
    }
  }
  for (const f of Array.from(files ?? [])) if (f.type.startsWith('image/')) return f;
  return null;
}

export type UploadResolution = { ok: true; url: string; source: 'image' | 'link' } | { ok: false; error: string };

/**
 * Decide which link to store.
 * - `decoded`: text read from the image's QR code (undefined = no image given, null = image had no QR).
 * - `provided`: link pasted by the user / passed to MCP.
 * Both paths go through the same WeChat group check; when both are present they must agree.
 */
export function resolveUpload(decoded: string | null | undefined, provided: string | null | undefined): UploadResolution {
  const hasImage = decoded !== undefined;
  const hasLink = !!provided?.trim();
  if (!hasImage && !hasLink) return { ok: false, error: 'an image or a link is required' };
  let fromImage: string | null = null;
  if (hasImage) {
    if (decoded === null) return { ok: false, error: 'no QR code found in the image' };
    fromImage = parseWechatGroupUrl(decoded);
    if (!fromImage) return { ok: false, error: `not a WeChat group QR code (decoded: ${decoded.slice(0, 100)})` };
  }
  let fromLink: string | null = null;
  if (hasLink) {
    fromLink = parseWechatGroupUrl(provided!) ?? findWechatGroupUrl(provided!);
    if (!fromLink) return { ok: false, error: 'not a WeChat group link (expected https://weixin.qq.com/g/...)' };
  }
  if (fromImage && fromLink && fromImage !== fromLink) return { ok: false, error: 'the link does not match the QR code in the image' };
  return { ok: true, url: (fromImage ?? fromLink)!, source: fromImage ? 'image' : 'link' };
}
