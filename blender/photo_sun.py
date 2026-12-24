"""照片级漫游：各个太阳方向的反弹光。直射阳光由网页实时计算，这里只烘焙从别处反射过来的部分。参数：组 尺寸 采样。
A/B/C 每个方向一张 EXR；V 在空间里布一层格点，记录六个朝向收到的光，再由 photo_spread.py 分到每个顶点；probe 每个方向一组反射全景。"""
import bpy,os,sys,time,numpy as np; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); from photo_common import *; from photo_zone import *
g,size,spp=sys.argv[sys.argv.index('--')+1:][:3]; size,spp=int(size),int(spp); S=bpy.context.scene; T0=time.time()
def quiet():
    S.render.threads_mode='FIXED'; S.render.threads=int(os.environ.get('PHOTO_THREADS',9))
def baked(o,name,passes,margin):
    im=bpy.data.images.get(name) or bpy.data.images.new(name,size,size,float_buffer=True,alpha=False); im.colorspace_settings.name='Non-Color'; o.data.uv_layers.active=o.data.uv_layers['LM']
    for m in o.data.materials:
        if m: n=m.node_tree.nodes.get('BAKE') or m.node_tree.nodes.new('ShaderNodeTexImage'); n.name='BAKE'; n.image=im; m.node_tree.nodes.active=n
    bpy.ops.object.select_all(action='DESELECT'); o.hide_set(False); o.hide_viewport=False; o.select_set(True); bpy.context.view_layer.objects.active=o
    b=S.render.bake; b.use_pass_color=False; bpy.ops.object.bake(type='DIFFUSE',pass_filter=passes,target='IMAGE_TEXTURES',margin=margin,margin_type='EXTEND',uv_layer='LM'); return im
if g=='probe':
    cycles(size,size//2,spp,.04); quiet(); bounce(); c=bpy.data.cameras.new('p'); c.type='PANO'; c.panorama_type='EQUIRECTANGULAR'; c.clip_start=.02; o=bpy.data.objects.new('p',c); S.collection.objects.link(o); o.rotation_euler=(math.radians(90),0,0); S.camera=o; S.render.film_transparent=False
    for n,at in (C.get('probes') or {f'probe_{k}':(*r[7],r[4]+1.5) for k,r in enumerate(C['rooms'].values())}).items():
        o.location=at
        for i,s in enumerate(SUNS): aim(s); render(os.getcwd()+f'/{SD}{n}N{i:02}.exr',True)
    print('## 方向探针 %.0f s'%(time.time()-T0)); sys.exit()
cycles(64,64,spp,.04); quiet(); S.cycles.max_bounces=8; S.cycles.use_denoising=False; S.render.use_persistent_data=True
for o in bpy.data.objects:
    if o.type=='CURVES': o.hide_render=True
from photo_mats import tidy; tidy()
if g!='V':
    if 'WALK_'+g not in bpy.data.objects: print('## 无此组',g); sys.exit()
    bounce()
    for i,s in enumerate(SUNS):
        aim(s); im=baked(bpy.data.objects['WALK_'+g],'LM_'+g,{'INDIRECT'},6); im.filepath_raw=os.getcwd()+f'/{SD}{g}N{i:02}_{size}.exr'; im.file_format='OPEN_EXR'; im.save()
    print('## 方向',g,size,len(SUNS),'%.0f s'%(time.time()-T0)); sys.exit()
# ---- 格点：每点六块极小的面，各占贴图一格，别的光线看不见它们。可见性不能全关，全关时 Cycles 会跳过整个物件，结果全黑 ----
vs=[bpy.data.objects[n] for n in('WALK_Vi','WALK_Vo') if n in bpy.data.objects]
def slim(d):      # 细长的面（椅腿、格栅、台面侧边）沿长边取点，它们的贴图太窄，也由格点供光
    q=lambda c,k,t,m=1:(lambda a:(c.foreach_get(k,a),a)[1])(np.empty(len(c)*m,t)); d.calc_loop_triangles(); p=q(d.vertices,'co',np.float32,3).reshape(-1,3)[q(d.loop_triangles,'vertices',np.int32,3).reshape(-1,3)]; e=p[:,[1,2,0]]-p; l=np.linalg.norm(e,axis=2); k=l.argmax(1); r=np.arange(len(p)); ok=q(d.loop_triangles,'area',np.float32)*2/np.maximum(l[r,k],1e-6)<.12; a,e,l=p[r,k][ok],e[r,k][ok],l[r,k][ok]; out=[]
    for i in range(int(np.ceil(l.max()/.15))+1 if len(l) else 0): j=l>=i*.15-.15; out.append(a[j]+e[j]*np.minimum(i*.15/np.maximum(l[j],1e-6),1)[:,None])
    return np.concatenate(out) if out else np.zeros((0,3),np.float32)
STEP=.3; V=np.concatenate([slim(bpy.data.objects['WALK_'+g].data) for g in'ABC' if 'WALK_'+g in bpy.data.objects]+[(lambda a:(o.data.vertices.foreach_get('co',a),a)[1])(np.empty(len(o.data.vertices)*3,np.float32)).reshape(-1,3) for o in vs]); lo=np.floor(V.min(0)/STEP)-1; I=np.floor(V/STEP-lo).astype(np.int64); dim=I.max(0)+3
use=np.zeros(dim,bool)      # 只在有物件的格子八角布点
for c in np.ndindex(2,2,2): use[tuple((I+c).T)]=True
P=np.argwhere(use); N=np.concatenate([np.eye(3),-np.eye(3)]); X=((P+lo)*STEP)[:,None]; w=size; n=len(P)*6; assert n<=w*w,(n,w)
U=np.roll(np.eye(3),1,0)[[0,1,2,0,1,2]]; W=np.cross(N,U); q=.006; ce=np.broadcast_to(X,(len(P),6,3)).reshape(-1,3); u,v=[np.tile(a,(len(P),1))*q for a in(U,W)]; co=np.stack([ce-u-v,ce+u-v,ce+u+v,ce-u+v],1).reshape(-1,3)
d=bpy.data.meshes.new('grid'); d.vertices.add(n*4); d.vertices.foreach_set('co',co.astype(np.float32).ravel()); d.loops.add(n*4); d.loops.foreach_set('vertex_index',np.arange(n*4,dtype=np.int32)); d.polygons.add(n); d.polygons.foreach_set('loop_start',np.arange(0,n*4,4,dtype=np.int32)); d.update(calc_edges=True)
t=np.stack([np.arange(n)%w,np.arange(n)//w],-1)[:,None]+np.array([[.02,.02],[.98,.02],[.98,.98],[.02,.98]]); d.uv_layers.new(name='LM').uv.foreach_set('vector',(t/w).astype(np.float32).ravel()); m=bpy.data.materials.new('grid'); m.use_nodes=True; d.materials.append(m); o=bpy.data.objects.new('grid',d); S.collection.objects.link(o)
for a in('visible_camera','visible_diffuse','visible_glossy','visible_transmission','visible_shadow'): setattr(o,a,False)
def take(im): a=np.empty(w*w*4,np.float32); im.pixels.foreach_get(a); return a.reshape(-1,4)[:n,:3].reshape(-1,6,3).astype(np.float16)
on={x.name:x.inputs['Strength'].default_value for x in S.world.node_tree.nodes if x.type=='BACKGROUND'}; bounce(); out=[]
for k,e in on.items(): S.world.node_tree.nodes[k].inputs['Strength'].default_value=e
sun=bpy.data.objects['RC_Sun']; sun.hide_render=True; out.append(take(baked(o,'grid',{'DIRECT','INDIRECT'},0))); sun.hide_render=False
for k in on: S.world.node_tree.nodes[k].inputs['Strength'].default_value=0
for s in SUNS: aim(s); out.append(take(baked(o,'grid',{'INDIRECT'},0)))
np.savez(f'{SD}grid.npz',light=np.stack(out),cell=P,lo=lo,step=STEP,dim=dim); print('## 格点',len(P),'方向',len(SUNS),'%.0f s'%(time.time()-T0),'亮度',[round(float(x.astype(np.float32).mean()),3) for x in out])
