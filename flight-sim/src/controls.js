// Touch stick + throttle, keyboard, gamepad and (where the browser allows it) device tilt.
const clamp = (v, a, b) => Math.min(Math.max(v, a), b), $ = id => document.getElementById(id);
export class Controls {
  constructor(opt) {
    this.opt = opt; this.pitch = this.roll = this.yaw = 0; this.thr = .6; this.brake = false; this.keys = new Set(); this.st = { x: 0, y: 0, on: false }; this.k = { p: 0, r: 0, y: 0 }; this.look = { x: 0, y: 0, t: 0 }; this.zoom = 1; this.act = {}; this.live = false;
    this.stick(); this.lever(); this.view();
    addEventListener('keydown', e => { if (!this.live || e.metaKey || e.ctrlKey) return; if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault(); if (!e.repeat) { const a = { KeyC: 'camera', KeyV: 'bird', KeyG: 'gear', KeyF: 'flaps', KeyM: 'map', Escape: 'pause', KeyP: 'pause' }[e.code]; if (a) this.act[a]?.(); } this.keys.add(e.code); });
    addEventListener('keyup', e => this.keys.delete(e.code)); addEventListener('blur', () => this.keys.clear());
    for (const b of document.querySelectorAll('[data-act]')) b.addEventListener('click', () => this.act[b.dataset.act]?.());
    const br = $('brake'); br.addEventListener('pointerdown', e => { br.setPointerCapture(e.pointerId); this.brk = true; br.classList.add('on'); }); for (const n of ['pointerup', 'pointercancel']) br.addEventListener(n, () => { this.brk = false; br.classList.remove('on'); });
  }
  stick() {
    const z = $('stickZone'), base = $('stick'), knob = $('knob'); let id = null, ox = 0, oy = 0;
    const move = e => { const R = base.offsetWidth * .42; let x = (e.clientX - ox) / R, y = (e.clientY - oy) / R; const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; } this.st.x = x; this.st.y = y; knob.style.transform = `translate(${x * R}px,${y * R}px)`; };
    z.addEventListener('pointerdown', e => { if (id !== null) return; id = e.pointerId; z.setPointerCapture(id); const r = z.getBoundingClientRect(), h = base.offsetWidth / 2; ox = clamp(e.clientX, r.left + h * .7, r.right - h * .7); oy = clamp(e.clientY, r.top + h * .7, r.bottom - h * .7); base.style.left = ox - r.left - h + 'px'; base.style.top = oy - r.top - h + 'px'; base.classList.add('held'); this.st.on = true; move(e); });
    z.addEventListener('pointermove', e => e.pointerId === id && move(e));
    const up = e => { if (e.pointerId !== id) return; id = null; this.st = { x: 0, y: 0, on: false }; knob.style.transform = ''; base.classList.remove('held'); base.style.left = base.style.top = ''; }; z.addEventListener('pointerup', up); z.addEventListener('pointercancel', up);
  }
  lever() { const z = $('throttle'); let y0 = 0, t0 = 0, id = null; z.addEventListener('pointerdown', e => { id = e.pointerId; z.setPointerCapture(id); y0 = e.clientY; t0 = this.thr; }); z.addEventListener('pointermove', e => { if (e.pointerId === id) this.thr = clamp(t0 - (e.clientY - y0) / (z.clientHeight * .82), 0, 1); }); for (const n of ['pointerup', 'pointercancel']) z.addEventListener(n, () => id = null); }
  view() {
    const z = $('lookZone'), P = new Map(); let d0 = 0, z0 = 1, last = 0;
    z.addEventListener('pointerdown', e => { z.setPointerCapture(e.pointerId); P.set(e.pointerId, [e.clientX, e.clientY]); if (P.size === 2) { const [a, b] = [...P.values()]; d0 = Math.hypot(a[0] - b[0], a[1] - b[1]); z0 = this.zoom; } const n = performance.now(); if (n - last < 280) { this.look.x = this.look.y = 0; this.zoom = 1; } last = n; });
    z.addEventListener('pointermove', e => { const p = P.get(e.pointerId); if (!p) return; const dx = e.clientX - p[0], dy = e.clientY - p[1]; P.set(e.pointerId, [e.clientX, e.clientY]); if (P.size === 2) { const [a, b] = [...P.values()]; this.zoom = clamp(z0 * d0 / Math.max(20, Math.hypot(a[0] - b[0], a[1] - b[1])), .4, 6); } else { this.look.x -= dx * .006; this.look.y = clamp(this.look.y + dy * .005, -1.2, 1.3); this.look.t = performance.now(); } });
    for (const n of ['pointerup', 'pointercancel']) z.addEventListener(n, e => { P.delete(e.pointerId); this.look.t = performance.now(); }); z.addEventListener('wheel', e => { e.preventDefault(); this.zoom = clamp(this.zoom * Math.exp(e.deltaY * .001), .4, 6); }, { passive: false });
  }
  async tilt(on) {                                         // resolves false when the browser or the hosting page blocks motion sensors
    if (this.th) { removeEventListener('deviceorientation', this.th); this.th = null; } this.tl = null; if (!on) return true;
    try { if (typeof DeviceOrientationEvent === 'undefined') return false; if (DeviceOrientationEvent.requestPermission && await DeviceOrientationEvent.requestPermission() !== 'granted') return false; } catch (e) { return false; }
    this.th = e => { if (e.beta === null) return; const a = (screen.orientation?.angle ?? window.orientation ?? 0) * Math.PI / 180, b = e.beta, g = e.gamma, r = Math.sin(a) * b * -1 + Math.cos(a) * g, p = Math.cos(a) * b + Math.sin(a) * g; if (!this.tl) this.tl = { r0: 0, p0: p }; this.tl.r = -(-r - this.tl.r0) / 32; this.tl.p = (p - this.tl.p0) / 24; }; addEventListener('deviceorientation', this.th);
    return new Promise(r => setTimeout(() => { if (!this.tl) { removeEventListener('deviceorientation', this.th); this.th = null; } r(!!this.tl); }, 900));
  }
  update(dt) {
    const K = this.keys, ax = (a, b) => (K.has(a) ? 1 : 0) - (K.has(b) ? 1 : 0), ease = (v, t, s) => v + clamp(t - v, -s * dt, s * dt);
    this.k.p = ease(this.k.p, clamp(ax('ArrowDown', 'ArrowUp') + ax('KeyS', 'KeyW'), -1, 1), 3.2); this.k.r = ease(this.k.r, clamp(ax('ArrowRight', 'ArrowLeft') + ax('KeyD', 'KeyA'), -1, 1), 3.6); this.k.y = ease(this.k.y, ax('KeyE', 'KeyQ'), 3);
    if (K.has('ShiftLeft') || K.has('Equal') || K.has('PageUp')) this.thr = Math.min(1, this.thr + dt * .45); if (K.has('ControlLeft') || K.has('Minus') || K.has('PageDown') || K.has('KeyZ')) this.thr = Math.max(0, this.thr - dt * .45);
    const ex = v => Math.sign(v) * Math.abs(v) ** 1.45; let p = ex(this.st.y) * (this.opt.invert ? -1 : 1), r = ex(this.st.x), y = 0; if (this.tl && !this.st.on && this.tl.r !== undefined) { r = ex(clamp(this.tl.r, -1, 1)); p = ex(clamp(this.tl.p, -1, 1)); }
    const g = navigator.getGamepads ? [...navigator.getGamepads()].find(Boolean) : null; let gb = false; if (g) { const dz = v => Math.abs(v) < .1 ? 0 : ex(v); r += dz(g.axes[0] || 0); p += dz(g.axes[1] || 0); y += dz(g.axes[2] || 0); const u = (g.buttons[7]?.value || 0) - (g.buttons[6]?.value || 0); this.thr = clamp(this.thr + u * dt * .6, 0, 1); gb = g.buttons[0]?.pressed; }
    this.pitch = clamp(p + this.k.p, -1, 1); this.roll = clamp(r + this.k.r, -1, 1); this.yaw = clamp(y + this.k.y, -1, 1); this.brake = !!this.brk || K.has('Space') || K.has('KeyB') || gb;
    if (performance.now() - this.look.t > 2600 && !this.keepLook) { const e = Math.exp(-dt * 2.2); this.look.x *= e; this.look.y *= e; }
    $('lever').style.bottom = this.thr * 82 + '%'; $('thrFill').style.height = this.thr * 82 + 9 + '%';
  }
  recenter() { if (this.tl) this.tl.p0 = undefined, this.tl = null; }
}
