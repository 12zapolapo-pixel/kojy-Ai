"""Cut the player out: network mask -> trimap -> closed-form matting + clean edge colours, at 3x"""
import numpy as np,cv2
from PIL import Image
from pymatting import estimate_alpha_cf,estimate_foreground_ml
def a_(p):
    r=np.asarray(Image.open(p).convert('RGBA'),np.float32)/255;return r[...,3] if r[...,3].min()<.5 else r[...,0]
im=cv2.imread('man.png')[...,::-1];K=3
x0,y0,x1,y1=290,215,620,960
full=a_('mask_full.png');head=cv2.resize(a_('mask_head.png'),(420,420),interpolation=cv2.INTER_AREA)
m=full.copy();w=np.zeros_like(m);w[200:620,260:680]=1;w=cv2.GaussianBlur(cv2.erode(w,np.ones((41,41))),(0,0),8);t=np.zeros_like(m);t[200:620,260:680]=head;m=m*(1-w)+t*w
c=im[y0:y1,x0:x1];H,W=c.shape[:2];big=cv2.resize(c,(W*K,H*K),interpolation=cv2.INTER_LANCZOS4).astype(np.float64)/255
M=cv2.resize(m[y0:y1,x0:x1],(W*K,H*K),interpolation=cv2.INTER_CUBIC)
fg=(M>.95).astype(np.uint8);bg=(M<.05).astype(np.uint8)
def el(r): return cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*r+1,2*r+1))
tri=np.full(M.shape,.5);tri[cv2.erode(fg,el(4))>0]=1;tri[cv2.erode(bg,el(4))>0]=0
hy=int((330-y0)*K);hair_f=cv2.erode(fg,el(12));hair_b=cv2.erode(bg,el(10))
h=np.full((hy,M.shape[1]),.5);h[hair_f[:hy]>0]=1;h[hair_b[:hy]>0]=0;tri[:hy]=h
al=estimate_alpha_cf(big,tri);F=estimate_foreground_ml(big,al)
np.savez_compressed('man_cut.npz',a=al.astype(np.float32),f=F.astype(np.float32))
o=np.zeros((*al.shape,3));o[:]=(.36,.07,.14);o=F*al[...,None]+o*(1-al[...,None])
Image.fromarray((o*255).clip(0,255).astype(np.uint8)).save('chk.png');print(o.shape)
