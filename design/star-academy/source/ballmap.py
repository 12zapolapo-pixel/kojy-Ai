"""Match ball: per-vertex seam groove + panel id on a cube-sphere, saved as npz; crest decal PNG."""
import sys;sys.path.insert(0,'src')
import numpy as np
from itertools import product
ph=(1+5**.5)/2;V=set()
for s in product((1,-1),repeat=3):
    for v in((0,1,3*ph),(1,2+ph,2*ph),(ph,2,2*ph+1)):
        v=tuple(a*b for a,b in zip(v,s))
        for r in range(3): V.add(tuple(round(q,9) for q in v[r:]+v[:r]))
V=np.array(sorted(V));V/=np.linalg.norm(V[0])
D=np.linalg.norm(V[:,None]-V[None],axis=2);e=D[D>.01].min();A=(abs(D-e)<1e-5)
# pentagon centres = icosahedron vertices
P=[]
for s in product((1,-1),repeat=2):
    v=(0,s[0],s[1]*ph)
    for r in range(3): P.append(v[r:]+v[:r])
P=np.array(P,float);P/=np.linalg.norm(P[0])
c=P[0];near=V[np.argsort(-V@c)[:5]];x=near[0]-c*(near[0]@c);x/=np.linalg.norm(x);y=np.cross(c,x)
R=np.array([y,x,c])                       # local frame: z = towards viewer, y = up
V=V@R.T;P=P@R.T
E=[(i,j) for i in range(60) for j in range(i+1,60) if A[i,j] and max(V[i,2],V[j,2])<.9]   # front is one bonded panel
def seamdist(p):
    """angular distance from unit vectors p to nearest seam arc"""
    best=np.full(len(p),9.,np.float32)
    for i,j in E:
        a,b=V[i],V[j];n=np.cross(a,b);n/=np.linalg.norm(n);h=p@n
        q=p-h[:,None]*n;q/=np.linalg.norm(q,axis=1)[:,None]+1e-9;mid=(a+b)/np.linalg.norm(a+b);ins=q@mid>=a@mid
        d=np.where(ins,np.abs(np.arcsin(np.clip(h,-1,1))),np.minimum(np.arccos(np.clip(p@a,-1,1)),np.arccos(np.clip(p@b,-1,1))))
        best=np.minimum(best,d)
    return best
def pent(p):
    """0 hexagon, else 1+index of pentagon"""
    k=np.argmax(p@P.T,axis=1);H=[]
    hc=[]                                   # hexagon centres = mean of 3 mutually near pentagons
    for a in range(12):
        for b in range(a+1,12):
            for d in range(b+1,12):
                if P[a]@P[b]>.4 and P[b]@P[d]>.4 and P[a]@P[d]>.4: m=P[a]+P[b]+P[d];hc.append(m/np.linalg.norm(m))
    # planes: pentagon face at height hp, hexagon at hh of the flat solid
    hp=(V@P[0]).max();hh=(V@hc[0]).max()
    return np.where((p@P.T).max(1)/hp>(p@np.array(hc).T).max(1)/hh,k+1,0)
if __name__=='__main__':
    n,m=1100,2000
    th=np.linspace(0,np.pi,n);f=np.linspace(0,2*np.pi,m)
    F,T=np.meshgrid(f,th);p=np.stack([np.sin(T)*np.cos(F),np.sin(T)*np.sin(F),np.cos(T)],-1).reshape(-1,3).astype(np.float32)
    np.savez('ballmesh.npz',p=p,d=seamdist(p),k=pent(p),P=P,shape=(n,m))
    print(P[P[:,2]>.3].round(2).tolist())
