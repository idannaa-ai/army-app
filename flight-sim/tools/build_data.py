#!/usr/bin/env python3
"""Builds the simulator's data pack from the raw open data that fetch_data.py downloads.

usage: build_data.py RAW_DIR OUT_DIR

World frame: UTM 36N metres, re-centred on (CX, CY). x = east, z = south, y = up.
The region is 81.92 x 163.84 km, cut in 8 x 16 tiles of 10.24 km ("L2" tiles).
"""
import io, sys, os, json, zlib, struct, collections
import concurrent.futures as cf
import numpy as np, shapely
import pyarrow.parquet as pq
from PIL import Image
from pyproj import Transformer
from scipy import ndimage as nd
from scipy.spatial import cKDTree

RAW, OUT = sys.argv[1], sys.argv[2]
W, S, NX, NY, T = 655000, 3490240, 8, 16, 10240
E, N = W + NX * T, S + NY * T
CX, CY = (W + E) / 2, (S + N) / 2
os.makedirs(f'{OUT}/t', exist_ok=True); os.makedirs(f'{OUT}/img', exist_ok=True)
TR = Transformer.from_crs(4326, 32636, always_xy=True)
def ll(lon, lat): e, n = TR.transform(lon, lat); return e - CX, CY - n
def togeo(g): return shapely.transform(g, lambda a: np.c_[(lambda p: (p[0] - CX, CY - p[1]))(TR.transform(a[:, 0], a[:, 1]))])
def geoms(t): return togeo(shapely.from_wkb(t['geometry'].to_numpy(zero_copy_only=False)))
def num(t, k): return t[k].to_numpy(zero_copy_only=False).astype(float)
def he(n):
    if not n: return None
    c = dict(n['common'] or []); return c.get('he') or n['primary']

# ---------------------------------------------------------------- airports (civil fields only)
# Threshold positions: OpenStreetMap runway centre lines / OurAirports.
AIRPORTS = [
    dict(id='LLBG', name='נתב״ג', runways=[
        dict(n=('08', '26'), a=(34.8567, 32.0122), b=(34.8990, 32.0187), w=45),
        dict(n=('12', '30'), a=(34.8667, 32.0142), b=(34.8942, 32.0000), w=45),
        dict(n=('03', '21'), a=(34.8864, 31.9967), b=(34.9001, 32.0180), w=60)]),
    dict(id='LLHA', name='חיפה', runways=[dict(n=('15', '33'), a=(35.0413, 32.8158), b=(35.0461, 32.8047), w=30)]),
    dict(id='LLHZ', name='הרצליה', runways=[dict(n=('10', '28'), a=(34.8298, 32.1817), b=(34.8387, 32.1791), w=18)]),
    dict(id='LLMG', name='מגידו', runways=[dict(n=('09', '27'), a=(35.2163, 32.5970), b=(35.2410, 32.5974), w=30)]),
]

# ---------------------------------------------------------------- terrain
def terrain(cov20):
    h = np.load(f'{RAW}/dem20.npy').astype('f4')          # 20 m posts, row 0 = north
    h = np.nan_to_num(h)
    sea = h == 0
    # The DEM is a surface model: inside towns, strip the building bumps so houses are not counted twice.
    op = nd.gaussian_filter(nd.grey_opening(h, size=(9, 9)), 3)
    w = np.clip(nd.gaussian_filter(cov20, 3) * 5, 0, 1)
    h = nd.gaussian_filter(h, .8) * (1 - w) + op * w
    h[sea] = 0
    zz, xx = np.mgrid[0:h.shape[0], 0:h.shape[1]].astype('f4'); xx = xx * 20 - NX * T / 2; zz = zz * 20 - NY * T / 2
    for ap in AIRPORTS:                                    # one tilted plane under each airfield
        pts = []
        for r in ap['runways']:
            r['a'], r['b'] = ll(*r['a']), ll(*r['b'])
            for t in np.linspace(0, 1, 60): pts.append(np.array(r['a']) * (1 - t) + np.array(r['b']) * t)
        P = np.array(pts); v = nd.map_coordinates(h, [(P[:, 1] + NY * T / 2) / 20, (P[:, 0] + NX * T / 2) / 20], order=1)
        c = P.mean(0); k, *_ = np.linalg.lstsq(np.c_[P - c, np.ones(len(P))], v, rcond=None)
        slope = np.hypot(*k[:2]); k[:2] *= min(1, .006 / max(slope, 1e-9))
        ap['plane'] = [float(c[0]), float(c[1]), float(k[0]), float(k[1]), float(k[2])]
        print(ap['id'], 'elev %.1f slope %.2f%% residual max %.1f m' % (k[2], slope * 100, np.abs((P - c) @ k[:2] + k[2] - v).max()))
        j0, j1 = [int(np.clip((f + NY * T / 2) / 20, 0, h.shape[0])) for f in (P[:, 1].min() - 1500, P[:, 1].max() + 1500)]
        i0, i1 = [int(np.clip((f + NX * T / 2) / 20, 0, h.shape[1])) for f in (P[:, 0].min() - 1500, P[:, 0].max() + 1500)]
        X, Z = xx[j0:j1, i0:i1], zz[j0:j1, i0:i1]; d = np.full(X.shape, 1e9, 'f4')
        for r in ap['runways']:
            a, b = np.array(r['a']), np.array(r['b']); ab = b - a; L = np.hypot(*ab); u = ab / L
            t = np.clip((X - a[0]) * u[0] + (Z - a[1]) * u[1], -120, L + 120)
            d = np.minimum(d, np.hypot(X - a[0] - u[0] * t, Z - a[1] - u[1] * t))
        m = 1 - np.clip((d - 160) / 500, 0, 1); m = m * m * (3 - 2 * m)
        pl = (X - c[0]) * k[0] + (Z - c[1]) * k[1] + k[2]
        h[j0:j1, i0:i1] = h[j0:j1, i0:i1] * (1 - m) + pl * m
    return h, sea

# ---------------------------------------------------------------- imagery
def imagery(sea20, cov20):
    H, Wd = NY * 1024, NX * 1024
    im = np.zeros((H, Wd, 3), 'u1'); scl = np.zeros((H // 2, Wd // 2), 'u1')
    for sq, x0, top in (('RYV', 699960, 3500040), ('RXV', 655000, 3500040), ('SYB', 699960, N), ('SXB', 655000, N), ('SYA', 699960, 3600000), ('SXA', 655000, 3600000)):
        a = np.load(f'{RAW}/TCI_{sq}.npy'); r, c = (N - top) // 10, (x0 - W) // 10; a = a[:, :H - r, :Wd - c]
        v = a.any(0); d = im[r:r + a.shape[1], c:c + a.shape[2]]; d[v] = a.transpose(1, 2, 0)[v]
        s = np.load(f'{RAW}/SCL_{sq}.npy')[0]; s = s[:H // 2 - r // 2, :Wd // 2 - c // 2]; dd = scl[r // 2:r // 2 + s.shape[0], c // 2:c // 2 + s.shape[1]]; dd[s > 0] = s[s > 0]
    sea = sea20[:-1, :-1]                                   # 20 m
    lab, n = nd.label(sea); big = np.bincount(lab.ravel())[1:]; sea = np.isin(lab, np.where(big > 50000)[0] + 1)
    lake = nd.binary_opening(scl == 6, iterations=1) & ~sea
    water = (sea & ((scl == 6) | (nd.distance_transform_edt(sea) > 3))) | lake
    print('sea %.1f%% lake %.2f%%' % (sea.mean() * 100, lake.mean() * 100))
    out = np.zeros_like(im); urban = np.clip(nd.gaussian_filter(cov20[:-1, :-1], 4) * 6 - .35, 0, 1)
    def strip(j):
        s = slice(j * 1024, j * 1024 + 1024); p = 8; s2 = slice(max(0, j * 512 - p), j * 512 + 512 + p); off = (j * 512 - s2.start) * 2
        m = nd.zoom(water[s2].astype('f4'), 2, order=1); m = m[off:off + 1024]
        a = im[s].astype('f4') / 255
        g = a.mean(2, keepdims=True); c = np.clip(g + (a - g) * .92, 0, 1)
        c = 1 - (1 - np.minimum(c * .80, 1)) ** 1.18               # lift shadows, roll off the desert
        # the photo's own tower shadows (mid-morning sun) are filled from their lit surroundings; the game casts its own
        ub = nd.zoom(urban[s2], 2, order=1)[off:off + 1024]; lum = c.mean(2); lit = (lum > .27).astype('f4'); wt = nd.gaussian_filter(lit, 7) + 1e-3
        fill = np.dstack([nd.gaussian_filter(c[..., q] * lit, 7) / wt for q in range(3)]) * .92; green = c[..., 1] > np.maximum(c[..., 0], c[..., 2]) * 1.12
        k = (nd.gaussian_filter(np.clip((.30 - lum) / .12, 0, 1) * ub * (1 - green * .75), .7) * np.clip(wt * 4, 0, 1))[..., None]; c = c * (1 - k) + fill * k
        c = c * np.array([.97, 1., .98]); c[..., 0] = np.maximum(c[..., 0], c[..., 2] * .74)
        sh = np.clip((nd.gaussian_filter(a[..., 1], 1.2) - .10) / .30, 0, 1)[..., None]
        wat = np.array([.045, .20, .33]) * (1 - sh) + np.array([.16, .50, .54]) * sh
        m = np.clip(m, 0, 1)[..., None]; out[s] = np.clip((c * (1 - m) + wat * m) * 255 + .5, 0, 255).astype('u1')
    with cf.ThreadPoolExecutor(4) as ex: list(ex.map(strip, range(NY)))
    return out, water

def webp(a, q): b = io.BytesIO(); Image.fromarray(a).save(b, 'WEBP', quality=q, method=5); return b.getvalue()
def save(a, p, q):
    b = webp(a, q)
    if isinstance(p, tuple): PHOTO[p] = b                 # travels inside the tile's own .bin
    else: open(p, 'wb').write(b)
    return len(b)
PHOTO = {}

# ---------------------------------------------------------------- packing helpers
class Pack:
    """little sectioned container: [n][len..] then zlib streams"""
    def __init__(s): s.b = []
    def add(s, a): s.b.append(np.ascontiguousarray(a).tobytes()); return s
    def planes(s, a):                                       # split 16-bit words in byte planes, compresses far better
        a = np.ascontiguousarray(a).astype('<u2' if a.dtype.kind == 'u' else '<i2'); return s.add(a.view('u1').reshape(-1, 2).T)
    def write(s, p):
        raw = struct.pack('<I', len(s.b)) + b''.join(struct.pack('<I', len(x)) for x in s.b); raw += b'\0' * (-len(raw) % 4) + b''.join(x + b'\0' * (-len(x) % 4) for x in s.b)
        z = zlib.compress(raw, 9); open(p, 'wb').write(z); return len(z)
def deltas(coords, first):
    d = np.diff(coords, axis=0, prepend=0); d[first] = coords[first]; return d

def pack_polys(p, gs, unit, ox, oz):
    ring = shapely.get_exterior_ring(gs); c, i = shapely.get_coordinates(ring, return_index=True)
    last = np.r_[i[1:] != i[:-1], True]; c, i = c[~last], i[~last]                      # drop closing vertex
    q = np.round((c - [ox, oz]) / unit).astype('i4'); first = np.r_[True, i[1:] != i[:-1]]
    assert np.abs(q).max() < 32768
    p.add(np.bincount(i, minlength=len(gs)).astype('u1')); d = deltas(q, first); p.planes(d[:, 0].astype('i2')); p.planes(d[:, 1].astype('i2'))

def main():
    ex = cf.ThreadPoolExecutor(4)
    # ---- buildings
    t = pq.read_table(f'{RAW}/ov_building.parquet', columns=['id', 'names', 'min_height', 'subtype', 'class', 'roof_shape', 'has_parts', 'geometry'])
    g = geoms(t); hz = np.load(f'{RAW}/heights.npz'); H, known = hz['h'], hz['known']
    area = shapely.area(g); cen = shapely.centroid(g); bx, bz = shapely.get_x(cen), shapely.get_y(cen)
    inside = (np.abs(bx) < NX * T / 2) & (np.abs(bz) < NY * T / 2) & np.isin(shapely.get_type_id(g), (3, 6))
    cov = np.zeros((NY * 512 + 1, NX * 512 + 1), 'f4')
    k = inside; np.add.at(cov, (((bz[k] + NY * T / 2) / 20).astype(int), ((bx[k] + NX * T / 2) / 20).astype(int)), np.minimum(area[k], 2000) / 400)
    h20, sea = terrain(cov); img, water = imagery(sea, cov)
    print('terrain + imagery done', flush=True)
    # ---- imagery pyramid
    jobs = []
    for j in range(NY):
        for i in range(NX): jobs.append((img[j * 1024:j * 1024 + 1024, i * 1024:i * 1024 + 1024], (i, j), 70))
    den = cov[:-1, :-1].reshape(NY * 128, 4, NX * 128, 4).mean((1, 3)); den = np.clip(nd.gaussian_filter(den, .7) * 3.2, 0, 1) ** .7
    jobs.append(((den * 255).astype('u1'), f'{OUT}/img/lights.webp', 80))
    half = (img.reshape(NY * 512, 2, NX * 512, 2, 3).mean((1, 3)) + .5).astype('u1')
    for j in range(NY // 2):
        for i in range(NX // 2): jobs.append((half[j * 1024:j * 1024 + 1024, i * 1024:i * 1024 + 1024], f'{OUT}/img/1_{i}_{j}.webp', 76))
    root = (img.reshape(NY * 128, 8, NX * 128, 8, 3).mean((1, 3)) + .5).astype('u1'); jobs.append((root, f'{OUT}/img/root.webp', 82))
    far = np.load(f'{RAW}/far.npy').transpose(1, 2, 0).astype('f4') / 255; fd = np.load(f'{RAW}/demfar.npy')
    fz = nd.zoom(fd[:-1, :-1], 4, order=1); blank = far.sum(2) == 0
    lab, n = nd.label(fz <= .3); big = np.bincount(lab.ravel()); big[0] = 0; fsea = lab == big.argmax()
    dead = (far[..., 0] < .13) & (far[..., 2] > far[..., 0] * 1.3) & (fz < -150)
    dead |= (far[..., 0] < .13) & (far[..., 2] > far[..., 0] * 1.15) & (fz < -205) & (fz > -216)
    fc = 1 - (1 - np.minimum(far * .80, 1)) ** 1.18; fc[..., 0] = np.maximum(fc[..., 0], fc[..., 2] * .74); fc[blank] = (.62, .53, .40)
    fc[nd.binary_dilation(fsea, iterations=1) | nd.binary_opening(dead)] = (.045, .20, .33)
    jobs.append(((fc * 255).clip(0, 255).astype('u1'), f'{OUT}/img/far.webp', 78))
    sz = list(ex.map(lambda a: save(*a), jobs)); print('imagery MB', sum(sz) / 1e6, flush=True)
    # ---- heights
    q = np.round((h20[::2, ::2] + 500) * 20).clip(0, 65535).astype('i4')                 # 40 m posts, 5 cm units
    Pack().planes(np.diff(q[::4, ::4], axis=1, prepend=0).astype('i2')).planes(np.diff(np.round((fd[::2, ::2] + 500) * 20).clip(0, 65535).astype('i4'), axis=1, prepend=0).astype('i2')).write(f'{OUT}/heights.bin')
    # ---- building attributes
    cls = np.array([str(c) for c in t['class'].to_pylist()]); sub = np.array([str(c) for c in t['subtype'].to_pylist()])
    nf = np.load(f'{RAW}/heights.npz')['floors']
    rs = np.array([str(c) for c in t['roof_shape'].to_pylist()]); mh = np.nan_to_num(num(t, 'min_height'))
    px = lambda x, z: (((z + NY * T / 2) / 10).astype(int).clip(0, NY * 1024 - 1), ((x + NX * T / 2) / 10).astype(int).clip(0, NX * 1024 - 1))
    roof = img[px(bx, bz)].astype(int); red = (roof[:, 0] - roof[:, 2] > 26) & (roof[:, 0] > roof[:, 1] + 10)
    # style: 0 house, 1 apartments, 2 glass tower/office, 3 industrial, 4 chimney/mast   bit 4: pitched roof   bit 5: dome
    per = shapely.length(g); rnd = 4 * np.pi * area / np.maximum(per, 1) ** 2
    st = np.where(H < 9.5, 0, 1); off = np.isin(sub, ('commercial',)) | np.isin(cls, ('office', 'hotel', 'commercial', 'retail'))
    st[(H > 25) & off] = 2; st[(H > 95) & ~np.isin(cls, ('apartments', 'residential'))] = 2
    st[np.isin(sub, ('industrial', 'agricultural')) | ((area > 1800) & (H < 16))] = 3; st[np.isnan(nf) & (area < 900) & (H > 90) & (rnd > .93) & (H / np.sqrt(area) > 7)] = 4       # power-station stacks
    pitched = np.isin(rs, ('hipped', 'gabled', 'pyramidal')) | (red & (H < 11) & (area < 450) & (np.char.str_len(rs) == 4)); dome = np.isin(rs, ('dome', 'round')) & (rnd > .6)
    style = (st | pitched * 16 | dome * 32).astype('u1')
    c565 = ((roof[:, 0] >> 3) << 11 | (roof[:, 1] >> 2) << 5 | roof[:, 2] >> 3).astype('u2')
    metro = np.zeros(len(g), bool)
    for lo, la, r in ((34.80, 32.07, 13000), (35.20, 31.78, 9000), (35.01, 32.80, 10000)): x, z = ll(lo, la); metro |= np.hypot(bx - x, bz - z) < r
    clear = np.ones(len(g), bool)                                                         # nothing on or beside a runway
    for ap in AIRPORTS:
        for r in ap['runways']: clear &= shapely.distance(cen, shapely.LineString([r['a'], r['b']])) > r['w'] / 2 + 30
    keep = inside & clear & (area > np.where(metro, 24, 90)) & ~np.isin(st, (9,))
    sg = np.where(shapely.get_type_id(g) == 6, shapely.get_geometry(g, 0), g)
    def simp(a, tol0):
        r = shapely.orient_polygons(shapely.simplify(shapely.polygons(shapely.get_exterior_ring(a)), tol0)); n = shapely.get_num_coordinates(r)
        for tol in (1., 2., 4.): b = n > 60; r[b] = shapely.simplify(r[b], tol); n = shapely.get_num_coordinates(r)
        return r, (n > 3) & (n < 250) & ~shapely.is_empty(r)
    sg[keep], ok = simp(sg[keep], np.where(metro[keep], .45, .9)); keep[np.where(keep)[0][~ok]] = False
    hp = np.array(t['has_parts'].to_pylist()) == True; ids = t['id'].to_pylist()
    pt = pq.read_table(f'{RAW}/ov_building_part.parquet'); pg = geoms(pt); par = pt['building_id'].to_pylist(); at = {ids[i]: i for i in np.where(hp)[0]}
    ph, pf, pm = num(pt, 'height'), num(pt, 'num_floors'), np.nan_to_num(num(pt, 'min_height')); prs = [str(x) for x in pt['roof_shape'].to_pylist()]
    special = keep & ((H >= 45) | (mh > 0)); replaced = np.zeros(len(g), bool); recs = []
    for i in range(len(pg)):
        b = at.get(par[i]); hh = ph[i] if ph[i] == ph[i] else pf[i] * 3.3 + 1.5
        if b is None or not keep[b] or shapely.get_type_id(pg[i]) != 3 or hh != hh or hh <= pm[i] or hh > 360: continue
        replaced[b] = True; recs.append((shapely.simplify(shapely.polygons(shapely.get_exterior_ring(pg[i])), .4), hh, pm[i], (style[b] & 15) | (32 if prs[i] in ('dome', 'onion', 'round') else 0) | (16 if prs[i] in ('pyramidal', 'hipped') else 0), c565[b]))
    for i in np.where(special & ~replaced)[0]: recs.append((sg[i], H[i], min(mh[i], H[i] - 1) if mh[i] < H[i] else 0, style[i], c565[i]))
    recs = [r for r in recs if 3 < shapely.get_num_coordinates(r[0]) < 250]
    rg = shapely.orient_polygons(np.array([r[0] for r in recs])); rc = shapely.centroid(rg); ox, oz = np.round(shapely.get_x(rc)), np.round(shapely.get_y(rc))
    gy = nd.map_coordinates(h20, [(oz + NY * T / 2) / 20, (ox + NX * T / 2) / 20], order=1)
    p = Pack().add(np.c_[ox, oz].astype('<i4')); p.planes(np.round((gy + 500) * 10).astype('u2')).planes(np.round([r[1] * 10 for r in recs]).astype('u2')).planes(np.round([r[2] * 10 for r in recs]).astype('u2')).planes(np.array([r[4] for r in recs], 'u2')).add(np.array([r[3] for r in recs], 'u1'))
    pack_polys(p, shapely.transform(rg, lambda a: a - np.repeat(np.c_[ox, oz], shapely.get_num_coordinates(rg), axis=0)), .1, 0, 0)
    print('special buildings', len(recs), 'bytes', p.write(f'{OUT}/special.bin'))
    normal = keep & ~special & ~replaced; print('buildings kept', normal.sum(), 'in metros', (normal & metro).sum(), flush=True)
    # ---- roads
    s = pq.read_table(f'{RAW}/ov_segment.parquet'); sgm = geoms(s); C = {'motorway': 1, 'trunk': 2, 'primary': 3, 'secondary': 4, 'tertiary': 5, 'residential': 6, 'unclassified': 6, 'living_street': 6, 'pedestrian': 7, 'service': 7, 'unknown': 8, 'track': 8}
    rc_ = np.array([9 if a == 'rail' and b in ('standard_gauge', 'light_rail', 'unknown') else C.get(b, 0) if a == 'road' else 0 for a, b in zip(s['subtype'].to_pylist(), s['class'].to_pylist())])
    tun = np.array([bool(f) and any('is_tunnel' in (x['values'] or []) and x['between'] is None for x in f) for f in s['road_flags'].to_pylist()])
    link = np.zeros(len(rc_), bool); m = (rc_ > 0) & ~tun & (shapely.get_type_id(sgm) == 1); rl, rcl = shapely.simplify(sgm[m], .9), rc_[m]
    inf = pq.read_table(f'{RAW}/ov_infrastructure.parquet', filters=[('subtype', '=', 'airport')]); ig = geoms(inf); ic = np.array(inf['class'].to_pylist())
    civ = shapely.union_all([shapely.buffer(shapely.LineString([r['a'], r['b']]), 1800) for a in AIRPORTS for r in a['runways']]); near = shapely.intersects(ig, civ)
    tx = near & np.isin(ic, ('taxiway', 'taxilane')) & (shapely.get_type_id(ig) == 1); rl = np.r_[rl, shapely.simplify(ig[tx], .5)]; rcl = np.r_[rcl, np.full(tx.sum(), 10)]
    aprons = ig[near & (ic == 'apron') & (shapely.get_type_id(ig) == 3)]
    tree = shapely.STRtree(rl); ti = ((bx + NX * T / 2) // T).astype(int); tj = ((bz + NY * T / 2) // T).astype(int); order = np.argsort(-H * np.sqrt(area)); order = order[normal[order]]
    tot = collections.Counter(); have = []
    def tile(a):
        i, j = a; x0, z0 = i * T - NX * T / 2, j * T - NY * T / 2; ox, oz = x0 + T / 2, z0 + T / 2; p = Pack()
        hh = q[j * 256:j * 256 + 257, i * 256:i * 256 + 257]; p.planes(np.diff(hh, axis=1, prepend=0).astype('i2'))
        b = order[(ti[order] == i) & (tj[order] == j)]
        p.planes(np.round(H[b] * 10).astype('u2')).planes(c565[b]).add(style[b])
        if len(b): pack_polys(p, sg[b], .2, ox, oz)
        else: p.add(np.zeros(0, 'u1')).add(np.zeros(0, 'u1')).add(np.zeros(0, 'u1'))
        box = shapely.box(x0 - 30, z0 - 30, x0 + T + 30, z0 + T + 30); r = tree.query(box); r = r[np.argsort(-rcl[r])]
        cl = shapely.clip_by_rect(rl[r], x0 - 30, z0 - 30, x0 + T + 30, z0 + T + 30); parts, pi = shapely.get_parts(cl, return_index=True); k = (shapely.get_type_id(parts) == 1); parts, pi = parts[k], pi[k]
        c, ci = shapely.get_coordinates(parts, return_index=True); nn = np.bincount(ci, minlength=len(parts)) if len(parts) else np.zeros(0, int)
        while len(nn) and nn.max() > 250:                                                 # split very long lines
            w_ = [shapely.linestrings(x) for g_ in parts for x in (lambda a_: [a_[s_:s_ + 201] for s_ in range(0, len(a_) - 1, 200)])(shapely.get_coordinates(g_))]; rep = [(max(1, -(-(n_ - 1) // 200))) for n_ in nn]
            pi = np.repeat(pi, rep); parts = np.array(w_); c, ci = shapely.get_coordinates(parts, return_index=True); nn = np.bincount(ci)
        p.add(rcl[r][pi].astype('u1')).add(nn.astype('u1')); d = deltas(np.round((c - [ox, oz]) / .25).astype('i4'), np.r_[True, ci[1:] != ci[:-1]][:len(ci)]) if len(c) else np.zeros((0, 2), 'i4')
        p.planes(d[:, 0].astype('i2')).planes(d[:, 1].astype('i2'))
        ap = [a_ for a_ in aprons if a_.intersects(box)]
        if ap: pack_polys(p, shapely.simplify(np.array(ap), 1.5), .5, ox, oz)
        else: p.add(np.zeros(0, 'u1')).add(np.zeros(0, 'u1')).add(np.zeros(0, 'u1'))
        p.add(np.frombuffer(PHOTO[i, j], 'u1'))
        return i, j, p.write(f'{OUT}/t/{i}_{j}.bin'), len(b), len(parts)
    for i, j, n_, nb, nr in map(tile, [(i, j) for j in range(NY) for i in range(NX)]): tot['bytes'] += n_; tot['b'] += nb; tot['r'] += nr; tot['max'] = max(tot['max'], n_)
    print('tiles', dict(tot), flush=True)
    # ---- meta
    d = pq.read_table(f'{RAW}/ov_division.parquet'); dg = geoms(d); lab = []
    for n_, st_, c_, po, g_ in zip(d['names'].to_pylist(), d['subtype'].to_pylist(), d['class'].to_pylist(), d['population'].to_pylist(), dg):
        if st_ == 'locality' and c_ in ('city', 'town') and (po or 0) >= 25000: lab.append([he(n_), round(g_.x), round(g_.y), po])
    lab.sort(key=lambda a: -a[3]); seen = set(); lab = [a for a in lab if not (a[0] in seen or seen.add(a[0]))]
    big = [i for i in np.argsort(-H)[:400] if keep[i] and known[i] and t['names'][int(i)].as_py()]
    towers = [[he(t['names'][int(i)].as_py()), round(bx[i]), round(bz[i]), round(H[i])] for i in big[:60]]
    json.dump(dict(center=[CX, CY], labels=lab, towers=towers, airports=AIRPORTS, imagery='2024-04-04'), open(f'{OUT}/meta.json', 'w'), ensure_ascii=False, separators=(',', ':'))
    np.savez(f'{RAW}/debug.npz', bx=bx[keep], bz=bz[keep], H=H[keep], area=area[keep])
main()
