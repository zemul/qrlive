// Generate a phone-sized "screenshot" containing a QR code, for local testing.
// Usage: node scripts/fake-qr-screenshot.mjs <text> <out.png>
import { writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { encode } from 'uqr';

const [text, out] = process.argv.slice(2);
if (!text || !out) {
  console.error('usage: node scripts/fake-qr-screenshot.mjs <text> <out.png>');
  process.exit(1);
}
const W = 750, H = 1334, scale = 9;
const png = new PNG({ width: W, height: H });
const set = (x, y, [r, g, b]) => {
  const i = (y * W + x) * 4;
  png.data[i] = r; png.data[i + 1] = g; png.data[i + 2] = b; png.data[i + 3] = 255;
};
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) set(x, y, y < 120 ? [237, 237, 237] : [246, 246, 246]);
// white card
for (let y = 250; y < 1100; y++) for (let x = 60; x < W - 60; x++) set(x, y, [255, 255, 255]);
// avatar block + fake title bar
for (let y = 300; y < 380; y++) for (let x = 110; x < 190; x++) set(x, y, [7, 193, 96]);
for (let y = 320; y < 340; y++) for (let x = 210; x < 470; x++) set(x, y, [60, 60, 60]);
const qr = encode(text, { ecc: 'M', border: 0 });
const size = qr.size * scale;
const ox = Math.floor((W - size) / 2), oy = 440;
for (let y = 0; y < qr.size; y++)
  for (let x = 0; x < qr.size; x++)
    if (qr.data[y][x]) for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) set(ox + x * scale + dx, oy + y * scale + dy, [20, 20, 20]);
writeFileSync(out, PNG.sync.write(png));
console.log(`${out}: ${text}`);
