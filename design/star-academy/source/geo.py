"""Vector toolkit: real glyph outlines -> envelope warps -> clean SVG paths."""
import io, math, functools
import numpy as np, pathops, uharfbuzz as hb
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.pens.basePen import decomposeQuadraticSegment
FV='f/node_modules/@fontsource-variable/'; FS='f/node_modules/@fontsource/'
FONTS=dict(archivo=FV+'archivo/files/archivo-latin-standard-normal.woff2',bigsh=FV+'big-shoulders-display/files/big-shoulders-display-latin-wght-normal.woff2',
 saira=FV+'saira/files/saira-latin-standard-normal.woff2',sofia=FV+'sofia-sans-extra-condensed/files/sofia-sans-extra-condensed-latin-wght-normal.woff2',
 spartan=FV+'league-spartan/files/league-spartan-latin-wght-normal.woff2',anybody=FV+'anybody/files/anybody-latin-standard-normal.woff2',
 lalezar=FS+'lalezar/files/lalezar-arabic-400-normal.woff2',cairo=FS+'cairo/files/cairo-arabic-1000-normal.woff2',
 bevan=FS+'bevan/files/bevan-latin-400-normal.woff2',holt=FS+'holtwood-one-sc/files/holtwood-one-sc-latin-400-normal.woff2')
@functools.lru_cache(None)
def font(name,axes):
    t=TTFont(FONTS[name])
    if axes: t=instancer.instantiateVariableFont(t,dict(axes))
    t.flavor=None; b=io.BytesIO(); t.save(b)
    return t,hb.Font(hb.Face(b.getvalue()))
L=lambda a,b,t:(a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t)
class P:
    """list of contours; contour = [start,(c1,c2,p),...] all cubic"""
    def __init__(s,c=None): s.c=c or []
    def __add__(s,o): return P(s.c+o.c)
    def map(s,f): return P([[f(*c[0])]+[tuple(f(*q) for q in g) for g in c[1:]] for c in s.c])
    def split(s,n):
        out=[]
        for c in s.c:
            r=[c[0]];p=c[0]
            for g in c[1:]:
                rest=(p,)+g
                for k in range(n,1,-1):
                    a,b,cc,d=rest;t=1/k;ab,bc,cd=L(a,b,t),L(b,cc,t),L(cc,d,t);x,y=L(ab,bc,t),L(bc,cd,t);m=L(x,y,t)
                    r.append((ab,x,m));rest=(m,y,cd,d)
                r.append(rest[1:]);p=g[2]
            out.append(r)
        return P(out)
    def warp(s,f,n=6): return s.split(n).map(f)
    def move(s,x=0,y=0,k=1,ky=None):
        ky=k if ky is None else ky; return s.map(lambda a,b:(a*k+x,b*ky+y))
    def box(s):
        q=pathops.Path();s.draw(q.getPen()); return q.bounds
    def draw(s,pen):
        for c in s.c:
            pen.moveTo(c[0])
            for g in c[1:]:
                pen.curveTo(*g)
            pen.closePath()
    def d(s):
        f=lambda v:f'{v:.2f}'.rstrip('0').rstrip('.') or '0'
        o=''
        for c in s.c:
            o+='M'+' '.join(map(f,c[0]));p=c[0]
            for g in c[1:]:
                a=np.array([p,*g]);v=a[3]-a[0];n=np.hypot(*v)
                dev=max(abs(np.cross([v[0],v[1],0],[*(a[i]-a[0]),0])[2]) for i in(1,2))/(n or 1)
                o+=('L'+' '.join(map(f,g[2]))) if dev<.012 else 'C'+' '.join(f(z) for q in g for z in q)
                p=g[2]
            o+='Z'
        return o
def line(a,b): return (L(a,b,1/3),L(a,b,2/3),b)
def poly(pts): return P([[pts[0]]+[line(pts[i],pts[(i+1)%len(pts)]) for i in range(len(pts))]])
def circle(x,y,r):
    k=.5522847*r
    return P([[(x+r,y),((x+r,y+k),(x+k,y+r),(x,y+r)),((x-k,y+r),(x-r,y+k),(x-r,y)),((x-r,y-k),(x-k,y-r),(x,y-r)),((x+k,y-r),(x+r,y-k),(x+r,y))]])
def _bool(a,b,op):
    A,B=pathops.Path(),pathops.Path();a.draw(A.getPen());b.draw(B.getPen())
    r=pathops.op(A,B,op,fix_winding=True); return frompath(r)
def frompath(r):
    out=[];cur=None
    for v,p in r.segments:
        if v=='moveTo': cur=[p[0]];last=p[0]
        elif v=='lineTo': cur.append(line(last,p[0]));last=p[0]
        elif v=='curveTo': cur.append(tuple(p));last=p[-1]
        elif v=='qCurveTo':
            for c,e in decomposeQuadraticSegment(p): cur.append((L(last,c,2/3),L(e,c,2/3),e));last=e
        elif v in('closePath','endPath'):
            if math.dist(last,cur[0])>1e-3: cur.append(line(last,cur[0]))
            if len(cur)>1: out.append(cur)
    return P(out)
def inter(a,b): return _bool(a,b,pathops.PathOp.INTERSECTION)
def minus(a,b): return _bool(a,b,pathops.PathOp.DIFFERENCE)
def union(a,b): return _bool(a,b,pathops.PathOp.UNION)
def offset(a,w,join='miter'):
    """grow (w>0) / shrink (w<0) outline"""
    q=pathops.Path();a.draw(q.getPen())
    q.stroke(2*abs(w),pathops.LineCap.BUTT_CAP,{'miter':pathops.LineJoin.MITER_JOIN,'round':pathops.LineJoin.ROUND_JOIN}[join],12)
    q.convertConicsToQuads();q.simplify(fix_winding=True);s=frompath(q)
    return union(a,s) if w>0 else minus(a,s)
def glyphs(s,name,track=0,kern=True,**ax):
    """per-letter outlines, cap height = 1, y down, baseline 0"""
    t,h=font(name,tuple(sorted(ax.items())));gs=t.getGlyphSet();cap=t['OS/2'].sCapHeight or 700
    if name in('bevan','holt','spartan'):
        from fontTools.pens.boundsPen import BoundsPen
        bp=BoundsPen(gs);gs[t.getBestCmap()[ord('H')]].draw(bp);cap=bp.bounds[3]
    b=hb.Buffer();b.add_str(s);b.guess_segment_properties();hb.shape(h,b,{'kern':kern,'liga':False})
    x=0;out=[];o=t.getGlyphOrder()
    for i,p in zip(b.glyph_infos,b.glyph_positions):
        pen=DecomposingRecordingPen(gs);gs[o[i.codepoint]].draw(pen)
        q=pathops.Path();pp=q.getPen()
        for v,a in pen.value: getattr(pp,v)(*a)
        q.simplify(fix_winding=True)
        g=frompath(q).map(lambda a,c,x=x:((a+x+p.x_offset)/cap,-c/cap))
        out.append(g);x+=p.x_advance+track*cap
    return out
def text(s,name,**k):
    r=P()
    for g in glyphs(s,name,**k): r=r+g
    return r
def unit(p):
    """normalise to 0..1 box in x; y untouched (cap 1)"""
    x0,_,x1,_=p.box(); return p.map(lambda a,b:((a-x0)/(x1-x0),b)),x1-x0
def star(cx,cy,R,ratio=.382,rot=0):
    pts=[]
    for i in range(10):
        a=math.radians(-90+36*i+rot);r=R if i%2==0 else R*ratio
        pts.append((cx+r*math.cos(a),cy+r*math.sin(a)))
    return poly(pts)
def svg(w,h,layers,bg=None,x=0,y=0):
    o=f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{x} {y} {w} {h}">'
    if bg:o+=f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{bg}"/>'
    for col,p in layers: o+=f'<path fill="{col}" fill-rule="nonzero" d="{p.d()}"/>'
    return o+'</svg>'

def merge(p):
    """weld overlapping outlines (joined Arabic letters) into single clean shapes"""
    q=pathops.Path();p.draw(q.getPen());q.simplify(fix_winding=True);return frompath(q)
def arabic(s,name,gap=.3):
    """shaped right-to-left words, welded, set with an optical word gap (in x-units of total height);
    box normalised to x 0..1, y -1..0; returns aspect too"""
    x=0;out=P()
    ws=[merge(text(w,name)) for w in s.split()];hts=[w.box() for w in ws];H=max(b[3] for b in hts)-min(b[1] for b in hts)
    for w,b in reversed(list(zip(ws,hts))):      # last word sits leftmost
        out=out+w.move(x-b[0]);x+=b[2]-b[0]+gap*H
    p=out;x0,y0,x1,y1=p.box();return p.map(lambda a,b:((a-x0)/(x1-x0),(b-y1)/(y1-y0))),(x1-x0)/(y1-y0)
