// Turns the packed map data into textures and geometry. Runs inside a worker (world.worker.js),
// or on the main thread when the browser cannot draw on an OffscreenCanvas in a worker.
import earcut from '../vendor/earcut.js';

export const T = 10240, NX = 8, NY = 16, HX = NX * T / 2, HZ = NY * T / 2;
export const LEVEL_SIZE = [40960, 20480, 10240, 5120, 2560, 1280];
const OW = NX * 64 + 1, OH = NY * 64 + 1, OS = 160;      // overview heights: 160 m posts

async function inflate(buf) {
  if (typeof DecompressionStream !== 'undefined') {
    try { return new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer()); } catch (e) { /* fall through */ }
  }
  return (await import('../vendor/fflate.js')).unzlibSync(new Uint8Array(buf));
}
async function get(url, kind) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status); return await r[kind](); }
    catch (e) { if (i >= 3) throw e; await new Promise(f => setTimeout(f, 500 * 2 ** i)); }
  }
}
async function unpack(url) {                                // {"z": base64 of a zlib stream}
  const s = atob((await get(url, 'json')).z), a = new Uint8Array(s.length); for (let i = 0; i < a.length; i++) a[i] = s.charCodeAt(i); return inflate(a);
}
function sections(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset), n = dv.getUint32(0, true), out = [];
  let o = 4 + n * 4; o += (4 - o % 4) % 4;
  for (let i = 0; i < n; i++) { const l = dv.getUint32(4 + i * 4, true); out.push(u8.subarray(o, o + l)); o += l + (4 - l % 4) % 4; }
  return out;
}
const u16 = s => { const n = s.length >> 1, a = new Uint16Array(n); for (let i = 0; i < n; i++) a[i] = s[i] | s[n + i] << 8; return a; };
const i16 = s => new Int16Array(u16(s).buffer);
function heights(s, w) { const d = i16(s), a = new Float32Array(d.length); for (let i = 0; i < d.length; i += w) { let v = 0; for (let j = 0; j < w; j++) { v = (v + d[i + j]) & 65535; a[i + j] = v / 20 - 500; } } return a; }
function polys(ns, sx, sz, unit) {
  const n = ns.length, off = new Uint32Array(n + 1), dx = i16(sx), dz = i16(sz), xy = new Float32Array(dx.length * 2);
  let k = 0;
  for (let i = 0; i < n; i++) { off[i] = k; let x = 0, z = 0; for (let j = 0; j < ns[i]; j++, k++) { x += dx[k]; z += dz[k]; xy[k * 2] = x * unit; xy[k * 2 + 1] = z * unit; } }
  off[n] = k; return { n, off, xy };
}

// roof colour from the satellite pixel, minus the green that leaks in from trees next to the house
function roofRgb(c) { let r = (c >> 11) * 8 + 8, g = (c >> 5 & 63) * 4 + 8, b = (c & 31) * 8 + 8; g = Math.min(g, (r * 1.15 + b) / 2.1); const m = (r + g + b) / 3, k = r > m * 1.16 ? .95 : .5; return [r, g, b].map(v => m + (v - m) * k | 0); }

export class WorldCore {
  constructor(base) { this.base = base; this.tiles = new Map(); this.busy = new Map(); }

  async init(opt) {
    Object.assign(this, opt);                              // sun: [x,z] shadow metres per metre of height, night, texSize
    const [h, s] = await Promise.all([unpack(this.base + 'heights.json'), unpack(this.base + 'special.json')]);
    const hs = sections(h); this.over = heights(hs[0], OW); this.far = heights(hs[1], 257);
    const p = sections(s), pos = new Int32Array(p[0].slice().buffer), g = polys(p[6], p[7], p[8], .1);
    this.sp = { n: g.n, off: g.off, xy: g.xy, pos, g: u16(p[1]), h: u16(p[2]), m: u16(p[3]), c: u16(p[4]), st: p[5] };
    return { over: this.over, far: this.far };
  }
  configure(opt) { Object.assign(this, opt); }

  overAt(x, z) {
    const fx = Math.min(Math.max((x + HX) / OS, 0), OW - 1.001), fz = Math.min(Math.max((z + HZ) / OS, 0), OH - 1.001), i = fx | 0, j = fz | 0, u = fx - i, v = fz - j, k = j * OW + i, a = this.over;
    return (a[k] * (1 - u) + a[k + 1] * u) * (1 - v) + (a[k + OW] * (1 - u) + a[k + OW + 1] * u) * v;
  }

  // ---- one 10.24 km tile: heights, satellite image, buildings, roads
  tile(i, j) {
    const key = i + '_' + j; let t = this.tiles.get(key);
    if (t) { this.tiles.delete(key); this.tiles.set(key, t); return Promise.resolve(t); }
    let p = this.busy.get(key);
    if (!p) {
      p = this.load(i, j).then(t => { this.tiles.set(key, t); this.busy.delete(key); while (this.tiles.size > (this.keep || 7)) { const k = this.tiles.keys().next().value; this.tiles.get(k).img.close?.(); this.tiles.delete(k); } return t; }, e => { this.busy.delete(key); throw e; });
      this.busy.set(key, p);
    }
    return p;
  }
  async load(i, j) {
    const [b, img] = await Promise.all([unpack(`${this.base}t/${i}_${j}.json`), get(`${this.base}t/${i}_${j}.webp`, 'blob').then(b => createImageBitmap(b))]);
    const s = sections(b), t = { i, j, img, ox: (i + .5) * T - HX, oz: (j + .5) * T - HZ };
    t.h = heights(s[0], 257);
    const g = polys(s[4], s[5], s[6], .2), H = u16(s[1]);
    t.b = { n: g.n, off: g.off, xy: g.xy, h: H, c: u16(s[2]), st: s[3], cx: new Float32Array(g.n), cz: new Float32Array(g.n), r: new Float32Array(g.n) };
    for (let k = 0; k < g.n; k++) {
      let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (let v = g.off[k]; v < g.off[k + 1]; v++) { const x = g.xy[v * 2], z = g.xy[v * 2 + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; }
      t.b.cx[k] = (x0 + x1) / 2; t.b.cz[k] = (z0 + z1) / 2; t.b.r[k] = Math.hypot(x1 - x0, z1 - z0) / 2;
    }
    const r = polys(s[8], s[9], s[10], .25); r.cls = s[7]; t.r = r; t.ap = polys(s[11], s[12], s[13], .5);
    return t;
  }
  hAt(t, x, z) {                                          // x,z relative to the tile centre
    const fx = Math.min(Math.max((x + T / 2) / 40, 0), 255.999), fz = Math.min(Math.max((z + T / 2) / 40, 0), 255.999), i = fx | 0, j = fz | 0, u = fx - i, v = fz - j, k = j * 257 + i, a = t.h;
    return (a[k] * (1 - u) + a[k + 1] * u) * (1 - v) + (a[k + 257] * (1 - u) + a[k + 258] * u) * v;
  }

  // ---- terrain
  async terrain(lv, x, y) {
    const size = LEVEL_SIZE[lv], n = lv === 5 ? 32 : 64, ox = (x + .5) * size - HX, oz = (y + .5) * size - HZ;
    let t = null, H, bmp = null;
    if (lv < 2) {
      H = (i, j) => this.overAt(ox - size / 2 + i * size / n, oz - size / 2 + j * size / n);
      if (lv === 1) bmp = await createImageBitmap(await get(`${this.base}img/1_${x}_${y}.webp`, 'blob'));
    } else {
      const f = 1 << (lv - 2); t = await this.tile(x / f | 0, y / f | 0);
      const st = size / n / 40, a = (x % f) * size / 40, b = (y % f) * size / 40;
      H = (i, j) => { const ii = a + i * st, jj = b + j * st; if (ii >= 0 && jj >= 0 && ii <= 256 && jj <= 256) return t.h[jj * 257 + ii]; return this.overAt(ox - size / 2 + i * size / n, oz - size / 2 + j * size / n); };
      bmp = lv === 2 ? await createImageBitmap(t.img) : await this.bake(t, lv, x, y, ox, oz, size);
    }
    // grid with a skirt ring that hides cracks between levels of detail
    const m = n + 3, pos = new Float32Array(m * m * 3), nor = new Int8Array(m * m * 4), st = size / n, drop = size * .012 + 6; let lo = 1e9, hi = -1e9;
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
      const gi = Math.min(Math.max(i - 1, 0), n), gj = Math.min(Math.max(j - 1, 0), n), k = j * m + i, h = H(gi, gj), sk = i === 0 || j === 0 || i === m - 1 || j === m - 1;
      pos[k * 3] = gi * st - size / 2; pos[k * 3 + 1] = h - (sk ? drop : 0); pos[k * 3 + 2] = gj * st - size / 2; if (h < lo) lo = h; if (h > hi) hi = h;
      const dx = (H(Math.min(gi + 1, n), gj) - H(Math.max(gi - 1, 0), gj)) / ((Math.min(gi + 1, n) - Math.max(gi - 1, 0)) * st), dz = (H(gi, Math.min(gj + 1, n)) - H(gi, Math.max(gj - 1, 0))) / ((Math.min(gj + 1, n) - Math.max(gj - 1, 0)) * st), l = 127 / Math.hypot(dx, 1, dz);
      nor[k * 4] = -dx * l; nor[k * 4 + 1] = l; nor[k * 4 + 2] = -dz * l;
    }
    return { pos, nor, bmp, ox, oz, lo: lo - drop, hi, h: lv === 2 ? t.h.slice() : null };
  }

  // Satellite crop, sharpened with real roads, cast shadows and building footprints
  async bake(t, lv, x, y, ox, oz, size) {
    const N = this.texSize || 1024, c = this.canvas && this.canvas.width === N ? this.canvas : (this.canvas = this.makeCanvas(N)), g = c.getContext('2d', { alpha: false }), k = N / size;
    const px = (ox - size / 2 - (t.ox - T / 2)) / 10, pz = (oz - size / 2 - (t.oz - T / 2)) / 10, w = size / 10;
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(t.img, px, pz, w, w, 0, 0, N, N);
    g.setTransform(k, 0, 0, k, (t.ox - ox + size / 2) * k, (t.oz - oz + size / 2) * k);
    const lx = ox - t.ox, lz = oz - t.oz, hs = size / 2 + 12, R = t.r, P = {};
    for (let i = 0; i < R.n; i++) {
      const cl = R.cls[i]; if (lv === 3 && cl > 6 && cl !== 10) continue;
      let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (let v = R.off[i]; v < R.off[i + 1]; v++) { const a = R.xy[v * 2], b = R.xy[v * 2 + 1]; if (a < x0) x0 = a; if (a > x1) x1 = a; if (b < z0) z0 = b; if (b > z1) z1 = b; }
      if (x1 < lx - hs || x0 > lx + hs || z1 < lz - hs || z0 > lz + hs) continue;
      const L = P[cl] || (P[cl] = []); if (!L.length || L.k > 160) { L.push(new Path2D()); L.k = 0; } const p = L[L.length - 1]; L.k += R.off[i + 1] - R.off[i]; for (let v = R.off[i]; v < R.off[i + 1]; v++) v === R.off[i] ? p.moveTo(R.xy[v * 2], R.xy[v * 2 + 1]) : p.lineTo(R.xy[v * 2], R.xy[v * 2 + 1]);
    }
    g.lineJoin = g.lineCap = 'round';
    if (t.ap.n) { g.fillStyle = '#8b8d8c'; const p = new Path2D(); for (let i = 0; i < t.ap.n; i++) { for (let v = t.ap.off[i]; v < t.ap.off[i + 1]; v++) v === t.ap.off[i] ? p.moveTo(t.ap.xy[v * 2], t.ap.xy[v * 2 + 1]) : p.lineTo(t.ap.xy[v * 2], t.ap.xy[v * 2 + 1]); p.closePath(); } g.fill(p); }
    const line = (cl, w, col, a, dash) => { if (!P[cl]) return; g.globalAlpha = a; g.strokeStyle = col; g.lineWidth = Math.max(w, .9 / k); g.setLineDash(dash || []); for (const p of P[cl]) g.stroke(p); };
    line(10, 24, '#64676a', .95); if (lv === 5) line(10, .7, '#d8b13a', .9);
    line(8, 3.4, '#b7a581', .55); line(9, 5, '#6a5f55', .8); if (lv === 5) line(9, 2, '#8f8a84', .9, [1.4, 1.4]);
    line(7, 4.6, '#807e78', .6); line(6, 7, '#74736f', .82);
    for (const [cl, w] of [[5, 9.5], [4, 11], [3, 12.5], [2, 13], [1, 15.5]]) {
      if (lv >= 4) { line(cl, w + 3.4, cl < 3 ? '#a59c86' : '#a7a297', .55); }
      line(cl, w, '#5e6064', .95);
      if (lv === 5) { if (cl < 4) { line(cl, w - 1, '#c9cac6', .8); line(cl, w - 2, '#595b5f', 1); } line(cl, .5, '#e9e9e4', .75, cl < 4 ? [6, 10] : [4, 7]); }
    }
    g.setLineDash([]); g.globalAlpha = 1;
    // cast shadows: each footprint swept along the sun's ground vector, painted solid on a separate layer and blended once,
    // so overlapping shadows do not darken twice
    const B = t.b, S = this.sp, list = [];
    for (let i = 0; i < B.n; i++) { const q = hs + B.r[i] + (this.sun ? B.h[i] * .25 : 0); if (Math.abs(B.cx[i] - lx) < q && Math.abs(B.cz[i] - lz) < q) list.push([B.xy, B.off[i], B.off[i + 1], 0, 0, B.h[i] / 10, B.c[i], 0]); }
    for (let i = 0; i < S.n; i++) { const dx = S.pos[i * 2] - t.ox, dz = S.pos[i * 2 + 1] - t.oz; if (Math.abs(dx - lx) < hs + 500 && Math.abs(dz - lz) < hs + 500) list.push([S.xy, S.off[i], S.off[i + 1], dx, dz, S.h[i] / 10, S.c[i], S.m[i] > 20]); }
    if (this.sun) {
      const [ux, uz] = this.sun, sc = this.shade && this.shade.width === N ? this.shade : (this.shade = this.makeCanvas(N)), q = sc.getContext('2d'); q.setTransform(1, 0, 0, 1, 0, 0); q.clearRect(0, 0, N, N); q.setTransform(g.getTransform()); q.fillStyle = '#0c1220'; q.beginPath(); let k = 0;
      const min = lv === 3 ? 13 : lv === 4 ? 5 : 0;
      for (const [xy, a, b, dx, dz, h] of list) {
        if (h < min) continue; const sx = ux * h, sz = uz * h;
        for (let v = a; v < b; v++) { const n = v + 1 < b ? v + 1 : a, ax = xy[v * 2] + dx, az = xy[v * 2 + 1] + dz, bx = xy[n * 2] + dx, bz = xy[n * 2 + 1] + dz; if ((bx - ax) * sz - (bz - az) * sx > 0) { q.moveTo(ax, az); q.lineTo(bx, bz); q.lineTo(bx + sx, bz + sz); q.lineTo(ax + sx, az + sz); k++; } }
        for (let v = a; v < b; v++) v === a ? q.moveTo(xy[v * 2] + dx + sx, xy[v * 2 + 1] + dz + sz) : q.lineTo(xy[v * 2] + dx + sx, xy[v * 2 + 1] + dz + sz); if (++k > 40) { q.fill(); q.beginPath(); k = 0; }
      }
      q.fill(); g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = .5; g.drawImage(sc, 0, 0); g.restore();
    }
    g.globalAlpha = .88; const G = new Map();
    for (const l of list) { if (l[7]) continue; const c = l[6] & 0xE79C; (G.get(c) || G.set(c, []).get(c)).push(l); }
    for (const [c, l] of G) { const [r, e, b] = roofRgb(c); g.fillStyle = `rgb(${r},${e},${b})`; let k = 0; g.beginPath(); for (const [xy, a, b, dx, dz] of l) { for (let v = a; v < b; v++) v === a ? g.moveTo(xy[v * 2] + dx, xy[v * 2 + 1] + dz) : g.lineTo(xy[v * 2] + dx, xy[v * 2 + 1] + dz); g.closePath(); if (++k > 30) { g.fill(); g.beginPath(); k = 0; } } g.fill(); }
    g.globalAlpha = 1;
    return c.transferToImageBitmap ? c.transferToImageBitmap() : createImageBitmap(c);
  }
  makeCanvas(n) { if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(n, n); const c = document.createElement('canvas'); c.width = c.height = n; return c; }

  // ---- building geometry
  async buildings(x, y, min = 0) {                        // one 2.56 km cell; min > 0 keeps only the prominent buildings, for far cells
    const t = await this.tile(x >> 2, y >> 2), ox = (x + .5) * 2560 - HX - t.ox, oz = (y + .5) * 2560 - HZ - t.oz, B = t.b, m = new Mesher(), cuts = [0, 0, 0, 0], thr = [500, 230, 95, 0]; let ci = 0, base = 1e9, any = false;
    const list = []; for (let i = 0; i < B.n; i++) if (Math.abs(B.cx[i] - ox) <= 1280 && Math.abs(B.cz[i] - oz) <= 1280) { list.push(i); const g = this.hAt(t, B.cx[i], B.cz[i]); if (g < base) base = g; }
    base = Math.floor(base) - 4;
    for (const i of list) {
      const h = B.h[i] / 10, imp = h * B.r[i] * 1.5; if (imp < min) continue; while (ci < 3 && imp < thr[ci]) cuts[ci++] = m.ix.n;
      const g = this.hAt(t, B.cx[i], B.cz[i]); let lo = g; for (let v = B.off[i]; v < B.off[i + 1]; v += 2) lo = Math.min(lo, this.hAt(t, B.xy[v * 2], B.xy[v * 2 + 1]));
      m.building(B.xy, B.off[i], B.off[i + 1], -ox, -oz, lo - 1.5 - base, g - base, h, B.c[i], B.st[i], i, min > 0); any = true;
    }
    while (ci < 4) cuts[ci++] = m.ix.n;
    return any ? { ...m.done(), cuts, ox: ox + t.ox, oz: oz + t.oz, y: base } : null;
  }
  special() {                                             // towers and other landmarks, always visible, grouped per 10 km tile
    const S = this.sp, G = new Map(), out = [];
    for (let i = 0; i < S.n; i++) { const k = Math.floor((S.pos[i * 2] + HX) / T) + Math.floor((S.pos[i * 2 + 1] + HZ) / T) * NX; (G.get(k) || G.set(k, []).get(k)).push(i); }
    for (const [k, l] of G) {
      let x = 0, z = 0; for (const i of l) { x += S.pos[i * 2]; z += S.pos[i * 2 + 1]; } x = Math.round(x / l.length); z = Math.round(z / l.length);
      const m = new Mesher(.4), base = -450;                // coarser units: these groups span up to 10 km
      for (const i of l) { const g = S.g[i] / 10 - 500, b = S.m[i] / 10; m.building(S.xy, S.off[i], S.off[i + 1], S.pos[i * 2] - x, S.pos[i * 2 + 1] - z, b > 0 ? g + b - base : g - 12 - base, g - base, S.h[i] / 10, S.c[i], S.st[i], i); }
      out.push({ ...m.done(), ox: x, oz: z, y: base });
    }
    return out;
  }

  // ---- trees where the satellite image is dark green
  async trees(x, y, max) {
    const f = 8, t = await this.tile(x / f | 0, y / f | 0), size = 1280, ox = (x + .5) * size - HX - t.ox, oz = (y + .5) * size - HZ - t.oz, n = 128;
    const c = this.tc || (this.tc = this.makeCanvas(n)), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(t.img, (ox - size / 2 + T / 2) / 10, (oz - size / 2 + T / 2) / 10, n, n, 0, 0, n, n);
    const d = g.getImageData(0, 0, n, n).data, occ = new Uint8Array(n * n), mark = (a, b, r) => { const i0 = Math.max(0, (a - r - ox + size / 2) / 10 | 0), i1 = Math.min(n - 1, (a + r - ox + size / 2) / 10 | 0), j0 = Math.max(0, (b - r - oz + size / 2) / 10 | 0), j1 = Math.min(n - 1, (b + r - oz + size / 2) / 10 | 0); for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) occ[j * n + i] = 1; };
    for (let i = 0; i < t.b.n; i++) if (Math.abs(t.b.cx[i] - ox) < 700 && Math.abs(t.b.cz[i] - oz) < 700) mark(t.b.cx[i], t.b.cz[i], Math.min(t.b.r[i] * .7, 40));
    this.along(t, ox, oz, size, 12, cl => cl !== 9 && cl !== 8, (a, b) => mark(a, b, 3));
    const cand = []; let s = x * 7919 + y * 104729 | 0; const rnd = () => ((s = Math.imul(s ^ s >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0) >>> 0) / 4294967296;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const k = (j * n + i) * 4, r = d[k], gg = d[k + 1], b = d[k + 2]; if (occ[j * n + i] || gg < r * 1.06 || gg < b * 1.12 || gg > 122) continue; const den = gg < 95 ? .75 : .22; if (rnd() < den) cand.push((i + rnd()) * 10 - size / 2, (j + rnd()) * 10 - size / 2); }
    const m = Math.min(cand.length / 2, max || 2500), st = cand.length / 2 / m, out = new Float32Array(m * 4);
    for (let i = 0; i < m; i++) { const k = (i * st | 0) * 2; out[i * 4] = cand[k]; out[i * 4 + 1] = this.hAt(t, cand[k] + ox, cand[k + 1] + oz); out[i * 4 + 2] = cand[k + 1]; out[i * 4 + 3] = 3.2 + rnd() * 4.5; }
    return { a: out, ox: ox + t.ox, oz: oz + t.oz };
  }
  along(t, ox, oz, size, step, ok, fn) {
    const R = t.r, hs = size / 2;
    for (let i = 0; i < R.n; i++) { const cl = R.cls[i]; if (!ok(cl)) continue; let acc = 0; for (let v = R.off[i]; v + 1 < R.off[i + 1]; v++) { const ax = R.xy[v * 2], az = R.xy[v * 2 + 1], bx = R.xy[v * 2 + 2], bz = R.xy[v * 2 + 3], L = Math.hypot(bx - ax, bz - az); if (!L) continue; let s = acc; for (; s < L; s += step) { const x = ax + (bx - ax) * s / L, z = az + (bz - az) * s / L; if (Math.abs(x - ox) < hs && Math.abs(z - oz) < hs) fn(x, z, cl, (bx - ax) / L, (bz - az) / L); } acc = s - L; } }
  }
  async lights(x, y) {                                    // street lights of a 5.12 km cell
    const t = await this.tile(x >> 1, y >> 1), size = 5120, ox = (x + .5) * size - HX - t.ox, oz = (y + .5) * size - HZ - t.oz, p = [], c = [];
    this.along(t, ox, oz, size, 42, cl => cl <= 6, (a, b, cl, dx, dz) => { const w = cl < 4 ? 8 : 5; p.push(a - dz * w - ox, this.hAt(t, a, b) + 9, b + dx * w - oz); c.push(cl < 3 ? 1 : cl < 6 ? .8 : .55, cl < 4 ? 1 : 0); });
    return { p: new Float32Array(p), c: new Float32Array(c), ox: ox + t.ox, oz: oz + t.oz };
  }

  // ---- collision: height of the building roof over a point, or -1e9
  hit(x, y, z, r) {
    const i = Math.floor((x + HX) / T), j = Math.floor((z + HZ) / T), t = this.tiles.get(i + '_' + j); let clear = 1e9, hit = false;
    const test = (B, a, b, px, pz, top) => { let c = false, d2 = 1e9; const q = B.xy; for (let v = a, w = b - 1; v < b; w = v++) { const ax = q[v * 2], az = q[v * 2 + 1], bx = q[w * 2], bz = q[w * 2 + 1]; if ((az > pz) !== (bz > pz) && px < (bx - ax) * (pz - az) / (bz - az) + ax) c = !c; const ex = bx - ax, ez = bz - az, u = Math.min(Math.max(((px - ax) * ex + (pz - az) * ez) / (ex * ex + ez * ez || 1), 0), 1); d2 = Math.min(d2, (px - ax - u * ex) ** 2 + (pz - az - u * ez) ** 2); } const d = c ? 0 : Math.sqrt(d2); if (y < top + 1) { if (d < r) hit = true; if (d < clear) clear = d; } };
    if (t) { const B = t.b, lx = x - t.ox, lz = z - t.oz, gy = this.hAt(t, lx, lz); for (let k = 0; k < B.n; k++) { const q = B.r[k] + 60; if (Math.abs(B.cx[k] - lx) < q && Math.abs(B.cz[k] - lz) < q) test(B, B.off[k], B.off[k + 1], lx, lz, gy + B.h[k] / 10); } }
    const S = this.sp; for (let k = 0; k < S.n; k++) { const lx = x - S.pos[k * 2], lz = z - S.pos[k * 2 + 1]; if (Math.abs(lx) < 160 && Math.abs(lz) < 160 && y > S.g[k] / 10 - 500 + S.m[k] / 10) test(S, S.off[k], S.off[k + 1], lx, lz, S.g[k] / 10 - 500 + S.h[k] / 10); }
    return { hit, clear };
  }
}

// growing typed array
class Grow { constructor(A, n) { this.A = A; this.a = new A(n); this.n = 0; } need(k) { if (this.n + k > this.a.length) { const b = new this.A(Math.max(this.a.length * 2, this.n + k)); b.set(this.a); this.a = b; } } get out() { return this.a.slice(0, this.n); } }
const FACADE = [[231, 222, 205], [224, 220, 211], [212, 210, 204], [201, 190, 170], [236, 231, 221], [196, 186, 172]];
class Mesher {
  constructor(unit = .1) { this.u = 1 / unit; this.unit = unit; this.p = new Grow(Int16Array, 1 << 15); this.nr = new Grow(Int8Array, 1 << 15); this.c = new Grow(Uint8Array, 1 << 15); this.ix = new Grow(Uint32Array, 1 << 15); this.v = 0; }
  // aPos.xyz in units, aPos.w = height over the street; aNor.w = style; aCol = rgb + random seed
  vert(x, y, z, w, nx, ny, nz, st, r, g, b, s) {
    const p = this.p, n = this.nr, c = this.c, u = this.u; p.need(4); n.need(4); c.need(4);
    p.a[p.n++] = x * u; p.a[p.n++] = y * u; p.a[p.n++] = z * u; p.a[p.n++] = w * u; n.a[n.n++] = nx * 127; n.a[n.n++] = ny * 127; n.a[n.n++] = nz * 127; n.a[n.n++] = st; c.a[c.n++] = r; c.a[c.n++] = g; c.a[c.n++] = b; c.a[c.n++] = s; return this.v++;
  }
  tri(a, b, c) { const i = this.ix; i.need(3); i.a[i.n++] = a; i.a[i.n++] = b; i.a[i.n++] = c; }
  face(pts, col, st, s, g) {                              // flat polygon given as 3 or 4 points, normal from winding
    const [a, b, c] = pts, ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]; let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz) || 1; if (ny < 0) { l = -l; }
    const id = pts.map(p => this.vert(p[0], p[1], p[2], p[1] - g, nx / l, ny / l, nz / l, st, col[0], col[1], col[2], s)); const f = l < 0; this.tri(id[0], f ? id[2] : id[1], f ? id[1] : id[2]); if (id[3] !== undefined) this.tri(id[0], f ? id[3] : id[2], f ? id[2] : id[3]);
  }
  building(xy, a, b, dx, dz, lo, g, h, c, style, id, plain) {
    const st = style & 15, pitch = style & 16, dome = style & 32, s = (id * 2654435761 >>> 24), n = b - a, roof = roofRgb(c);
    let f = FACADE[s % 6]; if (st === 2) f = [[120, 140, 152], [96, 116, 132], [150, 158, 160], [172, 170, 164]][s % 4]; if (st === 3) f = [[190, 190, 186], [168, 174, 178], [204, 198, 186]][s % 3]; if (st === 4) f = [214, 208, 200];
    // tint walls a little with what the satellite sees around the roof: Jerusalem stone stays warm, Tel Aviv stays pale
    const m = Math.max(roof[0], roof[1], roof[2], 1), k = st === 2 ? .12 : .32; f = f.map((v, i) => v * (1 - k + k * (roof[i] / m)) | 0);
    let top = h; if (pitch) top = Math.max(2.4, h * .7); if (dome) top = h * .55;
    let cx = 0, cz = 0; for (let v = a; v < b; v++) { cx += xy[v * 2]; cz += xy[v * 2 + 1]; } cx = cx / n + dx; cz = cz / n + dz;
    const y1 = g + top, ring = [];
    const wall = (x0, z0, x1, z1, ya, yb, st, f) => {
      const L = Math.hypot(x1 - x0, z1 - z0) || 1, nx = (z1 - z0) / L, nz = -(x1 - x0) / L, A = this.vert(x0, ya, z0, ya - g, nx, 0, nz, st, f[0], f[1], f[2], s), B = this.vert(x1, ya, z1, ya - g, nx, 0, nz, st, f[0], f[1], f[2], s), C = this.vert(x1, yb, z1, yb - g, nx, 0, nz, st, f[0], f[1], f[2], s), D = this.vert(x0, yb, z0, yb - g, nx, 0, nz, st, f[0], f[1], f[2], s);
      this.tri(A, D, C); this.tri(A, C, B);
    };
    for (let v = a; v < b; v++) { const w = v + 1 < b ? v + 1 : a; ring.push(xy[v * 2] + dx, xy[v * 2 + 1] + dz); wall(xy[v * 2] + dx, xy[v * 2 + 1] + dz, xy[w * 2] + dx, xy[w * 2 + 1] + dz, lo, y1, st, f); }
    if (pitch && n === 4) {                                // hip roof
      const P = i => [ring[(i % 4) * 2], ring[(i % 4) * 2 + 1]], len = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]), o = len(P(0), P(1)) >= len(P(1), P(2)) ? 0 : 1, p = [P(o), P(o + 1), P(o + 2), P(o + 3)], L = len(p[0], p[1]), W = len(p[1], p[2]), k = Math.min(.5, W / 2 / L), mid = (q, r) => [(q[0] + r[0]) / 2, (q[1] + r[1]) / 2], m0 = mid(p[0], p[3]), m1 = mid(p[1], p[2]), yr = g + h;
      const r0 = [m0[0] + (m1[0] - m0[0]) * k, yr, m0[1] + (m1[1] - m0[1]) * k], r1 = [m1[0] + (m0[0] - m1[0]) * k, yr, m1[1] + (m0[1] - m1[1]) * k], q = p.map(v => [v[0], y1, v[1]]);
      this.face([q[0], q[1], r1, r0], roof, 8, s, g); this.face([q[2], q[3], r0, r1], roof, 8, s, g); this.face([q[1], q[2], r1], roof, 8, s, g); this.face([q[3], q[0], r0], roof, 8, s, g); return;
    }
    if (dome) {
      let R = 0; for (let i = 0; i < n; i++) R += Math.hypot(ring[i * 2] - cx, ring[i * 2 + 1] - cz) / n; const H = h - top, J = 5, K = 14, id = [];
      for (let j = 0; j <= J; j++) for (let i = 0; i <= K; i++) { const e = j / J * Math.PI / 2, q = i / K * Math.PI * 2, x = Math.cos(e) * Math.cos(q), z = Math.cos(e) * Math.sin(q), y = Math.sin(e); id.push(this.vert(cx + x * R, y1 + y * H, cz + z * R, top + y * H, x, y, z, 9, roof[0], roof[1], roof[2], s)); }
      for (let j = 0; j < J; j++) for (let i = 0; i < K; i++) { const q = j * (K + 1) + i; this.tri(id[q], id[q + K + 1], id[q + 1]); this.tri(id[q + 1], id[q + K + 1], id[q + K + 2]); } return;
    }
    if (pitch && n <= 8) { for (let i = 0; i < n; i++) { const j = (i + 1) % n; this.face([[ring[i * 2], y1, ring[i * 2 + 1]], [ring[j * 2], y1, ring[j * 2 + 1]], [cx, g + h, cz]], roof, 8, s, g); } return; }
    const v0 = this.v; for (let i = 0; i < n; i++) this.vert(ring[i * 2], y1, ring[i * 2 + 1], top, 0, 1, 0, 8, roof[0], roof[1], roof[2], s);
    const e = earcut(ring); let ar = 0; if (e.length) { const [p, q, r] = e; ar = (ring[q * 2] - ring[p * 2]) * (ring[r * 2 + 1] - ring[p * 2 + 1]) - (ring[q * 2 + 1] - ring[p * 2 + 1]) * (ring[r * 2] - ring[p * 2]); }
    const flip = ar > 0; for (let i = 0; i < e.length; i += 3) this.tri(v0 + e[i], v0 + (flip ? e[i + 2] : e[i + 1]), v0 + (flip ? e[i + 1] : e[i + 2]));
    if (!plain && h > 16 && n >= 4 && n <= 14 && st !== 4) {          // lift housing on the roof, so skylines are not perfectly flat
      const k = .28, H = 2.8 + (s & 3), u = ring.map((v, i) => i & 1 ? cz + (v - cz) * k : cx + (v - cx) * k), grey = [168, 166, 160];
      for (let i = 0; i < n; i++) { const j = (i + 1) % n; wall(u[i * 2], u[i * 2 + 1], u[j * 2], u[j * 2 + 1], y1, y1 + H, 8, grey); }
      const w0 = this.v; for (let i = 0; i < n; i++) this.vert(u[i * 2], y1 + H, u[i * 2 + 1], top + H, 0, 1, 0, 8, 168, 166, 160, s);
      for (let i = 0; i < e.length; i += 3) this.tri(w0 + e[i], w0 + (flip ? e[i + 2] : e[i + 1]), w0 + (flip ? e[i + 1] : e[i + 2]));
    }
  }
  done() { return { p: this.p.out, n: this.nr.out, c: this.c.out, ix: this.v < 65536 ? new Uint16Array(this.ix.out) : this.ix.out, unit: this.unit }; }
}
