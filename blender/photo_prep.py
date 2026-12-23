"""照片级漫游 1/4：从 final.blend 挑出本分区可见的物件，应用修改器，分成三类并展开光照 UV。只写独立副本。
A 结构、B 室内物件、C 院子与邻近空间：光照贴图；V：网格够密的物件，光照存顶点。"""
import bpy,os,sys,math,time,collections,numpy as np; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); from photo_zone import *
from mathutils import Vector
T0=time.time(); S=bpy.context.scene; D=bpy.context.evaluated_depsgraph_get()
def bb(o):
    B=[o.matrix_world@Vector(c) for c in o.bound_box]; return np.array([[min(b[i] for b in B) for i in range(3)],[max(b[i] for b in B) for i in range(3)]])
HALL=np.array(C['zone']); STAIR=np.array(C['stair']) if C['stair'] else None; EXTRA=[np.array(e) for e in (C.get('extra') if isinstance(C.get('extra'),list) else [C['extra']] if 'extra' in C else [])]; NEAR=C['near']; RM=C['rooms']; x0,y0,x1,y1=(f(r[i] for r in RM.values()) for i,f in enumerate((min,min,max,max)))
hit=lambda b,q:bool((b[0]<q[1]).all() and (b[1]>q[0]).all())
def kind(o):
    n=o.name
    if n.startswith(('远景','远山','地面','门前路','植物_t_back','植物_t_street','远景树')): return None
    b=bb(o); c=b.mean(0)
    if hit(b,HALL) and (c>HALL[0]).all() and (c<HALL[1]).all(): return 'A' if n.startswith('RC_') and not n.startswith('RC_Item') and (b[1]-b[0]).max()>.5 else 'B'
    if STAIR is not None and hit(b,STAIR) and (c>STAIR[0]).all() and (c<STAIR[1]).all(): return 'C'
    if any((c>e[0]).all() and (c<e[1]).all() for e in EXTRA): return 'C'
    if NEAR and not n.startswith('植物_') and (c>HALL[0]-[NEAR,NEAR,0]).all() and (c<HALL[1]+[NEAR,NEAR,0]).all() and (b[1]-b[0]).max()<9: return 'C'
    return None
G=collections.defaultdict(list); new=[]
src=[(o,kind(o)) for o in bpy.data.objects if o.type=='MESH' and not o.hide_render]; src=[(o,k) for o,k in src if k]
col=bpy.data.collections.new('漫游'); S.collection.children.link(col)
for o,k in src:
    e=o.evaluated_get(D); d=bpy.data.meshes.new_from_object(e,preserve_all_data_layers=True,depsgraph=D); d.transform(o.matrix_world)
    if o.matrix_world.determinant()<0: d.flip_normals()
    q=bpy.data.objects.new('W_'+o.name,d); col.objects.link(q); new.append(o)
    ms=[m for m in d.materials if m]; names=' '.join(m.name for m in ms)
    d.calc_loop_triangles(); nt=len(d.loop_triangles); ar=sum(p.area for p in d.polygons) if len(d.polygons)<200000 else 1
    if nt==0: bpy.data.objects.remove(q); continue
    r=next((x.uv_map for m in ms if m.node_tree for x in m.node_tree.nodes if x.type=='UVMAP' and x.uv_map in d.uv_layers),None) or next((u.name for u in d.uv_layers if u.active_render),None)
    if r: d.uv_layers[r].active_render=True
    for n_ in [u.name for u in d.uv_layers if u.name!=r]: d.uv_layers.remove(d.uv_layers[n_])
    if r: d.uv_layers[r].name='UV0'
    vc=any(x.type=='VERTEX_COLOR' or x.type=='ATTRIBUTE' and x.attribute_name=='_COL' for m in d.materials if m and m.node_tree and not m.name.startswith('PR_') for x in m.node_tree.nodes); keep=None
    if vc and d.color_attributes:
        a=d.color_attributes.active_color or d.color_attributes[0]; keep=np.empty(len(a.data)*4,np.float32); a.data.foreach_get('color',keep); keep=keep.reshape(-1,4)[:,:3]
        if a.domain=='CORNER': vi=np.empty(len(d.loops),np.int32); d.loops.foreach_get('vertex_index',vi); z=np.ones((len(d.vertices),3),np.float32); z[vi]=keep; keep=z
    if vc:
        for m in d.materials:
            for x in [x for x in m.node_tree.nodes if x.type=='VERTEX_COLOR'] if m and m.node_tree else []:
                y=m.node_tree.nodes.new('ShaderNodeAttribute'); y.attribute_name='_COL'; to=[(l.from_socket.name,l.to_socket) for s_ in x.outputs for l in s_.links]
                for f_,t_ in to: m.node_tree.links.new(y.outputs[f_],t_)
                m.node_tree.nodes.remove(x)
    for n_ in [c.name for c in d.color_attributes]: d.color_attributes.remove(d.color_attributes[n_])
    c=d.attributes.new('_COL','FLOAT_VECTOR','POINT'); c.data.foreach_set('vector',(np.ones((len(d.vertices),3),np.float32) if keep is None else keep).ravel())
    glass=all(('glass' in m.name.lower() and 'wine' not in m.name.lower()) for m in ms) if ms else False
    dense=nt>150 and math.sqrt(2*ar/nt)<.013
    g='G' if glass else 'V' if dense or o.name.startswith(('植物_','纱帘','搭毯','MappleTree','Montra')) else k
    q['g']=g; q['src']=o.name; G[g].append(q)
    # 世界坐标盒式投影 UV，给按位置取样的材质（胡桃木、洞石、绒布）导出时使用
    if any(m.name.startswith(('PR_胡桃木','PR_洞石','PR_米白','PR_陶土','PR_橄榄绒','PR_沙色','PR_羊绒','PR_浅石','PR_亚麻','PR_粗陶')) for m in ms):
        n=len(d.loops); vi=np.empty(n,np.int32); d.loops.foreach_get('vertex_index',vi); co=np.empty(len(d.vertices)*3,np.float32); d.vertices.foreach_get('co',co); co=co.reshape(-1,3)[vi]
        no=np.empty(len(d.polygons)*3,np.float32); d.polygons.foreach_get('normal',no); lt=np.empty(len(d.polygons),np.int32); d.polygons.foreach_get('loop_total',lt); a=np.abs(no.reshape(-1,3)).argmax(1).repeat(lt)
        uv=np.where((a==0)[:,None],co[:,[1,2]],np.where((a==1)[:,None],co[:,[0,2]],co[:,[0,1]])); u=d.uv_layers.new(name='BX',do_init=False)
        if u: u.uv.foreach_set('vector',uv.astype(np.float32).ravel())
for o in new: o.hide_render=o.hide_viewport=True
# ---- 部分原模型的面内外翻转，烘焙会算成物体内部的光：统一朝外 ----
F=[o for g in 'ABCV' for o in G[g] if len(o.data.polygons)>3 and not o['src'].startswith(('RC_Floor','RC_Ceiling','植物_','纱帘','MappleTree','Montra'))]
import bmesh
for o in F:
    if 'custom_normal' in o.data.attributes: o.data.attributes.remove(o.data.attributes['custom_normal'])
bpy.ops.object.select_all(action='DESELECT')
for o in F: o.select_set(True)
bpy.context.view_layer.objects.active=F[0]; bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_mode(type='FACE'); bpy.ops.mesh.select_all(action='SELECT'); bpy.ops.mesh.remove_doubles(threshold=1e-5); bpy.ops.mesh.normals_make_consistent(inside=False); bpy.ops.mesh.select_all(action='DESELECT'); bpy.ops.object.mode_set(mode='OBJECT')
# 单层面片没有内外之分：逐个连通部件向两侧投射光线，较空旷的一侧为正面
from mathutils.bvhtree import BVHTree
def tris(o):
    d=o.data; d.calc_loop_triangles(); n=len(d.loop_triangles); t=np.empty(n*3,np.int32); d.loop_triangles.foreach_get('vertices',t); v=np.empty(len(d.vertices)*3,np.float32); d.vertices.foreach_get('co',v); return v.reshape(-1,3),t.reshape(-1,3)
VV=[];TT=[];b0=0
for g in 'ABCV':
    for o in G[g]:
        if o['src'].startswith(('植物_','纱帘')): continue
        v,t=tris(o); VV.append(v); TT.append(t+b0); b0+=len(v)
BV=BVHTree.FromPolygons(np.concatenate(VV).tolist(),np.concatenate(TT).tolist(),all_triangles=True); fl=nc=0; R=np.random.default_rng(0)
def free(p,n):
    a=n.orthogonal().normalized(); c=n.cross(a); r=[]
    for x,y in ((0,0),(.8,0),(-.4,.7),(-.4,-.7)): h=BV.ray_cast(p+n*.0012,(n+a*x+c*y).normalized(),4.); r.append(4. if h[0] is None else h[3])
    return sum(min(q,1.5) for q in r)
for o in F:
    d=o.data; n=len(d.polygons); e=np.empty(len(d.edges)*2,np.int32); d.edges.foreach_get('vertices',e); e=e.reshape(-1,2); lab=np.arange(len(d.vertices))
    while True:
        m=np.minimum(lab[e[:,0]],lab[e[:,1]]); q=lab.copy(); np.minimum.at(q,e[:,0],m); np.minimum.at(q,e[:,1],m); q=q[q]
        if (q==lab).all(): break
        lab=q
    ls=np.empty(n,np.int32); d.polygons.foreach_get('loop_start',ls); vi=np.empty(len(d.loops),np.int32); d.loops.foreach_get('vertex_index',vi); pl=lab[vi[ls]]; ar=np.empty(n,np.float32); d.polygons.foreach_get('area',ar); ce=np.empty(n*3,np.float32); d.polygons.foreach_get('center',ce); no=np.empty(n*3,np.float32); d.polygons.foreach_get('normal',no); ce=ce.reshape(-1,3); no=no.reshape(-1,3); sel=np.zeros(n,bool); le=np.empty(len(d.loops),np.int32); d.loops.foreach_get('edge_index',le); ec=np.bincount(le,minlength=len(e)); el=lab[e[:,0]]; bad=np.bincount(el,weights=(ec!=2),minlength=len(lab)); tot=np.bincount(el,minlength=len(lab)); od=np.argsort(pl,kind='stable'); u,st=np.unique(pl[od],return_index=True); st=np.r_[st,n]
    for k in range(len(u)):
        I=od[st[k]:st[k+1]]; w=ar[I].astype(float)
        if w.sum()<=0 or bad[u[k]]==0 or bad[u[k]]<=.01*tot[u[k]]: continue      # 封闭实体：几何内外已可靠
        J=R.choice(I,min(len(I),10),replace=True,p=w/w.sum()); a=b=0
        for f in J:
            q=Vector(no[f]); vs=[d.vertices[z].co for z in d.polygons[f].vertices]; wt=R.dirichlet(np.ones(len(vs))); p=sum((z*float(y) for z,y in zip(vs,wt)),Vector((0,0,0))); a+=free(p,q); b+=free(p,-q)
        nc+=1
        if b>a*1.05: sel[I]=True; fl+=1
    if sel.any():
        bm=bmesh.new(); bm.from_mesh(d); bm.faces.ensure_lookup_table(); bmesh.ops.reverse_faces(bm,faces=[bm.faces[q] for q in np.flatnonzero(sel)]); bm.to_mesh(d); bm.free()
    d.polygons.foreach_set('use_smooth',np.ones(len(d.polygons),bool)); d.set_sharp_from_angle(angle=math.radians(38)); d.update()
print('## 朝向判定',nc,'个部件，翻转',fl,'%.0f s'%(time.time()-T0))
for g in G: print('## 组',g,len(G[g]),sum(len(o.data.loop_triangles) for o in G[g]),'面',sum(len(o.data.vertices) for o in G[g]),'点')
# ---- 光照贴图 UV ----
W={'A':1.,'B':1.,'C':1.}
def dens(o):
    b=bb(o); c=b.mean(0); inh=(c>HALL[0]).all() and (c<HALL[1]).all()
    if o['g']=='B' and (b[1]-b[0]).max()<.25: return .8
    return 1. if inh else .6
for g in 'ABC':
    L=G[g]; t=time.time()
    if not L: continue
    bpy.ops.object.select_all(action='DESELECT')
    for o in L:
        while len(o.data.uv_layers)>6: o.data.uv_layers.remove(o.data.uv_layers[-1])
        u=o.data.uv_layers.new(name='LM'); o.data.uv_layers.active=u; o.select_set(True)
    bpy.context.view_layer.objects.active=L[0]; bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(60),island_margin=0,area_weight=.3,scale_to_bounds=False); bpy.ops.uv.select_all(action='SELECT'); bpy.ops.uv.average_islands_scale(); bpy.ops.object.mode_set(mode='OBJECT')
    for o in L:
        k=dens(o); u=o.data.uv_layers['LM'].uv; a=np.empty(len(u)*2,np.float32); u.foreach_get('vector',a); d=o.data; n=len(d.polygons)
        c=np.empty(n*3,np.float32); d.polygons.foreach_get('center',c); no=np.empty(n*3,np.float32); d.polygons.foreach_get('normal',no); lt=np.empty(n,np.int32); d.polygons.foreach_get('loop_total',lt)
        q=c.reshape(-1,3)+no.reshape(-1,3)*.04; out=((q<[x0,y0,HALL[0][2]+.1])|(q>[x1,y1,HALL[1][2]-.1])).any(1); f=np.where(out,.12 if g=='A' else 1.,1.)*k
        if g=='C': f=f*np.where((np.abs(no.reshape(-1,3)[:,2])<.5)&((c.reshape(-1,3)[:,0]<x0-.03)|(c.reshape(-1,3)[:,0]>x1+.03)),.1,1.)*np.where(no.reshape(-1,3)[:,2]<-.7,.3,1.)
        u.foreach_set('vector',(a.reshape(-1,2)*f.repeat(lt)[:,None]).astype(np.float32).ravel())
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.uv.select_all(action='SELECT'); bpy.ops.uv.pack_islands(udim_source='CLOSEST_UDIM',rotate=True,rotate_method='AXIS_ALIGNED',scale=True,margin_method='FRACTION',margin=.0009,shape_method='CONCAVE'); bpy.ops.object.mode_set(mode='OBJECT')
    ua=wa=0
    for o in L:
        d=o.data; d.calc_loop_triangles(); tr=np.empty(len(d.loop_triangles)*3,np.int32); d.loop_triangles.foreach_get('loops',tr); a=np.empty(len(d.loops)*2,np.float32); d.uv_layers['LM'].uv.foreach_get('vector',a); p=a.reshape(-1,2)[tr].reshape(-1,3,2); e1,e2=p[:,1]-p[:,0],p[:,2]-p[:,0]; ua+=np.abs(e1[:,0]*e2[:,1]-e1[:,1]*e2[:,0]).sum()/2; wa+=sum(q.area for q in d.polygons)
    fl=next((o for o in L if o.name.startswith('W_RC_Floor')),None) or max(L,key=lambda o:len(o.data.polygons)); d=fl.data; tr=np.empty(len(d.loop_triangles)*3,np.int32); d.loop_triangles.foreach_get('loops',tr); a=np.empty(len(d.loops)*2,np.float32); d.uv_layers['LM'].uv.foreach_get('vector',a); p=a.reshape(-1,2)[tr].reshape(-1,3,2); e1,e2=p[:,1]-p[:,0],p[:,2]-p[:,0]; fa=np.abs(e1[:,0]*e2[:,1]-e1[:,1]*e2[:,0]).sum()/2
    print('## UV',g,'利用率 %.2f'%ua,fl.name,'4096 时 %.0f 像素/米'%(4096*math.sqrt(fa/sum(q.area for q in d.polygons))),'%.0f s'%(time.time()-t))
# ---- 每组合并为一个网格：烘焙时场景只需准备一次，漫游时绘制批次也更少 ----
inside=lambda o:not C.get('yard') or bool((bb(o).mean(0)>HALL[0]).all() and (bb(o).mean(0)<HALL[1]).all())
for n_,L in (('A',G['A']),('B',G['B']),('C',G['C']),('Vi',[o for o in G['V'] if inside(o)]),('Vo',[o for o in G['V'] if not inside(o)]),('G',G['G'])):
    if not L: print('## 空组',n_); continue
    for o in L:
        for u in ('UV0','BX')+(('LM',) if n_ in 'ABC' else ()):
            if u not in o.data.uv_layers: o.data.uv_layers.new(name=u)
        o.data.uv_layers['UV0'].active_render=True
    bpy.ops.object.select_all(action='DESELECT')
    for o in L: o.select_set(True)
    bpy.context.view_layer.objects.active=L[0]; bpy.ops.object.join(); o=bpy.context.object; o.name='WALK_'+n_; o['g']=n_; o.data.uv_layers['UV0'].active_render=True
    print('## 合并',n_,len(o.data.polygons),[u.name for u in o.data.uv_layers],len(o.data.materials),'材质')
for o in [q for q in bpy.data.objects if q.name.startswith('WALK_V')]:
    a=o.data.color_attributes.new('LIGHT','FLOAT_COLOR','POINT'); o.data.color_attributes.active_color=a
bpy.context.preferences.filepaths.save_version=0; bpy.ops.wm.save_as_mainfile(filepath=os.getcwd()+'/'+SD+'walk.blend',compress=True); print('## 完成 %.0f s'%(time.time()-T0))
