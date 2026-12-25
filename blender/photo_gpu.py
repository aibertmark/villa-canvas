"""云端 GPU 烘焙：在各个 photo_*.py 之前运行，把 Cycles 改到显卡上。采样、降噪和光路设置都不变。
原脚本不用改，已有烘焙的断点记录因此不会失效。没有可用显卡时直接报错，不悄悄退回 CPU。"""
import bpy,os,sys; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))); import photo_common as P
def gpu():
    p=bpy.context.preferences.addons['cycles'].preferences
    for kind in (['METAL'] if sys.platform=='darwin' else ['OPTIX','CUDA']):
        try: p.compute_device_type=kind
        except TypeError: continue
        p.refresh_devices(); L=[d for d in p.devices if d.type==kind]
        if L:
            for d in p.devices: d.use=d.type==kind
            return kind,L[0].name
    raise RuntimeError('没有可用的 GPU')
KIND,NAME=gpu(); print('## GPU',KIND,NAME); base=P.cycles
def cycles(*a,**k): base(*a,**k); bpy.context.scene.cycles.device='GPU'
P.cycles=cycles      # 后面的脚本用 from photo_common import * 取到的就是这个版本
