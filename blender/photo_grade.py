"""调色：EXR（场景线性）-> 线性空间辉光 -> OpenColorIO AgX -> 暗角与胶片颗粒。"""
import os,OpenEXR,cv2,numpy as np,PyOpenColorIO as O
CFG=O.Config.CreateFromFile(os.environ.get('RC_OCIO') or '/Applications/Blender.app/Contents/Resources/5.2/datafiles/colormanagement/config.ocio')
def proc(ev=0.,look='AgX - Medium High Contrast',warm=.02):
    g=O.GroupTransform(); g.appendTransform(O.MatrixTransform.Scale([2**ev*(1+warm),2**ev,2**ev*(1-warm),1]))
    d=CFG.getDefaultDisplay(); v=O.DisplayViewTransform(src='scene_linear',display=d,view='AgX'); p=O.LegacyViewingPipeline(); p.setDisplayViewTransform(v); p.setLooksOverrideEnabled(True); p.setLooksOverride(look)
    return CFG.getProcessor(g).getDefaultCPUProcessor(),p.getProcessor(CFG).getDefaultCPUProcessor()
def load(p):
    # opencv-python 官方包不含 EXR 解码，用 OpenEXR 读取
    with OpenEXR.File(p) as f: c=f.channels(); i=c['RGB' if 'RGB' in c else 'RGBA'].pixels
    return i[...,:3].astype(np.float32)
def grade(rgb,P,seed=0,grain=.007,vig=.14,bloom=.05):
    h,w=rgb.shape[:2]; x=np.clip(np.nan_to_num(rgb),0,60).copy(); b=np.clip(x-1.2,0,8); x+=bloom*(cv2.GaussianBlur(b,(0,0),w/160)+.6*cv2.GaussianBlur(b,(0,0),w/40)); x=np.ascontiguousarray(x)
    P[0].applyRGB(x); P[1].applyRGB(x); Y,X=np.mgrid[-1:1:h*1j,-1:1:w*1j]; x*=(1-vig*np.clip((X**2+Y**2)/2,0,1)**1.4)[...,None].astype(np.float32)
    n=cv2.GaussianBlur(np.random.default_rng(seed).normal(size=(h,w)).astype(np.float32),(0,0),.7); x+=grain*1.6*n[...,None]*(1-np.abs(2*x.mean(-1,keepdims=True)-1)*.5); return (np.clip(x,0,1)*255+.5).astype(np.uint8)
def save(p,i): cv2.imencode('.png',cv2.cvtColor(i,cv2.COLOR_RGB2BGR))[1].tofile(p)
if __name__=='__main__':
    import sys; src,dst,ev=sys.argv[1],sys.argv[2],float(sys.argv[3]); save(dst,grade(load(src),proc(ev)))
