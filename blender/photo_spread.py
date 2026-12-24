"""照片级漫游：把格点上的反弹光分到每个顶点，以及 A/B/C 贴图上的细窄部位。
顶点：固定方向有逐顶点的精确结果，用它校准遮挡，格点看不到叶片之间、褶皱里的暗处。
贴图：椅腿、格栅、台面侧边在各方向贴图上只有几个像素宽，噪点抹不匀，会显出斑驳，改用格点的光。参数：A B C 的方向贴图尺寸。"""
import os,sys,shutil,numpy as np; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); from photo_zone import SD
if not os.path.exists(SD+'grid.npz'): print('## 无格点'); sys.exit()
G=np.load(SD+'grid.npz'); L=G['light'].astype(np.float32); lo,step,dim=G['lo'],float(G['step']),G['dim']; at=np.full(dim,-1,np.int32); at[tuple(G['cell'].T)]=np.arange(len(G['cell'])); geo=np.load(SD+'geom.npz')
ok=(L.max((0,3))>1e-3).sum(1)>=2      # 埋在实体里的格点六面全黑，不参与插值
def grid(P,N):      # 返回 [天光, 各方向反弹光…] 与可信度
    q=(P+N*.05)/step-lo; i=np.floor(q).astype(int).clip(0,dim-2); f=q-i; e=np.zeros((len(L),len(q),3),np.float32); wt=np.zeros(len(q),np.float32); n2=N**2; face=np.where(N>=0,0,3)+np.arange(3)
    for c in np.ndindex(2,2,2):
        j=at[tuple((i+c).T)]; w=np.prod(np.where(np.array(c)==1,f,1-f),1)*((j>=0)&ok[j]); wt+=w
        for k in range(3): e+=L[:,j,face[:,k]]*(w*n2[:,k])[None,:,None]
    return e/np.maximum(wt,1e-3)[None,:,None],wt
m=lambda x:x.mean(-1)
for g in('Vi','Vo'):
    if not os.path.exists(f'{SD}{g}K.npz'): continue
    P,N=(geo['vp'],geo['vn']) if g=='Vi' else (geo['op'],geo['on']); sky,one=(np.load(f'{SD}{g}{x}.npz')['WALK_'+g].astype(np.float32) for x in'KD'); out=np.zeros((len(L)-1,len(P),3),np.float16)
    for a in range(0,len(P),200000):
        s=slice(a,a+200000); e,_=grid(P[s],N[s]); near=(m(sky[s])+m(one[s])+2e-3)/(m(e[0])+m(e[1])+2e-3); e=e[1:]*np.clip(near,0,1.6)[None,:,None]
        # 某个方向的精确结果只在这个方向上用；其余方向保留格点的颜色
        e[0]=one[s]; out[:,s]=e
    np.save(f'{SD}{g}N.npy',out); print('## 分到顶点',g,len(P),'平均',[round(float(x.astype(np.float32).mean()),3) for x in out])
import cv2,OpenEXR; from photo_grade import load; from photo_raster import raster
for g,z in zip('ABC',map(int,sys.argv[1:4])):
    files=[f'{SD}{g}N{i:02}_{z}' for i in range(len(L)-1)]
    if g+'p' not in geo or not os.path.exists(files[0]+'_dn.exr'): continue
    tp,tu,tn=geo[g+'p'],geo[g+'u'],geo[g+'n']; F=z*4; ow,_=raster(tu,tp,F); _,lab=cv2.connectedComponents((ow>=0).astype(np.uint8),connectivity=4); half=np.zeros(lab.max()+1,np.float32); np.maximum.at(half,lab.ravel(),cv2.distanceTransform((ow>=0).astype(np.uint8),cv2.DIST_L2,5).ravel())
    S=load(next(p for p in(f'{SD}{g}K_{F}_dn.exr',f'{SD}{g}K_{F//2}_dn.exr') if os.path.exists(p)))[::-1].mean(-1); S=cv2.resize(S,(F,F),interpolation=cv2.INTER_NEAREST); cnt=np.maximum(np.bincount(lab.ravel(),minlength=len(half)),1); light=np.bincount(lab.ravel(),S.ravel(),len(half))/cnt      # 每块展开面平均受到的天光
    ow,ps=raster(tu,tp,z); y,x=np.nonzero(ow>=0); t=ow[y,x]; c=(tu[t].mean(1)*F).astype(int).clip(0,F-1); l=lab[c[:,1],c[:,0]]; w=1-np.clip((half[l]/4-2.5)/3.5,0,1); k=w>0; y,x,t,l,w=y[k],x[k],t[k],l[k],w[k]; new=np.zeros((len(files),len(t),3),np.float32)
    for a in range(0,len(t),200000):
        s=slice(a,a+200000); e,wt=grid(ps[y[s],x[s]],tn[t[s]]); w[s]*=wt>.05; near=(light[l[s]]+2e-3)/(m(e[0])+2e-3); new[:,s]=e[1:]*np.clip(near,0,1.6)[None,:,None]
    for p,v in zip(files,new):
        if not os.path.exists(p+'_raw.exr'): shutil.copy2(p+'_dn.exr',p+'_raw.exr')
        X=load(p+'_dn.exr')[::-1].copy(); X[y,x]=X[y,x]*(1-w[:,None])+v*w[:,None]; OpenEXR.File({'compression':OpenEXR.ZIP_COMPRESSION,'type':OpenEXR.scanlineimage},{'RGB':X[::-1].astype(np.float16).copy()}).write(p+'_dn.exr')
    print('## 细窄部位改用格点',g,z,'%.1f%%'%(100*w.sum()/max(1,(ow>=0).sum())))
