"""云端烘焙用的精简场景：保留本分区看得见的物件、全部建筑外壳和室外景物，去掉其他楼层室内的家具和软装。
在 scene/final.blend 里运行，参数：输出文件。原文件不变。"""
import bpy,os,sys,numpy as np; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); from photo_zone import *; from photo_kind import kind,bb
(X0,Y0),(X1,Y1)=HOUSE['house']; Z0,Z1=C['zone'][0][2],C['zone'][1][2]
def elsewhere(b):      # 在房子平面以内，并且整件都在本层以下或以上
    c=b.mean(0); return X0<c[0]<X1 and Y0<c[1]<Y1 and (b[1][2]<Z0 or b[0][2]>Z1)
def glows(o):
    for m in {k.material for k in o.material_slots if k.material and k.material.node_tree}:
        for n in m.node_tree.nodes:
            i=n.inputs.get('Strength') if n.type=='EMISSION' else n.inputs.get('Emission Strength') if n.type=='BSDF_PRINCIPLED' else None
            if i and (i.is_linked or i.default_value>0): return True
# 灯具和发光件全部保留：别的楼层的光会从楼梯井照上来，去掉后那里会偏暗
gone=[o for o in bpy.data.objects if o.type in('MESH','CURVES') and (o.name.startswith('RC_Item') or not o.name.startswith('RC_')) and kind(o) is None and elsewhere(bb(o)) and not glows(o)]
n=len(bpy.data.objects); names={o.name for o in gone}
for o in list(gone):
    if any(c.name not in names for c in o.children_recursive): o.hide_render=True      # 还有留下来的下级，只隐藏
    else: bpy.data.objects.remove(o)
# 实例与几何节点引用的隐藏物件会留在文件里，其余没人用的网格、贴图和材质清掉
bpy.ops.outliner.orphans_purge(do_local_ids=True,do_linked_ids=True,do_recursive=True)
for i in bpy.data.images:
    if i.source=='FILE' and not i.packed_file and os.path.exists(bpy.path.abspath(i.filepath)): i.pack()
lost=[i.name for i in bpy.data.images if i.source=='FILE' and not i.packed_file]
bpy.context.preferences.filepaths.save_version=0; out=os.path.abspath(sys.argv[-1]); bpy.ops.wm.save_as_mainfile(filepath=out,compress=True,copy=True)
print('## 精简场景',n,'->',len(bpy.data.objects),'件 %.0f MB'%(os.path.getsize(out)/1e6),'缺少贴图',lost[:5])
