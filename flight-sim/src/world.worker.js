import { WorldCore } from './worldcore.js';
let core;
const buffers = (o, s = new Set()) => { if (!o || typeof o !== 'object') return s; if (ArrayBuffer.isView(o)) s.add(o.buffer); else if (typeof ImageBitmap !== 'undefined' && o instanceof ImageBitmap) s.add(o); else for (const k in o) buffers(o[k], s); return s; };
onmessage = async ({ data: { id, fn, a } }) => {
  try {
    if (fn === 'start') { core = new WorldCore(a[0]); const c = new OffscreenCanvas(4, 4); if (!c.getContext('2d')) throw new Error('no 2d canvas in worker'); new Path2D('M0 0L1 1'); postMessage({ id, r: true }); return; }
    const r = await core[fn](...a), own = fn === 'init' ? { over: r.over.slice(), far: r.far.slice() } : r;
    postMessage({ id, r: own }, [...buffers(own)]);
  } catch (e) { postMessage({ id, e: String(e && e.stack || e) }); }
};
