"""Raster maps: embroidery colour+height for the crest, enamel height for the pin, flat colour for the pennant."""
import sys,subprocess;sys.path.insert(0,'src')
import numpy as np
from PIL import Image
from scipy import ndimage as nd
from logos import *
import json
def rast(items,W,H,vw,vh,pad=0):
    """each (colour,path) -> own mask through chromium"""
    json.dump([svg(vw+2*pad,vh+2*pad,[('#000',p)],bg='#fff',x=-pad,y=-pad) for _,p in items],open('m.json','w'))
    subprocess.check_call(['node','src/rast.js','m.json',str(W),str(H)])
    return [1-np.asarray(Image.open(f'm{i}.png').convert('L'),np.float32)/255 for i in range(len(items))]
def hexc(c): return np.array([int(c[i:i+2],16) for i in(1,3,5)],np.float32)/255
rng=np.random.default_rng(4)
def crest():
    w,h,ly,c=armband('cairo');W=3600;Q=W/2400;S=W/1000;H=int(1240*S)
    ms=rast(ly,W,H,1000,1240)
    yy,xx=np.mgrid[0:H,0:W].astype(np.float32)
    col=np.zeros((H,W,3),np.float32);hgt=np.zeros((H,W),np.float32)
    ang=[90,45,62,20,-20,90,90,0,90,90,90,90,90]
    for i,((q,_),m) in enumerate(zip(ly,ms)):
        a=np.radians(ang[i%len(ang)]);T=5.2*Q   # thread pitch px
        n=nd.gaussian_filter(rng.normal(size=(H//40+2,W//40+2)),1);n=nd.zoom(n,40,order=1)[:H,:W]*3
        u=xx*np.cos(a)+yy*np.sin(a)+n; v=-xx*np.sin(a)+yy*np.cos(a)
        # u runs along the stitch, v across it
        k=np.floor(v/T).astype(int);k-=k.min();r=rng.random(k.max()+1)
        round_=np.sqrt(np.clip(1-((v/T-np.floor(v/T))*2-1)**2,0,1))
        L=70*Q;ph=(u/L+r[k]*1.0+ (k%3)/3)%1
        dip=1-np.exp(-((np.minimum(ph,1-ph)*L)/(3.2*Q))**2) if m.sum()>4e5 else 1
        d=nd.distance_transform_edt(m>.5);puff=np.sqrt(np.clip(1-(1-np.clip(d/(14*Q),0,1))**2,0,1))
        base=nd.gaussian_filter(hgt,3*Q)
        nh=base*.75+.30*puff+.075*round_*(.35+.65*dip)
        tone=(.90+.13*r[k])*(.72+.28*round_)*(.86+.14*dip if not np.isscalar(dip) else 1)
        e=m[...,None];col=col*(1-e)+hexc('#76132C' if q==c[0] else q)*tone[...,None]*e;hgt=hgt*(1-m)+nh*m
    al=ms[0]*0
    for m in ms: al=np.maximum(al,m)
    Image.fromarray((np.dstack([np.clip(col,0,1),al])*255).astype(np.uint8)).save('crest_col.png')
    Image.fromarray((hgt/hgt.max()*65535).astype(np.uint16)).save('crest_h.png')
def pin():
    w,h,ly,c=ball();W=2048
    ly2=ly[:4]+ly[4:]
    ms=rast(ly2,W,W,1000,1000)
    ids=np.zeros((W,W),int)
    cols=[hexc(q) for q,_ in ly2]
    col=np.zeros((W,W,3),np.float32)
    for (q,_),m in zip(ly2,ms): col=col*(1-m[...,None])+hexc(q)*m[...,None]
    # metal cloisons wherever two enamels meet
    lab=np.argmin(np.stack([((col-hexc(k))**2).sum(-1) for k in c]),0)
    e=np.zeros((W,W),bool)
    for k in range(3): b=lab==k;e|=nd.binary_dilation(b,iterations=5)&nd.binary_dilation(~b,iterations=5)
    # lettering is solid metal
    met=np.maximum.reduce([ms[-1],ms[-2]]); star=ms[-3]
    metal=np.maximum(met,nd.gaussian_filter(e.astype(np.float32),1.2))
    yy,xx=np.mgrid[0:W,0:W];r=np.hypot(xx-W/2,yy-W/2)/W*1000
    metal=np.where(r>474,1,metal);metal=np.where(nd.binary_fill_holes(met>.5)&(met>.5),1,metal)
    flat=np.zeros_like(col)
    base=[hexc(k) for k in c]
    for k in range(3): flat[lab==k]=base[k]
    hgt=nd.gaussian_filter(metal,2.0)
    Image.fromarray((np.dstack([flat,np.ones((W,W))])*255).astype(np.uint8)).save('pin_col.png')
    Image.fromarray((np.clip(metal,0,1)*65535).astype(np.uint16)).save('pin_metal.png')
    Image.fromarray((np.clip(hgt,0,1)*65535).astype(np.uint16)).save('pin_h.png')
if __name__=='__main__':
    crest()
    open('p.svg','w').write(open('out/pennant.svg').read())
