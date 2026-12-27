import * as THREE from 'three';
import { WorldCore, LEVEL_SIZE, HX, HZ, T, NX, NY } from './worldcore.js';
import { U, makeNoise, terrainMaterial, buildingMaterial, treeMaterial, lightMaterial, skyMaterial, cloudMaterial } from './shaders.js';

export const QUALITY = {                                   // tuned for phones; 'high' suits tablets and computers
  low: { px: 1, tex: 512, split: .62, keep: 34, bld: .55, trees: 0, clouds: 60, top: 4 },
  medium: { px: 1.5, tex: 768, split: .72, keep: 38, bld: .85, trees: 1600, clouds: 110, top: 5 },
  high: { px: 2, tex: 1024, split: 1.0, keep: 64, bld: 1.25, trees: 3000, clouds: 170, top: 5 }
};
const deg = Math.PI / 180, dir = (az, el) => new THREE.Vector3(Math.sin(az * deg) * Math.cos(el * deg), Math.sin(el * deg), -Math.cos(az * deg) * Math.cos(el * deg));
export const TIMES = {
  noon: { sun: dir(222, 46), sunCol: [3.1, 2.9, 2.55], amb: [.62, .74, .95], gnd: [.42, .38, .32], fog: [.50, .66, .88], fogSun: [.80, .83, .86], zen: [.085, .215, .56], fogD: 1.35e-5, exp: .60, night: 0 },
  sunset: { sun: dir(281, 7.5), sunCol: [3.5, 1.75, .78], amb: [.46, .45, .62], gnd: [.32, .22, .18], fog: [.72, .50, .44], fogSun: [1.6, .78, .32], zen: [.12, .20, .44], fogD: 1.9e-5, exp: .74, night: .22 },
  night: { sun: dir(-36, 40), sunCol: [.055, .07, .11], amb: [.030, .040, .070], gnd: [.02, .018, .02], fog: [.028, .038, .066], fogSun: [.03, .04, .068], zen: [.006, .010, .024], fogD: 1.6e-5, exp: 1.2, night: 1 }
};

class Link {                                               // same calls whether the map engine runs in a worker or here
  constructor(base) { this.base = base; this.wait = new Map(); this.id = 0; }
  async open() {
    try {
      this.w = new Worker(new URL('./world.worker.js', import.meta.url), { type: 'module' });
      this.w.onmessage = ({ data }) => { const p = this.wait.get(data.id); this.wait.delete(data.id); if (p) data.e ? p[1](new Error(data.e)) : p[0](data.r); };
      await Promise.race([this.call('start', this.base), new Promise((_, f) => { this.w.onerror = e => f(new Error('worker: ' + e.message)); setTimeout(() => f(new Error('worker timeout')), 12000); })]);
    } catch (e) { console.warn('Map engine runs on the main thread:', e.message); this.w?.terminate(); this.w = null; this.core = new WorldCore(this.base); }
  }
  call(fn, ...a) { if (this.core) return Promise.resolve(this.core[fn](...a)); return new Promise((y, n) => { const id = ++this.id; this.wait.set(id, [y, n]); this.w.postMessage({ id, fn, a }); }); }
}

export class World {
  constructor(renderer, scene, base) { this.r = renderer; this.scene = scene; this.base = base; this.link = new Link(base); this.root = new THREE.Group(); scene.add(this.root); this.nodes = new Map(); this.cells = new Map(); this.cellsFar = new Map(); this.detail = 1; this.tr = new Map(); this.li = new Map(); this.H = new Map(); this.pending = 0; this.origin = new THREE.Vector3(); }

  async init(quality, time, progress) {
    this.q = QUALITY[quality]; U.uNoise.value = makeNoise(); this.time = time;
    progress(.05); this.meta = await (await fetch(this.base + 'meta.json')).json(); progress(.12);
    await this.link.open(); progress(.2);
    const tl = new THREE.TextureLoader(), tex = (u, srgb) => tl.loadAsync(this.base + u).then(t => { t.flipY = false; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; });
    const [r, root, far, lights] = await Promise.all([this.link.call('init', this.opts()).then(r => (progress(.4), r)), tex('img/root.webp', true), tex('img/far.webp', true), tex('img/lights.webp')]); progress(.6);
    this.over = r.over; this.rootTex = root; U.uLights.value = lights;
    this.idx = { 64: this.grid(64), 32: this.grid(32) };
    this.bmat = buildingMaterial(); this.bmat2 = buildingMaterial(); this.bmat2.uniforms.uUnit.value = .4; this.tmat = treeMaterial(); this.lmat = lightMaterial();
    this.backdrop(r.far, far); this.sky(); this.airports(); this.setTime(time);
    await this.towers(); progress(.8);
    this.treeGeo = this.makeTree();
  }
  opts() { const t = TIMES[this.time], s = t.sun, k = Math.min(1 / Math.tan(Math.asin(s.y)), 3.2) / Math.hypot(s.x, s.z); return { sun: t.night > .5 ? null : [-s.x * k, -s.z * k], texSize: this.q.tex, keep: this.q.keep > 50 ? 9 : 6 }; }
  async setTime(name) {
    const t = TIMES[name], ch = this.time !== name; this.time = name;
    U.uSun.value.copy(t.sun); for (const [u, k] of [['uSunCol', 'sunCol'], ['uAmb', 'amb'], ['uGnd', 'gnd'], ['uFog', 'fog'], ['uFogSun', 'fogSun'], ['uZen', 'zen']]) U[u].value.setRGB(...t[k]); U.uFogD.value = t.fogD; U.uNight.value = t.night; this.r.toneMappingExposure = t.exp;
    if (ch) { await this.link.call('configure', this.opts()); this.flush(); }
    this.lampGroup.visible = t.night > .1; for (const l of this.li.values()) if (l.o) l.o.visible = t.night > .1;
  }
  flush() { for (const [k, n] of this.nodes) if (n.lv > 2) this.drop(k); }

  // ---- ground height, metres above sea level
  ground(x, z) {
    const i = Math.floor((x + HX) / T), j = Math.floor((z + HZ) / T), a = this.H.get(i + '_' + j);
    if (a) { const fx = Math.min((x + HX - i * T) / 40, 255.999), fz = Math.min((z + HZ - j * T) / 40, 255.999), p = fx | 0, q = fz | 0, u = fx - p, v = fz - q, k = q * 257 + p; return (a[k] * (1 - u) + a[k + 1] * u) * (1 - v) + (a[k + 257] * (1 - u) + a[k + 258] * u) * v; }
    const W = NX * 64 + 1, R = NY * 64 + 1, fx = Math.min(Math.max((x + HX) / 160, 0), W - 1.001), fz = Math.min(Math.max((z + HZ) / 160, 0), R - 1.001), p = fx | 0, q = fz | 0, u = fx - p, v = fz - q, k = q * W + p, o = this.over;
    return (o[k] * (1 - u) + o[k + 1] * u) * (1 - v) + (o[k + W] * (1 - u) + o[k + W + 1] * u) * v;
  }
  isWater(x, z) { return this.ground(x, z) < .06 && x < HX * .4; }

  grid(n) { const m = n + 3, a = new (m * m > 65535 ? Uint32Array : Uint16Array)((m - 1) * (m - 1) * 6); let k = 0; for (let j = 0; j < m - 1; j++) for (let i = 0; i < m - 1; i++) { const p = j * m + i; a[k++] = p; a[k++] = p + m; a[k++] = p + 1; a[k++] = p + 1; a[k++] = p + m; a[k++] = p + m + 1; } return new THREE.BufferAttribute(a, 1); }

  // ---- terrain quadtree
  async loadNode(k, lv, x, y) {
    const n = { lv, x, y, size: LEVEL_SIZE[lv], state: 1, used: performance.now() }; this.nodes.set(k, n); this.pending++;
    try {
      const d = await this.link.call('terrain', lv, x, y); if (this.nodes.get(k) !== n) { d.bmp?.close?.(); return; }
      if (d.h) { this.H.delete(x + '_' + y); this.H.set(x + '_' + y, d.h); if (this.H.size > 14) this.H.delete(this.H.keys().next().value); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(d.nor, 4, true)); g.setIndex(this.idx[lv === 5 ? 32 : 64]);
      let tex, uv;
      if (lv) { tex = new THREE.Texture(d.bmp); tex.flipY = false; tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4; tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.needsUpdate = true; tex.onUpdate = () => { d.bmp.close?.(); tex.onUpdate = null; }; uv = new THREE.Vector4(1 / n.size, 1 / n.size, .5, .5); n.tex = tex; }
      else { tex = this.rootTex; uv = new THREE.Vector4(1 / (2 * HX), 1 / (2 * HZ), (d.ox + HX) / (2 * HX), (d.oz + HZ) / (2 * HZ)); }
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, (d.lo + d.hi) / 2, 0), Math.hypot(n.size * .7072, (d.hi - d.lo) / 2)); g.boundingBox = new THREE.Box3(new THREE.Vector3(-n.size / 2, d.lo, -n.size / 2), new THREE.Vector3(n.size / 2, d.hi, n.size / 2));
      n.lo = d.lo; n.hi = d.hi; n.mesh = new THREE.Mesh(g, terrainMaterial(tex, uv)); n.mesh.position.set(d.ox, 0, d.oz); n.mesh.visible = false; n.mesh.matrixAutoUpdate = false; n.mesh.updateMatrix(); this.root.add(n.mesh);
      if (tex && lv) this.r.initTexture(tex); n.state = 2;
    } catch (e) { console.warn(e); this.nodes.delete(k); this.fail = (this.fail || 0) + 1; } finally { this.pending--; }
  }
  drop(k) { const n = this.nodes.get(k); if (!n) return; this.nodes.delete(k); if (n.mesh) { this.root.remove(n.mesh); n.mesh.geometry.setIndex(null); n.mesh.geometry.dispose(); n.mesh.material.dispose(); } n.tex?.dispose(); }
  dist(lv, x, y, c, n) { const s = LEVEL_SIZE[lv], cx = (x + .5) * s - HX, cz = (y + .5) * s - HZ, dx = Math.max(Math.abs(c.x - cx) - s / 2, 0), dz = Math.max(Math.abs(c.z - cz) - s / 2, 0), dy = Math.max(c.y - (n?.hi ?? 300), 0); return Math.hypot(dx, dy, dz); }

  update(cam, fwd, agl) {
    U.uCam.value.copy(cam); this.agl = agl;
    const want = [], show = [], now = performance.now(), f = new THREE.Vector2(fwd.x, fwd.z).normalize();
    const visit = (lv, x, y) => {
      const k = lv + '/' + x + '/' + y, n = this.nodes.get(k), d = this.dist(lv, x, y, cam, n); if (n) n.used = now;
      if (!n) { want.push([lv, x, y, k, d]); return false; }
      if (n.state < 2) return false;
      const top = lv >= this.q.top || lv === 5 || (lv === 4 && agl > 1400), s = LEVEL_SIZE[lv], dx = (x + .5) * s - HX - cam.x, dz = (y + .5) * s - HZ - cam.z, behind = d > 0 && (dx * f.x + dz * f.y) / (Math.hypot(dx, dz) || 1) < .25, lim = s * this.q.split * (lv === 4 ? .8 : lv === 0 ? .9 : 1) * (behind ? .4 : 1);
      if (!top && d < lim) { let ok = true; const at = show.length; for (let q = 0; q < 4; q++) if (!visit(lv + 1, x * 2 + (q & 1), y * 2 + (q >> 1))) ok = false; if (ok) return true; show.length = at; }
      show.push(n); return true;
    };
    for (let y = 0; y < 4; y++) for (let x = 0; x < 2; x++) visit(0, x, y);
    for (const n of this.shown || []) if (n.mesh) n.mesh.visible = false; for (const n of show) n.mesh.visible = true; this.shown = show;
    const pri = w => { const s = LEVEL_SIZE[w[0]], dx = (w[1] + .5) * s - HX - cam.x, dz = (w[2] + .5) * s - HZ - cam.z, l = Math.hypot(dx, dz) || 1, ahead = (dx * f.x + dz * f.y) / l; return w[0] * 1500 + w[4] * (ahead > .3 || w[4] < s * .3 ? 1 : 2.6); };
    want.sort((a, b) => pri(a) - pri(b)); this.backlog = want.length;
    for (const w of want) { if (this.pending >= 3) break; this.loadNode(w[3], w[0], w[1], w[2]); }
    if (this.nodes.size > this.q.keep) { const old = [...this.nodes].filter(([, n]) => n.lv > 0 && n.state === 2 && !n.mesh.visible && now - n.used > 1500).sort((a, b) => a[1].used - b[1].used); for (let i = 0; i < old.length && this.nodes.size > this.q.keep; i++) this.drop(old[i][0]); }
    this.cellsUpdate(cam, f); this.airportUpdate(cam);
  }

  // ---- buildings, trees and street lights around the aircraft
  cellsUpdate(c, f) {
    const q = this.q, k = q.bld * this.detail, R = [2100 * k, 4600 * k, 7000 * k, 12500 * k], up = Math.max(0, this.agl - 300);
    const make = (d, o) => { const g = new THREE.BufferGeometry(); this.bgeo(g, d); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 60, 0), 1950); const m = new THREE.Mesh(g, this.bmat); m.position.set(d.ox, d.y, d.oz); o.cuts = d.cuts; m.visible = false; return m; };
    this.near(this.cells, 2560, Math.sqrt(Math.max(0, R[1] ** 2 - up * up)), c, f, 'buildings', make, (o, d) => { const e = Math.hypot(d, up); o.o.geometry.setDrawRange(0, o.cuts[e < R[0] ? 3 : 2]); o.o.visible = true; o.o.userData.on = true; }, 2);
    this.near(this.cellsFar, 2560, Math.sqrt(Math.max(0, R[3] ** 2 - up * up)), c, f, 'buildings', make, (o, d, k) => { const n = this.cells.get(k), e = Math.hypot(d, up); o.o.visible = !(n && n.o && performance.now() - n.t < 400); o.o.geometry.setDrawRange(0, o.cuts[e < R[2] ? 1 : 0]); }, 2, 230);
    if (q.trees && this.agl < 900) this.near(this.tr, 1280, 1500, c, f, 'trees', d => {
      if (!d.a.length) return null; const g = new THREE.InstancedBufferGeometry(); g.index = this.treeGeo.index; g.setAttribute('position', this.treeGeo.attributes.position); g.setAttribute('normal', this.treeGeo.attributes.normal); g.setAttribute('aI', new THREE.InstancedBufferAttribute(d.a, 4)); g.instanceCount = d.a.length / 4; g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 200, 0), 1300); const m = new THREE.Mesh(g, this.tmat); m.position.set(d.ox, 0, d.oz); return m;
    }, null, 1, q.trees);
    if (U.uNight.value > .1) this.near(this.li, 5120, 9500 * q.bld, c, f, 'lights', d => {
      const n = d.c.length / 2; if (!n) return null; const col = new Float32Array(n * 3), sz = new Float32Array(n); for (let i = 0; i < n; i++) { const s = d.c[i * 2] * U.uNight.value, w = d.c[i * 2 + 1]; col.set(w ? [s, s * .74, s * .42] : [s, s * .62, s * .28], i * 3); sz[i] = 2.4 + w; }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(d.p, 3)); g.setAttribute('aCol', new THREE.BufferAttribute(col, 3)); g.setAttribute('aSize', new THREE.BufferAttribute(sz, 1)); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 200, 0), 3900); const m = new THREE.Points(g, this.lmat); m.position.set(d.ox, 0, d.oz); m.renderOrder = 5; return m;
    }, null, 1);
  }
  bgeo(g, d) { g.setAttribute('aPos', new THREE.BufferAttribute(d.p, 4)); g.setAttribute('aNor', new THREE.BufferAttribute(d.n, 4)); g.setAttribute('aCol', new THREE.BufferAttribute(d.c, 4)); g.setIndex(new THREE.BufferAttribute(d.ix, 1)); }
  near(map, size, rad, c, f, fn, make, each, cap, extra) {
    const x0 = Math.max(0, Math.floor((c.x - rad + HX) / size)), x1 = Math.min(2 * HX / size - 1, Math.floor((c.x + rad + HX) / size)), y0 = Math.max(0, Math.floor((c.z - rad + HZ) / size)), y1 = Math.min(2 * HZ / size - 1, Math.floor((c.z + rad + HZ) / size)), now = performance.now(), want = [];
    map.busy = map.busy || 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const cx = (x + .5) * size - HX, cz = (y + .5) * size - HZ, d = Math.hypot(Math.max(Math.abs(c.x - cx) - size / 2, 0), Math.max(Math.abs(c.z - cz) - size / 2, 0)); if (d > rad) continue;
      const k = x + '/' + y, o = map.get(k); if (!o) { const l = Math.hypot(cx - c.x, cz - c.z) || 1; want.push([d * (((cx - c.x) * f.x + (cz - c.z) * f.y) / l > .2 || d < size * .5 ? 1 : 3), k, x, y]); } else { o.t = now; if (o.o && each) each(o, d, k); }
    }
    for (const [k, o] of map) if (o.done && now - o.t > 2500) { if (o.o) { this.root.remove(o.o); const g = o.o.geometry; if (g.isInstancedBufferGeometry) { g.index = null; g.deleteAttribute('position'); g.deleteAttribute('normal'); } g.dispose(); } map.delete(k); }
    want.sort((a, b) => a[0] - b[0]);
    for (const [, k, x, y] of want) { if (map.busy >= cap) break; map.busy++; const o = { t: now }; map.set(k, o); this.link.call(fn, x, y, extra).then(d => { const m = d && make(d, o); if (m) { m.matrixAutoUpdate = false; m.updateMatrix(); this.root.add(m); o.o = m; } o.done = true; }, e => { console.warn(e); map.delete(k); }).finally(() => map.busy--); }
    map.want = want.length;
  }
  get ready() { return this.pending === 0 && !this.backlog && !(this.cells.want || this.cells.busy || this.cellsFar.want || this.cellsFar.busy); }
  async towers() { for (const d of await this.link.call('special')) { const g = new THREE.BufferGeometry(); this.bgeo(g, d); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 600, 0), 8200); const m = new THREE.Mesh(g, this.bmat2); m.position.set(d.ox, d.y, d.oz); m.matrixAutoUpdate = false; m.updateMatrix(); this.root.add(m); } }
  hit(p, r) { return this.link.call('hit', p.x, p.y, p.z, r); }

  makeTree() {                                             // two stacked lumps on a stub trunk
    const p = [], n = [], ix = [], ring = (y, r, k) => { const s = p.length / 3; for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2 + k; p.push(Math.cos(a) * r, y, Math.sin(a) * r); const l = Math.hypot(1, .5); n.push(Math.cos(a) / l, (y > .7 ? .9 : y < .3 ? -.3 : .35), Math.sin(a) / l); } return s; };
    const rs = [ring(0, .06, 0), ring(.17, .07, 0), ring(.2, .40, .3), ring(.48, .52, 0), ring(.78, .36, .4)], tip = p.length / 3; p.push(0, 1, 0); n.push(0, 1, 0);
    for (let k = 0; k < rs.length - 1; k++) for (let i = 0; i < 6; i++) { const j = (i + 1) % 6; ix.push(rs[k] + i, rs[k + 1] + i, rs[k] + j, rs[k] + j, rs[k + 1] + i, rs[k + 1] + j); }
    for (let i = 0; i < 6; i++) ix.push(rs[4] + i, tip, rs[4] + (i + 1) % 6);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3)); g.setIndex(ix); return g;
  }

  // ---- everything beyond the detailed region, out to about 160 km
  backdrop(h, tex) {
    const n = 256, S = 1280, x0 = 532120 - this.meta.center[0], z0 = this.meta.center[1] - 3735360, p = new Float32Array((n + 1) ** 2 * 3), ix = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { const k = j * (n + 1) + i, x = x0 + i * S, z = z0 + j * S, inside = Math.abs(x) < HX - 1300 && Math.abs(z) < HZ - 1300; p.set([x, Math.max(h[k], -420) - (inside ? 400 : 14), z], k * 3); }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i; ix.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setIndex(ix); g.computeVertexNormals();
    const w = n * S, m = new THREE.Mesh(g, terrainMaterial(tex, new THREE.Vector4(1 / w, 1 / w, -x0 / w, -z0 / w), true)); m.frustumCulled = false; m.renderOrder = 2; m.layers.set(1); this.root.add(m);
    const s = new THREE.Mesh(new THREE.CircleGeometry(420000, 48).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ uniforms: { ...U }, vertexShader: 'varying vec3 vW; void main(){ vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }', fragmentShader: 'uniform vec3 uFog,uFogSun,uSun,uCam; varying vec3 vW; void main(){ vec3 r=normalize(vW-uCam); gl_FragColor=vec4(mix(uFog,uFogSun,pow(max(dot(r,uSun),0.),6.)*.75),1.);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}' }));
    s.position.y = -480; s.layers.set(1); s.renderOrder = 3; this.root.add(s);
  }
  sky() {
    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), skyMaterial()); this.skyMesh.frustumCulled = false; this.skyMesh.renderOrder = -10; this.skyMesh.layers.set(1); this.scene.add(this.skyMesh);
    const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'); let s = 7; const R = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 46; i++) { const a = R() * 6.28, d = R() ** .7 * 34, x = 64 + Math.cos(a) * d, y = 64 + Math.sin(a) * d * .8, r = 12 + R() * 18, q = g.createRadialGradient(x, y, 0, x, y, r); q.addColorStop(0, 'rgba(255,255,255,.22)'); q.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = q; g.fillRect(0, 0, 128, 128); }
    this.cloudMat = cloudMaterial(new THREE.CanvasTexture(c)); this.cloudGeo = new THREE.InstancedBufferGeometry(); const b = new THREE.PlaneGeometry(1, 1); this.cloudGeo.index = b.index; this.cloudGeo.setAttribute('position', b.attributes.position); this.cloudGeo.setAttribute('uv', b.attributes.uv);
    const N = this.q.clouds, L = 90000; this.puffs = [];
    for (let i = 0; i < N; i++) { const x = (R() - .5) * L, z = (R() - .5) * L, big = 500 + R() ** 2 * 1500, y = 1350 + R() * 500; for (let k = 0; k < 7; k++) { const a = R() * 6.28, d = R() * big * .75; this.puffs.push({ x: x + Math.cos(a) * d, y: y + (1 - d / big) * big * .30 * R(), z: z + Math.sin(a) * d * .7, s: big * (.5 + R() * .55), r: R() * 6.28, l: (1 - d / big) * .7, a: .55 + R() * .35 }); } }
    const n = this.puffs.length; this.cp = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3); this.cs = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4); this.cp.setUsage(THREE.DynamicDrawUsage); this.cs.setUsage(THREE.DynamicDrawUsage); this.cloudGeo.setAttribute('iP', this.cp); this.cloudGeo.setAttribute('iS', this.cs); this.cloudGeo.instanceCount = n;
    this.clouds = new THREE.Mesh(this.cloudGeo, this.cloudMat); this.clouds.frustumCulled = false; this.clouds.renderOrder = 20; this.scene.add(this.clouds); this.cL = L;
  }
  sortClouds(c) {                                          // wrap the field around the camera and draw back to front
    const L = this.cL, w = (v, o) => o + ((v - o + L / 2) % L + L) % L - L / 2, l = this.puffs.map(p => { const x = w(p.x, c.x), z = w(p.z, c.z); return [x, p.y, z, p, (x - c.x) ** 2 + (p.y - c.y) ** 2 + (z - c.z) ** 2]; }).sort((a, b) => b[4] - a[4]);
    l.forEach((q, i) => { this.cp.setXYZ(i, q[0], q[1], q[2]); this.cs.setXYZW(i, q[3].s, q[3].r, q[3].l, q[3].a); }); this.cp.needsUpdate = this.cs.needsUpdate = true;
  }

  // ---- runways, lights and approach-slope indicators
  airports() {
    this.lampGroup = new THREE.Group(); this.scene.add(this.lampGroup); this.runways = []; this.rwMeshes = []; this.papi = [];
    for (const ap of this.meta.airports) {
      const [cx, cz, kx, kz, h0] = ap.plane, H = (x, z) => h0 + (x - cx) * kx + (z - cz) * kz, P = [], Col = [], Sz = [], lamp = (x, z, c, s = 1.6, dy = .5) => { P.push(x, H(x, z) + dy, z); Col.push(...c); Sz.push(s); };
      ap.runways.forEach((r, ri) => {
        const a = r.a, b = r.b, L = Math.hypot(b[0] - a[0], b[1] - a[1]), u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], v = [-u[1], u[0]], at = (s, t) => [a[0] + u[0] * s + v[0] * t, a[1] + u[1] * s + v[1] * t], W = r.w;
        this.runways.push({ ap, name: r.n[0], a, b, u, L, w: W, H, hdg: Math.atan2(u[0], -u[1]) }, { ap, name: r.n[1], a: b, b: a, u: [-u[0], -u[1]], L, w: W, H, hdg: Math.atan2(-u[0], u[1]) });
        const seg = 24, pos = [], uv = [], ix = []; for (let i = 0; i <= seg; i++) for (const t of [-1, 1]) { const [x, z] = at(L * i / seg, t * W / 2); pos.push(x - cx, H(x, z) - h0, z - cz); uv.push(L * i / seg, t * W / 2); } for (let i = 0; i < seg; i++) { const q = i * 2; ix.push(q, q + 2, q + 1, q + 1, q + 2, q + 3); }
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(ix);
        const m = new THREE.Mesh(g, this.runwayMaterial(r, L, W)); m.position.set(cx, h0 + .1 + ri * .04, cz); m.renderOrder = 1; m.userData.y = m.position.y; this.root.add(m); this.rwMeshes.push(m);
        for (let s = 0; s <= L; s += 60) for (const t of [-1, 1]) lamp(...at(s, t * (W / 2 + 1.5)), s > L - 600 || s < 600 ? [1, .86, .5] : [1, .95, .85]);
        for (let t = -W / 2; t <= W / 2; t += 3) { lamp(...at(-2, t), [.1, 1, .35], 1.6); lamp(...at(L + 2, t), [.1, 1, .35], 1.6); }
        if (L > 1100) for (const e of [0, 1]) for (let s = 30; s <= (L > 2500 ? 720 : 300); s += 30) { lamp(...at(e ? L + s : -s, 0), [1, .97, .9], 2.4); if (s % 150 === 0) for (const t of [-9, -6, -3, 3, 6, 9]) lamp(...at(e ? L + s : -s, t), [1, .97, .9], 2.2); }
        for (const e of [0, 1]) for (let k = 0; k < 4; k++) { const s = Math.min(320, L * .22), [x, z] = at(e ? L - s : s, (e ? 1 : -1) * (W / 2 + 14 + k * 7)); this.papi.push({ x, y: H(x, z) + 1, z, ang: (3.5 - k * .33) , dir: e ? [-u[0], -u[1]] : u }); }
      });
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('aCol', new THREE.Float32BufferAttribute(Col, 3)); g.setAttribute('aSize', new THREE.Float32BufferAttribute(Sz, 1)); const p = new THREE.Points(g, this.lmat); p.renderOrder = 6; this.lampGroup.add(p);
    }
    const n = this.papi.length, g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(this.papi.flatMap(p => [p.x, p.y, p.z]), 3)); this.papiCol = new THREE.Float32BufferAttribute(new Float32Array(n * 3), 3); g.setAttribute('aCol', this.papiCol); g.setAttribute('aSize', new THREE.Float32BufferAttribute(new Float32Array(n).fill(4), 1)); this.papiPts = new THREE.Points(g, this.lmat); this.papiPts.frustumCulled = false; this.papiPts.renderOrder = 6; this.scene.add(this.papiPts);
  }
  runwayMaterial(r, L, W) {                                // painted markings, drawn in metres so they stay crisp at any distance
    const c = document.createElement('canvas'); c.width = 256; c.height = 64; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.font = '900 62px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(r.n[0], 64, 35); g.fillText(r.n[1], 192, 35); const t = new THREE.CanvasTexture(c); t.anisotropy = 8;
    return new THREE.ShaderMaterial({ uniforms: { ...U, num: { value: t }, uD: { value: new THREE.Vector2(L, W) } }, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
      vertexShader: 'varying vec2 vM; varying vec3 vW; void main(){ vM=uv; vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }',
      fragmentShader: `uniform vec3 uSun,uSunCol,uAmb,uGnd,uFog,uFogSun,uZen,uCam; uniform float uFogD,uFogH,uTime,uNight; uniform sampler2D uNoise,num; uniform vec2 uD; varying vec2 vM; varying vec3 vW;
      vec3 fog(vec3 c,vec3 wp){ vec3 v=wp-uCam; float d=length(v); vec3 r=v/max(d,.001); float t=r.y*uFogH*d; float k=abs(t)<1e-3?1.-t*.5:(1.-exp(-t))/t; float f=uFogD*exp(-max(uCam.y,0.)*uFogH)*d*k; return mix(mix(uFog,uFogSun,pow(max(dot(r,uSun),0.),6.)*.75),c,exp(-f)); }
      float box(float x,float a,float b,float w){ return smoothstep(a-w,a+w,x)*(1.-smoothstep(b-w,b+w,x)); }
      void main(){ vec2 w=fwidth(vM)*.6+.02; float e=step(uD.x*.5,vM.x); float s=min(vM.x,uD.x-vM.x), y=e>.5?-vM.y:vM.y, ay=abs(y), hw=uD.y*.5; float big=step(28.,uD.y);
        float m=box(ay,hw-1.9,hw-1.,w.y); float tl=mix(18.,40.,big);
        m=max(m,box(ay,0.,.45,w.y)*box(fract((vM.x-uD.x*.5)/50.),.0,.6,w.x/50.)*step(tl+32.,s)*step(.2,1.));
        float n=1.8*mix(.8,1.,big); m=max(m,box(s,6.,6.+tl,w.x)*box(ay,1.2,hw-3.,w.y)*box(fract((ay-1.2)/(n*2.)),0.,.5,w.y/(n*2.)));
        float ns=mix(7.,10.,big); vec2 q=vec2(y/ns*.5+.5,(s-(tl+12.))/(ns*1.35)); if(q.x>0.&&q.x<1.&&q.y>0.&&q.y<1.) m=max(m,texture2D(num,vec2(q.x*.5+e*.5,q.y)).a);
        m=max(m,big*box(s,300.,345.,w.x)*box(ay,5.,11.,w.y)); m=max(m,big*(box(s,150.,172.,w.x)*box(fract((ay-5.)/4.5),0.,.65,w.y/4.5)*box(ay,5.,18.,w.y)+box(s,450.,472.,w.x)*box(fract((ay-5.)/4.5),0.,.65,w.y/4.5)*box(ay,5.,14.,w.y)));
        float rub=big*exp(-pow((s-420.)/190.,2.))*exp(-ay*ay/60.)*.5, nz=texture2D(uNoise,vM*.05).r;
        vec3 a=vec3(.105,.108,.112)*(.8+.45*nz)*(1.-rub); a=mix(a,vec3(.72)*(.8+.25*nz)*(1.-rub*.7),m*.92);
        vec3 c=a*(uAmb+uSunCol*max(uSun.y,.05)); c+=uNight*a*.12; gl_FragColor=vec4(fog(c,vW),1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }` });
  }
  airportUpdate(c) {
    for (const m of this.rwMeshes) { const d = Math.hypot(c.x - m.position.x, c.z - m.position.z, (c.y - m.userData.y) * 2); m.position.y = m.userData.y + Math.min(Math.max(0, d - 2500) * .0011, 9); m.visible = d < 45000; }
    const n = this.papi.length, W = [1, 1, .95], R = [1, .06, .04]; for (let i = 0; i < n; i++) { const p = this.papi[i], dx = c.x - p.x, dz = c.z - p.z, along = -(dx * p.dir[0] + dz * p.dir[1]), d = Math.hypot(dx, dz); if (along < 0 || d > 14000) { this.papiCol.setXYZ(i, 0, 0, 0); continue; } const e = Math.atan2(c.y - p.y, d) / deg, q = e > p.ang ? W : R; this.papiCol.setXYZ(i, ...q); } this.papiCol.needsUpdate = true;
  }
}
