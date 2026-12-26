import sys,math,os;sys.path.insert(0,'src')
from geo import *
os.makedirs('out',exist_ok=True)
NAME='MOHAMMED ABDELSALAM'
# ---------------------------------------------------------------- 1 ARMBAND
NAME_AR='محمد عبد السلام'
def armband(ar=None):
    CL,SK,WH='#5E1224','#9CCBE8','#FBF7EE'
    cx=500
    # shield: arched head, straight shoulders, long point
    def shield(i=0):
        l,r=120+i,880-i;t=128+i
        return P([[(l,t),((l+230,t-52),(r-230,t-52),(r,t)),line((r,t),(r,690)),((r,930-i*.6),(690-i*.3,1050-i*.8),(500,1160-i*1.25)),((310+i*.3,1050-i*.8),(l,930-i*.6),(l,690)),line((l,690),(l,t))]])
    S=shield();I=shield(20);C=shield(34)
    sag=lambda x,s:s*(1-((x-cx)/400)**2)
    by,bh,bs=(580,158,34) if ar else (586,140,34)          # band top at edge, height, sag
    band=lambda a,b,ex:P([[(cx-ex,a),((cx-ex/2.0,a+bs*1.33),(cx+ex/2.0,a+bs*1.33),(cx+ex,a)),line((cx+ex,a),(cx+ex,b)),((cx+ex/2.0,b+bs*1.33),(cx-ex/2.0,b+bs*1.33),(cx-ex,b)),line((cx-ex,b),(cx-ex,a))]])
    B=band(by,by+bh,402)
    ly=[(CL,S),(SK,I),(CL,C)]
    # stripes below the band
    low=P([[(0,by+60),line((0,by+60),(1000,by+60)),line((1000,by+60),(1000,1300)),line((1000,1300),(0,1300)),line((0,1300),(0,by+60))]])
    ST=star(cx,922,138) if ar else star(cx,915,142)
    left=poly([(0,0),(cx,0),(cx,1300),(0,1300)])
    ly.append((SK,inter(inter(I,low),left)))
    ly.append((CL,inter(ST,left)));ly.append((WH,minus(ST,left)))
    # lettering
    head=lambda x:128+34+30-39*(1-((x-cx)/380)**2)
    a,_=unit(text('STAR','bevan',track=.03))
    x0,x1=186,814;mid=392
    f=lambda u,v:(x0+u*(x1-x0),(1+v)*0+mid+v*(mid-head(x0+u*(x1-x0))))
    ly.append((WH,a.warp(f)))
    a,_=unit(text('ACADEMY','bevan',track=.03))
    bot=lambda x:by-24+sag(x,bs)
    def g(u,v):
        x=x0+u*(x1-x0);t=mid+26;b=bot(x);return x,b+v*(b-t)
    ly.append((SK,a.warp(g)))
    # band + name
    ly.append((CL,band(by-12,by+bh+12,414 if ar else 402)));ly.append((WH,B))
    for y in(by+11,by+bh-19): ly.append((CL,band(y,y+8,402)))
    if ar:
        g,asp=arabic(NAME_AR,ar);
        if ar=='cairo': g=merge(g+poly([(.232,-.5088),(.300,-.5088),(.300,-.3249),(.232,-.3249)]))   # level the seen's joint, notched in the font
        nw=712;nh=nw/asp;mid_=by+bh/2+3
        ly.append((CL,merge(g.warp(lambda u,v:(cx+(u-.5)*nw,mid_+nh/2+sag(cx+(u-.5)*nw,bs)+v*nh)))))
        return 1000,1240,ly,(CL,SK,WH)
    nm,_=unit(text(NAME,'sofia',track=.07,wght=850))
    nx0,nx1=142,858
    def h(u,v):
        x=nx0+u*(nx1-nx0);b=by+bh-39+sag(x,bs);return x,b+v*(bh-78)
    ly.append((CL,nm.warp(h)))
    return 1000,1240,ly,(CL,SK,WH)
# ---------------------------------------------------------------- 2 BALL
def ball():
    G,W,Y='#0D3B2C','#F6F4EA','#F4B71E'
    ph=(1+5**.5)/2
    # truncated icosahedron, one pentagon facing us
    V=set()
    from itertools import product
    for s in product((1,-1),repeat=3):
        for v in((0,1,3*ph),(1,2+ph,2*ph),(ph,2,2*ph+1)):
            v=tuple(a*b for a,b in zip(v,s))
            for r in range(3): V.add(tuple(round(q,9) for q in v[r:]+v[:r]))
    V=np.array(sorted(V));V/=np.linalg.norm(V[0])
    D=np.linalg.norm(V[:,None]-V[None],axis=2);e=D[D>.01].min()
    adj=[[j for j in range(60) if abs(D[i,j]-e)<1e-5] for i in range(60)]
    def pents():
        o=set()
        def go(path):
            if len(path)==5:
                if path[0] in adj[path[-1]]:o.add(frozenset(path))
                return
            for j in adj[path[-1]]:
                if j not in path: go(path+[j])
        for i in range(60):go([i])
        return o
    PS=[sorted(p) for p in pents()]
    c=V[PS[0]].mean(0);c/=np.linalg.norm(c)
    x=V[PS[0][0]]-c*(V[PS[0][0]]@c);x/=np.linalg.norm(x);y=np.cross(c,x)
    # star tips up -> pentagon vertex points down
    R=np.array([y,x,c]);V=V@R.T
    cen=(500,500);BR=322
    SR=BR*1.085   # crop the sphere just inside its rim so panels run off cleanly
    pr=lambda v:(cen[0]+SR*v[0],cen[1]+SR*v[1])
    def arc(a,b,n=5):
        o=[]
        for t in np.linspace(0,1,n+1):
            v=a+(b-a)*t;o.append(v/np.linalg.norm(v))
        return o
    def curvepoly(vs):   # smooth great-circle sides via catmull -> dense line OK
        pts=[]
        for i in range(len(vs)): pts+=[pr(q) for q in arc(vs[i],vs[(i+1)%len(vs)],14)[:-1]]
        return poly(pts)
    disc=circle(*cen,BR)
    ly=[(G,circle(*cen,488)),(W,circle(*cen,474)),(G,circle(*cen,462)),(W,disc)]
    # panels
    dark=P()
    for p in PS:
        vs=V[p];m=vs.mean(0)
        if m[2]<-.35: continue
        if m[2]>.99*np.linalg.norm(m): continue
        # order
        k=m/np.linalg.norm(m);a=vs[0]-k*(vs[0]@k);b=np.cross(k,a);vs=sorted(vs,key=lambda v:math.atan2(v@b,v@a))
        dark=dark+curvepoly(vs)
    dark=inter(dark,circle(*cen,BR-13))   # cream rim closes the ball
    # seams
    sw=11
    from shapely.geometry import LineString,Point
    from shapely.ops import unary_union
    ls=[LineString([pr(q) for q in arc(V[i],V[j],16)]).buffer(sw/2) for i in range(60) for j in adj[i] if j>i and (V[i][2]>.9)!=(V[j][2]>.9)]
    U=unary_union(ls).intersection(Point(cen).buffer(BR,quad_segs=64)).simplify(.05)
    seam=P()
    for q in getattr(U,'geoms',[U]):
        for r in [q.exterior,*q.interiors]:
            r=list(r.coords)[:-1];seam=seam+poly(r)
    q=pathops.Path();q.fillType=pathops.FillType.EVEN_ODD;seam.draw(q.getPen());q.simplify(fix_winding=True);seam=frompath(q)
    # star = the front pentagon with its five sides run on until they meet
    f=[i for i in range(60) if V[i][2]>.9];f.sort(key=lambda i:math.atan2(V[i][1],V[i][0]))
    N=[np.cross(V[f[i]],V[f[(i+1)%5]]) for i in range(5)]
    vs=[]
    for i in range(5):
        vs.append(V[f[i]])
        t=np.cross(N[i-1],N[(i+1)%5]);t/=np.linalg.norm(t);t*=np.sign(t[2]);vs.append(t)
    ST=curvepoly(vs)
    # geometry for the 'how it is drawn' figure
    ball.parts=dict(pent=curvepoly([V[i] for i in f]).d(),lines=[])
    for i in range(5):
        a0,b0=V[f[i]],V[f[(i+1)%5]];tp=tn=vs[2*i+1]
        for frm,to in((a0,tp),(b0,tn)):
            q=[pr(z) for z in arc(frm,to,14)];ball.parts['lines'].append('M'+'L'.join(f'{x:.1f} {y:.1f}' for x,y in q))
    ly+=[(G,seam),(G,dark),(G,offset(ST,sw*.9)),(Y,ST)]
    # ring lettering, polar warp
    def ring(s,r0,h,a0,a1,col,top=True,**k):
        g,_=unit(text(s,**k))
        def m(u,v):
            r=r0-v*h if top else r0+v*h
            a=math.radians(a0+(a1-a0)*u);return cen[0]+r*math.sin(a),cen[1]-r*math.cos(a)
        ly.append((col,g.warp(m,5)))
    ring('STAR ACADEMY',349,86,-88,88,W,name='spartan',track=.05,wght=850)
    ring(NAME,418,44,180+66,180-66,Y,top=False,name='spartan',track=.12,wght=750)
    return 1000,1000,ly,(G,Y,W)
# ---------------------------------------------------------------- 3 LETTER
def starA(H,ratio=.46,cut=1):
    """five-point star whose crossbar/counter make it a capital A; height H, baseline 0, x from 0"""
    R=H/(1+math.cos(math.radians(36)));s=star(0,-H+R,R,ratio)
    # counter: small triangle parallel to apex sides
    if cut:
        ap=(0,-H);inn=(R*ratio*math.sin(math.radians(36)),-H+R-R*ratio*math.cos(math.radians(36)))
        sl=inn[0]/(inn[1]-ap[1])
        yb=-H+R-R*.17;yt=yb-H*.17;w=(yb-yt)*sl*1.35
        s=minus(s,poly([(0,yt),(w,yb),(-w,yb)]))
    x0,_,x1,_=s.box();return s.move(-x0),x1-x0
def letter():
    K,R,W='#141313','#E3321F','#FFFFFF'
    F=dict(name='archivo',wdth=118,wght=900)
    KERN={('T','A'):-20,('A','R'):9,('A','C'):5,('C','A'):5,('A','D'):9,('S','T'):6,('D','E'):9,('E','M'):9,('M','Y'):4}
    def row(s,H,y,W0):
        x=0;ink=[];red=[]
        for i,ch in enumerate(s):
            if i: x+=KERN[(s[i-1],ch)]
            if ch=='A':
                g,w=starA(H*1.1);red.append(g.move(x,H*.035));x+=w
            else:
                g=text(ch,**F).move(0,0,H);a,_,b,_=g.box();ink.append(g.move(x-a,0));x+=b-a
        allp=sum(ink+red,P());a,_,b,_=allp.box();k=W0/(b-a)
        m=lambda p:p.move(-a*k,0,k)
        return sum(map(m,ink),P()),sum(map(m,red),P()),k*H
    W0=1200
    i1,r1,h1=row('STAR',100,0,W0);i2,r2,h2=row('ACADEMY',100,0,W0)
    y1=h1;y2=y1+44+h2
    ly=[(K,i1.move(0,y1)),(R,r1.move(0,y1)),(K,i2.move(0,y2)),(R,r2.move(0,y2))]
    n,w=unit(text(NAME,name='archivo',wdth=110,wght=700,track=.12))
    hn=W0/w;ly.append((K,n.map(lambda u,v:(u*W0,y2+40+hn+v*hn))))
    return W0,y2+40+hn,ly,(K,R,W)
# ---------------------------------------------------------------- 4 PENNANT
def pennant():
    Y,K='#FFC915','#17130E'
    cx=450;top=60;bot=1290
    def hw(y,i=0):
        t=max(0,min(1,(y-top)/(bot-top)));return max(0,400*(1-t**2.7)-i)
    def shape(i,t0,b=None):
        ys=np.linspace(t0,bot,90);p=[(cx+hw(y,i),y) for y in ys if hw(y,i)>0]
        yend=p[-1][1]+3
        return poly(p+[(cx,yend)]+[(2*cx-x,y) for x,y in p[::-1]])
    ly=[(K,shape(0,top)),(Y,shape(15,top+112)),(K,shape(27,top+124))]
    ly=[(K,shape(0,top)),(Y,shape(16,top+100))]
    def fit(s,t,b,pad,col,taper=1,**k):
        g,_=unit(text(s,**k))
        def m(u,v):
            y=b+v*(b-t);h=hw(b+v*(b-t)*taper)-pad;return cx-h+u*2*h,y
        ly.append((col,g.warp(m,7)))
    fit(NAME,top+31,top+71,34,Y,name='bigsh',wght=800,track=.09)
    fit('STAR',top+130,top+560,46,K,name='bigsh',wght=900,track=.03)
    fit('ACADEMY',top+594,top+794,44,K,taper=.45,name='bigsh',wght=840,track=.05)
    ly.append((K,star(cx,top+966,132)))
    return 900,1340,ly,(K,Y)
def small(k):
    """the same idea with the lettering taken out, for 48 px and under"""
    w,H,ly,c=ALL[k]()
    if k=='armband':
        CL,SK,WH=c;S,I=ly[0][1],ly[1][1];half=poly([(0,0),(500,0),(500,1300),(0,1300)]);J=offset(S,-44)
        ST=star(500,850,215);B=ly[-4][1];up=lambda p:p.move(0,-190)
        return 1000,1240,[(CL,S),(SK,inter(J,half)),(CL,minus(J,half)),(CL,inter(ST,half)),(WH,minus(ST,half)),(CL,up(offset(B,26))),(WH,up(B))],c
    if k=='ball':
        G,Y,W=c;sc=lambda p:p.move(500-500*1.42,500-500*1.42,1.42)
        return 1000,1000,[(G,circle(500,500,488)),(W,circle(500,500,322*1.42))]+[(q,sc(p)) for q,p in ly[4:8]],c
    if k=='letter':
        s,w=starA(1000);return w,1000,[(c[1],s.move(0,1000))],c
    ly=ly[:2]+[(c[0],star(450,60+530,300))];return 900,1340,ly,c
def mono(k,ink='#111111',paper='#FFFFFF'):
    w,H,ly,c=ALL[k]()
    return w,H,[(ink if (q==c[0] or k=='letter' or (k=='pennant' and q==c[0])) else paper,p) for q,p in ly],c
ALL=dict(armband=armband,ball=ball,letter=letter,pennant=pennant)
def emit(d,name,t,pad=0,bg=None):
    ly=t[2];b=[p.box() for _,p in ly]
    x,y=min(q[0] for q in b)-4,min(q[1] for q in b)-4;s=svg(round(max(q[2] for q in b)+4-x,2),round(max(q[3] for q in b)+4-y,2),ly,x=round(x,2),y=round(y,2),bg=bg);open(f'{d}/{name}.svg','w').write(s);return s
if __name__=='__main__':
    w,H,ly,c=pennant();emit('out','pennant-on-dark',(w,H,[(c[1],offset(ly[0][1],14))]+ly,c))
    h='<body style="margin:0;display:grid;grid-template-columns:1fr 1fr;background:#e9e9e7">'
    for k in ALL:
        a=emit('out',k,ALL[k]());b=emit('out',k+'-small',small(k));m=emit('out',k+'-mono',mono(k))
        z=lambda s,st:s.replace('<svg ',f'<svg style="{st}" ')
        h+='<div style="padding:30px;height:760px;box-sizing:border-box;display:flex;gap:16px;min-width:0">'+z(a,'height:100%;flex:3;min-width:0')+'<div style="flex:1;display:grid;gap:14px;align-content:start;justify-items:center">'+z(m,'width:150px')+z(b,'height:130px')+z(b,'height:32px')+z(a,'height:90px;max-width:120px')+'</div></div>'
    open('sheet.html','w').write(h)
