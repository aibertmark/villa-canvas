"""照片级漫游：本分区以外的墙、楼板、屋顶，只留外形，供网页计算阳光遮挡。输出 web/S.glb。"""
import bpy,os,sys,numpy as np; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); from photo_zone import *; from photo_kind import kind,bb
D=bpy.context.evaluated_depsgraph_get(); V=[];F=[];b=0
for o in list(bpy.data.objects):
    if o.type!='MESH' or o.hide_render or not o.name.startswith('RC_') or kind(o) or (bb(o)[1]-bb(o)[0]).max()<.5: continue
    if o.name.startswith('RC_Item'): continue
    e=o.evaluated_get(D); d=e.to_mesh(); d.calc_loop_triangles(); T=d.loop_triangles; n=len(T); t=np.empty(n*3,np.int32); T.foreach_get('vertices',t); mi=np.empty(n,np.int32); T.foreach_get('material_index',mi)
    clear=np.array([bool(s.material and ('glass' in s.material.name.lower() or '亚麻' in s.material.name)) for s in o.material_slots] or [False]); v=np.empty(len(d.vertices)*3,np.float32); d.vertices.foreach_get('co',v); M=np.array(o.matrix_world); v=v.reshape(-1,3)@M[:3,:3].T+M[:3,3]
    t=t.reshape(-1,3)[~clear[mi.clip(0,len(clear)-1)]]; e.to_mesh_clear()
    if len(t): V.append(v); F.append(t+b); b+=len(v)
OUT=os.getcwd()+'/'+SD+'web/'; os.makedirs(OUT,exist_ok=True); m=bpy.data.meshes.new('S'); m.from_pydata(np.concatenate(V).tolist(),[],np.concatenate(F).tolist()); o=bpy.data.objects.new('WALK_S',m); bpy.context.scene.collection.objects.link(o)
bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active=o
bpy.ops.export_scene.gltf(filepath=OUT+'S.glb',export_format='GLB',use_selection=True,export_normals=False,export_texcoords=False,export_materials='NONE',export_animations=False,export_yup=True); print('## 遮挡壳',len(V),'件',sum(map(len,F)),'面')
