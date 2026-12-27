#!/usr/bin/env python3
"""Downloads the open data behind the simulator and estimates missing building heights.

usage: fetch_data.py RAW_DIR        (about 1 GB, a few minutes)
needs: pip install pyarrow rasterio shapely pyproj scipy scikit-learn pillow numpy

Sources, all anonymous public buckets:
  Sentinel-2 L2A true colour (Copernicus), Copernicus DEM GLO-30, Overture Maps 2026-12-16.0 (OpenStreetMap + Microsoft
  footprints, roads, airports, names), GlobalBuildingAtlas LoD1 heights (TUM, CC BY-NC 4.0: non-commercial use only).
"""
import os, sys, re, json, time, urllib.request
os.environ.setdefault('GDAL_DISABLE_READDIR_ON_OPEN', 'EMPTY_DIR')
if os.environ.get('SSL_CERT_FILE'): os.environ.setdefault('CURL_CA_BUNDLE', os.environ['SSL_CERT_FILE'])
import concurrent.futures as cf
import numpy as np, rasterio, shapely
import pyarrow as pa, pyarrow.compute as pc, pyarrow.dataset as ds, pyarrow.fs as fs, pyarrow.parquet as pq
from pyproj import Transformer
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject
from rasterio.windows import from_bounds
from scipy.spatial import cKDTree

RAW = sys.argv[1]; os.makedirs(RAW, exist_ok=True); os.chdir(RAW)
s3 = fs.S3FileSystem(anonymous=True, region='us-west-2', proxy_options=os.environ.get('HTTPS_PROXY'))

def imagery(sq):
    l,q=sq[0],sq[1:]
    W,S,E,N=655000,3490240,655000+81920,3490240+163840
    t0=time.time()
    for band in ('TCI','SCL'):
        u=f'/vsicurl/https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/36/{l}/{q}/2024/4/S2A_36{sq}_20240404_0_L2A/{band}.tif'
        with rasterio.open(u) as d:
            b=d.bounds; w=(max(W,b.left),max(S,b.bottom),min(E,b.right),min(N,b.top)); res=d.res[0]
            win=from_bounds(*w,d.transform).round_offsets().round_lengths()
            a=d.read(window=win); np.save(f'{band}_{sq}.npy',a); print(sq,band,w,a.shape,d.overviews(1),round(time.time()-t0),flush=True)

def overture(th, ty, cols):
    t0=time.time()
    d=ds.dataset(f'overturemaps-us-west-2/release/2026-12-16.0/theme={th}/type={ty}/',filesystem=s3,format='parquet')
    x0,y0,x1,y1=34.622,31.511,35.548,33.023; b=pc.field
    have=d.schema.names; c=[k for k in cols.split(',') if k in have]
    t=d.to_table(columns=c,filter=(b('bbox','xmin')<x1)&(b('bbox','xmax')>x0)&(b('bbox','ymin')<y1)&(b('bbox','ymax')>y0))
    pq.write_table(t,f'ov_{ty}.parquet'); print(ty,t.num_rows,'missing',set(cols.split(','))-set(c),round(time.time()-t0),'s')

def elevation():
    def go(a):
        la,lo=a; n=f'Copernicus_DSM_COG_10_N{la:02d}_00_E{lo:03d}_00_DEM'
        try:
            with rasterio.open(f'/vsicurl/https://copernicus-dem-30m.s3.amazonaws.com/{n}/{n}.tif') as d:
                f=(la in(31,32,33) and lo in(34,35)); s=1 if f else 8
                a=d.read(1,out_shape=(d.height//s,d.width//s)); return la,lo,d.transform*d.transform.scale(s,s),a,f
        except Exception as e: return None
    with cf.ThreadPoolExecutor(10) as ex: R=[r for r in ex.map(go,[(a,o) for a in range(30,35) for o in range(32,38)]) if r]
    print(len(R),'dem tiles')
    def warp(E,N,w,h,res,only):
        o=np.zeros((h,w),'f4'); m=np.zeros((h,w),'f4')
        for la,lo,t,a,f in R:
            if only and not f: continue
            x=np.full((h,w),np.nan,'f4'); reproject(a,x,src_transform=t,src_crs=4326,dst_transform=from_origin(E,N,res,res),dst_crs=32636,resampling=Resampling.bilinear,dst_nodata=np.nan,src_nodata=-9999)
            k=~np.isnan(x)&(m==0); o[k]=x[k]; m[k]=1
        return o
    # posts at 20m, sample centred on posts
    np.save('dem20.npy',warp(655000-10,3654080+10,4097,8193,20,True))
    np.save('demfar.npy',warp(532120-320,3735360+320,513,513,640,False))

def backdrop():
    B='https://sentinel-cogs.s3.us-west-2.amazonaws.com/'
    def get(u): return urllib.request.urlopen(u,timeout=25).read().decode()
    def best(a):
        z,l,q=a
        ps=re.findall(r'<Prefix>(sentinel[^<]*S2[^<]*)</Prefix>',get(f'{B}?list-type=2&prefix=sentinel-s2-l2a-cogs/{z}/{l}/{q}/2024/4/&delimiter=/'))
        c=[]
        for p in ps:
            n=p.rstrip('/').split('/')[-1]
            try: j=json.loads(get(B+p+n+'.json'))['properties']; c.append((j.get('eo:cloud_cover',99)+j.get('s2:nodata_pixel_percentage',0),'20240404' not in n,p))
            except Exception: pass
        c.sort(); r=[x for x in c if not x[1] and x[0]<3][:1]+c[:1]
        out=[]
        for _,_,p in r[:1]:
            with rasterio.open('/vsicurl/'+B+p+'TCI.tif') as d:
                h=d.height//16; a=d.read(out_shape=(3,h,h)); out.append((d.transform*d.transform.scale(16,16),d.crs,a,p.split('/')[-2],c[0][0]))
        return out
    L=[(36,'R',x) for x in('WU','XU','YU','WV','XV','YV')]+[(36,'S',x) for x in('WA','XA','YA','XB','YB','XC','YC')]+[(37,'R','BP'),(37,'R','BQ'),(37,'S','BR'),(37,'S','BS'),(37,'S','BT')]
    def safe(a):
        try: return best(a)
        except Exception as e: print(a,e); return []
    with cf.ThreadPoolExecutor(18) as ex: R=[x for r in ex.map(safe,L) for x in r]
    R.sort(key=lambda r:'20240404' not in r[3])
    o=np.zeros((3,2048,2048),'u1')
    for t,crs,a,n,c in R:
        print(n,round(c,2)); x=np.zeros_like(o)
        reproject(a,x,src_transform=t,src_crs=crs,dst_transform=from_origin(532120,3735360,160,160),dst_crs=32636,resampling=Resampling.bilinear,src_nodata=0,dst_nodata=0)
        k=(o.sum(0)==0)&(x.sum(0)>0); o[:,k]=x[:,k]
    np.save('far.npy',o)

def atlas():
    T=Transformer.from_crs(32636,4326,always_xy=True)
    c=[T.transform(x,y) for x in(654000,738000) for y in (3489000,3655000)]
    x0,x1=min(a[0] for a in c),max(a[0] for a in c); y0,y1=min(a[1] for a in c),max(a[1] for a in c)
    print(x0,y0,x1,y1)
    def one(n):
        p=f'us-west-2.opendata.source.coop/tge-labs/globalbuildingatlas-lod1/{n}.parquet'
        f=pq.ParquetFile(s3.open_input_file(p)); md=f.metadata
        ix={md.schema.column(i).path:i for i in range(md.num_columns)}
        keep=[]
        for g in range(md.num_row_groups):
            r=md.row_group(g); st=lambda k:r.column(ix[k]).statistics
            if st('bbox.xmin').min<x1 and st('bbox.xmax').max>x0 and st('bbox.ymin').min<y1 and st('bbox.ymax').max>y0: keep.append(g)
        print(n,len(keep),'of',md.num_row_groups,sum(md.row_group(g).total_byte_size for g in keep)/1e6,'MB',flush=True)
        import pyarrow.compute as pc
        def rd(g):
            ff=pq.ParquetFile(s3.open_input_file(p)); t=ff.read_row_group(g,columns=['source','height','var','bbox','geometry'])
            b=t['bbox'].combine_chunks(); q=lambda k:pc.struct_field(b,k)
            return t.filter(pc.and_(pc.and_(pc.less(q('xmin'),x1),pc.greater(q('xmax'),x0)),pc.and_(pc.less(q('ymin'),y1),pc.greater(q('ymax'),y0))))
        with cf.ThreadPoolExecutor(12) as ex: ts=list(ex.map(rd,keep))
        return pa.concat_tables(ts)
    with cf.ThreadPoolExecutor(2) as ex: t=pa.concat_tables(ex.map(one,['e030_n35_e035_n30','e035_n35_e040_n30']))
    pq.write_table(t,'gba.parquet'); print(t.num_rows)

def heights():
    from sklearn.ensemble import HistGradientBoostingRegressor as G
    from sklearn.model_selection import GroupKFold
    t0=time.time(); T=Transformer.from_crs(4326,32636,always_xy=True)
    g=pq.read_table('gba.parquet',columns=['height','var','bbox']); b=g['bbox'].combine_chunks()
    gx,gy=T.transform((b.field('xmin').to_numpy()+b.field('xmax').to_numpy())/2,(b.field('ymin').to_numpy()+b.field('ymax').to_numpy())/2)
    gh=g['height'].to_numpy(); gv=g['var'].to_numpy()
    o=pq.read_table('ov_building.parquet',columns=['height','num_floors','geometry','class','subtype'])
    h=o['height'].to_numpy(zero_copy_only=False).astype(float); f=o['num_floors'].to_numpy(zero_copy_only=False).astype(float)
    geo=shapely.from_wkb(o['geometry'].to_numpy(zero_copy_only=False))
    geo=shapely.transform(geo,lambda a:np.c_[T.transform(a[:,0],a[:,1])])
    c=shapely.centroid(geo); x,y=shapely.get_x(c),shapely.get_y(c); area=shapely.area(geo); per=shapely.length(geo)
    print('geo',round(time.time()-t0)); K=cKDTree(np.c_[gx,gy]); d,i=K.query(np.c_[x,y],workers=4)
    H=np.where(d<12,gh[i],np.nan); V=np.where(d<12,gv[i],np.nan)
    # local context from GBA: neighbourhood mean / p90 of heights, density
    KO=cKDTree(np.c_[x,y]); 
    cell=lambda s:(np.floor(x/s).astype(int),np.floor(y/s).astype(int))
    def agg(s):
        a,b=cell(s); k=a.astype(np.int64)*100000+b; u,inv=np.unique(k,return_inverse=True); w=np.nan_to_num(H); n=np.bincount(inv)
        m=np.bincount(inv,w*area)/np.bincount(inv,area); fr=np.bincount(inv,area)/s**2; ma=np.bincount(inv,area)/n; mx=np.zeros(len(u)); np.maximum.at(mx,inv,w)
        return m[inv],n[inv]/s**2*1e4,fr[inv],ma[inv],mx[inv]
    cls=o['class'].to_pylist(); cu={k:j for j,k in enumerate(sorted({str(k) for k in cls}))}; ci=np.array([cu[str(k)] for k in cls]); 
    su=o['subtype'].to_pylist(); cs={k:j for j,k in enumerate(sorted({str(k) for k in su}))}; si=np.array([cs[str(k)] for k in su])
    X=np.c_[H,V,area,per,per**2/np.maximum(area,1),np.column_stack(agg(150)),np.column_stack(agg(500)),x,y,ci,si]
    ref=np.where(np.isnan(h),f*3.2+1.5,h); known=~np.isnan(ref)&(ref>2)&(ref<360); cap=known&(ref<220)
    grp=(np.floor(x/1000)*1000+np.floor(y/1000)).astype(int)
    idx=np.where(cap)[0]; pr=np.zeros(len(idx)); mk=lambda:G(max_iter=250,learning_rate=.06,max_leaf_nodes=24,l2_regularization=1,min_samples_leaf=25)
    for tr,te in GroupKFold(5).split(idx,groups=grp[idx]):
        pr[te]=np.exp(mk().fit(X[idx[tr]],np.log(ref[idx[tr]])).predict(X[idx[te]]))
    r=ref[idx]; HH=np.nan_to_num(H[idx],nan=4)
    for n,p in(('raw GBA',HH),('scaled GBA',HH*np.median(r/np.maximum(HH,1))),('model (1km-block CV)',pr)):
        print(n,'MAE',np.round(np.abs(p-r).mean(),2),'median err',np.round(np.median(np.abs(p-r)),2),'corr',np.round(np.corrcoef(p,r)[0,1],3))
    for lo,hi in((0,8),(8,15),(15,30),(30,60),(60,220)):
        m=(r>=lo)&(r<hi); print(lo,hi,m.sum(),'ref',np.round(np.median(r[m]),1),'model',np.round(np.median(pr[m]),1))
    M=mk().fit(X[idx],np.log(ref[idx])); est=np.exp(M.predict(X)); out=np.where(known,ref,np.clip(est,2.8,90))
    np.savez('heights.npz',floors=f,h=out,known=known,x=x,y=y,area=area); print('est pct',np.percentile(est[~known],[1,10,50,90,99,99.9]).round(1),len(out),known.sum(),round(time.time()-t0))

if __name__ == '__main__':
    jobs = [(imagery, sq) for sq in ('RXV', 'SXA', 'RYV', 'SYA', 'SXB', 'SYB')] + [(elevation,), (backdrop,), (atlas,)] + [(overture, *a) for a in (
        ('buildings', 'building', 'id,names,height,num_floors,min_height,subtype,class,facade_color,roof_shape,roof_color,roof_height,geometry,has_parts'),
        ('buildings', 'building_part', 'building_id,names,height,num_floors,min_height,roof_shape,roof_color,roof_height,facade_color,geometry'),
        ('transportation', 'segment', 'subtype,class,names,road_flags,geometry'), ('base', 'infrastructure', 'names,subtype,class,geometry,surface'),
        ('divisions', 'division', 'names,subtype,class,population,geometry'))]
    with cf.ThreadPoolExecutor(4) as ex: [f.result() for f in [ex.submit(*j) for j in jobs]]
    heights()
