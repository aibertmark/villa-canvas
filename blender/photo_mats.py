"""烘焙前的材质整理（只改内存，不存盘）：坐标层改名后把节点里的旧名字对上；顶点色改读 _COL；去掉法线贴图（网页端自己加起伏，烘焙里再算一次会发花）。"""
import bpy
def tidy(save=False):
    n=[0,0,0]
    for o in bpy.data.objects:
        if not o.name.startswith('WALK_') or o.type!='MESH': continue
        uv=o.data.uv_layers
        for m in o.data.materials:
            if not m or not m.node_tree: continue
            T=m.node_tree
            for x in list(T.nodes):
                if x.type in('UVMAP','NORMAL_MAP') and x.uv_map and x.uv_map not in uv: x.uv_map='UV0'; n[0]+=1
                if x.type=='VERTEX_COLOR':
                    y=T.nodes.new('ShaderNodeAttribute'); y.attribute_name='_COL'
                    for f,t in [(l.from_socket.name,l.to_socket) for s in x.outputs for l in s.links]: T.links.new(y.outputs[f],t)
                    T.nodes.remove(x); n[1]+=1
            if not save:
                for l in list(T.links):
                    if l.to_socket.name in('Normal','Coat Normal') and l.to_node.type.startswith('BSDF'): T.links.remove(l); n[2]+=1
    print('## 材质整理 坐标名 %d 顶点色 %d 去法线 %d'%tuple(n))
