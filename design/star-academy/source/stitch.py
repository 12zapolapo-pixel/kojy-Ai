"""Embroidery v2: tatami fills, satin columns, overlocked edge, two-ply thread. Writes st_col/st_h + knit tile."""
import sys,time;sys.path.insert(0,'src')
import numpy as np
from PIL import Image
from scipy import ndimage as nd
from scipy.spatial import cKDTree
from maps import rast,hexc
from detail import *
import pathops
SC=float(sys.argv[1]) if len(sys.argv)>1 else 4.8
rng=np.random.default_rng(8);F=np.float32
def tile():
    n=192;y,x=np.mgrid[0:n,0:n].astype(F)/n;h=np.zeros((n,n),F)
    for ox in(-1,0,1):
        for oy in(-1,0,1):
            for s in(-1,1):
                cx,cy=.5+s*.235+ox,.5+oy;a=s*.42
                u=(x-cx)*np.cos(a)+(y-cy)*np.sin(a);v=-(x-cx)*np.sin(a)+(y-cy)*np.cos(a)
                d=1-(u/.215)**2-(v/.66)**2;z=np.sqrt(np.clip(d,0,1))*(.86+.14*np.cos(2*np.pi*(v*5+u*3.2*s)))
                h=np.maximum(h,z)
    Image.fromarray((h*65535).astype(np.uint16)).save('knit.png')
def main():
    w,H_,ly,c=detailed();CL,SK,WH=c;W=int(1000*SC);H=int(1240*SC)
    # drop flat-colour shadows: real thread casts its own. keep facets
    keep=[0,1,2,3]+list(range(8,18))+[19,21,22,23,28,29,30]
    L=[ly[i] for i in keep]
    ms=rast(L,W,H,1000,1240);print('rast',len(ms))
    yy,xx=np.mgrid[0:H,0:W].astype(F);xx/=SC;yy/=SC       # logo units
    col=np.zeros((H,W,3),F);hg=np.zeros((H,W),F)
    T=2.15                                              # thread width
    n=[0]*4
    # wander so rows are not ruler-straight
    wob=nd.zoom(nd.gaussian_filter(rng.normal(size=(H//160+3,W//160+3)),1.2),160,order=1)[:H,:W].astype(F)*1.1
    # outline parameter for the border and the sky line
    q=pathops.Path();S=union(ly[0][1],ly[22][1]);S.draw(q.getPen())
    def param(p,reach,mask):
        pts=[]
        for ct in p.split(40).c: pts+=[ct[0]]+[g[2] for g in ct[1:]]
        pts=np.array(pts);d=np.r_[0,np.cumsum(np.hypot(*np.diff(pts,axis=0).T))];s=np.arange(0,d[-1],.4)
        P2=np.c_[np.interp(s,d,pts[:,0]),np.interp(s,d,pts[:,1])];idx=np.nonzero(mask)
        r,i=cKDTree(P2).query(np.c_[xx[idx],yy[idx]],workers=-1,distance_upper_bound=reach);ok=np.isfinite(r)
        return (idx[0][ok],idx[1][ok]),s[i[ok]].astype(F),r[ok].astype(F)
    def threads(v,u,length,seed,dips):
        k=np.floor(v/T).astype(np.int32);k-=k.min();r=np.random.default_rng(seed).random(k.max()+1).astype(F)
        f=(v/T-np.floor(v/T))*2-1;rd=np.sqrt(np.clip(1-f*f,0,1))
        ply=.5+.5*np.cos(2*np.pi*(u/2.9+f*.55+r[k]*3))
        tone=(.93+.10*r[k])*(.60+.40*rd)*(.93+.07*ply);h=.075*rd+.012*ply*rd
        if dips:
            ph=(u/length+(k%4)*.25+(r[k]-.5)*.05)%1;e=np.minimum(ph,1-ph)*length
            dp=np.exp(-(e/.75)**2);h=h-.045*dp;tone=tone*(1-.30*dp)
        return h,tone
    def lay(m,colr,ang,fill,puff,seed,wid,length=9.5,jag=0,base=None):
        """one stitched region from its mask"""
        a=np.radians(ang);ys,xs=np.nonzero(m>.004)
        if len(ys)==0:return
        sl=(slice(max(ys.min()-4,0),ys.max()+5),slice(max(xs.min()-4,0),xs.max()+5));mm=m[sl]
        X,Y=xx[sl],yy[sl];u=X*np.cos(a)+Y*np.sin(a)+wob[sl];v=-X*np.sin(a)+Y*np.cos(a)+wob[sl]*(.8 if fill else .25)
        if jag:   # every thread ends a hair early or late
            k=np.floor(v/T).astype(np.int32);k-=k.min();o=((np.random.default_rng(seed+99).random(k.max()+1)-.5)*jag*SC).astype(F)[k]
            I,J=np.indices(mm.shape,dtype=F);mm=nd.map_coordinates(mm,[I+o*np.sin(a),J+o*np.cos(a)],order=1,mode='nearest')
        th,tone=threads(v,u,length,seed,fill)
        d=nd.distance_transform_edt(mm>.5).astype(F)/SC;p=np.sqrt(np.clip(1-(1-np.clip(d/wid,0,1))**2,0,1))
        if not fill:  # satin: threads plunge at the edge
            tone=tone*(.80+.20*p)
        e=mm[...,None];new=(nd.gaussian_filter(hg[sl],1.2*SC)*.8 if base is None else base)+puff*p+th*(.35+.65*p)
        # small dark seam where one region meets the next
        hg[sl]=hg[sl]*(1-mm)+new*mm;col[sl]=col[sl]*(1-e)+hexc(colr)*tone[...,None]*e
    def ringy(p,mask,colr,width,puff,seed,inner=0.):
        idx,s,r=param(p,width+inner+3,mask>.004);t=(r-inner)/width;ok=(t>=0)&(t<=1) if inner else (t<=1)
        idx=(idx[0][ok],idx[1][ok]);s=s[ok];t=t[ok]
        h,tone=threads(s+t*width*.22,t*width,99,seed,False)
        pr=np.sqrt(np.clip(1-(2*t-1)**2,0,1));m=mask[idx]
        hg[idx]=hg[idx]*(1-m)+(puff*pr+h*(.3+.7*pr)+.10*(t>.5))*m
        col[idx]=col[idx]*(1-m[:,None])+hexc(colr)*(tone*(.66+.34*pr))[:,None]*m[:,None]
    TC={CL:'#7A142E',CD:'#560C20',SK:'#97C9E8',SD:'#7DB4D8',WH:'#F7F2E6',MD:'#DDD2BE'}
    # ground, sky line, inner field, halves
    lay(ms[0],TC[CL],58,True,.16,1,5)
    lay(ms[1],TC[SK],0,False,.10,2,5)
    lay(ms[2],TC[CL],58,True,.10,3,6)
    lay(ms[3],TC[SK],-32,True,.08,4,8)
    lineM=ms[1]*(1-ms[2])*(1-ms[3])
    ringy(ly[1][1],lineM,TC[SK],14,.26,5)
    ringy(ly[0][1],ms[0]*(1-ms[1]),TC[CL],19.5,.40,6)
    for i in range(10):
        axis=-90+36*((i+1)//2*2)      # spine of the arm this facet belongs to
        lay(ms[4+i],{CL:'#7A142E',CD:'#560C20',WH:'#F7F2E6',MD:'#D9CDB6'}[L[4+i][0]],axis+(62 if i%2 else 118),False,.20,20+i,13)
    lay(ms[14],TC[WH],0,False,.24,40,11,jag=2)
    lay(ms[15],TC[SK],0,False,.21,41,9,jag=1.8)
    lay(ms[16],TC[CL],90,True,.12,42,4,base=.24);bandO=ly[22][1]
    lay(ms[17],TC[WH],0,True,.16,43,6,length=19)
    for j in(18,19): lay(ms[j],TC[CL],90,False,.16,44+j,4,jag=1.4)
    ringy(bandO,ms[16]*(1-ms[17]),TC[CL],12.5,.30,47)
    lay(ms[20],TC[CL],90,False,.26,48,8,jag=1.6)
    al=np.maximum(ms[0],ms[16])
    # contact shading between regions, from the height itself
    occ=np.clip((nd.gaussian_filter(hg,2.6*SC)-hg)*1.5,0,.42);col*=(1-occ)[...,None]
    Image.fromarray((np.dstack([np.clip(col,0,1),al])*255+.5).astype(np.uint8)).save('st_col.png',compress_level=1)
    print('hmax',hg.max());Image.fromarray((np.clip(hg/hg.max(),0,1)*65535).astype(np.uint16)).save('st_h.png')
if __name__=='__main__':
    t=time.time();tile();main();print(time.time()-t)
    a=Image.open('st_col.png').convert('RGB');k=SC
    o=Image.new('RGB',(2000,1500))
    o.paste(a.resize((560,694),1),(0,0));o.paste(a.crop((int(80*k),int(520*k),int(80*k)+1400,int(520*k)+750)),(580,0));o.paste(a.crop((int(340*k),int(740*k),int(340*k)+1400,int(740*k)+730)),(580,765));o.paste(Image.open('knit.png').point(lambda v:v/256).convert('RGB').resize((400,400)),(60,900));o.save('chk.png')
