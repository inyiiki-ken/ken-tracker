/**
 * QR code for a short text (a link), as one SVG path. Byte mode, error
 * correction M, versions 1 to 10 (up to 213 characters). No package needed.
 */

// Version 1..10, level M: [check words per block, [blocks, data words], ...].
const BLOCKS: { check: number; blocks: [number, number][] }[] = ([
  [10, [1, 16]], [16, [1, 28]], [26, [1, 44]], [18, [2, 32]], [24, [2, 43]],
  [16, [4, 27]], [18, [4, 31]], [22, [2, 38], [2, 39]], [22, [3, 36], [2, 37]], [26, [4, 43], [1, 44]],
] as [number, ...[number, number][]][]).map(([check, ...blocks]) => ({ check, blocks }));
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

const mul = (a: number, b: number) => {
  let z = 0;
  for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((b >>> i) & 1) * a; }
  return z;
};
function checkWords(data: number[], n: number): number[] {
  const gen = Array<number>(n).fill(0); gen[n - 1] = 1;
  for (let i = 0, root = 1; i < n; i++, root = mul(root, 2)) {
    for (let j = 0; j < n; j++) gen[j] = mul(gen[j], root) ^ (gen[j + 1] ?? 0);
  }
  const out = Array<number>(n).fill(0);
  for (const b of data) {
    const f = b ^ out.shift()!;
    out.push(0);
    gen.forEach((g, i) => { out[i] ^= mul(g, f); });
  }
  return out;
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** How hard a pattern is to scan (the standard's four rules). */
function penalty(m: boolean[][]): number {
  const n = m.length;
  let p = 0, dark = 0;
  for (const line of [...m, ...m.map((_, i) => m.map(r => r[i]))]) {
    for (let i = 0, run = 1; i < n; i++) {
      if (i + 1 < n && line[i + 1] === line[i]) run++;
      else { if (run >= 5) p += run - 2; run = 1; }
    }
    const s = line.map(v => (v ? '1' : '0')).join('');
    for (let i = 0; i + 11 <= n; i++) { const t = s.slice(i, i + 11); if (t === '10111010000' || t === '00001011101') p += 40; }
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (m[y][x]) dark++;
    if (x && y && m[y][x] === m[y - 1][x] && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x - 1]) p += 3;
  }
  return p + Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
}

export function qrMatrix(text: string): boolean[][] {
  const bytes = [...new TextEncoder().encode(text)];
  const capacity = (v: number) => BLOCKS[v - 1].blocks.reduce((s, [n, len]) => s + n * len, 0);
  let ver = 1;
  while (ver <= 10 && 4 + (ver < 10 ? 8 : 16) + bytes.length * 8 > capacity(ver) * 8) ver++;
  if (ver > 10) throw new Error('Too long for a QR code');

  let bits = '0100' + bytes.length.toString(2).padStart(ver < 10 ? 8 : 16, '0') + bytes.map(b => b.toString(2).padStart(8, '0')).join('');
  const room = capacity(ver) * 8;
  bits += '0'.repeat(Math.min(4, room - bits.length));
  bits += '0'.repeat((8 - (bits.length % 8)) % 8);
  const words = (bits.match(/.{8}/g) ?? []).map(b => parseInt(b, 2));
  for (let pad = 0xec; words.length < room / 8; pad ^= 0xec ^ 0x11) words.push(pad);

  const { check: nCheck, blocks: groups } = BLOCKS[ver - 1];
  const data: number[][] = [];
  let at = 0;
  for (const [count, len] of groups) for (let i = 0; i < count; i++) { data.push(words.slice(at, at + len)); at += len; }
  const check = data.map(d => checkWords(d, nCheck));
  const stream: number[] = [];
  for (let i = 0; i < Math.max(...data.map(d => d.length)); i++) for (const d of data) if (i < d.length) stream.push(d[i]);
  for (let i = 0; i < nCheck; i++) for (const c of check) stream.push(c[i]);

  const n = ver * 4 + 17;
  const m = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const fixed = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const put = (x: number, y: number, v: boolean) => { if (x >= 0 && y >= 0 && x < n && y < n) { m[y][x] = v; fixed[y][x] = true; } };
  for (let i = 0; i < n; i++) { put(6, i, i % 2 === 0); put(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)); put(cx + dx, cy + dy, d !== 2 && d !== 4); }
  }
  const al = ALIGN[ver - 1];
  for (const cy of al) for (const cx of al) {
    if ((cx === 6 && cy === 6) || (cx === 6 && cy === n - 7) || (cx === n - 7 && cy === 6)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) put(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  const format = (mask: number) => {
    let rem = mask; // level M = 00
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const f = ((mask << 10) | rem) ^ 0x5412;
    const bit = (i: number) => ((f >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) put(8, i, bit(i));
    put(8, 7, bit(6)); put(8, 8, bit(7)); put(7, 8, bit(8));
    for (let i = 9; i < 15; i++) put(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) put(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) put(8, n - 15 + i, bit(i));
    put(8, n - 8, true);
  };
  format(0);
  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const v = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) { const on = ((v >>> i) & 1) === 1; const a = n - 11 + (i % 3), b = Math.floor(i / 3); put(a, b, on); put(b, a, on); }
  }
  let k = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < n; v++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? n - 1 - v : v;
      if (!fixed[y][x] && k < stream.length * 8) { m[y][x] = ((stream[k >>> 3] >>> (7 - (k & 7))) & 1) === 1; k++; }
    }
  }
  const flip = (mask: number) => { for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fixed[y][x] && MASKS[mask](x, y)) m[y][x] = !m[y][x]; };
  let best = 0, low = Infinity;
  for (let i = 0; i < 8; i++) { flip(i); format(i); const p = penalty(m); if (p < low) { low = p; best = i; } flip(i); }
  flip(best); format(best);
  return m;
}

/** The dark squares as one SVG path, on a grid of `n` by `n`. */
export function qrPath(text: string): { n: number; path: string } {
  const m = qrMatrix(text);
  return { n: m.length, path: m.map((row, y) => row.map((v, x) => (v ? `M${x} ${y}h1v1h-1z` : '')).join('')).join('') };
}
