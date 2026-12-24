"""照片级漫游 2/4：烘焙入射光（不含本色）。参数：组 尺寸 采样。A/B/C 输出 EXR 光照贴图，V 输出每点光照 npz。CPU Cycles。"""
import bpy,os,sys,time,numpy as np; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); from photo_common import *; from photo_zone import SD
g,size,spp=sys.argv[sys.argv.index('--')+1:][:3]; size,spp=int(size),int(spp); S=bpy.context.scene; cycles(64,64,spp,.03); S.cycles.max_bounces=8; S.render.use_persistent_data=False
if len(sys.argv)>sys.argv.index('--')+4: S.render.threads_mode='FIXED'; S.render.threads=int(sys.argv[-1])
if 'WALK_'+g not in bpy.data.objects: print('## 无此组',g); sys.exit(0)
for o in bpy.data.objects:
    if o.type=='CURVES': o.hide_render=True      # 绒毛不参与，由法线细节代替
A=[bpy.data.objects['WALK_'+g]]; X=only(); PASS={'INDIRECT'} if X=='D' else {'DIRECT','INDIRECT'}
if X=='L': S.cycles.sample_clamp_indirect=3
from photo_mats import tidy; tidy()
bpy.ops.object.select_all(action='DESELECT')
for o in A: o.hide_set(False); o.hide_viewport=False; o.select_set(True)
bpy.context.view_layer.objects.active=A[0]; t=time.time(); b=S.render.bake; b.use_pass_color=False; b.use_pass_direct=b.use_pass_indirect=True
if g[0]=='V':
    S.cycles.use_denoising=False
    bpy.ops.object.bake(type='DIFFUSE',pass_filter=PASS,target='VERTEX_COLORS')
    out={}
    for o in A:
        a=np.empty(len(o.data.vertices)*4,np.float32); o.data.color_attributes['LIGHT'].data.foreach_get('color',a); out[o.name]=a.reshape(-1,4)[:,:3].astype(np.float16)
    np.savez(f'{SD}{g}{X}.npz',**out); L=np.concatenate(list(out.values())).astype(np.float32)
else:
    im=bpy.data.images.new('LM_'+g,size,size,float_buffer=True,alpha=False); im.colorspace_settings.name='Non-Color'
    for o in A:
        o.data.uv_layers.active=o.data.uv_layers['LM']
        for m in o.data.materials:
            if not m: continue
            n=m.node_tree.nodes.get('BAKE') or m.node_tree.nodes.new('ShaderNodeTexImage'); n.name='BAKE'; n.image=im; m.node_tree.nodes.active=n
    bpy.ops.object.bake(type='DIFFUSE',pass_filter=PASS,target='IMAGE_TEXTURES',margin=max(6,size//256),margin_type='EXTEND',uv_layer='LM')
    im.filepath_raw=os.getcwd()+f'/{SD}{g}{X}_{size}.exr'; im.file_format='OPEN_EXR'; im.save(); L=np.empty(size*size*4,np.float32); im.pixels.foreach_get(L); L=L.reshape(-1,4)[:,:3]
print('## BAKE',g+X,size,spp,len(A),'件','%.0f s'%(time.time()-t),'分位',np.percentile(L.max(1),[50,90,99,99.9,100]).round(2))
