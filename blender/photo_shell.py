"""双层薄壳（枕头、窗帘）里层没有光，会从表层透出黑斑：4 毫米内、朝向相同的点里，明显偏暗的改用受光那层的光。参数：B 贴图尺寸"""
import sys,os,shutil,numpy as np,numba as nb,OpenEXR; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); from photo_grade import load; from photo_zone import SD; from scipy.spatial import cKDTree
G=np.load(SD+'geom.npz'); z=int(sys.argv[1]); X_='L' if os.environ.get('LAMP') else 'S' if os.environ.get('SUN') else ''
import json
def lids():      # 马桶盖和座圈是真的贴在一起，不是布料里层，不参与修补（网页里掀开后由房间光补）
    J=json.load(open('scene/project.json',encoding='utf8')); rm={r['id']:r for r in J['rooms']}; out=[]
    def w(o):
        if isinstance(o,dict):
            if '马桶' in str(o.get('name','')) and 'position' in o: out.append(o)
            for v in o.values(): w(v)
        elif isinstance(o,list): [w(v) for v in o]
    w(J); return [(rm[o['room']],o['position']) for o in out if o.get('room') in rm]
from photo_zone import C
def near(P):
    k=np.zeros(len(P),bool)
    for r,p in lids():
        q=C['rooms'].get(r['id'])
        if q: x,y,z=q[0]+p[0],q[3]-p[2],q[4]; k|=(abs(P[:,0]-x)<.42)&(abs(P[:,1]-y)<.42)&(P[:,2]>z)&(P[:,2]<z+.95)
    return k
def share(P,N,L,tag,R=None):      # R：灯光那一份。日光照不到、灯光照得到的点本来就暗，不算里层
    m=L.max(1); lid=near(P); print('## 马桶点',int(lid.sum())); T=cKDTree(P); O=L.copy(); c=0
    for a in range(0,len(P),400000):
        s=slice(a,a+400000); D,I=T.query(P[s],k=32,distance_upper_bound=.016,workers=8); ok=I<len(P); I=np.where(ok,I,0); rad=np.clip(1.8*np.where(np.isfinite(D[:,6]),D[:,6],.016),.004,.016); ok&=D<=rad[:,None]; ok&=np.einsum('nkc,nc->nk',N[I],N[s])>.5
        v=np.where(ok,m[I],-1); od=np.argsort(-v,1); n=ok.sum(1); pick=np.take_along_axis(I,np.take_along_axis(od,np.maximum(n//4,0)[:,None],1),1)[:,0]; bad=(n>2)&(m[s]<.5*m[pick])
        if R is not None: v=np.sort(np.where(ok,R[I],-1),1)[:,::-1]; bad&=R[s]<.5*np.take_along_axis(v,np.maximum(n//4,0)[:,None],1)[:,0]
        bad&=~lid[s]; O[s][bad]=L[pick[bad]]; c+=int(bad.sum())
    # 仍然全黑的点多半是从背面看到的那层：不论朝向，取最近受光点的中间值
    for _ in range(3):
        m=O.max(1); k=np.flatnonzero(~lid&(m<.012)&(True if R is None else R<.012)); lit=np.flatnonzero(m>=.03)
        if not len(k) or len(lit)<8: break
        D,I=cKDTree(P[lit]).query(P[k],k=8,distance_upper_bound=.012,workers=8); n=np.isfinite(D).sum(1); h=n>0; I=np.where(np.isfinite(D),I,0); v=np.where(np.isfinite(D),m[lit][I],np.inf); od=np.argsort(v,1); O[k[h]]=O[lit[np.take_along_axis(I,np.take_along_axis(od,(n//2-(n>1)*(n%2==0)).clip(0)[:,None],1),1)[:,0]]][h]; c+=int(h.sum())
    print('## 薄壳',tag,len(P),'改',c,'%.1f%%'%(100*c/len(P))); return O
@nb.njit
def raster(tu,tp,z):
    ow=np.full((z,z),-1,np.int32); ps=np.zeros((z,z,3),np.float32)
    for t in range(len(tu)):
        u=tu[t]*z-.5; e1=u[1]-u[0]; e2=u[2]-u[0]; dt=e1[0]*e2[1]-e1[1]*e2[0]
        if abs(dt)<1e-9: continue
        for y in range(max(0,int(np.floor(u[:,1].min()-1))),min(z-1,int(np.ceil(u[:,1].max()+1)))+1):
            for x in range(max(0,int(np.floor(u[:,0].min()-1))),min(z-1,int(np.ceil(u[:,0].max()+1)))+1):
                dx=x-u[0,0]; dy=y-u[0,1]; b=(dx*e2[1]-dy*e2[0])/dt; c=(e1[0]*dy-e1[1]*dx)/dt; a=1-b-c; ins=min(a,b,c)>=-1e-4
                if not ins:
                    if ow[y,x]>=0: continue
                    a=max(a,0.);b=max(b,0.);c=max(c,0.); s=a+b+c; a/=s;b/=s;c/=s; qx=a*u[0,0]+b*u[1,0]+c*u[2,0]-x; qy=a*u[0,1]+b*u[1,1]+c*u[2,1]-y
                    if qx*qx+qy*qy>1.2: continue
                ow[y,x]=t
                for k in range(3): ps[y,x,k]=a*tp[t,0,k]+b*tp[t,1,k]+c*tp[t,2,k]
    return ow,ps
REF=lambda p:p if X_=='S' and os.path.exists(p) else None
if 'vp' in G:
    f=SD+f'Vi{X_}.npz'; r=SD+f'Vi{X_}_raw.npz'
    if not os.path.exists(r): shutil.copy2(f,r)
    np.savez(f,WALK_Vi=share(G['vp'],G['vn'],np.load(r)['WALK_Vi'].astype(np.float32),'Vi',(lambda p:np.load(p)['WALK_Vi'].astype(np.float32).max(1) if p else None)(REF(SD+'ViL_raw.npz'))).astype(np.float16),shell=1)
if 'tp' in G and len(G['tp']):
    f=f'{SD}B{X_}_{z}_dn.exr'; r=f'{SD}B{X_}_{z}_raw.exr'
    if not os.path.exists(r): shutil.copy2(f,r)
    X=load(r)[::-1].copy(); ow,ps=raster(G['tu'],G['tp'],z); y,x=np.nonzero(ow>=0); X[y,x]=share(ps[y,x],G['tn'][ow[y,x]],X[y,x],'B',(lambda p:load(p)[::-1].max(-1)[y//2,x//2] if p else None)(REF(f'{SD}BL_{z//2}_raw.exr'))); OpenEXR.File({'compression':OpenEXR.ZIP_COMPRESSION,'type':OpenEXR.scanlineimage},{'RGB':X[::-1].astype(np.float16).copy()}).write(f)
