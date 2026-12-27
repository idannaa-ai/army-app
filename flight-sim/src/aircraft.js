// Aircraft built from lofted sections, no downloaded models. Nose points to -Z, metres.
import * as THREE from 'three';
const PI = Math.PI, lerp = (a, b, t) => a + (b - a) * t;

// sections: [z, half width, half height, centre y, squareness (2 = ellipse), flat bottom 0..1]
function loft(secs, seg = 24, fine = 5) {
  secs = secs.map(([z, w, h, y, e = 2, fb = 0]) => [z, w, h, y, e, fb]);
  const S = []; for (let i = 0; i < secs.length - 1; i++) for (let k = 0; k < fine; k++) { const t = k / fine, a = secs[Math.max(i - 1, 0)], b = secs[i], c = secs[i + 1], d = secs[Math.min(i + 2, secs.length - 1)]; S.push(b.map((_, j) => { const m1 = (c[j] - a[j]) / 2, m2 = (d[j] - b[j]) / 2, t2 = t * t, t3 = t2 * t; if (j === 0) return lerp(b[0], c[0], t); return (2 * t3 - 3 * t2 + 1) * b[j] + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * c[j] + (t3 - t2) * m2; })); } S.push(secs[secs.length - 1]);
  const p = [], ix = []; for (const [z, w, h, y, e = 2, fb = 0] of S) for (let i = 0; i <= seg; i++) { const a = i / seg * PI * 2, c = Math.cos(a), s = Math.sin(a), n = 2 / Math.max(e, 1.4); let yy = Math.sign(s) * Math.abs(s) ** n * Math.max(h, 0); if (yy < 0) yy *= 1 - fb; p.push(Math.sign(c) * Math.abs(c) ** n * Math.max(w, 0), y + yy, z); }
  for (let j = 0; j < S.length - 1; j++) for (let i = 0; i < seg; i++) { const a = j * (seg + 1) + i, b = a + seg + 1; ix.push(a, a + 1, b, a + 1, b + 1, b); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setIndex(ix); g.computeVertexNormals();
  const N = g.attributes.normal; for (let j = 0; j < S.length; j++) { const a = j * (seg + 1), b = a + seg, v = new THREE.Vector3(N.getX(a) + N.getX(b), N.getY(a) + N.getY(b), N.getZ(a) + N.getZ(b)).normalize(); N.setXYZ(a, v.x, v.y, v.z); N.setXYZ(b, v.x, v.y, v.z); } return g;
}
// a lifting surface from stations [x, y, z leading edge, chord, thickness]; 'vertical' maps span to y
function wing(st, n = 10, vertical = false) {
  const p = [], ix = [], prof = []; for (let i = 0; i <= n; i++) { const c = (1 - Math.cos(i / n * PI)) / 2; prof.push([c, 2.6 * (.2969 * Math.sqrt(c) - .126 * c - .3516 * c * c + .2843 * c ** 3 - .1036 * c ** 4)]); }
  const loop = [...prof.map(([c, t]) => [c, t]), ...prof.slice(1, -1).reverse().map(([c, t]) => [c, -t * .8])], m = loop.length;
  for (const [x, y, z, ch, th] of st) for (const [c, t] of loop) vertical ? p.push(x + t * th * ch, y, z + c * ch) : p.push(x, y + t * th * ch, z + c * ch);
  for (let j = 0; j < st.length - 1; j++) for (let i = 0; i < m; i++) { const a = j * m + i, b = j * m + (i + 1) % m; ix.push(a, b, a + m, b, b + m, a + m); }
  for (const j of [0, st.length - 1]) for (let i = 1; i < m - 1; i++) ix.push(j * m, j * m + i, j * m + i + 1);
  let g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setIndex(ix); g = g.toNonIndexed(); g.computeVertexNormals(); crease(g, .75); return g;
}
function crease(g, lim) {                                  // smooth normals only across gentle angles
  const P = g.attributes.position, N = g.attributes.normal, m = new Map(), key = i => `${P.getX(i).toFixed(3)},${P.getY(i).toFixed(3)},${P.getZ(i).toFixed(3)}`, V = []; for (let i = 0; i < P.count; i++) { V.push(new THREE.Vector3().fromBufferAttribute(N, i)); const k = key(i); (m.get(k) || m.set(k, []).get(k)).push(i); }
  for (const l of m.values()) for (const i of l) { const s = new THREE.Vector3(); for (const j of l) if (V[i].dot(V[j]) > lim) s.add(V[j]); s.normalize(); N.setXYZ(i, s.x, s.y, s.z); }
}
const mirror = g => { const c = g.clone(), p = c.attributes.position, n = c.attributes.normal; for (let i = 0; i < p.count; i++) { p.setX(i, -p.getX(i)); n.setX(i, -n.getX(i)); } if (c.index) { const a = c.index.array; for (let i = 0; i < a.length; i += 3) { const t = a[i]; a[i] = a[i + 1]; a[i + 1] = t; } } else for (const at of [p, n]) for (let i = 0; i < at.count; i += 3) { const x = [at.getX(i), at.getY(i), at.getZ(i)]; at.setXYZ(i, at.getX(i + 1), at.getY(i + 1), at.getZ(i + 1)); at.setXYZ(i + 1, ...x); } return c; };

function camo(m, cols, scale, belly) {                     // three-tone paint computed from the position on the airframe
  m.onBeforeCompile = s => { s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vP; varying vec3 vMN;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvP=(modelMatrix*vec4(position,1.)).xyz*0.+position; vMN=normal;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vP; varying vec3 vMN; float ns(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); vec4 h=fract(sin(vec4(dot(i,vec2(12.9,78.2)),dot(i+vec2(1.,0.),vec2(12.9,78.2)),dot(i+vec2(0.,1.),vec2(12.9,78.2)),dot(i+1.,vec2(12.9,78.2))))*43758.5); return mix(mix(h.x,h.y,f.x),mix(h.z,h.w,f.x),f.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n{ vec2 q=vP.xz*${scale.toFixed(2)}+vP.y*.35; float n=ns(q)*.65+ns(q*2.1+7.)*.35, k=ns(q*.9+31.); vec3 c=mix(vec3(${cols[0]}),vec3(${cols[1]}),smoothstep(.47,.49,n)); c=mix(c,vec3(${cols[2]}),smoothstep(.60,.62,k)); ${belly ? `c=mix(c,vec3(${belly}),smoothstep(-.25,-.45,vMN.y));` : ''} float pl=min(abs(fract(vP.z*.62)-.5),abs(fract(vP.x*.8+.25)-.5)); c*=.90+.10*smoothstep(.0,.03,pl); c*=.93+.12*ns(vP.xz*6.); diffuseColor.rgb=c; }`); };
  m.customProgramCacheKey = () => 'camo' + cols.join() + belly; return m;
}
const std = (c, r = .5, m = 0, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m, ...o });
function decal(draw, w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return new THREE.MeshStandardMaterial({ map: t, transparent: true, roughness: .5, polygonOffset: true, polygonOffsetFactor: -2, depthWrite: false }); }
const roundel = () => decal((g, w) => { const c = w / 2; g.fillStyle = '#f4f4f0'; g.beginPath(); g.arc(c, c, c * .97, 0, 7); g.fill(); g.strokeStyle = '#1d3f8f'; g.lineWidth = w * .075; g.lineJoin = 'miter'; for (const f of [0, PI]) { g.beginPath(); for (let i = 0; i < 3; i++) { const a = f - PI / 2 + i * PI * 2 / 3; g.lineTo(c + Math.cos(a) * c * .62, c + Math.sin(a) * c * .62); } g.closePath(); g.stroke(); } }, 128, 128);

function wheel(r, w) { const g = new THREE.Group(), t = new THREE.Mesh(new THREE.TorusGeometry(r * .68, r * .32, 10, 20).rotateY(PI / 2), std(0x15161a, .9)), h = new THREE.Mesh(new THREE.CylinderGeometry(r * .5, r * .5, w, 14).rotateZ(PI / 2), std(0xc9ccd0, .35, .5)); t.scale.x = w / (r * .64); g.add(t, h); return g; }
const rod = (a, b, r, m) => { const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A), o = new THREE.Mesh(new THREE.CylinderGeometry(r, r, d.length(), 8), m); o.position.copy(A).addScaledVector(d, .5); o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()); return o; };

export function buildF16() {
  const g = new THREE.Group(), skin = camo(std(0xffffff, .55, .1), ['.36,.215,.115', '.50,.385,.225', '.13,.165,.085'], .42, '.40,.45,.49'), grey = std(0x8f979c, .5, .2), dark = std(0x24272b, .55, .4), P = {};
  const add = (geo, m, par = g) => { const o = new THREE.Mesh(geo, m); par.add(o); return o; };
  P.cabin = add(loft([[-7.35, .02, .02, .02], [-6.9, .16, .15, .03], [-6.1, .33, .31, .06], [-5.2, .47, .43, .11, 2.1], [-4.2, .60, .54, .17, 2.3], [-3.0, .74, .62, .18, 2.6], [-1.6, .90, .70, .10, 2.8], [0, 1.02, .76, .04, 2.9], [1.8, 1.05, .76, .03, 2.7], [3.4, .95, .72, .06, 2.4], [4.8, .78, .66, .10, 2.1], [5.75, .62, .60, .12, 2]], 28, 4), skin);
  // chin intake
  add(loft([[-3.55, .56, .30, -.72, 2.6], [-2.6, .64, .37, -.76, 2.6], [-1.0, .72, .42, -.72, 2.7], [1.2, .70, .40, -.55, 2.6], [3.2, .45, .28, -.30, 2.3], [4.4, .1, .1, -.1]], 24, 3), skin);
  const mouth = add(new THREE.CircleGeometry(1, 28), std(0x060708, 1)); mouth.scale.set(.50, .245, 1); mouth.position.set(0, -.72, -3.565); mouth.rotation.y = PI;
  // dorsal spine of the two-seat version
  add(loft([[-1.4, .30, .25, .72], [-.4, .40, .38, .76, 2.4], [1.2, .40, .36, .72, 2.4], [3.2, .30, .30, .66], [4.8, .16, .18, .62]], 16, 3), skin);
  const glass = new THREE.MeshStandardMaterial({ color: 0x6b5a34, roughness: .06, metalness: .55, transparent: true, opacity: .62, envMapIntensity: 1.6 });
  P.canopy = add(loft([[-5.35, .05, .02, .48], [-4.8, .30, .28, .50], [-4.0, .41, .52, .52], [-3.0, .44, .60, .58], [-2.0, .42, .54, .64], [-1.2, .34, .30, .74], [-.8, .2, .12, .82]], 22, 4), glass); P.canopy.renderOrder = 3;
  P.sill = add(loft([[-4.75, .27, .1, .52], [-3.0, .40, .14, .58], [-1.1, .30, .1, .74]], 14, 2), dark);
  P.pilots = new THREE.Group(); g.add(P.pilots); for (const z of [-3.75, -2.35]) { const h = add(new THREE.SphereGeometry(.16, 16, 12), std(0xdedfe0, .3), P.pilots); h.position.set(0, z < -3 ? .84 : .94, z); const v = add(new THREE.SphereGeometry(.165, 16, 8, PI * .75, PI * 1.5, 1.1, .75), std(0x111418, .1, .6), P.pilots); v.position.copy(h.position); v.rotation.y = PI / 2; const b = add(new THREE.BoxGeometry(.42, .42, .3), std(0x4d5238, .9), P.pilots); b.position.set(0, h.position.y - .38, z + .08); const s = add(new THREE.BoxGeometry(.4, .72, .1), dark, P.pilots); s.position.set(0, h.position.y - .22, z + .27); }
  // wings with leading-edge extensions, tailplanes, fin
  const lerx = wing([[.35, .10, -4.1, 4.6, .012], [.78, .10, -2.9, 3.6, .018], [1.02, .10, -1.35, 3.95, .035]]), w = wing([[1.0, .10, -1.35, 4.0, .04], [4.55, .06, 1.35, 1.35, .035]]); for (const q of [lerx, w]) { add(q, skin); add(mirror(q), skin); }
  P.ail = []; P.flap = []; for (const s of [1, -1]) { const pv = new THREE.Group(); pv.position.set(s * 2.4, .08, 2.38); g.add(pv); const f = wing([[-1.2, 0, .02, .78, .05], [.3, 0, -.04, .66, .05], [1.35, 0, -.02, .55, .05]]); add(s > 0 ? f : mirror(f), skin, pv); P.ail.push(pv); }
  P.elev = []; for (const s of [1, -1]) { const pv = new THREE.Group(); pv.position.set(s * .86, .02, 4.9); g.add(pv); const f = wing([[0, 0, -1.1, 2.3, .035], [1.85, -.14, .45, 1.0, .03]]); add(s > 0 ? f : mirror(f), skin, pv); P.elev.push(pv); }
  add(wing([[0, .55, 2.3, 3.3, .02], [0, .95, 3.1, 2.75, .045], [0, 3.35, 5.05, 1.25, .04]], 10, true), skin); P.rud = new THREE.Group(); P.rud.position.set(0, 1.0, 5.35); g.add(P.rud); add(wing([[0, 0, .05, .75, .05], [0, 2.0, .72, .5, .05]], 8, true), skin, P.rud);
  for (const s of [1, -1]) { const v = add(wing([[0, 0, 0, 1.35, .03], [0, -.72, .55, .75, .03]], 6, true), skin); v.position.set(s * .55, -.45, 3.3); v.rotation.z = s * .28; }
  // nozzle and flame
  add(new THREE.CylinderGeometry(.60, .50, .95, 28, 1, true).rotateX(PI / 2), std(0x3a3b3d, .38, .85, { side: THREE.DoubleSide })).position.set(0, .12, 6.15); add(new THREE.CircleGeometry(.5, 24), std(0x0b0b0c, 1)).position.set(0, .12, 5.9);
  const fl = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { a: { value: 0 }, t: { value: 0 } }, vertexShader: 'varying float h; varying vec3 n,v; void main(){ h=uv.y; n=normalMatrix*normal; vec4 p=modelViewMatrix*vec4(position,1.); v=-p.xyz; gl_Position=projectionMatrix*p; }', fragmentShader: 'uniform float a,t; varying float h; varying vec3 n,v; void main(){ float e=abs(dot(normalize(n),normalize(v))); float d=.75+.25*sin(h*42.-t*60.); vec3 c=mix(vec3(1.,.42,.12),vec3(.55,.65,1.),pow(h,2.5)); gl_FragColor=vec4(c*pow(h,1.5)*e*a*d*2.2,1.);\n#include <colorspace_fragment>\n}' });
  P.flame = new THREE.Mesh(new THREE.CylinderGeometry(.44, .08, 4.6, 20, 8, true).rotateX(-PI / 2), fl); P.flame.position.set(0, .12, 8.6); P.flame.renderOrder = 8; g.add(P.flame);
  // wing-tip missiles, pylons, tanks, conformal tanks
  for (const s of [1, -1]) { const m = new THREE.Group(); m.position.set(s * 4.68, .06, 1.4); g.add(m); add(new THREE.CylinderGeometry(.065, .065, 2.7, 10).rotateX(PI / 2), std(0xd9dbda, .5), m); add(new THREE.ConeGeometry(.065, .25, 10).rotateX(-PI / 2), dark, m).position.z = -1.47; for (const r of [0, PI / 2]) { const f = add(new THREE.BoxGeometry(.5, .012, .26), grey, m); f.position.z = 1.2; f.rotation.z = r; const f2 = add(new THREE.BoxGeometry(.34, .012, .14), grey, m); f2.position.z = -1.0; f2.rotation.z = r; }
    const tk = add(loft([[-2.6, .02, .02, 0], [-2.0, .22, .22, 0], [-.9, .33, .33, 0], [.8, .33, .33, 0], [2.0, .16, .16, 0], [2.4, .03, .03, 0]], 16, 3), grey); tk.position.set(s * 1.85, -.62, .5); add(new THREE.BoxGeometry(.1, .42, 1.7), grey).position.set(s * 1.85, -.2, .7);
    const cf = add(loft([[-1.9, .06, .05, 0], [-1.2, .30, .22, 0], [.4, .36, .28, 0], [2.0, .30, .2, 0], [3.0, .05, .05, 0]], 14, 3), skin); cf.position.set(s * .66, .62, .2); }
  add(new THREE.CylinderGeometry(.018, .03, .8, 6).rotateX(PI / 2), dark).position.set(0, .02, -7.6);
  const rd = roundel(); for (const s of [1, -1]) { const r = add(new THREE.CircleGeometry(.5, 24).rotateX(-PI / 2), rd); r.position.set(s * 3.25, .175, 1.45); const q = add(new THREE.CircleGeometry(.36, 24).rotateY(s * PI / 2), rd); q.position.set(s * .80, .02, -2.6); q.rotation.z = 0; q.position.x = s * .835; }
  // undercarriage
  P.gear = new THREE.Group(); g.add(P.gear); const leg = std(0xdadcdd, .4, .4), nose = new THREE.Group(); nose.position.set(0, -1.0, -2.3); nose.add(rod([0, 0, 0], [0, -.72, .1], .05, leg)); const nw = wheel(.24, .16); nw.position.set(0, -.80, .12); nose.add(nw); P.gear.add(nose); P.legs = [[nose, 1, 0]]; P.wheels = [nw];
  for (const s of [1, -1]) { const m = new THREE.Group(); m.position.set(s * .55, -.75, 1.15); m.add(rod([0, 0, 0], [s * .62, -.86, .1], .07, leg), rod([0, -.1, -.5], [s * .55, -.75, .05], .04, leg)); const k = wheel(.35, .24); k.position.set(s * .72, -.94, .1); m.add(k); P.gear.add(m); P.legs.push([m, 0, s]); P.wheels.push(k); }
  P.eye = new THREE.Vector3(0, .98, -4.15); return { g, P };
}

export function buildCub() {
  const g = new THREE.Group(), yel = std(0xf2b51d, .38, .02), blk = std(0x17181b, .45, .1), wht = std(0xf0eee6, .4), al = std(0xb9bdc1, .35, .7), P = {}, add = (geo, m, par = g) => { const o = new THREE.Mesh(geo, m); par.add(o); return o; };
  add(loft([[-2.62, .20, .20, -.02, 2.2], [-2.45, .36, .36, -.02, 2.4], [-1.75, .40, .40, -.02, 2.7], [-1.25, .40, .43, 0, 3.2]], 24, 5), yel);
  P.cabin = add(loft([[-1.25, .40, .43, 0, 3.2], [-.3, .41, .50, .02, 4], [.75, .38, .50, .05, 4], [1.6, .30, .40, .08, 3.4], [2.8, .18, .26, .12, 3], [3.9, .06, .16, .16, 2.6], [4.25, .03, .12, .17]], 24, 4), yel);
  for (const s of [1, -1]) { const c = add(loft([[-2.35, .1, .1, 0], [-2.2, .18, .14, 0], [-1.9, .16, .13, 0], [-1.75, .06, .06, 0]], 12, 2), blk); c.position.set(s * .36, .03, 0); const st = add(loft([[-1.6, .012, .025, 0], [.5, .012, .05, .02], [3.6, .012, .02, .10]], 8, 2), blk); st.position.set(s * .385, .06, 0); st.scale.x = 1; st.visible = false; }
  const gl = new THREE.MeshStandardMaterial({ color: 0x9fb6c2, roughness: .05, metalness: .3, transparent: true, opacity: .34, envMapIntensity: 1.4 });
  P.canopy = add(loft([[-1.42, .33, .04, .46, 3], [-.95, .38, .34, .52, 4], [-.2, .39, .40, .54, 5], [.9, .36, .36, .50, 5], [1.5, .27, .10, .44, 3]], 20, 3), gl); P.canopy.renderOrder = 3;
  P.frame = new THREE.Group(); g.add(P.frame); for (const s of [1, -1]) { P.frame.add(rod([s * .36, .45, -1.35], [s * .37, .93, -.88], .022, yel), rod([s * .39, .4, -.1], [s * .38, .95, -.1], .022, yel), rod([s * .37, .4, .85], [s * .35, .92, .85], .022, yel), rod([s * .39, .48, -1.3], [s * .37, .5, 1.3], .024, yel)); }
  // wing
  const w = wing([[0, .98, -1.02, 1.62, .05], [.5, .99, -1.02, 1.62, .06], [4.9, 1.08, -1.02, 1.62, .06], [5.25, 1.08, -.86, 1.30, .05], [5.4, 1.08, -.55, .75, .03]], 14); add(w, yel); add(mirror(w), yel);
  P.ail = []; P.flap = []; for (const s of [1, -1]) { const a = new THREE.Group(); a.position.set(s * 3.85, 1.075, .58); g.add(a); const f = wing([[-1.05, 0, -.02, .36, .10], [1.05, .02, -.02, .36, .10]], 6); add(s > 0 ? f : mirror(f), yel, a); P.ail.push(a); const b = new THREE.Group(); b.position.set(s * 1.65, 1.02, .58); g.add(b); const f2 = wing([[-1.1, 0, -.02, .36, .10], [1.1, .03, -.02, .36, .10]], 6); add(s > 0 ? f2 : mirror(f2), yel, b); P.flap.push(b);
    g.add(rod([s * .40, -.38, -.55], [s * 2.75, 1.0, -.62], .034, yel), rod([s * .40, -.36, .42], [s * 2.75, 1.0, .28], .030, yel), rod([s * 1.55, .32, -.58], [s * 1.55, .96, -.5], .015, yel)); }
  // tail
  P.elev = []; P.rud = new THREE.Group(); const hs = wing([[0, .22, 3.3, .85, .03], [1.45, .22, 3.62, .5, .03]], 6); add(hs, yel); add(mirror(hs), yel); const ep = new THREE.Group(); ep.position.set(0, .22, 4.14); g.add(ep); const el = wing([[.05, 0, 0, .52, .04], [1.2, 0, 0, .46, .04], [1.5, 0, -.02, .28, .03]], 6); add(el, yel, ep); add(mirror(el), yel, ep); P.elev.push(ep, ep);
  add(wing([[0, .2, 3.3, .95, .03], [0, .75, 3.78, .46, .03], [0, 1.18, 4.1, .16, .03]], 6, true), yel); P.rud.position.set(0, .05, 4.24); g.add(P.rud); add(wing([[0, 0, 0, .50, .04], [0, .75, 0, .56, .04], [0, 1.2, .0, .32, .03]], 6, true), yel, P.rud);
  // propeller
  P.prop = new THREE.Group(); P.prop.position.set(0, -.02, -2.72); g.add(P.prop); add(new THREE.ConeGeometry(.13, .3, 18).rotateX(-PI / 2), al, P.prop).position.z = -.1; for (const s of [0, PI]) { const b = add(wing([[.08, 0, -.05, .12, .25], [.55, 0, -.08, .17, .10], [1.02, 0, -.04, .09, .06]], 6), blk, P.prop); b.rotation.z = s; b.rotation.x = 0; }
  P.disc = new THREE.Mesh(new THREE.CircleGeometry(1.03, 40), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, opacity: .5, map: (() => { const c = document.createElement('canvas'); c.width = c.height = 128; const q = c.getContext('2d'), r = q.createRadialGradient(64, 64, 8, 64, 64, 64); r.addColorStop(0, 'rgba(30,30,34,.55)'); r.addColorStop(.85, 'rgba(40,40,46,.22)'); r.addColorStop(.9, 'rgba(230,180,40,.45)'); r.addColorStop(.98, 'rgba(230,180,40,.3)'); r.addColorStop(1, 'rgba(0,0,0,0)'); q.fillStyle = r; q.fillRect(0, 0, 128, 128); return new THREE.CanvasTexture(c); })() })); P.disc.position.set(0, -.02, -2.76); P.disc.renderOrder = 7; g.add(P.disc);
  P.pilots = new THREE.Group(); g.add(P.pilots); const h = add(new THREE.SphereGeometry(.13, 14, 12), std(0xc79a78, .8), P.pilots); h.position.set(0, .60, -.42); const cap = add(new THREE.SphereGeometry(.14, 14, 8, 0, PI * 2, 0, 1.4), std(0x27427a, .8), P.pilots); cap.position.set(0, .63, -.42); add(new THREE.BoxGeometry(.4, .5, .24), std(0x3d5a80, .9), P.pilots).position.set(0, .22, -.38); add(new THREE.BoxGeometry(.42, .62, .08), std(0x5a4030, .8), P.pilots).position.set(0, .2, -.2);
  // undercarriage
  P.gear = new THREE.Group(); g.add(P.gear); P.legs = []; P.wheels = []; for (const s of [1, -1]) { P.gear.add(rod([s * .34, -.42, -1.1], [s * .86, -1.26, -.92], .03, yel), rod([s * .34, -.45, -.25], [s * .86, -1.26, -.92], .028, yel), rod([0, -.72, -.85], [s * .86, -1.24, -.92], .022, blk)); const k = wheel(.40, .26); k.position.set(s * 1.0, -1.32, -.92); P.gear.add(k); P.wheels.push(k); } const tw = wheel(.10, .06); tw.position.set(0, -.32, 4.35); P.gear.add(tw, rod([0, .02, 3.95], [0, -.28, 4.33], .02, blk));
  const reg = decal((q, w, h) => { q.fillStyle = '#17181b'; q.font = `900 ${h * .9}px Arial, sans-serif`; q.textAlign = 'center'; q.textBaseline = 'middle'; q.fillText('4X-CUB', w / 2, h * .54); }, 512, 128); for (const s of [1, -1]) { const m = add(new THREE.PlaneGeometry(1.5, .36).rotateY(s * PI / 2), reg); m.position.set(s * .275, .12, 2.15); m.rotation.y = -s * .105; } const top = add(new THREE.PlaneGeometry(2.6, .66).rotateX(-PI / 2), reg); top.position.set(-2.9, 1.17, -.2);
  P.eye = new THREE.Vector3(0, .66, -.42); return { g, P };
}

export class Aircraft {
  constructor(id) {
    const { g, P } = id === 'f16' ? buildF16() : buildCub(); this.id = id; this.g = new THREE.Group(); this.g.add(g); this.P = P; this.body = g; this.spin = 0; this.sm = { a: 0, e: 0, r: 0 };
    const sh = this.shadow = new THREE.Group(), mat = this.shMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -20, side: THREE.DoubleSide, stencilWrite: true, stencilFunc: THREE.EqualStencilFunc, stencilRef: 0, stencilZPass: THREE.IncrementStencilOp, uniforms: { uS: { value: new THREE.Vector3() }, uY: { value: new THREE.Vector4() }, a: { value: .5 } }, vertexShader: 'uniform vec3 uS; uniform vec4 uY; void main(){ vec4 w=modelMatrix*vec4(position,1.); float g=uY.x+(w.x-uY.z)*uY.y; float t=max((w.y-g)/max(uS.y,.1),0.); w.xyz-=uS*t; w.y=uY.x+.12; gl_Position=projectionMatrix*viewMatrix*w; }', fragmentShader: 'uniform float a; void main(){ gl_FragColor=vec4(.015,.02,.04,a); }' });
    this.pairs = []; g.updateMatrixWorld(true); g.traverse(o => { if (o.isMesh && o !== P.flame && o !== P.disc && !o.material.map) { const c = new THREE.Mesh(o.geometry, mat); c.matrixAutoUpdate = false; c.frustumCulled = false; c.renderOrder = 4; sh.add(c); this.pairs.push([o, c]); } });
  }
  animate(f, dt, cockpit, scale = 1) {
    const P = this.P, s = this.sm, k = Math.min(1, dt * 9), I = f.in; s.a += (I.roll - s.a) * k; s.e += (I.pitch - s.e) * k; s.r += (I.yaw - s.r) * k; const jet = this.id === 'f16', fl = f.flap * (jet ? .34 : .65);
    P.ail[0].rotation.x = -s.a * .35 * -1 + (jet ? fl : 0); P.ail[1].rotation.x = -s.a * .35 + (jet ? fl : 0); P.ail[0].rotation.x = -s.a * .35 + (jet ? fl : 0); P.ail[1].rotation.x = s.a * .35 + (jet ? fl : 0); for (const p of P.flap) p.rotation.x = fl;
    if (jet) { P.elev[0].rotation.x = -s.e * .28 - s.a * .1; P.elev[1].rotation.x = -s.e * .28 + s.a * .1; const g = f.gear; P.gear.visible = g > .02; for (const [o, x, z] of P.legs) { o.rotation.x = x * (1 - g) * 1.6; o.rotation.z = -z * (1 - g) * 1.5; o.scale.setScalar(.35 + .65 * g); } P.flame.visible = f.ab > .03 && !f.dead; P.flame.material.uniforms.a.value = f.ab; P.flame.material.uniforms.t.value = f.t; P.flame.scale.z = .55 + .5 * f.ab + Math.sin(f.t * 70) * .03; P.flame.position.z = 6.4 + 2.2 * P.flame.scale.z; }
    else { P.elev[0].rotation.x = -s.e * .42; this.spin += dt * f.rpm * 240; P.prop.rotation.z = this.spin; const fast = f.rpm > .34 && !f.dead; P.disc.visible = fast; P.prop.children.forEach((c, i) => i && (c.visible = !fast)); P.disc.material.opacity = cockpit ? .25 : .55; }
    P.rud.rotation.y = -s.r * .4; if (f.ground) for (const w of P.wheels) w.rotation.x -= f.v.length() * dt / .35; P.pilots.visible = !cockpit; P.canopy.visible = !cockpit; P.cabin.visible = !cockpit; if (P.sill) P.sill.visible = !cockpit;
    this.g.position.copy(f.p); this.g.quaternion.copy(f.q); this.g.scale.setScalar(scale);
  }
  castShadow(f, sun, world, night) {
    const h = f.p.y - world.ground(f.p.x, f.p.z), on = night < .9 && h < 900 && !f.dead; this.shadow.visible = on; if (!on) return; const t = h / Math.max(sun.y, .12), gx = f.p.x - sun.x * t, gz = f.p.z - sun.z * t; this.shMat.uniforms.uS.value.copy(sun); this.shMat.uniforms.uY.value.set(world.ground(gx, gz), 0, gx, 0); this.shMat.uniforms.a.value = .5 * Math.max(0, 1 - h / 900); this.g.updateMatrixWorld(true); for (const [o, c] of this.pairs) { c.matrixWorld.copy(o.matrixWorld); c.matrixWorldAutoUpdate = false; c.visible = o.visible && this.P.gear.visible | 1; }
  }
}
