// Flight model. Real forces (lift, drag, thrust, weight, sideslip) on a point mass; attitude follows
// pilot commands through rate laws limited by dynamic pressure, g and angle of attack.
import * as THREE from 'three';
const G = 9.81, D = Math.PI / 180, clamp = (v, a, b) => Math.min(Math.max(v, a), b), lerp = (a, b, t) => a + (b - a) * t;

export const SPECS = {
  f16: {
    id: 'f16', name: 'F-16 סופה', kind: 'jet', mass: 12500, S: 27.87, CL0: .05, CLa: 4.4, stall: 24 * D, CD0: .0195, k: .118, CDgear: .024, CDflap: .03, CDbrake: .055, CLflap: .45, CYb: 1.1,
    mil: 76000, ab: 127000, idle: 2500, spool: .55, gMax: 9, gMin: -3, aMax: 22 * D, roll: 230 * D, qRef: 7000, rate: 7, gearH: 2.05, rest: 0, vr: 72, steer: .5, brake: 4.6, crashV: 6.5, hardV: 3.2, wing: 4.9, len: 7.6, vref: 75, vne: 780, cam: 21, gearMax: 160
  },
  cub: {
    id: 'cub', name: 'פייפר סופר קאב', kind: 'prop', mass: 740, S: 16.6, CL0: .28, CLa: 4.7, stall: 15.5 * D, CD0: .038, k: .056, CDgear: 0, CDflap: .055, CDbrake: 0, CLflap: .55, CYb: .5,
    power: 112000, tstat: 2350, spool: 1.8, gMax: 3.8, gMin: -1.5, aMax: 18.5 * D, roll: 88 * D, qRef: 420, rate: 5, gearH: 1.72, rest: 10.5 * D, vr: 19, steer: 1.1, brake: 3.4, crashV: 5.2, hardV: 2.6, wing: 5.4, len: 3.6, vref: 26, vne: 72, cam: 13, gearMax: 1e9
  }
};
export const airDensity = h => 1.225 * Math.exp(-Math.max(h, -500) / 9300);
const speedOfSound = h => 340.3 - Math.min(Math.max(h, 0), 11000) * .0041;

export class Flight {
  constructor(spec, world) { this.s = spec; this.w = world; this.p = new THREE.Vector3(); this.v = new THREE.Vector3(); this.q = new THREE.Quaternion(); this.om = new THREE.Vector3(); this.in = { pitch: 0, roll: 0, yaw: 0, thr: 0, brake: false }; this.assist = true; this.reset({ x: 0, y: 1000, z: 0, hdg: 0, v: 60 }); this.a = new THREE.Vector3(); }
  reset(o) {
    this.p.set(o.x, o.y, o.z); this.q.setFromEuler(new THREE.Euler(o.pitch || 0, -o.hdg, 0, 'YXZ')); this.v.set(Math.sin(o.hdg) * o.v, 0, -Math.cos(o.hdg) * o.v); this.om.set(0, 0, 0);
    this.gear = o.gear ?? (this.s.kind === 'prop' ? 1 : 0); this.gearCmd = this.gear; this.flap = this.flapCmd = o.flap || 0; this.eng = this.in.thr = o.thr ?? .6; this.air = !o.ground; this.ground = !!o.ground; this.dead = null; this.touch = null; this.n = 1; this.alpha = this.beta = 0; this.brk = 0; this.t = 0; this.tAir = 0; this.stalled = false; this.mach = 0; this.rpm = .5; this.ab = 0; this.agl = 100; this.ias = o.v; this.tas = o.v;
    if (o.ground) { this.p.y = this.w.ground(o.x, o.z) + this.s.gearH; this.setAtt(this.s.rest, 0, o.hdg); }
  }
  setAtt(pitch, bank, hdg) { this.q.setFromEuler(new THREE.Euler(pitch, -hdg, -bank, 'YXZ')); }
  att() { const e = new THREE.Euler().setFromQuaternion(this.q, 'YXZ'); return { pitch: e.x, bank: -e.z, hdg: -e.y }; }
  step(dt) { if (this.dead) return; const n = Math.max(1, Math.ceil(dt * 120)); for (let i = 0; i < n && !this.dead; i++) this.sub(dt / n); }

  sub(dt) {
    const s = this.s, I = this.in, X = this._x || (this._x = { f: new THREE.Vector3(), r: new THREE.Vector3(), u: new THREE.Vector3(), F: new THREE.Vector3(), L: new THREE.Vector3(), dq: new THREE.Quaternion(), qi: new THREE.Quaternion() });
    this.t += dt; X.f.set(0, 0, -1).applyQuaternion(this.q); X.r.set(1, 0, 0).applyQuaternion(this.q); X.u.set(0, 1, 0).applyQuaternion(this.q);
    this.gear += clamp(this.gearCmd - this.gear, -dt / 3, dt / 3); this.flap += clamp(this.flapCmd - this.flap, -dt / 2.5, dt / 2.5); this.brk += clamp((I.brake ? 1 : 0) - this.brk, -dt * 3, dt * 3); this.eng += (I.thr - this.eng) * Math.min(1, dt * s.spool * (s.kind === 'jet' ? 1.6 : 2));
    const rho = airDensity(this.p.y), V = this.v.length(), u = this.v.dot(X.f), vv = this.v.dot(X.u), side = this.v.dot(X.r); this.tas = V; this.ias = V * Math.sqrt(rho / 1.225); this.mach = V / speedOfSound(this.p.y);
    const alpha = V > 1 ? Math.atan2(-vv, Math.max(u, .01)) : 0, beta = V > 1 ? Math.asin(clamp(side / V, -1, 1)) : 0, Q = .5 * rho * V * V; this.alpha = alpha; this.beta = beta;
    // aerodynamics
    const st = s.stall * (1 - this.flap * .08), aa = Math.abs(alpha), lin = s.CL0 + s.CLa * alpha, ln = s.CL0 + s.CLa * st * Math.sign(alpha), past = clamp((aa - st) / (7 * D), 0, 1);
    let CL = lerp(aa < st ? lin : ln, 1.05 * Math.sin(2 * alpha), past) + s.CLflap * this.flap * (1 - past * .6); const h = this.p.y - this.w.ground(this.p.x, this.p.z), ge = clamp(1 - h / (s.wing * 2), 0, 1);
    let CD = s.CD0 + s.k * (1 - ge * .4) * CL * CL + s.CDgear * this.gear + s.CDflap * this.flap + s.CDbrake * this.brk + past * 1.6 * Math.sin(alpha) ** 2 + 1.2 * beta * beta;
    let cm = 1; if (s.kind === 'jet') { const m = this.mach; CD += .031 * clamp((m - .88) / .22, 0, 1) - .007 * clamp((m - 1.2) / .8, 0, 1); cm = m > 1 ? 1 / (1 + (m - 1) * .7) : 1; CL *= cm; }
    this.stalled = aa > st && this.air && V > 3; this.ab = 0; let Th;
    if (s.kind === 'jet') { const e = this.eng, dr = Math.pow(rho / 1.225, .72) * (1 + .22 * clamp(this.mach, 0, 1.8)); this.ab = clamp((e - .88) / .12, 0, 1); Th = (e < .88 ? lerp(s.idle, s.mil, Math.pow(e / .88, 1.35)) : lerp(s.mil, s.ab, this.ab)) * dr; this.rpm = .62 + .38 * Math.min(1, e / .88); }
    else { const pw = s.power * Math.pow(this.eng, 1.25) * (rho / 1.225 * 1.13 - .13); Th = Math.min(s.tstat * Math.pow(this.eng, 1.15), .80 * pw / Math.max(V, 6)) * (1 - .35 * clamp((V - 62) / 20, 0, 1)); if (this.eng < .06 && V > 15) Th -= 60; this.rpm = .28 + .72 * this.eng; }
    X.F.set(0, 0, 0).addScaledVector(X.f, Th);
    if (V > .5) { X.L.crossVectors(X.r, this.v).normalize(); X.F.addScaledVector(X.L, Q * s.S * CL); X.F.addScaledVector(this.v, -Q * s.S * CD / V); X.F.addScaledVector(X.r, -Q * s.S * s.CYb * beta); }
    this.n = lerp(this.n, X.F.dot(X.u) / (s.mass * G), Math.min(1, dt * 14)); X.F.y -= s.mass * G;

    // commanded body rates
    const A = this.att(), auth = clamp(Q / s.qRef, 0, 1), cp = Math.cos(A.pitch), cb = Math.cos(A.bank), Vm = Math.max(V, 12); let p, q, r;
    if (this.ground) {
      const roll = clamp(V / s.vr, 0, 1.4), tail = s.rest * (1 - clamp((V - s.vr * .45) / (s.vr * .4), 0, 1)); const want = tail + clamp(I.pitch, -.15, 1) * auth * 13 * D * clamp((V - s.vr * .55) / (s.vr * .4), 0, 1); q = (Math.max(want, s.kind === 'jet' ? 0 : -1 * D) - A.pitch) * 2.4; p = -A.bank * 5; const stc = clamp(I.yaw + I.roll * .9, -1, 1); r = stc * Math.min(V * .07, s.steer) * (1 - .8 * clamp(roll - .35, 0, 1)); q = clamp(q, -.5, .28);
    } else {
      const lvl = this.assist && Math.abs(A.bank) < 72 * D && Math.abs(A.pitch) < 45 * D ? cp / Math.max(cb, .3) : cp * cb, cmd = I.pitch >= 0 ? lerp(lvl, Math.max(s.gMax * .92, lvl), Math.pow(I.pitch, 1.5)) : lerp(lvl, s.gMin, Math.pow(-I.pitch, 1.5)), nz = clamp(cmd, s.gMin, s.gMax);
      const clA = clamp((nz * s.mass * G / Math.max(Q * s.S * cm, 1) - s.CL0 - s.CLflap * this.flap) / s.CLa, -12 * D, s.aMax);   // angle of attack that gives the commanded g
      q = clamp((clA - alpha) * 3.4 * lerp(.35, 1, auth) + (G / Vm) * (this.n - cp * cb) * clamp(V / 25, 0, 1), -1.1, s.kind === 'jet' ? 1.0 : 1.2);
      if (this.stalled) { q -= (aa - st) * 4 + .10; }
      p = I.roll * s.roll * lerp(.12, 1, auth); if (this.stalled && s.kind === 'prop') p += Math.sin(this.t * 1.7) * .35 + beta * 3; if (this.assist && Math.abs(I.roll) < .04 && Math.abs(A.bank) < 6 * D) p -= A.bank * 1.2; else if (this.assist && Math.abs(I.roll) < .04 && Math.abs(A.bank) > 55 * D) p -= Math.sign(A.bank) * Math.min(.9, (Math.abs(A.bank) - 55 * D) * 2);   // let go of the stick and a steep bank eases back to 55 degrees
      r = (G / Vm) * Math.sin(A.bank) * cp * clamp(this.n, 0, 1.2) + beta * 3.2 * lerp(.3, 1, auth) + I.yaw * (s.kind === 'jet' ? .16 : .42) * auth;
      if (s.kind === 'prop') { const g = h < 900 ? .035 : .015; p += Math.sin(this.t * 2.3) * Math.sin(this.t * .71) * g; q += Math.sin(this.t * 1.9 + 1) * Math.sin(this.t * .53) * g * .5; }
    }
    const k = Math.min(1, dt * s.rate); this.om.x += (q - this.om.x) * k; this.om.y += (-r - this.om.y) * k; this.om.z += (-p - this.om.z) * k;
    X.dq.set(this.om.x * dt / 2, this.om.y * dt / 2, this.om.z * dt / 2, 1); this.q.multiply(X.dq).normalize();

    // ground contact
    const gy = this.w.ground(this.p.x, this.p.z), gh = s.gearH * (.25 + .75 * this.gear), pen = gy + gh - this.p.y;
    if (pen > 0) {
      const e = 4, sx = (this.w.ground(this.p.x + e, this.p.z) - this.w.ground(this.p.x - e, this.p.z)) / (2 * e), sz = (this.w.ground(this.p.x, this.p.z + e) - this.w.ground(this.p.x, this.p.z - e)) / (2 * e), vs = this.v.y - this.v.x * sx - this.v.z * sz;
      if (!this.ground) {
        const rw = this.runwayAt(this.p.x, this.p.z), wtr = this.w.isWater(this.p.x, this.p.z), bank = Math.abs(A.bank) / D, sl = Math.hypot(sx, sz); this.touch = { vs: -vs, bank, pitch: A.pitch / D, ias: this.ias, rw, t: this.t, dist: rw?.s, off: rw?.off };
        const bad = wtr ? 'נגיעה במים' : this.gear < .9 ? 'נחיתה בלי כן נסע' : -vs > s.crashV ? 'פגיעה חזקה מדי בקרקע' : bank > (s.kind === 'jet' ? 14 : 20) ? 'כנף נגעה בקרקע' : A.pitch < -9 * D ? 'האף פגע בקרקע' : sl > .16 ? 'שטח תלול מדי לנחיתה' : s.kind === 'jet' && !rw && V > 25 ? 'מטוס קרב לא יכול לנחות מחוץ למסלול' : null;
        if (bad) { this.crash(bad); return; } this.ground = true; this.air = false;
      }
      X.F.y += s.mass * (pen * 160 + clamp(-vs, -3, 8) * 16); const f = this.v.dot(X.f), l = this.v.dot(X.r), mu = (this.runwayAt(this.p.x, this.p.z) ? .02 : .055) * G + (I.brake ? s.brake : 0) + (I.thr < .03 ? .25 : 0);
      if (this.v.length() < .25 && Th < s.mass * mu) this.v.multiplyScalar(0); X.F.addScaledVector(X.f, -s.mass * mu * clamp(f * 2, -1, 1)); X.F.addScaledVector(X.r, -s.mass * clamp(l * 9, -9, 9)); this.tAir = 0;
      if (this.w.isWater(this.p.x, this.p.z)) { this.crash('ירידה למים'); return; } if (pen > .9) this.p.y = gy + gh - .9;
    } else if (this.ground && pen < -.25) { this.ground = false; this.air = true; this.tAir = 0; } else if (this.air) this.tAir += dt;
    this.a.copy(X.F).divideScalar(s.mass); this.v.addScaledVector(this.a, dt); this.p.addScaledVector(this.v, dt); this.agl = h - s.gearH;
    if (this.gearCmd && this.ias > s.gearMax && s.kind === 'jet') this.gearCmd = 0;
  }
  runwayAt(x, z, m = 6) { for (const r of this.w.runways) { const dx = x - r.a[0], dz = z - r.a[1], s = dx * r.u[0] + dz * r.u[1], t = -dx * r.u[1] + dz * r.u[0]; if (s > -20 && s < r.L + 20 && Math.abs(t) < r.w / 2 + m) { const f = this.v.x * r.u[0] + this.v.z * r.u[1]; if (f >= 0) return { r, s, off: t }; } } return null; }
  crash(why) { this.dead = why; this.v.set(0, 0, 0); this.eng = 0; }
}
