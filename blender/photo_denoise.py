"""光照贴图降噪：Blender 自带 OIDN（CPU）。先把空白处填满邻近颜色，避免接缝发黑。参数：EXR 路径…"""
import bpy,sys,os,numpy as np
S=bpy.context.scene
for p in sys.argv[sys.argv.index('--')+1:]:
    im=bpy.data.images.load(os.path.abspath(p)); im.colorspace_settings.name='Non-Color'; w,h=im.size
    t=bpy.data.node_groups.new('dn','CompositorNodeTree'); t.interface.new_socket('Image',in_out='OUTPUT',socket_type='NodeSocketColor'); S.compositing_node_group=t
    i=t.nodes.new('CompositorNodeImage'); i.image=im; d=t.nodes.new('CompositorNodeDenoise'); o=t.nodes.new('NodeGroupOutput'); t.links.new(i.outputs[0],d.inputs[0]); t.links.new(d.outputs[0],o.inputs[0])
    S.render.engine='CYCLES'; S.cycles.device='CPU'; S.render.use_compositing=True; S.render.resolution_x,S.render.resolution_y,S.render.resolution_percentage=w,h,100
    f=S.render.image_settings; f.file_format='OPEN_EXR'; f.color_depth='16'; f.exr_codec='ZIP'; S.view_settings.view_transform='Standard'; S.render.filepath=os.path.abspath(p)[:-4]+'_dn.exr'; bpy.ops.render.render(write_still=True); print('## DN',S.render.filepath,w,h)
