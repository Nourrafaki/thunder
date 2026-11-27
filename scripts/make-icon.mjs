// Génère l'icône de Thunder (maquette de marque : ticket « Éclair » #FFC400 et éclair « Orage » sur carré arrondi
// #0E1116) en PNG 512×512
// et en ICO (PNG intégré 256×256), sans dépendance graphique : rastérisation avec suréchantillonnage.
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";

const OUT = process.argv[2] ?? "apps/pos-desktop/build-resources";

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) {
    c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
// Symbole (coordonnées de la maquette, boîte 64×64) : ticket au bord dentelé + éclair, ramené sur 100 et centré à 66 %.
const K = 66 / 64, O = 17;
const T = (x, y) => [O + x * K, O + y * K];
function arc(cx, cy, r, a0, a1, n = 10) {
  const pts = [];
  for (let i = 0; i <= n; i++) { const a = a0 + ((a1 - a0) * i) / n; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
  return pts;
}
const ticket = [
  [14, 4], [50, 4], ...arc(50, 10, 6, -Math.PI / 2, 0), [56, 60], [50, 56], [44, 60], [38, 56], [32, 60], [26, 56], [20, 60], [14, 56], [8, 60],
  [8, 10], ...arc(14, 10, 6, Math.PI, Math.PI * 1.5)
].map(([x, y]) => T(x, y));
const bolt = [[35, 11], [19, 34], [30, 34], [27, 51], [44, 27], [33, 27]].map(([x, y]) => T(x, y));
function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inRoundRect(x, y, r) {
  const m = 4, lo = m + r, hi = 100 - m - r;
  if (x < m || x > 100 - m || y < m || y > 100 - m) return false;
  const cx = Math.min(Math.max(x, lo), hi), cy = Math.min(Math.max(y, lo), hi);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
function render(size) {
  const buf = Buffer.alloc(size * size * 4);
  const S = 4; // suréchantillonnage 4×4
  const STORM = [14, 17, 22], BOLT = [255, 196, 0];
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    let bg = 0, tk = 0;
    for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
      const x = ((px + (sx + 0.5) / S) / size) * 100, y = ((py + (sy + 0.5) / S) / size) * 100;
      if (inRoundRect(x, y, 22)) { bg++; if (inPoly(x, y, ticket) && !inPoly(x, y, bolt)) tk++; }
    }
    const n = S * S, a = bg / n, f = bg ? tk / bg : 0;
    const i = (py * size + px) * 4;
    for (let c = 0; c < 3; c++) buf[i + c] = Math.round(STORM[c] + (BOLT[c] - STORM[c]) * f);
    buf[i + 3] = Math.round(a * 255);
  }
  return buf;
}
const p512 = png(512, render(512));
const p256 = png(256, render(256));
writeFileSync(`${OUT}/icon.png`, p512);
// ICO avec une image PNG 256×256 (format accepté par Windows Vista et suivants)
const hdr = Buffer.alloc(6); hdr.writeUInt16LE(0, 0); hdr.writeUInt16LE(1, 2); hdr.writeUInt16LE(1, 4);
const dir = Buffer.alloc(16); dir[0] = 0; dir[1] = 0; dir[2] = 0; dir[3] = 0; dir.writeUInt16LE(1, 4); dir.writeUInt16LE(32, 6); dir.writeUInt32LE(p256.length, 8); dir.writeUInt32LE(22, 12);
writeFileSync(`${OUT}/icon.ico`, Buffer.concat([hdr, dir, p256]));
console.log(`icônes écrites dans ${OUT}`);
