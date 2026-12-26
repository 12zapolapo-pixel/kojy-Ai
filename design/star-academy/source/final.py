import sys,os;sys.path.insert(0,'src')
from logos import *
os.makedirs('fin',exist_ok=True)
w,H,ly,c=armband('cairo');CL,SK,WH=c
print('name height',ly[-1][1].box())
n='star-academy-crest'
emit('fin',n,(w,H,ly,c))
sil=union(ly[0][1],[p for q,p in ly if q==CL][-4])
emit('fin',n+'-on-dark',(w,H,[(WH,offset(sil,13))]+ly,c))
emit('fin',n+'-black',(w,H,[('#111111' if q==CL else '#FFFFFF',p) for q,p in ly],c))
emit('fin',n+'-small',small('armband'))
z=lambda f,st:open(f'fin/{n}{f}.svg').read().replace('<svg ',f'<svg style="{st}" ')
h='<body style="margin:0;display:grid;grid-template-columns:900px 500px 400px"><div style="padding:30px;background:#fff;grid-row:span 2">'+z('','width:840px')+'</div><div style="background:#17130E;padding:40px">'+z('-on-dark','width:380px')+'</div><div style="padding:30px;background:#fff">'+z('-black','width:320px')+'</div><div style="padding:30px;background:#fff">'+z('','width:200px')+z('','width:96px;margin:0 20px')+z('','width:48px')+'</div><div style="padding:30px;background:#fff">'+z('-small','width:120px')+z('-small','width:32px;margin-left:20px')+'</div>'
open('t.html','w').write('<meta charset=utf8>'+h)
