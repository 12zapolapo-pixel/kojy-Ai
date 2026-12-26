"""Detailed crest: faceted star, block shade on the lettering, armband that turns round the shield."""
import sys;sys.path.insert(0,'src')
from logos import *
CD,SD,MD='#3F0815','#6FAAD0','#DDD2BC'     # deep claret, deep sky, shaded milk
def shade(p,dx,dy,n=14):
    q=pathops.Path()
    for i in range(n+1): p.move(dx*i/n,dy*i/n).draw(q.getPen())
    q.simplify(fix_winding=True);return frompath(q)
def detailed():
    w,H,ly,c=armband('cairo');CL,SK,WH=c
    # layer order from armband(): S,I,C, skyhalf, starL, starR, STAR, ACADEMY, bandCL, bandWH, line, line, name
    S,I,C,half,sl,sr,T1,T2,bC,bW,l1,l2,nm=[p for _,p in ly]
    cx,cy,R=500,922,138;r=R*.382
    P10=[(cx+(R if i%2==0 else r)*math.cos(math.radians(-90+36*i)),cy+(R if i%2==0 else r)*math.sin(math.radians(-90+36*i))) for i in range(10)]
    lit={'L':(CL,CD),'R':(WH,MD)};fac=[]
    for i in range(10):
        a,b=P10[i],P10[(i+1)%10];side='R' if (a[0]+b[0])/2>cx else 'L'
        fac.append((lit[side][1 if i%2==0 else 0],poly([(cx,cy),a,b])))
    under=lambda dy,clip:minus(inter(bC.move(0,dy),clip),bC)
    left=poly([(0,0),(cx,0),(cx,1300),(0,1300)]);inner=inter(I,poly([(0,500),(1000,500),(1000,1300),(0,1300)]))
    sh=under(17,inner)
    ends=[]
    for s in(-1,1):   # armband darkens as it turns away
        for wd in(26,12):
            x0,x1=(98,98+wd) if s<0 else (902-wd,902)
            ends.append((MD if wd==26 else '#C6B99F',inter(bW,poly([(x0,0),(x1,0),(x1,1300),(x0,1300)]))))
    out=[(CL,S),(SK,I),(CL,C),(SK,half),(SD,inter(sh,left)),(CD,minus(sh,left))]
    out+=[(CL,sl),(WH,sr)]+fac
    out+=[(CD,inter(shade(T1,8,9),C)),(WH,T1),(CD,inter(shade(T2,6,7),C)),(SK,T2)]
    out+=[(CL,bC),(WH,bW)]+ends+[(CL,l1),(CL,l2),(CL,nm)]
    return w,H,out,c
if __name__=='__main__':
    t=detailed();emit('fin','star-academy-crest-detailed',t)
    CL,SK,WH=t[3];sil=union(t[2][0][1],[p for q,p in t[2] if q==CL and p.box()[0]<90][0])
    emit('fin','star-academy-crest-detailed-on-dark',(t[0],t[1],[(WH,offset(sil,13))]+t[2],t[3]))
    a=open('fin/star-academy-crest-detailed.svg').read();b=open('fin/star-academy-crest-detailed-on-dark.svg').read()
    z=lambda s,w:s.replace('<svg ',f'<svg style="width:{w}px" ')
    open('t.html','w').write('<body style="margin:0;display:flex"><div style="padding:30px">'+z(a,840)+'</div><div style="background:#17130E;padding:30px">'+z(b,440)+z(b,110)+'</div>')
