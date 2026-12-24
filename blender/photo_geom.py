"""导出修正光照需要的几何：Vi/Vo 顶点、B 组细密三角面，以及 A/B/C 的全部三角面（photo_spread.py 用来修细窄部位）。"""
import bpy,sys,os,numpy as np; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); from photo_zone import SD
q=lambda c,k,t,m=1:(lambda a:(c.foreach_get(k,a),a)[1])(np.empty(len(c)*m,t))
out={}
if 'WALK_Vi' in bpy.data.objects: d=bpy.data.objects['WALK_Vi'].data; out.update(vp=q(d.vertices,'co',np.float32,3).reshape(-1,3),vn=q(d.vertices,'normal',np.float32,3).reshape(-1,3))
if 'WALK_Vo' in bpy.data.objects: d=bpy.data.objects['WALK_Vo'].data; out.update(op=q(d.vertices,'co',np.float32,3).reshape(-1,3),on=q(d.vertices,'normal',np.float32,3).reshape(-1,3))
if 'WALK_B' in bpy.data.objects:
    d=bpy.data.objects['WALK_B'].data; d.calc_loop_triangles(); T=d.loop_triangles; k=q(T,'area',np.float32)<4e-4; co=q(d.vertices,'co',np.float32,3).reshape(-1,3); uv=q(d.uv_layers['LM'].uv,'vector',np.float32,2).reshape(-1,2)
    out.update(tp=co[q(T,'vertices',np.int32,3).reshape(-1,3)[k]],tu=uv[q(T,'loops',np.int32,3).reshape(-1,3)[k]],tn=q(T,'normal',np.float32,3).reshape(-1,3)[k])
for g in 'ABC':
    if 'WALK_'+g not in bpy.data.objects: continue
    d=bpy.data.objects['WALK_'+g].data; d.calc_loop_triangles(); T=d.loop_triangles; co=q(d.vertices,'co',np.float32,3).reshape(-1,3); uv=q(d.uv_layers['LM'].uv,'vector',np.float32,2).reshape(-1,2)
    out.update({g+'p':co[q(T,'vertices',np.int32,3).reshape(-1,3)],g+'u':uv[q(T,'loops',np.int32,3).reshape(-1,3)],g+'n':q(T,'normal',np.float32,3).reshape(-1,3)})
np.savez(SD+'geom.npz',**out); print('## 几何',{k:len(v) for k,v in out.items()})
