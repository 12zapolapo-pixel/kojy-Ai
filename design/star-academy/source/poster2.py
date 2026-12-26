"""Lettering over the player composite. python poster2.py <image> <outstem> <word>"""
import sys;sys.path.insert(0,'src')
from logos import *
import base64
from PIL import Image
import io
src,stem,word=sys.argv[1:4];W,H,M_=2100,2970,128
def fitw(p,x0,x1):
    a,b,c,d=p.box();k=(x1-x0)/(c-a);return p.move(x0-a*k,0,k)
hero=fitw(merge(text(word,'cairo')),M_,W-M_);hero=hero.move(0,872-hero.box()[1])
fi=merge(text('في','cairo'));sa=text('Star Academy','bevan',track=.01);xh=165
sa=sa.move(0,0,xh);s0=sa.box();fi=fi.move(0,0,xh*1.12);f0=fi.box();gap=62;w0=s0[2]-s0[0]
k=(W-2*M_)/(w0+gap+f0[2]-f0[0])*.70;x=(W-(w0+gap+f0[2]-f0[0])*k)/2;y=1498
sa=sa.move(-s0[0],0).move(x,y,k);fi=fi.move(-f0[0]+w0+gap,0).move(x,y,k)
print('hero',[round(v) for v in hero.box()],'sa',[round(v) for v in sa.box()],'fi',[round(v) for v in fi.box()])
o=''.join(f'<path fill="{q}" d="{p.d()}"/>' for q,p in(('#FBF7EE',hero),('#9CCBE8',fi),('#9CCBE8',sa)))
f=io.BytesIO();Image.open(src).convert('RGB').save(f,'JPEG',quality=96,subsampling=0);b=base64.b64encode(f.getvalue()).decode()
open(stem+'.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}"><image width="{W}" height="{H}" preserveAspectRatio="none" href="data:image/jpeg;base64,{b}"/>{o}</svg>')
