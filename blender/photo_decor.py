"""照片级漫游的通用布置：scene/base.blend -> scene/final.blend。没有自己的 decor.py 的项目都用这一份。
家具的位置和尺寸完全来自项目，这里只做四件事：把示意材质换成有纹理的木、石、布、皮；把球形树冠换成真实枝叶；给大窗挂纱帘；补上窗外的地面、树、远山和楼群。
由 src/render/photo-jobs.js 调用，工作目录是 private/photo-studio。材质名里的“胡桃木、洞石、圈圈绒”等字样是后面几步识别用的，不能改。"""
import bpy,os,re,sys,math,json,zlib,numpy as np; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); from photo_common import *
S=bpy.context.scene; PJ=json.load(open('scene/project.json',encoding='utf8')); DC=json.load(open('house.json',encoding='utf8'))
VIEW,GROUND=DC['decor']['view'],DC['decor']['ground']; (HX0,HY0),(HX1,HY1)=DC['house']; OUT=('courtyard','terrace'); WALL=PJ.get('wallThicknessMm',180)/1000
rng=np.random.default_rng(3); col=bpy.data.collections.new('写实软装'); S.collection.children.link(col); bpy.context.view_layer.update()
lin=lambda c:np.where(np.asarray(c)<=.04045,np.asarray(c)/12.92,((np.asarray(c)+.055)/1.055)**2.4)
srgb=lambda c:np.where(c<=.0031308,c*12.92,1.055*np.clip(c,1e-6,None)**(1/2.4)-.055)
hexc=lambda h:lin([int(h.lstrip('#')[i:i+2],16)/255 for i in (0,2,4)])
# ---- 材质工具 ----
def mat(name,color=(.8,.8,.8),rough=.6,**k):
    m=bpy.data.materials.new('PR_'+name); p=bsdf(m); p.inputs['Base Color'].default_value=(*color,1); p.inputs['Roughness'].default_value=rough
    for a,v in k.items(): p.inputs[a.replace('_',' ')].default_value=v
    return m
def add(m,t,**k):
    n=m.node_tree.nodes.new('ShaderNode'+t)
    for a,v in k.items():
        if a in n.inputs: n.inputs[a].default_value=v
        else: setattr(n,a,v)
    return n
def ln(m,a,b): m.node_tree.links.new(a,b)
surface=lambda m:next(n for n in m.node_tree.nodes if n.type=='OUTPUT_MATERIAL').inputs[0]
def ramp(m,fac,c0,c1,p0=.25,p1=.7):
    r=add(m,'ValToRGB'); e=r.color_ramp.elements; e[0].position,e[1].position=p0,p1; e[0].color,e[1].color=(*c0,1),(*c1,1); ln(m,fac,r.inputs[0]); return r.outputs[0]
def cloth(name,c,scale=170):      # 布：导出时按名字配上织纹
    m=mat(name,c,.95,Sheen_Weight=.3,Sheen_Roughness=.5); n=add(m,'TexNoise',Scale=scale*.45,Detail=4.); g=add(m,'NewGeometry'); ln(m,g.outputs['Position'],n.inputs['Vector']); ln(m,ramp(m,n.outputs['Fac'],np.array(c)*.72,c),bsdf(m).inputs['Base Color']); return m
def image(name,a):
    h,w=a.shape[:2]; i=bpy.data.images.new(name,w,h,alpha=False); i.pixels.foreach_set(np.concatenate([srgb(np.clip(a,0,1)),np.ones((h,w,1))],-1).astype(np.float32).ravel()); i.pack(); return i
def boxtex(name,img,scale,rough,gain=(1,1,1),**k):      # 按世界坐标盒式贴图：形状再碎也不会拉伸
    m=mat(name,rough=rough,**k); g=add(m,'NewGeometry'); q=add(m,'Mapping',Scale=(1/scale,)*3); i=add(m,'TexImage'); i.image=img; i.projection='BOX'; i.projection_blend=.15; ln(m,g.outputs['Position'],q.inputs['Vector']); ln(m,q.outputs[0],i.inputs['Vector'])
    x=add(m,'Mix',data_type='RGBA',blend_type='MULTIPLY'); x.inputs[0].default_value=1; x.inputs[7].default_value=(*gain,1); ln(m,i.outputs[0],x.inputs[6]); ln(m,x.outputs[2],bsdf(m).inputs['Base Color']); return m
def uvtex(m,img,tile,angle=0):      # 地面和墙面：沿用模型的 UV（每米 0.5），一张图铺 tile 米
    p=bsdf(m); ro=p.inputs['Roughness'].default_value; me=p.inputs['Metallic'].default_value; N,_=nodes(m); N.clear(); p=N.new('ShaderNodeBsdfPrincipled'); o=N.new('ShaderNodeOutputMaterial'); p.inputs['Roughness'].default_value=ro; p.inputs['Metallic'].default_value=me; ln(m,p.outputs[0],o.inputs[0])
    t=add(m,'TexCoord'); q=add(m,'Mapping',Scale=(2/tile,)*3,Rotation=(0,0,-math.radians(angle))); i=add(m,'TexImage'); i.image=img; ln(m,t.outputs['UV'],q.inputs['Vector']); ln(m,q.outputs[0],i.inputs['Vector']); ln(m,i.outputs[0],p.inputs['Base Color'])
# ---- 纹理：全部现场生成，四边连续，不需要外部素材 ----
def noise(h,w,fu,fv,seed,k=1.7):      # 周期噪声：横向约 fu 个、纵向约 fv 个起伏
    d=np.hypot(np.fft.fftfreq(h,1/h)[:,None]/fv,np.fft.fftfreq(w,1/w)[None]/fu); x=np.fft.ifft2(np.fft.fft2(np.random.default_rng(seed).normal(size=(h,w)))*np.where(d>0,1/(1+d**(2*k)),0)).real; return x/x.std()
def grain(h,w,seed,n=16):      # 木纹，沿纵向：细纤维、宽窄不一的年轮带、少量山形纹
    u=np.arange(w)[None]/w; warp=noise(h,w,2,1,seed)*.10+noise(h,w,5,2,seed+1)*.02; rings=.5+.5*np.sin(2*np.pi*(n*u+n*.62*warp)); f=noise(h,w,150,3,seed+2); f2=noise(h,w,55,1.5,seed+3)
    return np.clip(.60+.17*(rings**1.6-.4)+.075*f+.10*f2,0,1.25)
def tint(g,c,dark=.5): c=np.asarray(c); return c*(dark+(1-dark)*g[...,None]/g.mean())*(1+(g.mean()-g[...,None])*np.array((-.02,.05,.12)))
def planks(c,seed,z=2048,rows=12,cuts=2,dark=.5):      # 木地板：2.4 米一循环，板宽 20 厘米、长 1.2 米，错缝。纹理沿纵向
    a=np.ones((z,z)); G=[grain(z,z//rows*2,seed+i,3) for i in range(4)]; r=np.random.default_rng(seed); w=z/rows
    for i in range(rows):
        x0,x1=int(i*w),int((i+1)*w); off=int(z*((i*.37)%1))
        for j in range(cuts):
            y=(np.arange(int(z/cuts))+off+int(j*z/cuts))%z; g=G[r.integers(4)]; s=r.integers(g.shape[1]-(x1-x0)); b=np.roll(g,r.integers(z),0)[y][:,s:s+x1-x0]*r.uniform(.86,1.12); b[:4]*=.45; b[:,:2]*=.5; a[y[:,None],np.arange(x0,x1)[None]]=b
    return tint(a,c,dark)
def travertine(c,seed,z=1024,bands=9):      # 洞石：水平层理和细孔
    b=noise(z,z,1.2,bands,seed); f=noise(z,z,4,bands*5,seed+1); p=noise(z,z,40,130,seed+2,3); v=1+.055*b+.04*f; v=np.where((p>2.1)&(b<.6),v*.72,v); return np.asarray(c)*v[...,None]*(1+.02*b[...,None]*np.array((.4,0,-.8)))
def marble(c,seed,z=1024):      # 大理石：深浅云纹加细脉
    w=noise(z,z,1.6,1.6,seed); a=np.abs(noise(z,z,2.2,1.5,seed+1,1.25)+.25*w); b=np.abs(noise(z,z,4,3,seed+2,1.3)); v=.5*np.exp(-(a/.035)**1.1)+.22*np.exp(-(b/.03)**1.1)*(w>0)+.10*np.clip(w,-1,1.5); c=np.asarray(c); return c*(1-np.clip(v,-.05,.75)[...,None])+np.array((.32,.27,.22))*np.clip(v,0,.75)[...,None]*c.mean()
def slabs(a,n,joint=.62):      # 铺成 n×n 块，块间有深浅差和细缝
    z=len(a); k=z//n; o=a.copy(); r=np.random.default_rng(7)
    for i in range(n):
        for j in range(n): y,x=r.integers(z,size=2); t=np.roll(a,(y,x),(0,1))[:k,:k]*r.uniform(.95,1.04); t[:2]*=joint; t[:,:2]*=joint; o[i*k:i*k+k,j*k:j*k+k]=t
    return o
WG=np.array((.92,.80,.70)); WOODS={}
def wood(c,rough):
    k=tuple(np.round(c,2))
    if k not in WOODS: WOODS[k]=boxtex('胡桃木',image('木纹%d'%len(WOODS),tint(grain(1024,1024,11+len(WOODS)),np.asarray(c)/WG,.42 if np.mean(c)<.12 else .62)),1.3,rough,gain=WG,Coat_Weight=.2,Coat_Roughness=.2)
    return WOODS[k]
def stone(c,kind,seed,rough): return boxtex('洞石',image('石纹'+str(seed),(marble if kind=='marble' else travertine)(c,seed)),1.4,rough)
swap=lambda a,b:a.user_remap(b)
# ---- 天空、灯光、玻璃 ----
sky(elev=24,sun_dir_deg=40,sun=15,strength=.16); lights(1.5)
# 建模时每间房的灯一样多，小房间会过亮发黄。按墙、地、顶的总面积重新分配，每平方米 0.6 瓦，灯带和灯具一起算。
for r in PJ['rooms']:
    if r.get('kind') in OUT: continue
    own=[o for o in bpy.data.objects if o.type=='LIGHT' and o.name.split('.')[0].startswith(tuple(f'RC_{k}_{r["id"]}' for k in('Light','down','cove')))]; strips=[o for o in bpy.data.objects if o.type=='MESH' and o.name.startswith(f'RC_CoveLED_{r["id"]}_')]
    c=r.get('contour') or [[0,0],[r['width'],0],[r['width'],r['depth']],[0,r['depth']]]; pair=list(zip(c,c[1:]+c[:1])); skin=abs(sum(a[0]*b[1]-b[0]*a[1] for a,b in pair))+sum(math.dist(a,b) for a,b in pair)*r['height']; watts=sum(o.data.energy for o in own); led=0
    if strips: M=strips[0].data.materials[0]; E=next(n for n in M.node_tree.nodes if n.type=='EMISSION').inputs['Strength']; led=math.pi*E.default_value*sum(f.area for o in strips for f in o.data.polygons)
    if watts+led<=0: continue
    k=min(1.6,max(.12,.6*skin/(watts+led)))
    for o in own: o.data.energy*=k
    if strips:
        M=M.copy(); next(n for n in M.node_tree.nodes if n.type=='EMISSION').inputs['Strength'].default_value*=k
        for o in strips: o.data.materials[0]=M
    print('## 灯光',r['id'],'%.2f'%k)
for m in bpy.data.materials:
    if m.name.startswith(('RC_Glass','glass')): glass(m)
for o in bpy.data.objects:      # 筒灯是点光源，不在玻璃和镜子里留下白点
    if o.type=='LIGHT' and o.data.type=='POINT': o.visible_glossy=False
# ---- 项目里选定的饰面：带贴图的保持原样，纯色和程序纹理换成照片级的 ----
SPEC={'RC_Mat_'+m['id']:m for m in PJ.get('materials',[])}
for n,q in SPEC.items():
    m=bpy.data.materials.get(n)
    if not m or any(x.type=='TEX_IMAGE' for x in m.node_tree.nodes): continue
    c=hexc(q['color']); pat=q.get('pattern','plain'); seed=zlib.crc32(q['id'].encode())%997; ro=float(q.get('roughness',bsdf(m).inputs['Roughness'].default_value))
    if q.get('surface')!='floor' and pat in('walnut','oak') or q.get('surface')=='wood': swap(m,wood(c,ro)); continue
    if q.get('surface')=='floor':
        if pat in('walnut','oak'): uvtex(m,image('地板'+q['id'],planks(c,seed,dark=.45 if pat=='walnut' else .6)),2.4,q.get('grainAngle',0))
        elif pat=='marble': uvtex(m,image('地砖'+q['id'],slabs(marble(c,seed,2048),2)),1.8)
        elif pat in('travertine','stone'): uvtex(m,image('地砖'+q['id'],slabs(travertine(c,seed,2048,14 if pat=='travertine' else 5),2)),1.8)
        else: uvtex(m,image('地面'+q['id'],np.asarray(c)*(1+.03*noise(512,512,2,2,seed)+.012*noise(512,512,40,40,seed+1))[...,None]),3.)
    elif pat=='marble': uvtex(m,image('墙石'+q['id'],marble(c,seed)),2.)
    elif pat=='travertine': uvtex(m,image('墙面'+q['id'],np.asarray(c)*(1+.035*noise(1024,1024,4,3,seed)+.02*noise(1024,1024,24,18,seed+1))[...,None]),2.5)
    elif pat=='stone': uvtex(m,image('墙面'+q['id'],travertine(c,seed)),2.)
    # 纯色墙漆保持纯色
# ---- 示意家具的材质。按风格换过颜色的副本名字带 .001，一并处理，颜色保留 ----
CLOTH={'RC_Boucle':'米白圈圈绒','RC_Linen':'沙色织物','RC_TaupeFabric':'沙色织物','RC_WoolRug':'沙色织物','RC_CashmereTerracotta':'陶土绒'}; n0=0; CASE={'RC_Part_'+i['id'] for i in PJ.get('items',[]) if re.search('柜|橱|岛台|台面|cabinet',i.get('name',''),re.I)}; LACQUER={}
for o in bpy.data.objects:      # 柜门用的示意布料色换成哑光烤漆，不要织纹
    if o.type!='MESH' or o.name.rsplit('_',1)[0] not in CASE: continue
    for k,m in enumerate(o.data.materials):
        if not m or m.name.split('.')[0] not in CLOTH: continue
        if m.name not in LACQUER: LACQUER[m.name]=mat('烤漆',tuple(bsdf(m).inputs['Base Color'].default_value[:3]),.42)
        o.data.materials[k]=LACQUER[m.name]
for m in list(bpy.data.materials):
    n=m.name.split('.')[0]; p=bsdf(m) if m.node_tree else None
    if not p: continue
    c=tuple(p.inputs['Base Color'].default_value[:3]); n0+=1
    if n in CLOTH: swap(m,cloth(CLOTH[n],tuple(q*.92 for q in c),{'RC_Boucle':170,'RC_WoolRug':120}.get(n,280)))
    elif n=='RC_Lux_Walnut': swap(m,wood(hexc('#5a4130'),.38))
    elif n=='RC_Lux_Marble': swap(m,stone(hexc('#e9e3d9'),'marble',31,.16))
    elif n=='RC_Lux_Travertine': swap(m,stone(hexc('#d3c4ad'),'travertine',32,.45))
    elif m.name=='RC_ChampagneBrass': p.inputs['Base Color'].default_value=(.36,.215,.105,1); p.inputs['Roughness'].default_value=.27
# ---- 网格工具 ----
def mesh(name,v,f,m,rnd=None,smooth=True):
    v=np.asarray(v,np.float32); f=np.asarray(f,np.int32); d=bpy.data.meshes.new(name); k=f.shape[1]; d.vertices.add(len(v)); d.vertices.foreach_set('co',v.ravel()); d.loops.add(f.size); d.loops.foreach_set('vertex_index',f.ravel()); d.polygons.add(len(f)); d.polygons.foreach_set('loop_start',np.arange(0,f.size,k,dtype=np.int32)); d.update(calc_edges=True); d.validate()
    if rnd is not None: d.attributes.new('rnd','FLOAT','POINT').data.foreach_set('value',np.asarray(rnd,np.float32))
    d.polygons.foreach_set('use_smooth',np.full(len(f),smooth)); d.materials.append(m); o=bpy.data.objects.new(name,d); col.objects.link(o); return o
def leafmat(name,c1,c2,trans=.35,rough=.45):
    m=mat(name,rough=rough); a=add(m,'Attribute',attribute_name='rnd'); c=ramp(m,a.outputs['Fac'],c1,c2,0,1); p=bsdf(m); ln(m,c,p.inputs['Base Color']); t=add(m,'BsdfTranslucent'); ln(m,c,t.inputs[0]); x=add(m,'MixShader'); x.inputs[0].default_value=trans; ln(m,p.outputs[0],x.inputs[1]); ln(m,t.outputs[0],x.inputs[2]); ln(m,x.outputs[0],surface(m)); return m
def tubes(P,R,k=6):      # P：每根枝条的若干点，R：对应粗细
    n,s=P.shape[:2]; T=np.gradient(P,axis=1); T/=np.linalg.norm(T,axis=-1,keepdims=True)+1e-9; a=np.cross(T,np.where(np.abs(T[...,2:])>.9,[1.,0,0],[0,0,1.])); a/=np.linalg.norm(a,axis=-1,keepdims=True)+1e-9; b=np.cross(T,a); t=np.linspace(0,2*np.pi,k,endpoint=False)
    V=P[:,:,None]+R[:,:,None,None]*(a[:,:,None]*np.cos(t)[:,None]+b[:,:,None]*np.sin(t)[:,None]); I=np.arange(n*s*k).reshape(n,s,k); J=np.roll(I,-1,2); return V.reshape(-1,3),np.stack([I[:,:-1],J[:,:-1],J[:,1:],I[:,1:]],-1).reshape(-1,4)
def plant(foot,c,r,leaves,size,seed,trunk):
    """一株植物：从 foot 长到以 c 为中心、半径 r 的树冠。返回枝条与叶片的网格数据。"""
    g=np.random.default_rng(seed); foot,c,r=(np.array(q,float) for q in (foot,c,r)); n=int(np.clip(leaves/45,9,60)); d=g.normal(size=(n,3)); d/=np.linalg.norm(d,axis=1,keepdims=True); d[:,2]=np.where(d[:,2]<-.55,-d[:,2],d[:,2]); tip=c+d*r*g.uniform(.55,.98,(n,1))
    fork=foot+(c-foot)*np.array((1,1,.62 if c[2]-r[2]-foot[2]>.25*r[2] else .3)); s=9; t=np.linspace(0,1,s)[None,:,None]; root=foot+(fork-foot)*g.uniform(.7,1.,(n,1)); mid=(root+tip)/2+np.array((0,0,1))*r[2]*.22+g.normal(size=(n,3))*r*.12
    B=(1-t)**2*root[:,None]+2*t*(1-t)*mid[:,None]+t**2*tip[:,None]; bend=g.normal(size=3)*r*(.08,.08,0); u=np.linspace(0,1,s)[:,None]; stem=foot+(fork-foot)*u+np.sin(u*np.pi)*bend
    V,F=tubes(np.concatenate([stem[None],B]),np.concatenate([np.linspace(trunk,trunk*.72,s)[None],np.linspace(trunk*.42,max(trunk*.06,.0012),s)[None].repeat(n,0)]))
    i=g.integers(n,size=leaves); q=g.uniform(.38,1.,leaves)**.7; k=(q*(s-1)).astype(int).clip(0,s-2); f=(q*(s-1)-k)[:,None]; at=B[i,k]*(1-f)+B[i,k+1]*f+g.normal(size=(leaves,3))*np.minimum(r*.13,.20*r.max()); ax=B[i,k+1]-B[i,k]; ax/=np.linalg.norm(ax,axis=1,keepdims=True)+1e-9
    dr=ax*.5+g.normal(size=(leaves,3))*.62+(at-c)/r*.35; dr[:,2]-=.12; dr/=np.linalg.norm(dr,axis=1,keepdims=True); sd=np.cross(dr,g.normal(size=(leaves,3))*.45+[0,0,1]); sd/=np.linalg.norm(sd,axis=1,keepdims=True)+1e-9; up=np.cross(sd,dr); L=(size*g.uniform(.65,1.2,leaves))[:,None]; W=L*.23
    pts=[at,at+dr*L*.35+sd*W+up*L*.05,at+dr*L*.40-up*L*.015,at+dr*L*.35-sd*W+up*L*.05,at+dr*L*.72+sd*W*.72+up*L*.02,at+dr*L*.74-up*L*.04,at+dr*L*.72-sd*W*.72+up*L*.02,at+dr*L-up*L*.12]
    E=np.arange(leaves)[:,None,None]*8+np.array([[0,2,1,1],[0,3,2,2],[1,2,5,4],[2,3,6,5],[4,5,7,7],[5,6,7,7]]); lv=np.stack(pts,1).reshape(-1,3); T=np.concatenate([E[:,:,:3].reshape(-1,3),E[:,2:4][:,:,[0,2,3]].reshape(-1,3)]); return (V,F),(lv,T,g.random(leaves).repeat(8))
bark=mat('树皮',(.16,.11,.075),.85); GREEN=[leafmat('橄榄叶',(.055,.085,.03),(.17,.21,.09),.28),leafmat('绿叶',(.025,.07,.014),(.09,.19,.04),.35)]; MAPLE=leafmat('红枫',(.30,.045,.015),(.55,.16,.035),.45)
# ---- 示意植物：球形树冠换成枝叶，位置和大小不变 ----
LEAFY={'RC_OliveLeaf':0,'RC_GardenLeaf':1,'RC_Maple':2}; bpy.context.view_layer.update(); clumps={}
def box3(L): v=np.array([o.matrix_world@Vector(q) for o in L for q in o.bound_box]); return v.min(0),v.max(0)
for o in list(bpy.data.objects):
    k=LEAFY.get(o.data.materials[0].name.split('.')[0]) if o.type=='MESH' and o.data.materials and o.data.materials[0] else None
    if k is None or len(o.data.vertices)<100: continue      # 只换球体，修剪成方形的绿篱保留
    key=o.parent.name if o.parent else o.name.split('_')[-1]+'|'+'_'.join(o.name.split('_')[2:3]); clumps.setdefault((key,k),[]).append(o)
for (key,k),L in clumps.items():
    lo,hi=box3(L); c,r=(lo+hi)/2,np.maximum((hi-lo)/2,.03); big=r.max(); par=L[0].parent
    if par: foot=np.array([*par.matrix_world.translation]); base=box3([q for q in par.children_recursive if q.type=='MESH']); foot[2]=min(lo[2],base[0][2]+min(.4,.45*(lo[2]-base[0][2])))
    else: foot=np.array([c[0],c[1],lo[2]-max(.05,.5*r[2])])
    n=int(np.clip(5200*big**1.6,220,5200)); size=float(np.clip(.17*big**.6,.03,.13)); (v,f),(lv,lf,rn)=plant(foot,c,r*1.05,n,size,zlib.crc32(key.encode())%9973,float(np.clip(big*.045,.003,.04)))
    mesh('植物_枝',v,f,bark); mesh('植物_叶',lv,lf,MAPLE if k==2 else GREEN[k],rn)
    for o in L: o.hide_render=o.hide_viewport=True
    print('## 植物',key,n,'片叶')
# ---- 纱帘：挂在卧室、客厅、书房等的大窗两侧，被家具挡住的一侧不挂 ----
sheer=mat('亚麻纱',(.86,.80,.70),.9); a_=add(sheer,'BsdfTranslucent',Color=(.92,.84,.72,1)); b_=add(sheer,'BsdfTransparent',Color=(1,.97,.92,1)); m1,m2=add(sheer,'MixShader'),add(sheer,'MixShader'); m1.inputs[0].default_value=.55; m2.inputs[0].default_value=.26
ln(sheer,bsdf(sheer).outputs[0],m1.inputs[1]); ln(sheer,a_.outputs[0],m1.inputs[2]); ln(sheer,m1.outputs[0],m2.inputs[1]); ln(sheer,b_.outputs[0],m2.inputs[2]); ln(sheer,m2.outputs[0],surface(sheer))
def contour(r):
    c=r.get('contour') or [[r['x'],r['z']],[r['x']+r['width'],r['z']],[r['x']+r['width'],r['z']+r['depth']],[r['x'],r['z']+r['depth']]]; return np.array(c,float)
def curtain(o_,d,n,w,h,z0,seed):      # 从 o_ 沿 d 展开 w 米，褶皱朝 n
    g=np.random.default_rng(seed); U,H=int(w*150),46; u=np.linspace(0,1,U); t=np.linspace(0,1,H)[:,None]; k=round(w*8.5); ph=np.cumsum(1+.35*np.interp(u,np.linspace(0,1,k+1),g.normal(size=k+1))); ph=ph/ph[-1]*2*np.pi*k; amp=.034*(.78+.30*t)*(1+.18*np.interp(u,np.linspace(0,1,k+1),g.normal(size=k+1)))
    y=np.sin(ph+.25*t*np.sin(3*u*np.pi))*amp+.010*np.sin(2*ph+1)*t; x=u*w+.010*np.cos(ph)*t+.006*np.sin(5*t*np.pi)*np.sin(ph*.31); P=o_[None,None]+x[...,None]*d+y[...,None]*n+np.array((0,0,1))*(z0+h*(1-t)+.004*np.sin(ph)*t)[...,None]; I=np.arange(U*H).reshape(H,U); mesh('纱帘',P.reshape(-1,3),np.stack([I[:-1,:-1],I[1:,:-1],I[1:,1:],I[:-1,1:]],-1).reshape(-1,4),sheer)
for r in PJ['rooms']:
    if r.get('kind') in(*OUT,'bath','kitchen','stair') or any('帘' in t.get('name','') for t in PJ['items'] if t['room']==r['id']): continue
    c=contour(r); inside=np.sign(sum(c[i][0]*c[(i+1)%len(c)][1]-c[(i+1)%len(c)][0]*c[i][1] for i in range(len(c)))); b0=c.min(0); el=r.get('elevation',0); h=r['height']-(r.get('ceiling') or {}).get('drop',0)-.02
    wins=[o for o in r.get('openings',[]) if o['kind']=='window' and o['width']>=1.2 and o['height']>=1.1]
    for k,o in enumerate(wins):
        a,b=c[o['wall']],c[(o['wall']+1)%len(c)]; L=np.linalg.norm(b-a); d=(b-a)/L; n=np.array((-d[1],d[0]))*inside; w=float(np.clip(o['width']*.2,.32,.6))
        for side in(0,1):
            s0=max(WALL+.03,o['offset']-.16) if side==0 else min(L-WALL-.03,o['offset']+o['width']+.16)-w; at=a+d*s0+n*(WALL+.11); e=at+d*w; q0,q1=np.minimum(at,e)-.05,np.maximum(at,e)+.05; busy=False
            for t in PJ['items']:
                if t['room']!=r['id'] or t['size'][1]*(t.get('scale') or [1,1,1])[1]<.12 or t['position'][1]>2: continue
                p=b0+np.array((t['position'][0],t['position'][2])); y=(t.get('rotation') or [0,0,0])[1]; sx,_,sz=(u*v for u,v in zip(t['size'],t.get('scale') or [1,1,1])); hx,hz=(abs(math.cos(y))*sx+abs(math.sin(y))*sz)/2,(abs(math.sin(y))*sx+abs(math.cos(y))*sz)/2
                if p[0]-hx<q1[0] and p[0]+hx>q0[0] and p[1]-hz<q1[1] and p[1]+hz>q0[1]: busy=True
            if busy: print('## 纱帘被家具挡住，不挂',r['id'],k,side); continue
            curtain(np.array((at[0],-at[1],0)),np.array((d[0],-d[1],0)),np.array((n[0],-n[1],0)),w,h-.015,el+.015,k*2+side+int(100*L))
# ---- 筒灯的发光面和灯圈 ----
em=mat('筒灯',(1,1,1)); bsdf(em).inputs['Emission Color'].default_value=(1,.68,.38,1); bsdf(em).inputs['Emission Strength'].default_value=14; ring=mat('灯圈',(.30,.17,.075),.28,Metallic=1.)
def disc(name,prof,c,m,n=28):
    p=np.array(prof,float); a=np.linspace(0,2*np.pi,n,endpoint=False); V=np.stack([p[:,None,0]*np.cos(a)+c[0],p[:,None,0]*np.sin(a)+c[1],np.repeat(p[:,1:2],n,1)+c[2]],-1); I=np.arange(len(p)*n).reshape(-1,n); J=np.roll(I,-1,1); mesh(name,V.reshape(-1,3),np.stack([I[:-1],I[1:],J[1:],J[:-1]],-1).reshape(-1,4),m)
for r in PJ['rooms']:
    b0=contour(r).min(0)
    for q in r.get('_lights',[]):
        if q['kind']!='down': continue
        x,_,z=q['at']; at=(b0[0]+x,-(b0[1]+z),r.get('elevation',0)+r['height']-.004); disc('筒灯',[(.0005,0),(.028,0)],at,em); disc('灯圈',[(.028,0),(.038,-.004),(.042,.003)],at,ring)
# ---- 上下的楼板：公寓楼上楼下是邻居；也让单层的房子有完整的遮挡 ----
Z0=min(z['zone'][0][2] for z in DC['zones'].values()); Z1=max(z['zone'][1][2] for z in DC['zones'].values())
def slab(name,z,pad=0.):
    x0,y0,x1,y1=HX0+.32-pad,HY0+.32-pad,HX1-.32+pad,HY1-.32+pad; v=[[x,y,q] for q in(z,z+.12) for x,y in((x0,y0),(x1,y0),(x1,y1),(x0,y1))]; mesh(name,v,[[3,2,1,0],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]],bpy.data.materials['RC_Slab'],smooth=False)
slab('RC_Neighbour_down',Z0-.30)
if VIEW: slab('RC_Neighbour_up',Z1+.06)
# ---- 窗外：地面、树、远山，高处还能看到别的楼 ----
gm=mat('草地',(.10,.13,.05),.95); gn=add(gm,'TexNoise',Scale=.35 if not VIEW else .05,Detail=10.); gg=add(gm,'NewGeometry'); ln(gm,gg.outputs['Position'],gn.inputs['Vector']); ln(gm,ramp(gm,gn.outputs['Fac'],(.045,.075,.02),(.17,.17,.075),.35,.7),bsdf(gm).inputs['Base Color'])
G=900; cx,cy=(HX0+HX1)/2,(HY0+HY1)/2; xa,xb,ya,yb=(HX0+.4,HX1-.4,HY0+.4,HY1-.4) if not VIEW else (cx,cx,cy,cy)      # 平地上的房子留出地基，不挡地下室
for k,(x0,x1,y0,y1) in enumerate(((-G,xa,-G,G),(xb,G,-G,G),(xa,xb,-G,ya),(xa,xb,yb,G))):
    if x1-x0>.01 and y1-y0>.01: mesh(f'地面{k}',[[x0,y0,GROUND],[x1,y0,GROUND],[x1,y1,GROUND],[x0,y1,GROUND]],[[0,1,2,3]],gm,smooth=False)
far=leafmat('远树叶',(.03,.07,.016),(.13,.20,.045),.4); KIND=[]
for k,(hgt,rad) in enumerate(((6.5,2.3),(8.5,2.8),(5.2,2.6))):
    (v,f),(lv,lf,rn)=plant((0,0,0),(0,0,hgt-rad*1.05),(rad,rad,rad*1.05),5200,.30,50+k,.13); pair=[mesh('远景树',v,f,bark),mesh('远景树',lv,lf,far,rn)]
    KIND.append([q.data for q in pair]); [bpy.data.objects.remove(q) for q in pair]
half=max(HX1-HX0,HY1-HY0)/2
for _ in range(260):
    a,d=rng.uniform(0,2*np.pi),half+(9 if not VIEW else 4)+110*rng.random()**1.1; s,z=rng.uniform(.8,1.35),rng.uniform(0,6.28)
    for data in KIND[rng.integers(3)]: o=bpy.data.objects.new('远景树',data); col.objects.link(o); o.location=(cx+d*math.cos(a),cy+d*math.sin(a),GROUND-.05); o.scale=(s,)*3; o.rotation_euler[2]=z
if VIEW:      # 楼群：窗格是贴图，越远越淡
    z=256; yy,xx=np.mgrid[0:z,0:z]/z; pane=(xx>.24)&(xx<.80)&(yy>.30)&(yy<.80); bar=(abs(xx-.52)<.012)|(abs(yy-.62)<.01)
    for k,(near_,far_,num) in enumerate(((95,170,9),(170,300,18),(300,480,26))):
        for q in range(2):
            wall=np.array(((.50,.44,.37),(.42,.40,.38))[q]); hz=(.05,.22,.45)[k]; tex=np.where((pane&~bar)[...,None],np.array((.05,.065,.08)),wall); tex=np.where((yy<.06)[...,None],wall*.8,tex)*(1-hz)+np.array((.50,.56,.64))*hz; bm_=boxtex('楼面',image(f'楼面{k}{q}',tex),3.1,.7)
            for _ in range(num//2):
                a,d=rng.uniform(0,2*np.pi),rng.uniform(near_,far_); w,e,h=rng.uniform(14,34),rng.uniform(12,18),round(rng.uniform(5,17+4*k))*3.1; x,y=cx+d*math.cos(a),cy+d*math.sin(a); v=[[x+i*w/2,y+j*e/2,g_] for g_ in(GROUND-.1,GROUND+h) for i,j in((-1,-1),(1,-1),(1,1),(-1,1))]; mesh('远景楼',v,[[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]],bm_,smooth=False)
th=np.linspace(0,2*np.pi,361); hz=GROUND+26+9*np.sin(3*th+1)+6*np.sin(7*th)+3*np.sin(17*th+2)+VIEW*1.2; hill=np.r_[np.c_[520*np.cos(th),520*np.sin(th),np.full(361,GROUND-5)],np.c_[680*np.cos(th),680*np.sin(th),hz]]+[cx,cy,0]; k_=np.arange(360); mesh('远山',hill,np.c_[k_,k_+1,k_+362,k_+361],mat('远山',(.20,.25,.27),1.))
S.view_settings.view_transform='AgX'; S.view_settings.look='AgX - Medium High Contrast'; S.view_settings.exposure=.75
bpy.context.preferences.filepaths.save_version=0; bpy.ops.file.make_paths_absolute(); bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath('scene/final.blend')); print('## 布置完成',len(bpy.data.objects),'件',len(clumps),'株植物')
