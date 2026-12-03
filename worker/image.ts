// Image type checks and server-side QR decoding (used by MCP uploads, where no browser is involved).
import jsQR from 'jsqr';
import jpeg from 'jpeg-js';
import { decodePng, type RgbaImage } from './png';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export type ImageType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

/** Sniff the real type from magic bytes; never trust the client's Content-Type alone. */
export function sniffImageType(b: Uint8Array): ImageType | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP') return 'image/webp';
  if (b.length >= 6 && String.fromCharCode(...b.subarray(0, 4)) === 'GIF8') return 'image/gif';
  return null;
}

export function checkImage(b: Uint8Array): { ok: true; type: ImageType } | { ok: false; error: string } {
  if (b.length === 0) return { ok: false, error: 'empty image' };
  if (b.length > MAX_IMAGE_BYTES) return { ok: false, error: 'image larger than 5 MB' };
  const type = sniffImageType(b);
  if (!type) return { ok: false, error: 'not a PNG/JPEG/WebP/GIF image' };
  return { ok: true, type };
}

/** Nearest-neighbour downscale so jsQR stays within the Worker CPU budget. */
function downscale(img: RgbaImage, maxSide: number): RgbaImage {
  const f = Math.max(img.width, img.height) / maxSide;
  if (f <= 1) return img;
  const w = Math.round(img.width / f);
  const h = Math.round(img.height / f);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, Math.floor(y * f));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.floor(x * f));
      const si = (sy * img.width + sx) * 4;
      out.set(img.data.subarray(si, si + 4), (y * w + x) * 4);
    }
  }
  return { width: w, height: h, data: out };
}

export function decodeImage(b: Uint8Array): RgbaImage {
  const type = sniffImageType(b);
  if (type === 'image/png') return decodePng(b);
  if (type === 'image/jpeg') {
    const j = jpeg.decode(b, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 256 });
    return { width: j.width, height: j.height, data: new Uint8ClampedArray(j.data.buffer, j.data.byteOffset, j.data.byteLength) };
  }
  throw new Error('server-side decoding supports PNG and JPEG only');
}

/** Return the QR text found in the image, or null. */
export function readQr(b: Uint8Array): string | null {
  const img = decodeImage(b);
  for (const side of [1000, 1600]) {
    const s = downscale(img, side);
    const r = jsQR(s.data, s.width, s.height, { inversionAttempts: 'attemptBoth' });
    if (r?.data) return r.data;
    if (side >= Math.max(img.width, img.height)) break;
  }
  return null;
}
