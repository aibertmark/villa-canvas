"""照片级漫游 4/4：GLB 量化瘦身，光照贴图/全景转 RGB9E5（带 mip，gzip），生成 AgX 调色 LUT。参数：输出目录 A B C 的贴图尺寸"""
import sys,os,json,struct,gzip,shutil,numpy as np,cv2; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); from photo_grade import load,proc; from photo_zone import *; FC=C
OUT=sys.argv[1]; SZ=dict(zip('ABC',map(int,sys.argv[2:5]))); os.makedirs(OUT,exist_ok=True); W=SD+'web/'
DT={5120:np.int8,5121:np.uint8,5122:np.int16,5123:np.uint16,5125:np.uint32,5126:np.float32}; NC={'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4}
def glb(g):
    b=open(W+g+'.glb','rb').read(); n=struct.unpack('<I',b[12:16])[0]; J=json.loads(b[20:20+n]); B=memoryview(b)[28+n:]; out=bytearray(); views=[]; acc=[]
    def put(a,target=None,**k):
        while len(out)%4: out.append(0)
        views.append(dict(buffer=0,byteOffset=len(out),byteLength=a.nbytes,**({'target':target} if target else {}),**({'byteStride':a.strides[0]} if target==34962 else {}))); out.extend(a.tobytes()); acc.append(dict(bufferView=len(views)-1,count=len(a),**k)); return len(acc)-1
    def get(i):
        a=J['accessors'][i]; v=J['bufferViews'][a['bufferView']]; c=NC[a['type']]; o=v.get('byteOffset',0)+a.get('byteOffset',0); x=np.frombuffer(B,DT[a['componentType']],a['count']*c,o); return x.reshape(-1,c) if c>1 else x
    seen={}
    for m in J['meshes']:
        for p in m['primitives']:
            M=J['materials'][p['material']] if 'material' in p else {}; tex=json.dumps(M); used={0} if 'exture' in tex else set()
            for t in tex.split('"texCoord": ')[1:]: used.add(int(t.split('}')[0].split(',')[0]))
            T={}
            for k,i in p['attributes'].items():
                if k.startswith('TEXCOORD') and int(k[-1]) not in used and int(k[-1])!=INFO[g]['lm']: continue
                x=get(i)
                if k=='POSITION': T[k]=put(x.astype(np.float32),34962,componentType=5126,type='VEC3',min=x.min(0).tolist(),max=x.max(0).tolist())
                elif k=='NORMAL': T[k]=put(np.c_[np.round(x*127),np.zeros(len(x))].astype(np.int8),34962,componentType=5120,normalized=True,type='VEC3')
                elif k in('_LIGHT','_LAMP'): T[k]=put(np.c_[np.round((np.clip(x,0,20)/20)**(1/3)*65535),np.zeros(len(x))].astype(np.uint16),34962,componentType=5123,normalized=True,type='VEC4')
                elif k=='_VID': T[k]=put(x.astype(np.float32).ravel(),34962,componentType=5126,type='SCALAR')
                elif k=='_COL':
                    x=x.astype(np.float32)/(65535 if x.dtype==np.uint16 else 255 if x.dtype==np.uint8 else 1); y=np.ones((len(x),4)); y[:,:3]=x[:,:3]
                    if y.min()<.999: T['COLOR_0']=put(np.round(np.sqrt(np.clip(y,0,1))*255).astype(np.uint8),34962,componentType=5121,normalized=True,type='VEC4')
                elif k.startswith('TEXCOORD'): T[k]=put(x.astype(np.float32),34962,componentType=5126,type='VEC2')
            p['attributes']=T; x=get(p['indices']); x=x.astype(np.uint16 if x.max()<65535 else np.uint32); p['indices']=put(x,34963,componentType=5123 if x.dtype==np.uint16 else 5125,type='SCALAR')
    for i in J.get('images',[]):
        v=J['bufferViews'][i['bufferView']]; a=np.frombuffer(B,np.uint8,v['byteLength'],v.get('byteOffset',0)); put(a); acc.pop(); i['bufferView']=len(views)-1
    J['accessors'],J['bufferViews']=acc,views; J.setdefault('extensionsUsed',[]).append('KHR_mesh_quantization'); J.setdefault('extensionsRequired',[]).append('KHR_mesh_quantization')
    while len(out)%4: out.append(0)
    J['buffers']=[dict(byteLength=len(out))]; j=json.dumps(J,separators=(',',':')).encode(); j+=b' '*(-len(j)%4)
    with open(f'{OUT}/{SET}_{g}.glb','wb') as f: f.write(struct.pack('<4sII',b'glTF',2,28+len(j)+len(out))+struct.pack('<I4s',len(j),b'JSON')+j+struct.pack('<I4s',len(out),b'BIN\0')+out)
    print(g,'%.0f MB'%(os.path.getsize(f'{OUT}/{SET}_{g}.glb')/1e6))
def e9(x):
    x=np.clip(np.nan_to_num(x),0,65000).astype(np.float64); m=x.max(-1); e=np.maximum(-16,np.floor(np.log2(np.maximum(m,1e-12))))+16; s=2.**(e-24); e=e+(np.round(m/s)>511); s=2.**(e-24); q=np.minimum(np.round(x/s[...,None]),511).astype(np.uint32); return q[...,0]|q[...,1]<<9|q[...,2]<<18|e.astype(np.uint32)<<27
def tex(name,x,mips=True):
    h,w=x.shape[:2]; parts=[e9(x)]
    while mips and min(x.shape[:2])>1: x=cv2.resize(x,(max(1,x.shape[1]//2),max(1,x.shape[0]//2)),interpolation=cv2.INTER_AREA); parts.append(e9(x))
    with gzip.open(f'{OUT}/{SET}_{name}.bin','wb',4) as f:
        for p in parts: f.write(p.tobytes())
    return dict(file=SET+'_'+name+'.bin',w=w,h=h,levels=len(parts))
INFO=json.load(open(W+'info.json')); T={}
if '--only' in sys.argv: [glb(g) for g in sys.argv[sys.argv.index('--only')+1:]]; sys.exit()
LIVE=os.path.exists(f'{SD}A'+f'K_{SZ["A"]}_dn.exr')      # 天光、各方向反弹光、灯光分开，直射阳光由网页实时计算
SPLIT='--split' in sys.argv; Y='K' if LIVE else 'S' if SPLIT else ''; LZ=dict(SZ,C=SZ['C']//2)
def stack(name,layers,w):      # 多张同尺寸图叠成一个文件，没有 mip
    with gzip.open(f'{OUT}/{SET}_{name}.bin','wb',4) as f:
        for x in layers: f.write(e9(x).tobytes())
    return dict(file=SET+'_'+name+'.bin',w=w,h=x.shape[0],layers=len(layers))
GEO=np.load(SD+'geom.npz') if os.path.exists(SD+'geom.npz') else {}; PLACE={}
def seam(g,x):      # 每块展开面最外一圈像素常采到隔壁的墙体或缝隙，拼缝处会露出锯齿状的杂点：用同一块面内侧的光补上。太窄的面不动
    if g+'p' not in GEO: return x
    z=x.shape[0]
    if (g,z) not in PLACE:
        from photo_raster import raster
        on=(raster(GEO[g+'u'],GEO[g+'p'],z)[0]>=0).astype(np.uint8); lab=cv2.connectedComponents(on,connectivity=4)[1]; d=cv2.distanceTransform(on,cv2.DIST_L2,5); half=np.zeros(lab.max()+1,np.float32); np.maximum.at(half,lab.ravel(),d.ravel())
        core=((on>0)&((half[lab]<4)|(d>2))).astype(np.uint8)
        if not core.any(): return x
        near=cv2.distanceTransformWithLabels(1-core,cv2.DIST_L2,5,labelType=cv2.DIST_LABEL_PIXEL)[1]; at=np.zeros(near.max()+1,np.int64); m=core>0; at[near[m]]=np.flatnonzero(m.ravel()); PLACE[g,z]=at[near]
    return x[::-1].reshape(-1,3)[PLACE[g,z]][::-1].copy()
def suns(e):
    K=range(len(SUNS)); e['suns']=[list(x) for x in SUNS]; e['home']=dict(at=list(SUN),color=[1,.80,.58],strength=15)
    for g in 'ABC':
        p=[f'{SD}{g}N{i:02}_{SZ[g]//4}_dn.exr' for i in K]
        if os.path.exists(p[0]): e['tex']['sun_'+g]=stack('sun_'+g,[seam(g,load(q)) for q in p],SZ[g]//4)
    for g in('Vi','Vo'):
        if os.path.exists(f'{SD}{g}N.npy'):
            X=np.load(f'{SD}{g}N.npy').astype(np.float32); w=2048; h=-(-X.shape[1]//w); e['tex']['sun_'+g]=stack('sun_'+g,[np.pad(x,((0,w*h-len(x)),(0,0))).reshape(h,w,3) for x in X],w)
    for n in PR: e['tex'][n+'_sun']=stack(n+'_sun',[np.roll(x,-x.shape[1]//4,1)[::-1].copy() for x in (np.clip(load(f'{SD}{n}N{i:02}.exr'),0,60) for i in K)],load(f'{SD}{n}N00.exr').shape[1])
    shutil.copy2(W+'S.glb',f'{OUT}/{SET}_S.glb'); e['cast']=True
def lamps(e):      # 灯光贴图（分辨率减半）、反射探针，以及烘焙时各房间的灯光设置：网页据此折算调灯倍数
    for g,s_ in SZ.items():
        p=[f'{SD}{g}L_{n}_dn.exr' for n in (s_,s_//2)]; q=next((x for x in p if os.path.exists(x)),None)
        if q: x=seam(g,load(q)); e['tex']['lamp_'+g]=tex('lamp_'+g,cv2.resize(x,(s_//2,s_//2),interpolation=cv2.INTER_AREA) if q==p[0] else x)
    for p in e['probes']: n=p['tex']; x=np.clip(load(f'{SD}{n}L.exr'),0,60); e['tex'][n+'_lamp']=tex(n+'_lamp',np.roll(x,-x.shape[1]//4,1)[::-1].copy(),False)
    for n,v in FC.get('light',{}).items():      # 灯光基准值写在配置里：烘焙亮度不随网页滑块变化，不能取项目当时的值
        if n in e['rooms']: e['rooms'][n]['light']=v
    e['lamp']=e['sun']=True
if '--maps' not in sys.argv:
    for g in ('A','B','C','G','Vi','Vo'):
        if os.path.exists(W+g+'.glb'): glb(g)
for g,s in SZ.items():
    p=f'{SD}{g}{Y}_{LZ[g] if LIVE else s}_dn.exr'
    if os.path.exists(p): T[g]=tex('lm_'+g,seam(g,load(p)))
N=64
PR=list(FC.get('probes') or [f'probe_{k}' for k in range(len(FC['rooms']))])
for n in PR: x=np.clip(load(f'{SD}{n}{Y}.exr'),0,60); T[n]=tex(n,np.roll(x,-x.shape[1]//4,1)[::-1].copy(),False)
far=np.clip(load(SD+'far.exr'),0,60)
if FC.get('farDark'): u=abs((np.arange(far.shape[1])+.5)/far.shape[1]-.5); far=far*(1-.985*np.clip((u-.22)/.06,0,1))[None,:,None]      # 背面那扇门外没有建模，画成暗处
T['far']=tex('far',far)
if not os.path.exists(OUT+'/lut.bin'):
    P=proc(0.); s=2.**(np.linspace(0,1,N)*16-10); s[0]=0; L=np.stack(np.meshgrid(s,s,s,indexing='ij')[::-1],-1).reshape(1,-1,3).astype(np.float32).copy(); P[0].applyRGB(L); P[1].applyRGB(L); L=np.c_[L[0],np.ones(N**3)].clip(0,1).astype(np.float16); gzip.open(OUT+'/lut.bin','wb').write(L.tobytes())
q=lambda x,y,z:[round(x,3),round(z,3),round(-y,3)]
if True:
    def edge(r): # 与别的房间相邻的一侧，分界放在墙（门扇）里，免得门缝映出隔壁的窗
        o=[]
        for i in range(4):
            ax=i%2; lo,hi=sorted((r[1-ax],r[3-ax])); sg=-1 if i<2 else 1
            near=any(s is not r and min(hi,s[3-ax])-max(lo,s[1-ax])>.1 and s[ax]<r[i]+sg*.15<s[ax+2] for s in FC['rooms'].values()); o.append(r[i]-sg*.05 if near else r[i]+sg*.06)
        return o
    OPEN=FC.get('open',[]); R=FC['rooms']; prb=[dict(tex=f'probe_{k}',at=q(*r[7],r[4]+1.5),box=[[0,0,0],[0,0,0]] if n in OPEN else [q(r[0],r[3],r[4]),q(r[2],r[1],r[4]+r[5])],area=[q(e[0],e[3],r[4]-.2),q(e[2],e[1],r[4]+r[5]+.2)],soft=.06) for k,(n,r) in enumerate(R.items()) for e in [edge(r)]]
    def ev(n,r,k):      # 曝光：options.json 指定的优先，其次手工配置的，否则量房间中央的亮度（对数平均），由手工定稿的各房间归纳
        if n in FC.get('ev',{}): return FC['ev'][n]
        if r[6] is not None: return r[6]
        if n in OPEN: return -.5
        s=0
        for x in('K','L','N00'):
            i=load(f'{SD}probe_{k}{x}.exr')@np.float32((.2126,.7152,.0722)); w=np.cos(((np.arange(len(i))+.5)/len(i)-.5)*np.pi); s+=np.exp((np.log(np.clip(i,0,60)+1e-3).mean(1)*w).sum()/w.sum())
        return round(float(np.clip(.45-.35*np.log2(s/.3),-.35,.7)),2)
    R={n:[*r[:6],ev(n,r,k),*r[7:]] for k,(n,r) in enumerate(R.items())}; print('## 曝光',{n:r[6] for n,r in R.items()})
    MR=FC.get('mirror',{}); rooms={n:dict(exposure=r[6],**({'open':True} if n in OPEN else {}),**({'mirror':[r[4],MR[n]]} if n in MR else {})) for n,r in R.items()}
H=FC.get('hall')
if H:      # 长条大厅用两个探针，沿进深方向柔和过渡：小房间在前，大厅的两个在后
    n,s_=H['probes']; a,w=H['split']; at=lambda k:q(*FC['probes'][k]); prb=prb[:len(FC['probes'])-2]+[dict(tex=n,at=at(n),box=H['box'],area=[[-99,-99,-99],[99,99,a]],soft=w),dict(tex=s_,at=at(s_),box=H['box'],area=[[-9,-9,-9],[99,99,99]],soft=.1)]
entry=dict(id=SET,rooms=rooms,tex=T,lm={g:INFO[g]['lm'] for g in 'ABC' if g in INFO},groups=[g for g in ('A','B','G','Vi','C','Vo') if g in INFO],probes=prb)
if SPLIT: lamps(entry)
if LIVE: suns(entry)
mf=OUT+'/manifest.json'; J=json.load(open(mf)) if os.path.exists(mf) else {}
if J.get('version')!=2: J=dict(version=2,lut=dict(file='lut.bin',n=N),sets=[])
J['sets']=[s for s in J['sets'] if s['id']!=SET]+[entry]; json.dump(J,open(mf+'.tmp','w')); os.replace(mf+'.tmp',mf); print('## 清单',[s['id'] for s in J['sets']],{k:v['w'] for k,v in T.items()})
