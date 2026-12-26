import sys,math,os;sys.path.insert(0,'src')
which=sys.argv[1];SC=float(sys.argv[2]);SPP=int(sys.argv[3])
import numpy as np, bpy
from mathutils import Vector
import logos
from logos import *
bpy.ops.wm.read_factory_settings(use_empty=True)
sc=bpy.context.scene;sc.render.engine='CYCLES';sc.cycles.samples=SPP;sc.cycles.use_denoising=True;sc.cycles.device='CPU'
sc.view_settings.view_transform='Standard'
def lin(h): 
    return tuple((lambda c:c/12.92 if c<.04045 else((c+.055)/1.055)**2.4)(int(h[i:i+2],16)/255) for i in(1,3,5))+(1,)
WD=[p for p in __import__('glob').glob('v/lib/python3*/site-packages/bpy/*/datafiles/studiolights/world')][0]
def world(f,s,rot=0,tint=None):
    w=bpy.data.worlds.new('w');sc.world=w;w.use_nodes=True;n=w.node_tree.nodes;l=w.node_tree.links
    n.clear();o=n.new('ShaderNodeOutputWorld');b=n.new('ShaderNodeBackground');e=n.new('ShaderNodeTexEnvironment');e.image=bpy.data.images.load(os.path.abspath(f'{WD}/{f}.exr'))
    m=n.new('ShaderNodeMapping');t=n.new('ShaderNodeTexCoord');m.inputs['Rotation'].default_value[2]=rot
    h=n.new('ShaderNodeHueSaturation');h.inputs['Saturation'].default_value=.25
    l.new(t.outputs['Generated'],m.inputs[0]);l.new(m.outputs[0],e.inputs[0]);l.new(e.outputs[0],h.inputs['Color']);l.new(h.outputs[0],b.inputs[0]);l.new(b.outputs[0],o.inputs[0]);b.inputs[1].default_value=s
def light(loc,target,size,power,col=(1,1,1),kind='AREA'):
    d=bpy.data.lights.new('l',kind);d.energy=power;d.color=col
    if kind=='AREA': d.size=size
    if kind=='SUN': d.angle=size
    o=bpy.data.objects.new('l',d);sc.collection.objects.link(o);o.location=loc;o.rotation_euler=(Vector(target)-Vector(loc)).to_track_quat('-Z','Y').to_euler()
def cam(loc,target,lens,w,h,f=None,focus=None,roll=0):
    c=bpy.data.cameras.new('c');c.lens=lens;o=bpy.data.objects.new('c',c);sc.collection.objects.link(o);o.location=loc
    q=(Vector(target)-Vector(loc)).to_track_quat('-Z','Y');o.rotation_euler=q.to_euler();o.rotation_euler.rotate_axis('Z',roll)
    if f: c.dof.use_dof=True;c.dof.aperture_fstop=f;c.dof.focus_distance=(Vector(focus or target)-Vector(loc)).length
    sc.camera=o;sc.render.resolution_x=int(w*SC);sc.render.resolution_y=int(h*SC)
class M:
    def __init__(s,name='m',**k):
        s.m=bpy.data.materials.new(name);s.m.use_nodes=True;s.t=s.m.node_tree;s.b=next(n for n in s.t.nodes if n.type=='BSDF_PRINCIPLED')
        for a,v in k.items(): s.b.inputs[a.replace('_',' ')].default_value=v
    def n(s,t,**k):
        x=s.t.nodes.new('ShaderNode'+t)
        for a,v in k.items(): setattr(x,a,v)
        return x
    def l(s,a,b): s.t.links.new(a,b)
    def img(s,f,data=False):
        i=bpy.data.images.load(os.path.abspath(f));
        if data:i.colorspace_settings.name='Non-Color'
        x=s.n('TexImage');x.image=i;x.interpolation='Cubic';return x
    def bump(s,out,strength,dist,prev=None):
        b=s.n('Bump');b.inputs['Strength'].default_value=strength;b.inputs['Distance'].default_value=dist;s.l(out,b.inputs['Height'])
        if prev: s.l(prev.outputs[0],b.inputs['Normal'])
        s.l(b.outputs[0],s.b.inputs['Normal']);return b
def grid(X,Y,Z,mat,U=None,V=None):
    n,m=X.shape;me=bpy.data.meshes.new('g');idx=np.arange(n*m).reshape(n,m)
    f=np.stack([idx[:-1,:-1],idx[:-1,1:],idx[1:,1:],idx[1:,:-1]],-1).reshape(-1,4)
    me.from_pydata(np.stack([X,Y,Z],-1).reshape(-1,3).tolist(),[],f.tolist())
    if U is not None:
        uv=me.uv_layers.new();vi=np.zeros(len(me.loops),int);me.loops.foreach_get('vertex_index',vi)
        uv.data.foreach_set('uv',np.stack([U.ravel()[vi],V.ravel()[vi]],-1).ravel())
    me.shade_smooth();me.materials.append(mat.m);o=bpy.data.objects.new('g',me);sc.collection.objects.link(o);return o
def curve(p,mat,depth,bevel,loc,k,rot=(math.pi/2,0,0),y0=0):
    c=bpy.data.curves.new('c','CURVE');c.dimensions='2D';c.fill_mode='BOTH';c.extrude=depth/2;c.bevel_depth=bevel;c.bevel_resolution=3;c.resolution_u=16
    for ct in p.c:
        q=[ct[0]]+[g[2] for g in ct[1:]];same=math.dist(q[0],q[-1])<1e-6
        n=len(q)-1 if same else len(q);sp=c.splines.new('BEZIER');sp.bezier_points.add(n-1);sp.use_cyclic_u=True
        F=lambda a:((a[0])*k,(y0-a[1])*k,0)
        for i in range(n):
            b=sp.bezier_points[i];b.handle_left_type=b.handle_right_type='FREE';b.co=F(q[i])
            g=ct[1+i] if i<len(ct)-1 else None;b.handle_right=F(g[0]) if g else F(q[i])
            pg=ct[i] if i>0 else ct[-1];b.handle_left=F(pg[1]) if (i>0 or same) else F(q[i])
    c.materials.append(mat.m);o=bpy.data.objects.new('c',c);sc.collection.objects.link(o);o.location=loc;o.rotation_euler=rot;return o
def tube(pts,r,mat,res=6):
    c=bpy.data.curves.new('t','CURVE');c.dimensions='3D';c.bevel_depth=r;c.bevel_resolution=res
    for P_ in pts:
        s=c.splines.new('POLY');s.points.add(len(P_)-1);s.points.foreach_set('co',np.c_[np.array(P_),np.ones(len(P_))].ravel())
    c.materials.append(mat.m);o=bpy.data.objects.new('t',c);sc.collection.objects.link(o);return o
rng=np.random.default_rng(3)
# =====================================================================
if which=='crest':
    def fold(x,y):
        z=0
        for ax,ay,off,w,h in((.86,.5,-1.02,.17,.13),(.95,.3,1.12,.15,.15),(.6,.8,1.5,.22,.13),(-.45,.9,1.55,.2,.1),(.98,-.2,-1.6,.25,.16)):
            d=ax*x+ay*y-off+.09*np.sin(1.7*(ay*x-ax*y)+off);z=z+h*np.exp(-(d/w)**2)
        return z+.035*np.sin(1.5*x+.6*y+.4)+.012*np.sin(4*x-3*y)
    X,Y=np.meshgrid(np.linspace(-3.4,3.4,700),np.linspace(-3,3,620))
    f=M(Base_Color=lin('#8fc0de'),Roughness=.78,Sheen_Weight=.35,Sheen_Roughness=.4)
    tc=f.n('TexCoord')
    # knitted mesh: interlocking loops
    w1=f.n('TexWave',wave_type='BANDS',bands_direction='X');w1.inputs['Scale'].default_value=17;w1.inputs['Distortion'].default_value=0
    w2=f.n('TexWave',wave_type='BANDS',bands_direction='Y');w2.inputs['Scale'].default_value=11;w2.inputs['Distortion'].default_value=0
    ns=f.n('TexNoise');ns.inputs['Scale'].default_value=3;mx=f.n('Math',operation='MULTIPLY')
    for q in(w1,w2,ns): f.l(tc.outputs['Object'],q.inputs['Vector'])
    f.l(w1.outputs['Fac'],mx.inputs[0]);f.l(w2.outputs['Fac'],mx.inputs[1]);f.bump(mx.outputs[0],.75,.012)
    r=f.n('MixRGB');r.inputs[1].default_value=lin('#6fa5c8');r.inputs[2].default_value=lin('#9ccbe8');f.l(mx.outputs[0],r.inputs[0]);f.l(r.outputs[0],f.b.inputs['Base Color'])
    grid(X,Y,fold(X,Y),f)
    from PIL import Image
    H=np.asarray(Image.open('crest_h.png'),np.float32);H=H/H.max()
    from scipy import ndimage as nd
    ny,nx=930,750;H2=nd.zoom(nd.gaussian_filter(H,2),(ny/H.shape[0],nx/H.shape[1]),order=1)[::-1]
    U,V=np.meshgrid(np.linspace(0,1,nx),np.linspace(0,1,ny));X=(U-.5)*2.0;Y=(V-.5)*2.48
    c=M(Roughness=.6,Specular_IOR_Level=.22);t=c.img('crest_col.png');c.l(t.outputs[0],c.b.inputs['Base Color']);c.l(t.outputs[1],c.b.inputs['Alpha'])
    h=c.img('crest_h.png',True);c.bump(h.outputs[0],.9,.035)
    grid(X,Y,fold(X,Y)+.012+.055*H2,c,U,V)
    world('studio',.28,1.2);light((-4.2,3.2,3.2),(0,0,0),1.6,330,(1,.96,.9));light((4,-2,4),(0,0,0),4,60,(.85,.92,1))
    cam((.55,-3.1,4.6),(.06,-.02,0),64,1600,1300,3.2,(0,-.2,.05),math.radians(7))
elif which=='crest2':
    from PIL import Image
    from scipy import ndimage as nd
    Image.MAX_IMAGE_PIXELS=None
    def fold(x,y):
        z=0
        for ax,ay,off,w,h in((.86,.5,-1.12,.2,.13),(.95,.3,1.2,.17,.15),(.6,.8,1.55,.22,.13),(-.45,.9,1.6,.2,.1),(.98,-.2,-1.75,.25,.16)):
            d=ax*x+ay*y-off+.09*np.sin(1.7*(ay*x-ax*y)+off);z=z+h*np.exp(-(d/w)**2)
        return z+.03*np.sin(1.5*x+.6*y+.4)+.006*np.sin(4*x-3*y)
    # ---- crest relief
    H=np.asarray(Image.open('st_h.png'),np.float32)/65535;A=np.asarray(Image.open('st_col.png').getchannel('A'),np.float32)/255
    ny,nx=1240,1000;zz=lambda a,s:nd.zoom(nd.gaussian_filter(a,s),(ny/a.shape[0],nx/a.shape[1]),order=1)[::-1]
    H2=zz(H,3);A2=zz(A,2)
    # ---- shirt: jersey knit, puckered where the badge is sewn down
    X,Y=np.meshgrid(np.linspace(-3.4,3.4,900),np.linspace(-3,3,800))
    dist=nd.distance_transform_edt(A2<.5)/500.;D=nd.map_coordinates(np.pad(dist,400,mode='linear_ramp',end_values=1.2),[(Y/2.48+.5)*(ny-1)+400,(X/2+.5)*(nx-1)+400],order=1,mode='nearest')
    ang=np.arctan2(Y,X);puck=-.022*np.exp(-(D/.05)**2)+.006*np.sin(ang*31+4*np.sin(ang*3)+2.5*np.sin(ang*7+1))*(.55+.45*np.sin(ang*4+2))*np.exp(-((D-.08)/.07)**2)
    f=M(Roughness=.85,Sheen_Weight=.18,Sheen_Roughness=.5,Specular_IOR_Level=.2)
    tc=f.n('TexCoord');mp=f.n('Mapping');mp.inputs['Scale'].default_value=(1/.028,1/.0215,1);mp.inputs['Rotation'].default_value[2]=.05;f.l(tc.outputs['Object'],mp.inputs[0])
    k=f.img('knit.png',True);f.l(mp.outputs[0],k.inputs[0]);f.bump(k.outputs[0],.9,.011)
    r=f.n('MixRGB');r.inputs[1].default_value=lin('#4d86ad');r.inputs[2].default_value=lin('#a3d0ec');f.l(k.outputs[0],r.inputs[0]);f.l(r.outputs[0],f.b.inputs['Base Color'])
    grid(X,Y,fold(X,Y)+puck,f)
    U,V=np.meshgrid(np.linspace(0,1,nx),np.linspace(0,1,ny));X=(U-.5)*2.0;Y=(V-.5)*2.48
    c=M(Roughness=.40,Specular_IOR_Level=.38,Anisotropic=.4);t=c.img('st_col.png');c.l(t.outputs[0],c.b.inputs['Base Color']);c.l(t.outputs[1],c.b.inputs['Alpha']);c.l(t.outputs[0],c.b.inputs['Specular Tint'])
    h=c.img('st_h.png',True);c.bump(h.outputs[0],1.0,.05)
    edge=np.clip(nd.distance_transform_edt(A2>.5)/500/.02,0,1)
    grid(X,Y,fold(X,Y)-.012+.030*np.sqrt(1-(1-edge)**2)+.055*H2,c,U,V)
    # ---- stray fibres
    fz=[]
    for _ in range(2600):
        x,y=rng.uniform(-1.9,1.9),rng.uniform(-1.9,1.8);a=rng.uniform(0,6.28);L_=rng.uniform(.02,.055);b=rng.normal()*1.6
        inside=abs(x)<1 and abs(y)<1.24 and A2[int((y/2.48+.5)*(ny-1)),int((x/2+.5)*(nx-1))]>.5
        if inside: continue
        pts=[]
        for q in np.linspace(0,1,6):
            aa=a+b*q;x+=L_/6*math.cos(aa);y+=L_/6*math.sin(aa);pts.append((x,y,fold(x,y)+.004+.016*math.sin(math.pi*q)))
        fz.append(pts)
    fm=M(Base_Color=lin('#b5daf0'),Roughness=.7);tube(fz,.0007,fm,0)
    world('studio',.24,1.2);light((-4.0,3.0,2.7),(0,0,0),1.1,410,(1,.97,.93));light((4,-2.5,3.5),(0,0,0),3.5,105,(.9,.95,1));light((1.5,4.5,1.6),(0,0,0),1.0,60,(1,1,1))
    cam((.42,-2.75,4.75),(.03,-.03,0),67,1600,1300,5.0,(0,-.15,.05),math.radians(6))
elif which in('poster','poster2'):   # poster2: room for the player, floodlights on masts
    Z=np.load('ballmesh.npz');n,m=Z['shape'];p=Z['p'];d=Z['d'];kk=Z['k'];P0=Z['P']
    groove=np.exp(-(d/.013)**2);soft=np.exp(-(d/.06)**2);r_=1-.020*groove-.012*soft
    q=p*r_[:,None]
    cols=np.tile(np.array(lin('#f7f5f0')),(len(p),1))
    ring=[i for i in range(12) if .3<P0[i][2]<.9];ring.sort(key=lambda i:math.atan2(P0[i][1],P0[i][0]))
    for i in range(12):
        c_='#6b1128' if (i in ring and ring.index(i)%2==0) or (i not in ring and P0[i][2]<.3) else '#8fc6ea'
        if P0[i][2]>.9: continue
        cols[kk==i+1]=lin(c_)
    cols[:,:3]*=(1-.75*np.exp(-(d/.0075)**2))[:,None]
    sh=lambda a:a.reshape(n,m)
    e=M(Roughness=.34,Coat_Weight=.12,Coat_Roughness=.3,Specular_IOR_Level=.32)
    me=grid(sh(q[:,0]),sh(q[:,1]),sh(q[:,2]),e,sh(p[:,0])*.5+.5,sh(p[:,1])*.5+.5)
    at=me.data.color_attributes.new('c','FLOAT_COLOR','POINT');at.data.foreach_set('color',cols.astype(np.float32).ravel())
    fr=me.data.attributes.new('front','FLOAT','POINT');fr.data.foreach_set('value',(p[:,2]>.2).astype(np.float32))
    va=e.n('VertexColor');va.layer_name='c';fa=e.n('Attribute');fa.attribute_name='front'
    # crest printed on the front: local x,y in -1..1 -> decal square
    uv=e.n('TexCoord');mp=e.n('Mapping');mp.vector_type='POINT';w_=.615;mp.inputs['Scale'].default_value=(1/w_,1/w_,1);mp.inputs['Location'].default_value=(.5-.5/w_,.5-.5/w_,0)
    e.l(uv.outputs['UV'],mp.inputs[0]);dc=e.img('decal.png');dc.extension='CLIP';e.l(mp.outputs[0],dc.inputs[0])
    mu=e.n('Math',operation='MULTIPLY');e.l(dc.outputs[1],mu.inputs[0]);e.l(fa.outputs['Fac'],mu.inputs[1])
    mx=e.n('MixRGB');e.l(mu.outputs[0],mx.inputs[0]);e.l(va.outputs[0],mx.inputs[1]);e.l(dc.outputs[0],mx.inputs[2]);e.l(mx.outputs[0],e.b.inputs['Base Color'])
    vo=e.n('TexVoronoi');vo.inputs['Scale'].default_value=62;e.l(uv.outputs['Object'],vo.inputs['Vector']);bp=e.bump(vo.outputs['Distance'],.10,.010)
    ns=e.n('TexNoise');ns.inputs['Scale'].default_value=7;ns.inputs['Detail'].default_value=9;e.l(uv.outputs['Object'],ns.inputs['Vector'])
    rr=e.n('MapRange');rr.inputs['From Min'].default_value=.35;rr.inputs['From Max'].default_value=.7;rr.inputs['To Min'].default_value=.26;rr.inputs['To Max'].default_value=.48;e.l(ns.outputs[0],rr.inputs[0]);e.l(rr.outputs[0],e.b.inputs['Roughness'])
    me.rotation_mode='XYZ';me.rotation_euler=(math.radians(90-5),0,0);me.location=(0,0,.93)
    from mathutils import Matrix
    me.matrix_world=Matrix.Translation((0,0,.93))@Matrix.Rotation(math.radians(6),4,'Y')@Matrix.Rotation(math.radians(84),4,'X')@Matrix.Rotation(math.radians(0),4,'Z')
    # ---- turf
    g=M(Roughness=.45,Specular_IOR_Level=.35,Subsurface_Weight=0)
    geo=g.n('NewGeometry');oi=g.n('ObjectInfo');sp=g.n('SeparateXYZ');g.l(geo.outputs['Position'],sp.inputs[0])
    va=g.n('VertexColor');va.layer_name='c'
    # chalk line: arc of the centre circle passing just behind the ball
    vd=g.n('VectorMath',operation='DISTANCE');vd.inputs[1].default_value=(0,83,0);cb=g.n('CombineXYZ');g.l(sp.outputs[0],cb.inputs[0]);g.l(sp.outputs[1],cb.inputs[1]);g.l(cb.outputs[0],vd.inputs[0])
    sb=g.n('Math',operation='SUBTRACT');g.l(vd.outputs['Value'],sb.inputs[0]);sb.inputs[1].default_value=82.6;ab=g.n('Math',operation='ABSOLUTE');g.l(sb.outputs[0],ab.inputs[0])
    nn=g.n('TexNoise');nn.inputs['Scale'].default_value=5;g.l(geo.outputs['Position'],nn.inputs['Vector']);ad=g.n('Math',operation='MULTIPLY_ADD');g.l(nn.outputs[0],ad.inputs[0]);ad.inputs[1].default_value=.30;g.l(ab.outputs[0],ad.inputs[2])
    lt=g.n('Math',operation='LESS_THAN');g.l(ad.outputs[0],lt.inputs[0]);lt.inputs[1].default_value=.62
    mx=g.n('MixRGB');g.l(lt.outputs[0],mx.inputs[0]);g.l(va.outputs[0],mx.inputs[1]);mx.inputs[2].default_value=(.8,.8,.77,1);g.l(mx.outputs[0],g.b.inputs['Base Color'])
    tr=g.n('BsdfTranslucent');g.l(mx.outputs[0],tr.inputs[0]);ms_=g.n('MixShader');ms_.inputs[0].default_value=.32;out=next(x for x in g.t.nodes if x.type=='OUTPUT_MATERIAL');g.l(g.b.outputs[0],ms_.inputs[1]);g.l(tr.outputs[0],ms_.inputs[2]);g.l(ms_.outputs[0],out.inputs[0])
    def patch(N,seed,k=1):
        R_=np.random.default_rng(seed);x=R_.uniform(-1,1,N);y=R_.uniform(-1,1,N);h=R_.normal(.27,.055,N).clip(.12,.42)*k;a=R_.uniform(0,6.283,N);b=(R_.beta(2,3,N)*.32);w=R_.uniform(.008,.014,N);seg=5
        vs=np.zeros((N,seg*2,3));tw=a+1.57+R_.normal(0,.4,N)
        for j in range(seg):
            t=j/(seg-1);cx=x+np.cos(a)*b*t*t;cy=y+np.sin(a)*b*t*t;cz=h*t*(1-.25*(b/.32)*t);ww=w*(1-t**2.2)+.0008
            for s_,o_ in((-1,0),(1,1)): vs[:,j*2+o_]=np.stack([cx+s_*np.cos(tw)*ww,cy+s_*np.sin(tw)*ww,cz],-1)
        f=[];base=np.arange(N)*seg*2
        fs=np.concatenate([np.stack([base+j*2,base+j*2+1,base+j*2+3,base+j*2+2],-1) for j in range(seg-1)])
        me_=bpy.data.meshes.new('gr');me_.from_pydata(vs.reshape(-1,3).tolist(),[],fs.tolist())
        A_,B_,C_=[np.array(lin(z)) for z in('#2c5a1e','#5f8f2c','#8a8f45')]
        mixv=R_.random(N)[:,None];cc=A_*(1-mixv)+B_*mixv;dry=R_.random(N)<.05;cc[dry]=C_
        cc=np.repeat(cc[:,None],seg*2,1);cc[...,:3]*=np.repeat(np.linspace(.35,1.1,seg),2)[None,:,None]
        at=me_.color_attributes.new('c','FLOAT_COLOR','POINT');at.data.foreach_set('color',cc.astype(np.float32).ravel());me_.materials.append(g.m);me_.shade_smooth();return me_
    PT=[patch(5200,i) for i in range(4)];PF=[patch(1500,9+i,1.05) for i in range(3)]
    for iy in range(-4,30):
        half=2+int((iy+5)*.55)
        for ix in range(-half,half+1):
            o=bpy.data.objects.new('t',(PT if iy<8 else PF)[rng.integers(0,4 if iy<8 else 3)]);sc.collection.objects.link(o);o.location=(ix*2+rng.uniform(-.1,.1),iy*2,0);o.rotation_euler[2]=rng.integers(0,4)*math.pi/2
    so=M(Base_Color=lin('#1a2410'),Roughness=1);bpy.ops.mesh.primitive_plane_add(size=400,location=(0,150,0));bpy.context.object.data.materials.append(so.m)
    # ---- stadium at night, far out of focus
    def em(c_,s_):
        k_=M();k_.b.inputs['Emission Color'].default_value=lin(c_);k_.b.inputs['Emission Strength'].default_value=s_;k_.b.inputs['Base Color'].default_value=(0,0,0,1);return k_
    fl=em('#d6ecff',70);far=em('#ffd9c0',9);bl=em('#9ccbe8',9)
    def dot(x,y,z,r,mat):
        o=bpy.data.objects.new('d',DM[mat]);sc.collection.objects.link(o);o.location=(x,y,z);o.scale=(r,r,r)
    DM={}
    for nm,mt in(('f',fl),('w',far),('b',bl)):
        bpy.ops.mesh.primitive_uv_sphere_add(radius=1,segments=12,ring_count=6,location=(0,-90,0));o=bpy.context.object;o.data.materials.append(mt.m);DM[nm]=o.data
    for sx in(-1,1):
        for a in range(8):
            for b in range(3 if which=='poster' else 4):
                if which=='poster': dot(sx*(9.6+a*.98),92,11.9+b*.86+a*.07,.12,'f')
                else: dot(sx*(12.6+a*.92),92,32.6+b*.92+a*.10,.13,'f')
    for _ in range(900):
        x=rng.uniform(-34,34);z=rng.beta(1.3,2.2)*8+1.8;dot(x,95,z,rng.uniform(.03,.10),'w' if rng.random()<.6 else 'b')
    st=M(Base_Color=lin('#3a0c17'),Roughness=1);bpy.ops.mesh.primitive_cube_add(size=1,location=(0,99,5));o=bpy.context.object;o.scale=(120,6,10.5);o.data.materials.append(st.m)
    if which=='poster2':
        mt=M(Base_Color=lin('#1a0308'),Roughness=1)
        for sx in(-1,1):
            for x,y_,z,a_,b_ in((15.4,94,16,.42,32),(15.8,93.2,34.1,8.6,4.3)):
                bpy.ops.mesh.primitive_cube_add(size=1,location=(sx*x,y_,z));o=bpy.context.object;o.scale=(a_,.4,b_);o.rotation_euler[1]=-sx*.1 if a_>1 else 0;o.data.materials.append(mt.m)
    w=bpy.data.worlds.new('w');sc.world=w;w.use_nodes=True;N_=w.node_tree.nodes;Lk=w.node_tree.links;bg=next(x for x in N_ if x.type=='BACKGROUND')
    tcw=N_.new('ShaderNodeTexCoord');sx_=N_.new('ShaderNodeSeparateXYZ');rp=N_.new('ShaderNodeValToRGB');Lk.new(tcw.outputs['Generated'],sx_.inputs[0]);Lk.new(sx_.outputs[2],rp.inputs[0]);Lk.new(rp.outputs[0],bg.inputs[0])
    el=rp.color_ramp.elements;el[0].position=0;el[0].color=lin('#a3243f');el[1].position=.42;el[1].color=lin('#3d0815');z_=el.new(.17);z_.color=lin('#74142b');bg.inputs[1].default_value=1.0
    light((-6.5,-5.0,6.5),(0,0,.9),4.0,740,(1,.985,.96));light((6.5,7,5),(0,0,1),1.6,1500,(.80,.90,1));light((-7,8,5.5),(0,0,1),1.6,1500,(.86,.93,1));light((3.5,-9,1.8),(0,0,1),4,150,(.88,.94,1))
    cam((0,-8.35,1.35),(0,0,1.35),70,2100,2970);cc=sc.camera.data;cc.shift_y=.128;cc.dof.use_dof=True;cc.dof.focus_distance=7.45;cc.dof.aperture_fstop=1.0;cc.dof.aperture_blades=0
    if which=='poster2': cc.lens=60;cc.shift_y=.165
elif which=='pin':
    # wool
    n=500;X,Y=np.meshgrid(np.linspace(-6,6,n),np.linspace(-6,6,n));Z=.10*np.sin(.7*X+.5*Y)+.05*np.sin(1.3*Y-.8*X)-.12
    f=M(Roughness=.95,Sheen_Weight=.12,Specular_IOR_Level=.15);tc=f.n('TexCoord');mp=f.n('Mapping');mp.inputs['Rotation'].default_value[2]=.7;f.l(tc.outputs['Object'],mp.inputs[0])
    a=f.n('TexWave',bands_direction='X');a.inputs['Scale'].default_value=17;a.inputs['Distortion'].default_value=1.2;a.inputs['Detail Scale'].default_value=6
    b=f.n('TexWave',bands_direction='Y');b.inputs['Scale'].default_value=17;b.inputs['Distortion'].default_value=1.2;b.inputs['Detail Scale'].default_value=6
    m=f.n('Math',operation='MAXIMUM')
    for q in(a,b): f.l(mp.outputs[0],q.inputs['Vector'])
    f.l(a.outputs['Fac'],m.inputs[0]);f.l(b.outputs['Fac'],m.inputs[1]);bp=f.bump(m.outputs[0],.8,.03)
    ns=f.n('TexNoise');ns.inputs['Scale'].default_value=60;f.l(tc.outputs['Object'],ns.inputs['Vector']);f.bump(ns.outputs[0],.35,.02,bp)
    r=f.n('MixRGB');r.inputs[1].default_value=lin('#0a2a20');r.inputs[2].default_value=lin('#17503d');f.l(m.outputs[0],r.inputs[0]);f.l(r.outputs[0],f.b.inputs['Base Color'])
    grid(X,Y,Z,f)
    from PIL import Image
    from scipy import ndimage as nd
    H=np.asarray(Image.open('pin_h.png'),np.float32)/65535;N=900;H2=nd.zoom(H,N/H.shape[0],order=1)[::-1]
    # polar disc so the rim is truly round
    rr=np.concatenate([np.linspace(0,.976,620),np.linspace(.977,1,24)]);th=np.linspace(0,2*np.pi,1000)
    T,Rr=np.meshgrid(th,rr);X=Rr*np.cos(T);Y=Rr*np.sin(T)
    hz=nd.map_coordinates(H2,[(Y*.976+1)/2*(N-1),(X*.976+1)/2*(N-1)],order=1,mode='nearest')
    dome=.10*(1-Rr**2);Z=dome+.016*hz
    edge=np.clip((Rr-.977)/.023,0,1);Z=Z-.06*(1-np.sqrt(np.clip(1-edge**2,0,1)))
    e=M(Roughness=.24,Coat_Weight=1.0,Coat_Roughness=.03);co=e.img('pin_col.png');me=e.img('pin_metal.png',True)
    g=e.n('MixRGB');g.inputs[2].default_value=(.93,.62,.24,1);e.l(me.outputs[0],g.inputs[0]);e.l(co.outputs[0],g.inputs[1]);e.l(g.outputs[0],e.b.inputs['Base Color']);e.l(me.outputs[0],e.b.inputs['Metallic'])
    inv=e.n('Math',operation='SUBTRACT');inv.inputs[0].default_value=1;e.l(me.outputs[0],inv.inputs[1]);e.l(inv.outputs[0],e.b.inputs['Coat Weight'])
    s=.488*2   # art radius -> disc radius
    s2=.976
    ns=e.n('TexNoise');ns.inputs['Scale'].default_value=5;e.bump(ns.outputs[0],.04,.05)
    top=grid(X,Y,Z,e,X*s2/2+.5,Y*s2/2+.5)
    gm=M(Base_Color=(.93,.62,.24,1),Metallic=1,Roughness=.2)
    zz=np.linspace(-.03,-.17,8);T,ZZ=np.meshgrid(th,zz);grid(np.cos(T)*1.0,np.sin(T)*1.0,ZZ,gm)
    for o in sc.collection.objects:
        if o!=sc.collection.objects[0] and o.type=='MESH': o.location.z=.14
    world('interior',.42,2.0);light((-4.6,1.2,3.6),(0,0,0),2.2,112,(1,.96,.9));light((4,2.5,2.2),(0,0,0),1.6,50,(.9,.95,1))
    cam((.3,-2.9,3.9),(0,-.03,.1),64,1600,1300,2.6,(0,-.25,.2),math.radians(-9))
elif which=='sign':
    w,h,ly,c=letter();k=.01;x0=-6
    ink=M(Base_Color=lin('#141313'),Roughness=.55,Specular_IOR_Level=.25);red=M(Base_Color=lin('#e3321f'),Roughness=.5,Specular_IOR_Level=.25)
    for i,(q,p) in enumerate(ly):
        d=.42 if i<4 else .12
        curve(p,red if q==c[1] else ink,d,.012,(x0,-.06-d/2,0),k,y0=h)
    wall=M(Base_Color=lin('#d9d5cc'),Roughness=.9);tc=wall.n('TexCoord')
    n1=wall.n('TexNoise');n1.inputs['Scale'].default_value=.5;n1.inputs['Detail'].default_value=12;n1.inputs['Roughness'].default_value=.68
    n2=wall.n('TexNoise');n2.inputs['Scale'].default_value=14;n2.inputs['Detail'].default_value=10;n2.inputs['Roughness'].default_value=.75
    vo=wall.n('TexVoronoi');vo.inputs['Scale'].default_value=3.2
    for q in(n1,n2,vo): wall.l(tc.outputs['Object'],q.inputs['Vector'])
    r=wall.n('ValToRGB');r.color_ramp.elements[0].position=.3;r.color_ramp.elements[0].color=lin('#bdb8ae');r.color_ramp.elements[1].position=.7;r.color_ramp.elements[1].color=lin('#e6e3dc');wall.l(n1.outputs['Fac'],r.inputs[0]);wall.l(r.outputs[0],wall.b.inputs['Base Color'])
    b=wall.bump(n2.outputs['Fac'],.35,.05)
    pit=wall.n('ValToRGB');pit.color_ramp.elements[0].position=.0;pit.color_ramp.elements[1].position=.085;wall.l(vo.outputs['Distance'],pit.inputs[0]);wall.bump(pit.outputs[0],.6,.05,b)
    # poured-concrete panels with real joints
    for ix in range(-4,5):
        for iz in range(-2,4):
            bpy.ops.mesh.primitive_cube_add(size=1,location=(ix*5.2+1.7,.25,iz*4.6+.8));o=bpy.context.object;o.scale=(5.165,.5,4.565);bpy.ops.object.transform_apply(location=False,scale=True)
            m=o.modifiers.new('b','BEVEL');m.width=.02;m.segments=3;o.data.materials.append(wall.m)
    world('courtyard',.35,.5);light((-7,-8.5,13),(0,0,0),.009,3.3,(1,.93,.82),'SUN')
    cam((-7.2,-13.8,-.9),(-.55,0,2.75),40,1600,1300)
elif which=='pennant':
    w,h,ly,_=pennant();k=.0025
    W=lambda x,z:.085*np.sin(2.6*x+.5+.35*z)*(.35+.65*(-z)/3.1)+.03*np.sin(5.2*x-1.2*z)+.03*np.sin(1.4*z)
    top,bot=60,1290
    hw=lambda y:400*(1-np.clip((y-top)/(bot-top),0,1)**2.7)
    ys=np.linspace(top,bot-1.2,520);u=np.linspace(-1,1,320);UU,YY=np.meshgrid(u,ys);XX=UU*np.maximum(hw(YY)-1.2,.2)
    px=XX*k;pz=-(YY-top)*k
    s=M(Roughness=.45,Specular_IOR_Level=.3,Anisotropic=.6);t=s.img('pennant_col.png');s.l(t.outputs[0],s.b.inputs['Base Color'])
    tc=s.n('TexCoord');wv=s.n('TexWave',bands_direction='DIAGONAL');wv.inputs['Scale'].default_value=60;s.l(tc.outputs['UV'],wv.inputs['Vector']);s.bump(wv.outputs['Fac'],.12,.004)
    o=grid(px,W(px,pz)*-1,pz,s,(XX+450)/900,1-YY/1340)
    # bullion fringe
    gold=M(Base_Color=lin('#e0a81c'),Roughness=.38,Metallic=.35,Sheen_Weight=.3)
    st=[]
    yy=np.linspace(top+6,bot-1,2000);arc=np.r_[0,np.cumsum(np.hypot(np.diff(yy),np.diff(hw(yy))))];tt=np.interp(np.arange(0,arc[-1],3.1),arc,yy)
    for side in(-1,1):
        for y in tt:
            x=hw(y)*k*side;z=-(y-top)*k;dy=(hw(y+1)-hw(y-1))/2;nx,nz=1,dy  # outward
            l=math.hypot(nx,nz);nx,nz=nx/l,-abs(nz)/l;L_=.17*(1+rng.normal()*.04);j=rng.normal(size=2)*.012
            p=[]
            for q in np.linspace(0,1,7):
                g=q*q*.05
                X_=x+side*nx*L_*q+j[0]*q;Z_=z+nz*L_*q-g
                p.append((X_,-W(x,z)+j[1]*q-.004,Z_))
            st.append(p)
    for a in np.linspace(-.6,.6,15):   # close the fringe round the tip
        z=-(bot-3-top)*k;L_=.17*(1+rng.normal()*.04);st.append([(math.sin(a)*L_*q+a*.008,-.02-.004,z-math.cos(a)*L_*q-q*q*.03) for q in np.linspace(0,1,7)])
    tube(st,.0056,gold,1)
    # rod, finials, twisted cord
    br=M(Base_Color=(.78,.5,.2,1),Metallic=1,Roughness=.22)
    tube([[(-1.13,-.02,.03),(1.13,-.02,.03)]],.034,br)
    for sx in(-1,1):
        bpy.ops.mesh.primitive_uv_sphere_add(radius=.062,location=(sx*1.17,-.02,.03),segments=48,ring_count=24);q=bpy.context.object;q.data.shade_smooth();q.data.materials.append(br.m)
    blk=M(Base_Color=lin('#1a1712'),Roughness=.6,Sheen_Weight=.5)
    for ph,mm in((0,gold),(math.pi,blk)):
        ps=[]
        for sx in(-1,1):
            A=np.array([sx*1.07,-.02,.05]);B=np.array([0,-.02,.98]);n=420
            for_=[]
            for i in range(n):
                q=i/(n-1);c=A+(B-A)*q;c[2]-=.05*math.sin(math.pi*q);a=ph+q*85;d=(B-A)/np.linalg.norm(B-A);n1=np.array([d[2],0,-d[0]])
                for_.append(tuple(c+.0125*(math.cos(a)*n1+math.sin(a)*np.array([0,1,0]))))
            ps.append(for_)
        tube(ps,.0135,mm,3)
    tube([[(0,.2,.97),(0,-.09,.97)]],.022,br)
    wall=M(Base_Color=lin('#26211b'),Roughness=.8);tc=wall.n('TexCoord');n2=wall.n('TexNoise');n2.inputs['Scale'].default_value=5;n2.inputs['Detail'].default_value=12;wall.l(tc.outputs['Object'],n2.inputs['Vector']);wall.bump(n2.outputs['Fac'],.25,.04)
    bpy.ops.mesh.primitive_plane_add(size=30,location=(0,.2,0),rotation=(math.pi/2,0,0));bpy.context.object.data.materials.append(wall.m)
    world('studio',.22,.8);light((-3.2,-3.4,2.2),(0,0,-1.1),1.1,260,(1,.94,.84));light((3.5,-3,-1),(0,0,-1.3),2.5,45,(.9,.95,1))
    cam((1.15,-7.5,-1.25),(.02,0,-1.1),57,1600,1700)
if which=='crest2': sc.view_settings.exposure=.28
sc.render.image_settings.file_format='PNG';sc.render.filepath=os.path.abspath(f'r_{which}.png');bpy.ops.render.render(write_still=True)
