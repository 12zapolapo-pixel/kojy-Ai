"""Poster: render + bloom + vector lettering. python poster.py <render> <outstem> <word>"""
import sys;sys.path.insert(0,'src')
from logos import *
from PIL import Image,ImageFilter,ImageChops
import base64,io
src,stem,word=sys.argv[1:4]
W,H=2100,2970
WH,SK,CL='#FBF7EE','#9CCBE8','#5E1224'
def fitw(p,x0,x1,base):   # scale uniformly to a width; baseline-of-box at y
    a,b,c,d=p.box();k=(x1-x0)/(c-a);return p.move(x0-a*k,base-d*k,k)
M_=128
hero=fitw(merge(text(word,'cairo')),M_,W-M_,0);a,b,c,d=hero.box();hero=hero.move(0,M_-b+20);hb=hero.box()[3]
# second line, read right to left: في then Star Academy
fi=merge(text('في','cairo'));sa=text('Star Academy','bevan',track=.01)
xh=165                                   # cap height of the Latin
sa=sa.move(0,0,xh);s0=sa.box();fi=fi.move(0,0,xh*1.12);f0=fi.box();gap=62
tot=(s0[2]-s0[0])+gap+(f0[2]-f0[0]);k=(W-2*M_)/tot
sa=sa.move(-s0[0],0).move(0,0,k);fi=fi.move(-f0[0]+(s0[2]-s0[0])+gap,0).move(0,0,k)
y=hb+94+xh*k
sa=sa.move(M_,y);fi=fi.move(M_,y)
print('hero',hero.box(),'line2',sa.box(),fi.box())
o=''.join(f'<path fill="{q}" d="{p.d()}"/>' for q,p in((WH,hero),(SK,fi),(SK,sa)))
i=Image.open(src).convert('RGB')
sm=i.resize((1050,1485),1);hi=sm.point(lambda v:max(0,v-222)*7)
gl=ImageChops.add(hi.filter(ImageFilter.GaussianBlur(14)),hi.filter(ImageFilter.GaussianBlur(60)));gl=gl.point(lambda v:int(v*.55))
i=ImageChops.screen(i,gl.resize(i.size,Image.BICUBIC))
i=i.resize((3508,4961),Image.LANCZOS).filter(ImageFilter.UnsharpMask(1.6,55,2))
a_=np.asarray(i,np.float32);i=Image.fromarray(np.clip(a_+np.random.default_rng(1).normal(0,1.5,a_.shape[:2])[...,None],0,255).astype(np.uint8))   # fine grain: no banding in print
f=io.BytesIO();i.save(f,'JPEG',quality=96,subsampling=0);b=base64.b64encode(f.getvalue()).decode()
open(stem+'.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 {W} {H}"><image width="{W}" height="{H}" preserveAspectRatio="none" href="data:image/jpeg;base64,{b}"/>{o}</svg>')
