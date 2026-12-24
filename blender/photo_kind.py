"""物件归组：A 结构、B 室内物件、C 院子与邻近空间，None 不属于本分区。"""
import numpy as np
from mathutils import Vector
from photo_zone import C
def bb(o):
    B=[o.matrix_world@Vector(c) for c in o.bound_box]; return np.array([[min(b[i] for b in B) for i in range(3)],[max(b[i] for b in B) for i in range(3)]])
HALL=np.array(C['zone']); STAIR=np.array(C['stair']) if C['stair'] else None; EXTRA=[np.array(e) for e in (C.get('extra') if isinstance(C.get('extra'),list) else [C['extra']] if 'extra' in C else [])]; NEAR=C['near']; RM=C['rooms']; x0,y0,x1,y1=(f(r[i] for r in RM.values()) for i,f in enumerate((min,min,max,max)))
hit=lambda b,q:bool((b[0]<q[1]).all() and (b[1]>q[0]).all())
def kind(o):
    n=o.name
    if n.startswith(('远景','远山','地面','门前路','植物_t_back','植物_t_street','远景树')): return None
    b=bb(o); c=b.mean(0)
    if hit(b,HALL) and (c>HALL[0]).all() and (c<HALL[1]).all(): return 'A' if n.startswith('RC_') and not n.startswith('RC_Item') and (b[1]-b[0]).max()>.5 else 'B'
    if STAIR is not None and hit(b,STAIR) and (c>STAIR[0]).all() and (c<STAIR[1]).all(): return 'C'
    if any((c>e[0]).all() and (c<e[1]).all() for e in EXTRA): return 'C'
    if NEAR and not n.startswith('植物_') and (c>HALL[0]-[NEAR,NEAR,0]).all() and (c<HALL[1]+[NEAR,NEAR,0]).all() and (b[1]-b[0]).max()<9: return 'C'
    return None
