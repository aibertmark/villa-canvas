"""照片级漫游：反射探针（室内两点）与窗外远景全景，线性 EXR。"""
import bpy,os,sys; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); from photo_common import *; from photo_zone import *
S=bpy.context.scene; spp,w=int(sys.argv[-2]),int(sys.argv[-1]); cycles(w,w//2,spp,.03)
c=bpy.data.cameras.new('p'); c.type='PANO'; c.panorama_type='EQUIRECTANGULAR'; c.clip_start=.02; o=bpy.data.objects.new('p',c); S.collection.objects.link(o); o.rotation_euler=(math.radians(90),0,0); S.camera=o; S.render.film_transparent=False
X=only(); FAR=bool(os.environ.get('FAR'))      # FAR：只画窗外远景
if not FAR:
  for n,at in (C.get('probes') or {f'probe_{k}':(*r[7],r[4]+1.5) for k,r in enumerate(C['rooms'].values())}).items(): o.location=at; render(os.getcwd()+f'/{SD}{n}{X}.exr',True)
if not FAR: sys.exit(0)
Z=C['zone']; H=HOUSE['house']; FH=C.get('farHide'); TOP=C.get('farTop')
for q in bpy.data.objects:
    if q.type in('MESH','CURVES') and not q.name.startswith(('远景','远山','地面','门前路','植物_t_back','植物_t_street')):
        B=[q.matrix_world@Vector(v) for v in q.bound_box]; x,y,z=((min(b[i] for b in B)+max(b[i] for b in B))/2 for i in range(3))
        house=H[0][0]<x<H[1][0] and H[0][1]<y<H[1][1]
        if (house and (TOP is None or z<TOP)) or all(Z[0][i]-.3<v<Z[1][i]+.3 for i,v in enumerate((x,y,z))) or (FH and all(FH[0][i]<v<FH[1][i] for i,v in enumerate((x,y,z)))): q.hide_render=True
    if q.type=='LIGHT' and q.data.type!='SUN': q.hide_render=True
if C.get('farGround') is not None:      # 从院子望出去能看到房子脚下，补上被房子占掉的那块草地
    x0,y0,x1,y1,z=C['farGround']; d=bpy.data.meshes.new('地面补'); d.from_pydata([(x0,y0,z),(x1,y0,z),(x1,y1,z),(x0,y1,z)],[],[(0,1,2,3)]); d.materials.append(bpy.data.materials['PR_草地']); S.collection.objects.link(bpy.data.objects.new('地面补',d))
o.location=C['far']; S.render.resolution_x,S.render.resolution_y=w*4,w*2; S.cycles.samples=max(16,spp//2); render(os.getcwd()+'/'+SD+'far.exr',True); print('## PROBE')
