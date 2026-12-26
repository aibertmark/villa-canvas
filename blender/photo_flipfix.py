"""部件朝向实测：正反各低清烘一次，仅当现在全黑、翻面后有光才翻；存回 walk1f.blend，并输出核对用低清光照。参数：组 尺寸 采样"""
import bpy,os,sys,collections,numpy as np; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); from photo_common import *; from photo_zone import SD
g,z,spp=sys.argv[sys.argv.index('--')+1:][:3]; z,spp=int(z),int(spp); S=bpy.context.scene; cycles(64,64,spp,.03); S.cycles.max_bounces=8
for o in bpy.data.objects:
    if o.type=='CURVES': o.hide_render=True
o=bpy.data.objects['WALK_'+g]; d=o.data; n=len(d.polygons)
def geti(c,k,t,m=1): a=np.empty(len(c)*m,t); c.foreach_get(k,a); return a
bpy.ops.object.select_all(action='DESELECT'); o.hide_set(False); o.hide_viewport=False; o.select_set(True); bpy.context.view_layer.objects.active=o; act=d.uv_layers.active.name
V=g[0]=='V'      # 顶点光照组没有 LM，直接比较每点光照
im=bpy.data.images.new('T',z,z,float_buffer=True,alpha=False); im.colorspace_settings.name='Non-Color'; add=[]
if not V: d.uv_layers.active=d.uv_layers['LM']
for m in d.materials:
    if m and not V: x=m.node_tree.nodes.new('ShaderNodeTexImage'); x.image=im; m.node_tree.nodes.active=x; add.append((m,x))
S.render.bake.use_pass_color=False
from photo_mats import tidy; tidy(True); NL=[(m,l.from_socket,l.to_socket) for m in d.materials if m and m.node_tree for l in m.node_tree.links if l.to_socket.name in('Normal','Coat Normal') and l.to_node.type.startswith('BSDF')]
for m,f,t in NL:
    for l in list(t.links): m.node_tree.links.remove(l)
def bake():
    if V: S.cycles.use_denoising=False; bpy.ops.object.bake(type='DIFFUSE',pass_filter={'DIRECT','INDIRECT'},target='VERTEX_COLORS'); return geti(d.color_attributes['LIGHT'].data,'color',np.float32,4).reshape(-1,4)[:,:3].max(1)
    bpy.ops.object.bake(type='DIFFUSE',pass_filter={'DIRECT','INDIRECT'},target='IMAGE_TEXTURES',margin=8,margin_type='EXTEND',uv_layer='LM'); a=np.empty(z*z*4,np.float32); im.pixels.foreach_get(a); return a.reshape(z,z,4)[...,:3].max(-1)
def flip(I):
    for i in I: d.polygons[int(i)].flip()
    d.update()
# 按“共边且朝向一致”的面片分组：正反缝在一起的枕头等会分成两半分别判断
mi=geti(d.polygons,'material_index',np.int32); ar=geti(d.polygons,'area',np.float32); LV=geti(d.loops,'vertex_index',np.int32); LT=geti(d.polygons,'loop_total',np.int32); LF=np.repeat(np.arange(n),LT); LE=geti(d.loops,'edge_index',np.int32); e0=geti(d.edges,'vertices',np.int32,2).reshape(-1,2)[:,0]
od=np.argsort(LE,kind='stable'); se=LE[od]; cn=np.bincount(LE,minlength=len(d.edges)); st=np.r_[0,np.cumsum(cn)[:-1]]; two=np.flatnonzero(cn==2); a,b=od[st[two]],od[st[two]+1]; ok=(LV[a]==e0[two])!=(LV[b]==e0[two]); E=np.stack([LF[a[ok]],LF[b[ok]]],1)
def parts(E):
    lab=np.arange(n)
    while True:
        m=np.minimum(lab[E[:,0]],lab[E[:,1]]); q=lab.copy(); np.minimum.at(q,E[:,0],m); np.minimum.at(q,E[:,1],m); q=q[q]
        if (q==lab).all(): return lab
        lab=q
no=geti(d.polygons,'normal',np.float32,3).reshape(-1,3); N=n; WHOLE=parts(E); FLAT=parts(E[(no[E[:,0]]*no[E[:,1]]).sum(1)>.5])      # 整件，以及按棱边拆开的各个面：柜子里可能只有一块板反了
RG=np.random.default_rng(1); W=RG.dirichlet(np.ones(3),32).astype(np.float32)
def light(L,pl): # 每个三角面取 32 个点，避免只看中心而被遮挡物误导
    A=np.maximum(np.bincount(pl,ar,N),1e-12)
    if V: f=np.bincount(LF,L[LV],n)/LT; return np.bincount(pl,ar*f,N)/A,np.bincount(pl,ar*(f<.004),N)/A
    d.calc_loop_triangles(); T=d.loop_triangles; tl=geti(T,'loops',np.int32,3).reshape(-1,3); tp=pl[geti(T,'polygon_index',np.int32)]; ta=geti(T,'area',np.float32); uv=geti(d.uv_layers['LM'].uv,'vector',np.float32,2).reshape(-1,2)[tl]; m=np.zeros(len(tl)); k=np.zeros(len(tl))
    for w in W: c=np.einsum('nij,i->nj',uv,w); v=L[np.clip((c[:,1]*z).astype(int),0,z-1),np.clip((c[:,0]*z).astype(int),0,z-1)]; m+=v/32; k+=(v<.004)/32
    a=np.maximum(np.bincount(tp,ta,N),1e-12); return np.bincount(tp,ta*m,N)/a,np.bincount(tp,ta*k,N)/a
L1=bake().copy(); flip(range(n)); L2=bake().copy(); turn=np.zeros(n,bool)
for tag,pl in(('整件',WHOLE),('单面',FLAT)):
    if tag=='单面' and V: break
    A=np.bincount(pl,ar,N); (m1,k1),(m2,k2)=light(L1,pl),light(L2,pl); want=(k1>.5)&(m2>.004)&(m2>5*m1)&(A>(.002 if tag=='单面' else 0)); turn|=want[pl]; print('## 部件',tag,len(np.unique(pl)),'翻面',int(want.sum()),'面积 %.1f'%A[want].sum())
if 'sound' in d.attributes: r=geti(d.attributes['sound'].data,'value',np.int32)>0; print('## 朝向已可靠，不翻：%d 面'%(turn&r).sum()); turn&=~r
c=collections.Counter()
for i in np.flatnonzero(turn): c[d.materials[mi[i]].name]+=float(ar[i])
print('##',[(a,round(b,2)) for a,b in c.most_common(16)])
flip(np.flatnonzero(~turn)); m3,k3=light(bake(),pl); print('## 复查：全黑面积 前 %.1f 后 %.1f'%((A*(k1>.9)).sum(),(A*(k3>.9)).sum()))
if not V: im.filepath_raw=os.getcwd()+f'/{SD}{g}_{z}.exr'; im.file_format='OPEN_EXR'; im.save()
for m,x in add: m.node_tree.nodes.remove(x)
d.uv_layers.active=d.uv_layers[act]; bpy.data.images.remove(im)
for q in bpy.data.objects:
    if q.type=='CURVES': q.hide_render=False
for m,f,t in NL: m.node_tree.links.new(f,t)
bpy.context.preferences.filepaths.save_version=0; bpy.ops.wm.save_mainfile(); print('## 已保存')
