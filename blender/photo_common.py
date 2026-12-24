"""公共部分：天空日光、建筑玻璃、CPU Cycles 设置、日光与灯光分离。只处理独立副本，不碰原项目。"""
import bpy, math, os
from mathutils import Vector
def nodes(m): return m.node_tree.nodes, m.node_tree.links
def bsdf(m): return next((n for n in m.node_tree.nodes if n.type=='BSDF_PRINCIPLED'),None)
def glass(m,tint=(.97,.985,.98)):
    N,L=nodes(m); N.clear(); o=N.new('ShaderNodeOutputMaterial'); g=N.new('ShaderNodeBsdfGlossy'); t=N.new('ShaderNodeBsdfTransparent'); x=N.new('ShaderNodeMixShader'); f=N.new('ShaderNodeFresnel')
    g.inputs['Roughness'].default_value=.0; t.inputs['Color'].default_value=(*tint,1); f.inputs['IOR'].default_value=1.45
    # 背面不算菲涅耳（否则薄盒玻璃会全反射），阴影光线直接透过
    q=N.new('ShaderNodeNewGeometry'); lp=N.new('ShaderNodeLightPath'); a=N.new('ShaderNodeMath'); a.operation='MAXIMUM'; b=N.new('ShaderNodeMath'); b.operation='SUBTRACT'; b.inputs[0].default_value=1; c=N.new('ShaderNodeMath'); c.operation='MULTIPLY'
    L.new(q.outputs['Backfacing'],a.inputs[0]); L.new(lp.outputs['Is Shadow Ray'],a.inputs[1]); L.new(a.outputs[0],b.inputs[1]); L.new(f.outputs[0],c.inputs[0]); L.new(b.outputs[0],c.inputs[1])
    L.new(c.outputs[0],x.inputs[0]); L.new(t.outputs[0],x.inputs[1]); L.new(g.outputs[0],x.inputs[2]); L.new(x.outputs[0],o.inputs[0])
def sky(elev=25,sun_dir_deg=38,sun=9.0,strength=.12):
    s=bpy.context.scene; T=s.world.node_tree; T.nodes.clear(); o=T.nodes.new('ShaderNodeOutputWorld'); b=T.nodes.new('ShaderNodeBackground'); k=T.nodes.new('ShaderNodeTexSky')
    for a in ('MULTIPLE_SCATTERING','NISHITA','SINGLE_SCATTERING'):
        try: k.sky_type=a; break
        except TypeError: pass
    k.sun_disc=False; k.sun_elevation=math.radians(elev); k.sun_rotation=math.radians(180+sun_dir_deg)
    b.inputs['Strength'].default_value=strength; T.links.new(k.outputs[0],b.inputs[0]); T.links.new(b.outputs[0],o.inputs[0])
    l=bpy.data.objects['RC_Sun']; l.data.energy=sun; l.data.color=(1,.80,.58); l.data.angle=math.radians(.7); l.rotation_euler=(math.radians(90-elev),0,math.radians(-sun_dir_deg))
def cycles(w,h,spp,noise=.02):
    s=bpy.context.scene; s.render.engine='CYCLES'; c=s.cycles; c.device='CPU'; c.samples=spp; c.use_adaptive_sampling=True; c.adaptive_threshold=noise
    c.use_denoising=True; c.denoiser='OPENIMAGEDENOISE'; c.denoising_use_gpu=False; c.max_bounces=12; c.diffuse_bounces=6; c.glossy_bounces=6; c.transmission_bounces=10; c.transparent_max_bounces=24
    c.sample_clamp_indirect=6; c.caustics_reflective=c.caustics_refractive=False; c.use_light_tree=True; s.render.use_persistent_data=True
    s.render.resolution_x,s.render.resolution_y,s.render.resolution_percentage=w,h,100; s.render.use_border=False
def lights(k):
    for o in bpy.data.objects:
        if o.type=='LIGHT' and o.data.type!='SUN': o.data.energy*=(k*.12 if o.name.startswith('RC_Light_') else k); o.data.color=(1,.72,.46)
def lamps_only():      # 只留灯具：关太阳与天空，用于夜晚和调灯
    for n in bpy.context.scene.world.node_tree.nodes:
        if n.type=='BACKGROUND': n.inputs['Strength'].default_value=0
    for o in bpy.data.objects:
        if o.type=='LIGHT' and o.data.type=='SUN': o.hide_render=True
def sun_only():      # 只留太阳与天空：灯具和自发光全部关掉
    for o in bpy.data.objects:
        if o.type=='LIGHT' and o.data.type!='SUN': o.hide_render=True
    for m in bpy.data.materials:
        for n in (m.node_tree.nodes if m.node_tree else ()):
            i=n.inputs.get('Strength') if n.type=='EMISSION' else n.inputs.get('Emission Strength') if n.type=='BSDF_PRINCIPLED' else None
            if i:
                for l in list(i.links): m.node_tree.links.remove(l)
                i.default_value=0
def bounce():      # 只留太阳：白光、固定强度，天空与灯具关掉。远景树是示意，不参与遮挡
    sun_only()
    for n in bpy.context.scene.world.node_tree.nodes:
        if n.type=='BACKGROUND': n.inputs['Strength'].default_value=0
    for o in bpy.data.objects:
        if o.name.startswith(('远景','远山')): o.hide_render=True
    l=bpy.data.objects['RC_Sun']; l.data.energy=15; l.data.color=(1,1,1)
def aim(s): bpy.data.objects['RC_Sun'].rotation_euler=(math.radians(90-s[1]),0,math.radians(180-s[0]))
def only():      # 环境变量 LAMP / SUN / SKY / ONE 选择分开烘焙的那一份，返回文件名后缀
    if os.environ.get('LAMP'): lamps_only(); return 'L'
    if os.environ.get('SUN'): sun_only(); return 'S'
    if os.environ.get('SKY'):      # 只有天光
        sun_only(); bpy.data.objects['RC_Sun'].hide_render=True; return 'K'
    if os.environ.get('ONE'): bounce(); return 'D'      # 固定方向那束阳光的反弹光（直射由网页实时计算）
    return ''
def items(i): return [c for c in bpy.data.objects['RC_Item_'+i].children_recursive if c.type=='MESH']
def render(path,exr=False):
    s=bpy.context.scene; f=s.render.image_settings
    if exr:
        f.file_format='OPEN_EXR'; f.color_depth='16'; f.exr_codec='ZIP'
    else: f.file_format='PNG'
    s.render.filepath=path; bpy.ops.render.render(write_still=True)
