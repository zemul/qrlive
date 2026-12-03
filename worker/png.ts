// Minimal PNG encode/decode in pure JS (no Node/DOM APIs) so it runs inside a Worker.
import { unzlibSync, zlibSync } from 'fflate';
import { encode as encodeQr } from 'uqr';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

const SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

/** Encode an 8-bit grayscale image (one byte per pixel) as PNG. */
export function encodeGrayPng(width: number, height: number, pixels: Uint8Array): Uint8Array<ArrayBuffer> {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  const raw = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0; // filter: none
    raw.set(pixels.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }
  const parts = [SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', zlibSync(raw, { level: 9 })), chunk('IEND', new Uint8Array(0))];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** Render text as a QR code PNG. `scale` = pixels per module, `margin` = quiet-zone modules. */
export function qrPng(text: string, scale = 10, margin = 4): Uint8Array<ArrayBuffer> {
  const qr = encodeQr(text, { ecc: 'M', border: 0 });
  const n = qr.size;
  const size = (n + margin * 2) * scale;
  const px = new Uint8Array(size * size).fill(255);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (!qr.data[y][x]) continue;
      for (let dy = 0; dy < scale; dy++) {
        const row = ((y + margin) * scale + dy) * size + (x + margin) * scale;
        px.fill(0, row, row + scale);
      }
    }
  }
  return encodeGrayPng(size, size, px);
}

/** Placeholder shown when no group is available: a light grey tile with a dashed border. */
export function placeholderPng(size = 330): Uint8Array<ArrayBuffer> {
  const px = new Uint8Array(size * size).fill(242);
  for (let i = 0; i < size; i++) {
    const on = Math.floor(i / 10) % 2 === 0 ? 200 : 242;
    for (let t = 0; t < 3; t++) {
      px[t * size + i] = on;
      px[(size - 1 - t) * size + i] = on;
      px[i * size + t] = on;
      px[i * size + size - 1 - t] = on;
    }
  }
  return encodeGrayPng(size, size, px);
}

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** Decode a non-interlaced 8-bit PNG (gray, gray+alpha, RGB, RGBA, palette) into RGBA. */
export function decodePng(bytes: Uint8Array): RgbaImage {
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIGNATURE[i]) throw new Error('not a PNG');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (off < bytes.length) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(...bytes.subarray(off + 4, off + 8));
    const data = bytes.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = dv.getUint32(off + 8);
      height = dv.getUint32(off + 12);
      depth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (depth !== 8 || interlace !== 0) throw new Error('unsupported PNG (need 8-bit, non-interlaced)');
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colorType];
  if (!channels) throw new Error('unsupported PNG color type');
  const joined = new Uint8Array(idat.reduce((n, d) => n + d.length, 0));
  let p = 0;
  for (const d of idat) {
    joined.set(d, p);
    p += d.length;
  }
  const raw = unzlibSync(joined);
  const stride = width * channels;
  const cur = new Uint8Array(stride);
  const prev = new Uint8Array(stride);
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const base = y * (stride + 1);
    const filter = raw[base];
    for (let i = 0; i < stride; i++) {
      const x = raw[base + 1 + i];
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v: number;
      switch (filter) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: {
          const pp = a + b - c;
          const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: throw new Error('bad PNG filter');
      }
      cur[i] = v & 0xff;
    }
    for (let xPix = 0; xPix < width; xPix++) {
      const o = (y * width + xPix) * 4;
      const s = xPix * channels;
      if (colorType === 0) out.set([cur[s], cur[s], cur[s], 255], o);
      else if (colorType === 4) out.set([cur[s], cur[s], cur[s], cur[s + 1]], o);
      else if (colorType === 2) out.set([cur[s], cur[s + 1], cur[s + 2], 255], o);
      else if (colorType === 6) out.set([cur[s], cur[s + 1], cur[s + 2], cur[s + 3]], o);
      else {
        const idx = cur[s];
        const pl = palette!;
        out.set([pl[idx * 3], pl[idx * 3 + 1], pl[idx * 3 + 2], trns && idx < trns.length ? trns[idx] : 255], o);
      }
    }
    prev.set(cur);
  }
  return { width, height, data: out };
}
