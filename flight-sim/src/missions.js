import * as THREE from 'three';
// WGS84 -> local metres (UTM zone 36N, series accurate to well under a metre here)
export function geo(lon, lat, C) {
  const a = 6378137, e2 = .00669437999, k0 = .9996, f = lat * Math.PI / 180, l = (lon - 33) * Math.PI / 180, s = Math.sin(f), c = Math.cos(f), ep = e2 / (1 - e2), N = a / Math.sqrt(1 - e2 * s * s), t = (s / c) ** 2, k = ep * c * c, A = l * c;
  const M = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * f - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * f) + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * f) - 35 * e2 ** 3 / 3072 * Math.sin(6 * f));
  const E = 5e5 + k0 * N * (A + (1 - t + k) * A ** 3 / 6 + (5 - 18 * t + t * t + 72 * k - 58 * ep) * A ** 5 / 120), Y = k0 * (M + N * s / c * (A * A / 2 + (5 - t + 9 * k + 4 * k * k) * A ** 4 / 24 + (61 - 58 * t + t * t + 600 * k - 330 * ep) * A ** 6 / 720)); return { x: E - C[0], z: C[1] - Y };
}
export const PLACES = {
  tlv: { name: 'תל אביב', sub: 'קו החוף והמגדלים', air: [34.7300, 32.0980, 420, 112], rw: { f16: ['LLBG', '26'], cub: ['LLHZ', '28'] }, land: { f16: ['LLBG', '08'], cub: ['LLHZ', '10'] },
    rings: [[34.7640, 32.1060, 190], [34.7640, 32.0930, 160], [34.7610, 32.0800, 150], [34.7560, 32.0670, 160], [34.7480, 32.0540, 170], [34.7540, 32.0440, 230], [34.7720, 32.0480, 280], [34.7860, 32.0600, 330], [34.7946, 32.0730, 300], [34.7985, 32.0880, 260], [34.8060, 32.0990, 200], [34.7900, 32.1020, 190], [34.7700, 32.1000, 170]] },
  jlm: { name: 'ירושלים', sub: 'ההרים והעיר העתיקה', air: [35.1250, 31.7960, 480, 100], rw: null, land: { f16: ['LLBG', '30'], cub: ['LLBG', '30'] },
    rings: [[35.1500, 31.7950, 330], [35.1750, 31.7920, 260], [35.1980, 31.7860, 260], [35.2140, 31.7770, 230], [35.2290, 31.7740, 210], [35.2420, 31.7790, 210], [35.2460, 31.7930, 220], [35.2350, 31.8040, 240], [35.2150, 31.8020, 260], [35.1960, 31.7950, 260]] },
  hfa: { name: 'חיפה', sub: 'המפרץ והכרמל', air: [34.9700, 32.8680, 460, 158], rw: { f16: ['LLMG', '09'], cub: ['LLHA', '33'] }, land: { f16: ['LLMG', '27'], cub: ['LLHA', '15'] },
    rings: [[34.9900, 32.8500, 220], [35.0050, 32.8350, 190], [35.0050, 32.8220, 200], [34.9900, 32.8190, 200], [34.9740, 32.8290, 200], [34.9600, 32.8250, 210], [34.9640, 32.8080, 230], [34.9850, 32.7930, 230], [35.0060, 32.7790, 230], [35.0200, 32.7620, 240], [35.0380, 32.7750, 260], [35.0400, 32.7950, 280]] }
};
export class Rings {
  constructor(scene, world, pts, jet) {
    this.R = jet ? 85 : 48; this.g = new THREE.Group(); scene.add(this.g); this.i = 0; this.w = world; const C = world.meta.center, k = jet ? 60 : 0; this.pts = pts.map(([lo, la, h]) => { const p = geo(lo, la, C); return new THREE.Vector3(p.x, Math.max(world.ground(p.x, p.z), 0) + h + k, p.z); });
    this.mat = c => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: .92, fog: false }); this.next = this.mat(0xff2f98); this.rest = this.mat(0xffffff); this.rest.opacity = .45;
    this.m = this.pts.map((p, i) => { const q = this.pts[i + 1] || p, o = this.pts[i - 1] || p, m = new THREE.Mesh(new THREE.TorusGeometry(this.R, this.R * .045, 8, 48), this.rest); m.position.copy(p); m.lookAt(p.x + q.x - o.x, p.y + (q.y - o.y) * .6, p.z + q.z - o.z); this.g.add(m); return m; }); this.paint();
  }
  paint() { this.m.forEach((m, i) => { m.visible = i >= this.i && i < this.i + 4; m.material = i === this.i ? this.next : this.rest; }); }
  get target() { return this.pts[this.i]; }
  check(a, b) {                                            // did the segment a->b cross the current ring's disc?
    const m = this.m[this.i]; if (!m) return null; const n = new THREE.Vector3(0, 0, 1).applyQuaternion(m.quaternion), da = a.clone().sub(m.position).dot(n), db = b.clone().sub(m.position).dot(n); if (da * db > 0) return null; const p = a.clone().lerp(b, da / (da - db || 1)), d = p.distanceTo(m.position); if (d < this.R) { this.i++; this.paint(); return 'hit'; } return d < this.R * 5 ? 'miss' : null;
  }
  dispose() { this.g.removeFromParent(); for (const m of this.m) m.geometry.dispose(); }
}
export function landingScore(t, spec, L) {
  const vs = t.vs * 196.85, c = Math.abs(t.off ?? 99), aim = t.rw ? (spec.kind === 'jet' ? 380 : Math.min(120, L * .15)) : 0, long = t.rw ? Math.abs(t.dist - aim) : 999, lim = spec.kind === 'jet' ? [250, 760] : [110, 520];
  const a = Math.max(0, Math.min(1, 1 - (vs - lim[0]) / (lim[1] - lim[0]))), b = Math.max(0, 1 - c / 18), d = Math.max(0, 1 - long / (L * .4)); return { total: Math.round(100 * (a * .5 + b * .25 + d * .25)), vs: Math.round(vs), off: Math.round(c), long: Math.round(t.dist ?? 0) };
}
