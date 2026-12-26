"""Composite the player into the stadium plate. python player.py plate.png out.png WIDTH
Only light and colour are changed; the face, body and clothes are the photograph's own."""
import sys,numpy as np,cv2
plate,out,W=sys.argv[1],sys.argv[2],int(sys.argv[3]);H=round(W*2970/2100);U=W/1000.   # U = one layout unit
f32=np.float32;rng=np.random.default_rng(7)
def G(a,s): 
    s*=U
    if s>12:                                   # big blurs on a reduced copy
        k=max(1,int(s/5));b=cv2.resize(a,(max(2,a.shape[1]//k),max(2,a.shape[0]//k)),interpolation=cv2.INTER_AREA);return cv2.resize(cv2.GaussianBlur(b,(0,0),s/k),(a.shape[1],a.shape[0]),interpolation=cv2.INTER_CUBIC)
    return cv2.GaussianBlur(a,(0,0),max(s,.3))
ss=lambda x,a,b:(lambda t:t*t*(3-2*t))(np.clip((x-a)/(b-a),0,1))
def fbm(seed,cells,oct=5):
    r=np.random.default_rng(seed);o=np.zeros((H//4,W//4),f32);amp=1;t=0
    for k in range(oct):
        n=cells*2**k;o+=amp*cv2.resize(r.random((int(n*1.41)+3,n+3)).astype(f32),(W//4,H//4),interpolation=cv2.INTER_CUBIC);t+=amp;amp*=.52
    return cv2.resize(o/t,(W,H),interpolation=cv2.INTER_CUBIC)
lin=lambda a:np.power(np.clip(a,0,None),2.2);enc=lambda a:np.power(np.clip(a,0,None),1/2.2)
hexl=lambda h:lin(np.array([int(h[i:i+2],16)/255 for i in(1,3,5)],f32))
Y,X=np.indices((H,W),dtype=f32);X/=U;Y/=U
P=lin(cv2.resize(cv2.imread(plate)[...,::-1],(W,H),interpolation=cv2.INTER_LANCZOS4).astype(f32)/255)
# ---- ball silhouette from the camera
f=60/36*1414.3;py=1414.3*(.5+.165);d=np.stack([(X-500)/f,np.ones_like(X),-(Y-py)/f],-1);d/=np.linalg.norm(d,axis=2,keepdims=True)
c=np.array([0,8.35,.93-1.35],f32);D=np.linalg.norm(c);ang=np.arccos(np.clip(d@(c/D),-1,1));ball=ss((np.arcsin(1/D)-ang)*f,-1.1,1.1);del d
# ---- sky: glow behind him, smoke, beams
glow=np.exp(-(((X-505)/300)**2+((Y-330)/330)**2));sky=ss(-Y,-775,-690)
sm=fbm(3,4);sm2=fbm(11,6)
lamp=ss(P.min(2),.30,.75)*ss(-Y,-330,-260);P=P*(1-.55*sky*(1-glow)*(1-G(lamp,3)))[...,None];P+=(hexl('#eaf5ff')*2.6)*lamp[...,None]
P+=(hexl('#d8405c')*.34)*(glow*sky*(.35+1.3*ss(sm,.3,.75)))[...,None]
L=[(128,166),(872,166)];beam=np.zeros_like(X)
for (lx,ly),s in zip(L,(1,-1)):
    r=np.hypot(X-lx,Y-ly)+1;a=np.arctan2(Y-ly,(X-lx)*s);b=0
    for a0,w,g in((.28,.17,1),(.70,.20,.8),(1.12,.16,.45)): b=b+g*np.exp(-((a-a0)/w)**2)
    beam+=b*np.exp(-r/430)*ss(r,30,130)
beam*=.55+.9*ss(sm2,.3,.75)
P+=(hexl('#f2b9c0')*.085)*(beam*(1-ball)*ss(-Y,-900,-600))[...,None]
# ---- the player
Z=np.load('man_cut.npz');a,F=Z['a'],Z['f'];K=3;x0,y0=290,215
S,cx,top=1.50,505,46                         # scale, his centre line, crown of the head (layout units)
T=np.array([[S*U/K,0,(cx+(x0-447)*S)*U],[0,S*U/K,(top+(y0-243)*S)*U]],f32)
w=lambda m:cv2.warpAffine(m,T,(W,H),flags=cv2.INTER_CUBIC,borderMode=cv2.BORDER_CONSTANT)
hs=ss(-np.arange(a.shape[0],dtype=f32),-375,-300)[:,None]
sm_a=ss(cv2.GaussianBlur(a,(0,0),4.5),.34,.72);a=a*hs+sm_a*(1-hs)                # hair keeps every curl, cloth gets a clean line
F=cv2.bilateralFilter(F,7,.05,3)
g=F@np.array([.3,.59,.11],f32);hair=ss(-g,-.42,-.25)*hs;red=np.clip(F[...,0]-F[...,2],0,1)
edge=ss(-cv2.erode(a,np.ones((25,25))),-.97,-.5)*hs*ss(-np.arange(a.shape[0],dtype=f32),-270,-215)[:,None]
F=F*(1-edge[...,None])+np.minimum(g*.35,.05)[...,None]*edge[...,None]                # brick colour out of the curls
Fs=F.copy()
for q in(.10,.08): Fs=cv2.bilateralFilter(Fs,31,q,11)                            # clears JPEG blocks from the cloth, folds stay
Fs=np.clip(w(cv2.GaussianBlur(Fs,(0,0),2.2)),0,1)
A=np.clip(w(a),0,1);F=np.clip(w(F),0,1);F=np.clip(F+.22*(F-G(F,1.3)),0,1)
Fl=lin(F);g=Fl@np.array([.2126,.7152,.0722],f32)
def poly(pts,soft):                         # region drawn on the photo, in photo pixels
    m=np.zeros((H,W),f32);q=np.array([[(cx+(x-447)*S)*U,(top+(y-243)*S)*U] for x,y in pts],f32);cv2.fillPoly(m,[np.round(q*16).astype(np.int32)],1.,cv2.LINE_AA,4);return G(m,soft)
head=poly([(360,200),(560,200),(560,436),(478,435.5),(465,431.5),(450,424.5),(430,413),(410,401.5),(360,398)],.7)
hairm=poly([(380,225),(545,225),(545,297),(516,302),(500,301),(478,300),(462,303),(455,312),(437,315),(420,318),(414,330),(405,335),(390,320)],4)
arm=np.maximum(G(ss(F[...,0]-F[...,2],.02,.10),1.0)*ss(-g,-.50,-.36),poly([(376,585),(419,585),(428,610),(462,645),(507,674),(540,694),(570,712),(582,740),(580,765),(545,765),(520,728),(500,712),(462,694),(424,668),(394,637),(381,618)],1.2))
arm*=poly([(368,581),(424,581),(440,610),(470,642),(512,668),(600,690),(600,790),(530,790),(505,728),(458,702),(415,676),(384,642),(370,620)],1.2);skin=np.maximum(head,arm);cloth=1-skin
# volume: treat the outline as a rounded body so the floodlights can wrap round it
sa=G(A,3.2);gx=cv2.Sobel(sa,cv2.CV_32F,1,0,ksize=5);gy=cv2.Sobel(sa,cv2.CV_32F,0,1,ksize=5);n=np.sqrt(gx*gx+gy*gy);n=n+.04*n.max()
def vol(s_):
    q=G(A,s_);x=cv2.Sobel(q,cv2.CV_32F,1,0,ksize=5);y=cv2.Sobel(q,cv2.CV_32F,0,1,ksize=5);m=np.hypot(x,y);m_=np.percentile(m[A>.5],97);return G(x/m_,9),G(y/m_,9)
vx,vy=vol(26);left=np.clip(vx*.85+vy*.5,0,1);right=np.clip(-vx*.85+vy*.5,0,1)
# cloth: keep the real folds, push their contrast, let the core go dark
gs=lin(Fs)@np.array([.2126,.7152,.0722],f32);fold=np.clip(gs/(G(gs*A,34)/(G(A,34)+.02)+.02),.25,1.8)**1.8
wv=cv2.GaussianBlur(rng.normal(0,1,(H,W)).astype(f32),(0,0),.55*U);fold=fold*(1+.035*wv/wv.std())
shirt=(.115+.50*left**1.2+.20*right**1.4)*fold
print_=ss(-g,-.42,-.16)*cloth;shirt=shirt*(1-.75*print_)
ccol=hexl('#cfdcee')*(shirt*(.35+.65*np.clip(left*1.5+right,0,1)))[...,None]+hexl('#c2566c')*(shirt*.62)[...,None]
# skin and hair: the photograph's own light, graded towards tungsten and claret
cool=ss(F[...,2]-F[...,0],-.10,.04)[...,None]*.8;sk=Fl*(1-cool)+g[...,None]*np.array([1.12,.97,.92],f32)*cool   # daylight-blue shadows back to neutral
sk=(g[...,None]*.12+sk*.88)*np.array([.98,.79,.75],f32);m=sk.mean(2,keepdims=True);sk=sk/(1+1.0*np.clip(m-.17,0,None))   # his own skin tone, under dimmer light
ha=(.005+.50*np.clip(g-.035,0,None)**1.25/(1+1.2*g))[...,None]*np.array([1,.90,.93],f32);sk=sk*(1-hairm)[...,None]+ha*hairm[...,None]
sk=sk*(1+.25*left)[...,None]
col=ccol*cloth[...,None]+sk*skin[...,None]
col*=(1-.86*ss(Y,360,640))[...,None]
# hard rim from both floodlights
tex=.35+.9*np.clip(g/(G(g,7)+.02),0,1.6)
inn=np.exp(-((G(A,1.7)-.62)/.24)**2)*A
rl=np.clip((gx*.80+gy*.60)/n,0,1)**1.4;rr=np.clip((-gx*.80+gy*.60)/n,0,1)**1.4
fall=1-.80*ss(Y,380,700)
col+=(hexl('#e4f2ff')*.85)*(inn*tex*(rl+.55*rr)*fall*(1-.55*hairm)*(1-.45*skin))[...,None]
wrap=G(P,14)*(A*(1-G(A,7)))[...,None]*.28;col+=wrap
M=A*(1-ball)
C=P*(1-M[...,None])+col*M[...,None]
# ---- haze drifting in front of him, darkest under the headline
hz=ss(Y,430,760)*(1-ball)*ss(-Y,-960,-780)
fog=hz*(.25+1.0*ss(fbm(21,3),.32,.72))
fog*=.75;C=C*(1-.62*fog)[...,None]+hexl('#2c050e')*(.62*fog)[...,None]
# ---- dust in the light
du=np.zeros((H,W),f32)
for _ in range(210):
    x,y=rng.uniform(0,W),rng.uniform(0,.60*H);r=rng.choice([.8,1.2,1.8,3.4,6],p=[.42,.3,.17,.08,.03])*U;v=rng.uniform(.10,.6)*(1.2*U/r)**.8
    if A[int(y),int(x)]>.2 and (y/U<330 or r>2*U): continue
    cv2.circle(du,(int(x*8),int(y*8)),int(r*8),float(v),-1,cv2.LINE_AA,3)
C+=(hexl('#ffe3d6')*.55)*(G(du,.7)*(1-ball)*(.35+beam*1.5+.4*glow))[...,None]
# ---- lens: bloom, vignette, soft shoulder, grain
hi=np.clip(C-.80,0,6);C+=.45*G(hi,6)+G(hi,30)*np.array([.36,.25,.29],f32)+G(hi,95)*np.array([.34,.085,.13],f32)
C*=(1-.42*ss(np.hypot((X-500)/640,(Y-690)/900),.62,1.25))[...,None]
C=enc(C);C=np.where(C>.86,.86+.14*np.tanh((C-.86)/.14),C)
gr=cv2.GaussianBlur(rng.normal(0,1,(H,W)).astype(f32),(0,0),max(.6,.32*U));gr/=gr.std();C+=(.009*gr*(1-.5*ball))[...,None]
cv2.imwrite(out,(np.clip(C,0,1)*255+rng.random((H,W,1))).clip(0,255).astype(np.uint8)[...,::-1]);print(W,H)
