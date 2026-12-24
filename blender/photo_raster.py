"""把三角面画到光照贴图上：每个像素属于哪块三角面、在空间里的哪个位置。边缘外扩约一个像素。"""
import numpy as np,numba as nb
@nb.njit
def raster(tu,tp,z):
    ow=np.full((z,z),-1,np.int32); ps=np.zeros((z,z,3),np.float32)
    for t in range(len(tu)):
        u=tu[t]*z-.5; e1=u[1]-u[0]; e2=u[2]-u[0]; dt=e1[0]*e2[1]-e1[1]*e2[0]
        if abs(dt)<1e-9: continue
        for y in range(max(0,int(np.floor(u[:,1].min()-1))),min(z-1,int(np.ceil(u[:,1].max()+1)))+1):
            for x in range(max(0,int(np.floor(u[:,0].min()-1))),min(z-1,int(np.ceil(u[:,0].max()+1)))+1):
                dx=x-u[0,0]; dy=y-u[0,1]; b=(dx*e2[1]-dy*e2[0])/dt; c=(e1[0]*dy-e1[1]*dx)/dt; a=1-b-c; ins=min(a,b,c)>=-1e-4
                if not ins:
                    if ow[y,x]>=0: continue
                    a=max(a,0.);b=max(b,0.);c=max(c,0.); s=a+b+c; a/=s;b/=s;c/=s; qx=a*u[0,0]+b*u[1,0]+c*u[2,0]-x; qy=a*u[0,1]+b*u[1,1]+c*u[2,1]-y
                    if qx*qx+qy*qy>1.2: continue
                ow[y,x]=t
                for k in range(3): ps[y,x,k]=a*tp[t,0,k]+b*tp[t,1,k]+c*tp[t,2,k]
    return ow,ps
