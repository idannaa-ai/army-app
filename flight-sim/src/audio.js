// Engine, wind and cues, synthesised: nothing to download.
export class Sound {
  constructor() { this.on = true; }
  start(kind) {
    try {
      this.c = this.c || new (window.AudioContext || window.webkitAudioContext)(); this.c.resume?.(); this.stop(); const c = this.c, g = this.out = c.createGain(); g.gain.value = 0; const lim = c.createDynamicsCompressor(); g.connect(lim); lim.connect(c.destination); this.kind = kind; this.n = [];
      if (!this.noise) { const b = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), d = b.getChannelData(0); let l = 0; for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; l = l * .96 + w * .04; d[i] = w * .35 + l * 2.2; } this.noise = b; }
      const src = (f, q, type) => { const s = c.createBufferSource(); s.buffer = this.noise; s.loop = true; const fl = c.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q; const v = c.createGain(); v.gain.value = 0; s.connect(fl); fl.connect(v); v.connect(g); s.start(); this.n.push(s); return { f: fl.frequency, g: v.gain }; }, osc = (t, w) => { const o = c.createOscillator(); o.type = t; const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = w; const v = c.createGain(); v.gain.value = 0; o.connect(f); f.connect(v); v.connect(g); o.start(); this.n.push(o); return { f: o.frequency, g: v.gain, lp: f.frequency }; };
      this.wind = src(700, .5, 'bandpass'); if (kind === 'jet') { this.rum = src(180, .4, 'lowpass'); this.roar = src(900, .4, 'bandpass'); this.wh = osc('sine', 9000); this.wh2 = osc('triangle', 6000); } else { this.a = osc('sawtooth', 420); this.b = osc('square', 260); this.cc = osc('triangle', 900); this.pn = src(260, .8, 'bandpass'); }
      this.warn = osc('square', 1800);
    } catch (e) { this.c = null; }
  }
  stop() { for (const n of this.n || []) try { n.stop(); } catch (e) { /* already stopped */ } this.n = []; if (this.out) { this.out.disconnect(); this.out = null; } }
  update(f, view, quiet) {
    if (!this.c || !this.out) return; const t = this.c.currentTime, s = (p, v, k = .08) => p.setTargetAtTime(v, t, k), dead = !!f.dead, in_ = view === 'cockpit' ? .55 : view === 'bird' ? .6 : 1; s(this.out.gain, this.on && !quiet ? .55 : 0, .15); const V = f.ias;
    s(this.wind.g, Math.min(.5, (V / (this.kind === 'jet' ? 330 : 75)) ** 2 * .5)); s(this.wind.f, 350 + V * 3.2);
    if (this.kind === 'jet') { const e = dead ? 0 : f.eng; s(this.rum.g, (.12 + e * .5 + f.ab * .7) * in_); s(this.rum.f, 90 + e * 180 + f.ab * 160); s(this.roar.g, (.03 + e * .13 + f.ab * .22) * in_); s(this.wh.f, 1500 + f.rpm * 2600); s(this.wh.g, dead ? 0 : .012 + (1 - e) * .012); s(this.wh2.f, 700 + f.rpm * 1200); s(this.wh2.g, dead ? 0 : .010); }
    else { const h = 28 + f.rpm * 52, e = dead ? 0 : .35 + f.eng * .65; s(this.a.f, h); s(this.a.g, .28 * e * in_); s(this.a.lp, 240 + f.eng * 520); s(this.b.f, h * .5); s(this.b.g, .16 * e * in_); s(this.cc.f, h * 2.01); s(this.cc.g, .10 * e * in_); s(this.pn.g, .20 * e * in_); s(this.pn.f, 200 + h * 5); }
    s(this.warn.f, 520, .01); s(this.warn.g, f.stalled && !dead ? (Math.sin(t * 40) > 0 ? .05 : 0) : 0, .01);
  }
  blip(f0, f1, d = .16, v = .16, type = 'sine') { if (!this.c || !this.on) return; const c = this.c, o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.setValueAtTime(f0, c.currentTime); o.frequency.exponentialRampToValueAtTime(f1, c.currentTime + d); g.gain.setValueAtTime(v, c.currentTime); g.gain.exponentialRampToValueAtTime(.001, c.currentTime + d); o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + d); }
  thump(v = .5) { if (!this.c || !this.on || !this.noise) return; const c = this.c, s = c.createBufferSource(); s.buffer = this.noise; const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(700, c.currentTime); f.frequency.exponentialRampToValueAtTime(60, c.currentTime + .7); const g = c.createGain(); g.gain.setValueAtTime(v, c.currentTime); g.gain.exponentialRampToValueAtTime(.001, c.currentTime + .8); s.connect(f); f.connect(g); g.connect(c.destination); s.start(); s.stop(c.currentTime + .9); }
}
