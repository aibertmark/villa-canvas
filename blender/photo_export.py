"""照片级漫游 3/4：换成网页可用的标准材质，写入每点光照，导出 GLB。只写 zones/<分区>/web。"""
import bpy,os,sys,math,json,numpy as np; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); from photo_common import *; from photo_zone import SD,HOUSE
OUT=os.getcwd()+'/'+SD+'web/'; os.makedirs(OUT,exist_ok=True); rng=np.random.default_rng(4)
def img(name,a,nc=False):
    h,w=a.shape[:2]; i=bpy.data.images.new(name,w,h,alpha=False); 
    if nc: i.colorspace_settings.name='Non-Color'
    i.pixels.foreach_set(np.concatenate([np.clip(a,0,1),np.ones((h,w,1))],-1).astype(np.float32).ravel()); i.pack(); return i
def field(n,lo,hi,seed): # 周期噪声
    f=np.hypot(np.fft.fftfreq(n)[:,None],np.fft.fftfreq(n)[None])*n; g=np.random.default_rng(seed).normal(size=(n,n)); x=np.fft.ifft2(np.fft.fft2(g)*np.exp(-((np.log(f+1e-6)-math.log(math.sqrt(lo*hi)))/math.log(hi/lo)*1.7)**2)).real; return x/x.std()
def normal(h,k): 
    dx=(np.roll(h,-1,1)-np.roll(h,1,1))*k; dy=(np.roll(h,-1,0)-np.roll(h,1,0))*k; n=np.stack([-dx,-dy,np.ones_like(h)],-1); return n/np.linalg.norm(n,axis=-1,keepdims=True)*.5+.5
ts=lambda c:np.where(c<=.0031308,c*12.92,1.055*np.clip(c,1e-6,None)**(1/2.4)-.055)
def cloth(kind,seed,lo,hi,k,var): h=np.tanh(field(512,lo,hi,seed)*1.1); return img('n_'+kind,normal(h,k),True),1+var*h
TX={'圈圈':cloth('boucle',1,26,60,1.5,.13),'绒':cloth('velvet',2,60,120,.7,.08),'织':cloth('weave',3,60,130,.9,.10),'毯':cloth('pile',5,40,110,1.7,.20)}
def simple(m,uv=None,col=None,colimg=None,nor=None,rough=.6,metal=0,ns=1.):
    N,L=nodes(m); N.clear(); o=N.new('ShaderNodeOutputMaterial'); p=N.new('ShaderNodeBsdfPrincipled'); L.new(p.outputs[0],o.inputs[0]); p.inputs['Roughness'].default_value=rough; p.inputs['Metallic'].default_value=metal
    if col is not None: p.inputs['Base Color'].default_value=(*col,1)
    def t(i):
        x=N.new('ShaderNodeTexImage'); x.image=i; u=N.new('ShaderNodeUVMap'); u.uv_map=uv; L.new(u.outputs[0],x.inputs[0]); return x
    if colimg: L.new(t(colimg).outputs[0],p.inputs['Base Color'])
    if nor: q=N.new('ShaderNodeNormalMap'); q.uv_map=uv; q.inputs[0].default_value=ns; L.new(t(nor).outputs[0],q.inputs['Color']); L.new(q.outputs[0],p.inputs['Normal'])
def texmul(name,src,gain,k):
    w,h=src.size; a=np.empty(w*h*4,np.float32); src.pixels.foreach_get(a); a=a.reshape(h,w,4)[...,:3]; l=np.where(a<=.04045,a/12.92,((a+.055)/1.055)**2.4)*gain; b=a.mean(-1); return img(name,ts(l)),img(name+'_n',normal(b,k),True)
GAIN={}; SC={}; LEAF={}
for m in list(bpy.data.materials):
    n=m.name; base=n.split('.')[0]
    if n.startswith('foliage'):      # 叶片的透光由网页计算，导出只留底色
        T=m.node_tree; T.links.new(bsdf(m).outputs[0],next(x for x in T.nodes if x.type=='OUTPUT_MATERIAL').inputs[0])
    if m.get('glow'): bsdf(m).inputs['Emission Strength'].default_value=m['glow']      # 烘焙时调亮的小灯，画面里用原来的亮度
    if n.startswith('PR_'):
        r=next((x for x in m.node_tree.nodes if x.type=='VALTORGB'),None); cs=[np.array(e.color[:3]) for e in r.color_ramp.elements] if r else None; pb=bsdf(m); c=np.array(pb.inputs['Base Color'].default_value[:3]); ro=pb.inputs['Roughness'].default_value; me=pb.inputs['Metallic'].default_value
        ti=next((x.image for x in m.node_tree.nodes if x.type=='TEX_IMAGE' and x.image and x.name!='BAKE'),None)
        if base in('PR_胡桃木','PR_洞石'):
            wood='胡桃' in n; g=np.array(m['gain'][:] if 'gain' in m else (.92,.80,.70) if wood else (1,1,1)); a,b=texmul(base,ti,g,2.); SC[n]=1/m.get('tile',1.3 if wood else 1.4); simple(m,'BX',colimg=a,nor=b,rough=ro,ns=.35)
        elif any(t in n for t in('圈圈绒','陶土绒','橄榄绒','沙色织物','羊绒')):
            q='圈圈' if '圈圈' in n else '织' if '织' in n else '绒'; nr,v=TX[q]; col=(cs[0]+cs[-1])/2; a=img('c_'+n,ts(col*v[...,None])); SC[n]=1/.42; simple(m,'BX',colimg=a,nor=nr,rough=.95,ns=1.)
        elif '绒毛' in n: pass
        elif cs is not None and '云石' not in n and '草地' not in n: LEAF[n]=(cs[0],cs[-1]); simple(m,col=(1,1,1),rough=.55)
        elif '亚麻' in n: simple(m,col=(.88,.82,.71),rough=.95)
        elif '云石' in n:
            f=field(256,2,14,9)*.5+.5; q=np.clip((f-.1)/.8,0,1)[...,None]; e=img('e_al',ts((1-q)*np.array((.50,.19,.055))+q*np.array((1,.62,.32)))); SC[n]=1/1.; simple(m,'BX',col=(.3,.25,.2),rough=.35); N,L=nodes(m); x=N.new('ShaderNodeTexImage'); x.image=e; u=N.new('ShaderNodeUVMap'); u.uv_map='BX'; L.new(u.outputs[0],x.inputs[0]); L.new(x.outputs[0],bsdf(m).inputs['Emission Color']); bsdf(m).inputs['Emission Strength'].default_value=1.35
        elif not bsdf(m).inputs['Emission Strength'].default_value: simple(m,col=c,rough=ro,metal=me)
    if not n.startswith('PR_') and m.node_tree and bsdf(m):      # 程序化颜色（噪波→色带）网页不支持，生成等效贴图
        r=next((l.from_node for l in m.node_tree.links if l.to_socket.name=='Base Color' and l.from_node.type=='VALTORGB'),None)
        if r:
            pb=bsdf(m); ro=pb.inputs['Roughness'].default_value; e=r.color_ramp.elements; c0,c1=np.array(e[0].color[:3]),np.array(e[-1].color[:3])
            if 'Walnut' in n:
                ti=next(i for i in bpy.data.images if 'villa_walnut_diff' in i.name); w,h=ti.size; q=np.empty(w*h*4,np.float32); ti.pixels.foreach_get(q); q=q.reshape(-1,4)[:,:3]; lin=np.where(q<=.04045,q/12.92,((q+.055)/1.055)**2.4).mean(0); i,nn=texmul('t_'+n,ti,(c0+c1)/2/lin,2.); SC[n]=1/1.3; simple(m,'BX',colimg=i,nor=nn,rough=ro,ns=.35)
            else:      # 石材细纹：与材质里的拉伸噪波同频率（沿 x 每米 3 个、横向 16.5 个，逐层衰减 .65），2 米一循环
                k=np.fft.fftfreq(1024,1/1024.); u,v=np.meshgrid(k/6.,k/33.); d=np.hypot(u,v); f=np.fft.ifft2(np.fft.fft2(np.random.default_rng(5).normal(size=(1024,1024)))*np.where(d>.45,np.maximum(d,.45)**-1.62,0)).real
                f=np.clip(f/f.std()*.22+.47,0,1)[...,None]; SC[n]=.5; simple(m,'BX',colimg=img('t_'+n,ts(c0+(c1-c0)*f)),rough=ro)
            print('## 程序色转贴图',n,c0.round(3),c1.round(3))
    # 贴图×顶点色：网页端自己乘顶点色，这里让贴图直连底色
    for x in [l.to_node for l in m.node_tree.links if l.from_node.type=='ATTRIBUTE' and l.from_node.attribute_name=='_COL' and l.to_node.type=='MIX'] if m.node_tree else []:
        assert x.blend_type=='MULTIPLY',n; T=m.node_tree; src=[l.from_socket for i in x.inputs for l in i.links if not(l.from_node.type=='ATTRIBUTE' and l.from_node.attribute_name=='_COL')]; dst=[l.to_socket for o_ in x.outputs for l in o_.links]
        for t_ in dst: T.links.new(src[0],t_)
        T.nodes.remove(x)
    for x in [x for x in m.node_tree.nodes if x.type=='ATTRIBUTE' and x.attribute_name=='_COL'] if m.node_tree else []: m.node_tree.nodes.remove(x); bsdf(m).inputs['Base Color'].default_value=(1,1,1,1)
    b=m.node_tree.nodes.get('BAKE') if m.node_tree else None
    if b: m.node_tree.nodes.remove(b)
# 改色规则（house.json 的 recolor）：按素材自带贴图的名字识别，like=沿用某个已有材质，color=单色。只影响导出，不用重烘
WAL=[]
for m in bpy.data.materials:
    im=[x.image.name for x in m.node_tree.nodes if x.type=='TEX_IMAGE' and x.image] if m.node_tree and not m.name.startswith('PR_') else []
    r=next((r for r in HOUSE.get('recolor',[]) if any(r['texture'] in i and not(r.get('skip') and r['skip'] in i) for i in im)),None); w=bpy.data.materials.get(r['like']) if r and 'like' in r else None
    if w: simple(m,'BX',colimg=bpy.data.images[r['like']],nor=bpy.data.images[r['like']+'_n'],rough=bsdf(w).inputs['Roughness'].default_value,ns=.35); SC[m.name]=SC[r['like']]; WAL.append(m.name)
    elif r and 'color' in r: simple(m,col=((np.array(r['color'])+.055)/1.055)**2.4,rough=r.get('rough',.5),metal=r.get('metal',0))
    if r: print('## 改色',m.name,r.get('like') or r['color'])
def boxuv(d,ms,mi,lt): # 改用按位置取样的材质时，原物件没有盒式投影 UV，按世界坐标补上
    k=np.isin(mi,[i for i,n in enumerate(ms) if n in WAL])
    if not k.any(): return
    q=lambda c,k_,t,m=1:(lambda a:(c.foreach_get(k_,a),a)[1])(np.empty(len(c)*m,t))
    co=q(d.vertices,'co',np.float32,3).reshape(-1,3)[q(d.loops,'vertex_index',np.int32)]; a=np.abs(q(d.polygons,'normal',np.float32,3).reshape(-1,3)).argmax(1).repeat(lt); u=d.uv_layers['BX'].uv; o=q(u,'vector',np.float32,2).reshape(-1,2)
    uv=np.where((a==0)[:,None],co[:,[1,2]],np.where((a==1)[:,None],co[:,[0,2]],co[:,[0,1]])); s=k.repeat(lt); o[s]=uv[s]; u.foreach_set('vector',o.astype(np.float32).ravel())
def hidden(g,d):
    """两面完全重合时，被压住的一面烘焙全黑，网页会随机画到它；只在导出副本里去掉这种面。"""
    import glob,bmesh; from mathutils.bvhtree import BVHTree; from mathutils import Vector
    f=glob.glob(f'{SD}{g}K_*_dn.exr') or sorted(glob.glob(f'{SD}{g}_*_dn.exr'),key=os.path.getmtime)
    if g not in 'AB' or not f: return
    q=lambda c,k,t,m=1:(lambda a:(c.foreach_get(k,a),a)[1])(np.empty(len(c)*m,t))
    im=bpy.data.images.load(os.path.abspath(f[-1])); z=im.size[0]; L=np.empty(z*z*4,np.float32); im.pixels.foreach_get(L); L=L.reshape(z,z,4)[...,:3].max(-1); bpy.data.images.remove(im)
    d.calc_loop_triangles(); T=d.loop_triangles; tv=q(T,'vertices',np.int32,3).reshape(-1,3); tl=q(T,'loops',np.int32,3).reshape(-1,3); tp=q(T,'polygon_index',np.int32); co=q(d.vertices,'co',np.float32,3).reshape(-1,3); uv=q(d.uv_layers['LM'].uv,'vector',np.float32,2).reshape(-1,2); ar=q(d.polygons,'area',np.float32); no=q(d.polygons,'normal',np.float32,3).reshape(-1,3); n=len(ar); K=32
    ok=ar[tp]>2e-4; tv,tl,tp=tv[ok],tl[ok],tp[ok]; w=np.random.default_rng(1).dirichlet((1,1,1),(len(tp),K)); P=np.einsum('tkc,tcx->tkx',w,co[tv]); U=np.einsum('tkc,tcx->tkx',w,uv[tl]); V=L[(U[...,1]*z).astype(int).clip(0,z-1),(U[...,0]*z).astype(int).clip(0,z-1)]
    c=np.maximum(np.bincount(tp,minlength=n)*K,1); dk=np.bincount(tp,(V<.004).sum(1),n)/c; me=np.bincount(tp,V.sum(1),n)/c; B=BVHTree.FromPolygons(co.tolist(),[list(p.vertices) for p in d.polygons]); kill=set()
    for t in np.flatnonzero((dk[tp]>.85)&(me[tp]<.002)):
        i=int(tp[t]); N=Vector(no[i])
        if i not in kill and any(j!=i and m.dot(N)>.995 and me[j]>.03 for k in range(0,K,2) for _,m,j,_ in B.find_nearest_range(Vector(P[t,k]),.0015)): kill.add(i)
    b=bmesh.new(); b.from_mesh(d); b.faces.ensure_lookup_table(); bmesh.ops.delete(b,geom=[b.faces[i] for i in kill],context='FACES_ONLY'); b.to_mesh(d); b.free(); d.update(); print('## 去掉被压住的重合面',g,len(kill),'面积 %.2f'%ar[list(kill)].sum())
ONLY=sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
info=json.load(open(OUT+'info.json')) if ONLY else {}
RB=None
for g in ONLY or ('A','B','C','Vi','Vo','G'):
    if 'WALK_'+g not in bpy.data.objects: continue
    o=bpy.data.objects['WALK_'+g]; d=o.data; hidden(g,d); ms=[m.name if m else '' for m in d.materials]; mi=np.empty(len(d.polygons),np.int32); d.polygons.foreach_get('material_index',mi); lt=np.empty(len(d.polygons),np.int32); d.polygons.foreach_get('loop_total',lt)
    boxuv(d,ms,mi,lt)
    if any(n in SC for n in ms):
        s=np.array([SC.get(n,1.) for n in ms])[mi].repeat(lt); u=d.uv_layers['BX'].uv; a=np.empty(len(u)*2,np.float32); u.foreach_get('vector',a); u.foreach_set('vector',(a.reshape(-1,2)*s[:,None]).astype(np.float32).ravel())
    if g[0]=='V':
        z=np.load(next(p for p in(f'{SD}{g}K.npz',f'{SD}{g}S.npz',f'{SD}{g}.npz') if os.path.exists(p)))['WALK_'+g].astype(np.float32); a=d.attributes.new('_LIGHT','FLOAT_VECTOR','POINT'); a.data.foreach_set('vector',np.clip(z,0,20).ravel()); d.color_attributes.remove(d.color_attributes['LIGHT'])
        if os.path.exists(f'{SD}{g}L.npz'): z=np.load(f'{SD}{g}L.npz')['WALK_'+g].astype(np.float32); a=d.attributes.new('_LAMP','FLOAT_VECTOR','POINT'); a.data.foreach_set('vector',np.clip(z,0,20).ravel())
        if os.path.exists(f'{SD}{g}N.npy'): a=d.attributes.new('_VID','FLOAT','POINT'); a.data.foreach_set('value',np.arange(len(d.vertices),dtype=np.float32))      # 顶点编号：网页据此取各方向的反弹光
        vi=np.empty(len(d.loops),np.int32); d.loops.foreach_get('vertex_index',vi); vm=np.zeros(len(d.vertices),np.int32); vm[vi]=mi.repeat(lt); C=np.empty(len(d.vertices)*3,np.float32); d.attributes['_COL'].data.foreach_get('vector',C); C=C.reshape(-1,3)
        if 'rnd' in d.attributes:
            r=np.empty(len(d.vertices),np.float32); d.attributes['rnd'].data.foreach_get('value',r)
            for k,n in enumerate(ms):
                if n in LEAF: q=vm==k; C[q,:3]=LEAF[n][0]+(LEAF[n][1]-LEAF[n][0])*r[q,None]
        d.attributes['_COL'].data.foreach_set('vector',C.ravel())
    if 'rnd' in d.attributes: d.attributes.remove(d.attributes['rnd'])
    ul=[u.name for u in d.uv_layers]; info[g]=dict(uv=ul,lm=ul.index('LM') if 'LM' in ul else -1)
    bpy.ops.object.select_all(action='DESELECT'); o.hide_set(False); o.select_set(True); bpy.context.view_layer.objects.active=o
    bpy.ops.export_scene.gltf(filepath=OUT+g+'.glb',export_format='GLB',use_selection=True,export_attributes=True,export_vertex_color='NONE',export_animations=False,export_yup=True,export_apply=False,export_image_format='AUTO',export_extras=False,export_tangents=False)
    print('## 导出',g,'%.0f MB'%(os.path.getsize(OUT+g+'.glb')/1e6),info[g])
json.dump(info,open(OUT+'info.json','w'))
