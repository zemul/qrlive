import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { checkImage, readQr, sniffImageType } from '../worker/image';
import { decodePng, placeholderPng, qrPng } from '../worker/png';

/** Decode with an independent PNG decoder (pngjs) + jsQR. */
function decodeWithPngjs(bytes: Uint8Array): string | null {
  const png = PNG.sync.read(Buffer.from(bytes));
  return jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data ?? null;
}

const LINKS = ['https://weixin.qq.com/g/AbCdEfGh123', 'https://weixin.qq.com/g/AQYAAP_x-very_LONG_group_id_1234567890abcdefABCDEF'];

describe('QR PNG round trip', () => {
  it.each(LINKS)('re-generated QR for %s decodes back to the same link', (link) => {
    const png = qrPng(link);
    expect(sniffImageType(png)).toBe('image/png');
    expect(decodeWithPngjs(png)).toBe(link);
  });
  it('our own PNG decoder agrees with pngjs', () => {
    const png = qrPng(LINKS[0]);
    const ours = decodePng(png);
    const ref = PNG.sync.read(Buffer.from(png));
    expect([ours.width, ours.height]).toEqual([ref.width, ref.height]);
    expect(Buffer.from(ours.data)).toEqual(ref.data);
  });
  it('server-side readQr decodes RGBA PNG screenshots (MCP upload path)', () => {
    // Re-encode as an RGBA PNG with filters via pngjs, padded like a phone screenshot.
    const src = PNG.sync.read(Buffer.from(qrPng(LINKS[0], 6)));
    const shot = new PNG({ width: 750, height: 1334 });
    shot.data.fill(255);
    for (let y = 0; y < src.height; y++)
      for (let x = 0; x < src.width; x++) src.data.copy(shot.data, ((y + 400) * 750 + x + 120) * 4, (y * src.width + x) * 4, (y * src.width + x) * 4 + 4);
    const bytes = new Uint8Array(PNG.sync.write(shot));
    expect(readQr(bytes)).toBe(LINKS[0]);
  });
  it('placeholder is a valid PNG with no QR', () => {
    const p = placeholderPng();
    expect(decodeWithPngjs(p)).toBeNull();
  });
});

describe('image checks', () => {
  it('rejects non-images and oversize files', () => {
    expect(checkImage(new TextEncoder().encode('<svg></svg>')).ok).toBe(false);
    expect(checkImage(new Uint8Array(0)).ok).toBe(false);
    const big = new Uint8Array(6 * 1024 * 1024);
    big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(checkImage(big).ok).toBe(false);
  });
  it('detects JPEG', () => {
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('image/jpeg');
  });
});
