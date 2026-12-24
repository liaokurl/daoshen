import json,glob,datetime as dt
R={}
for f in sorted(glob.glob('data/ticks/*.json')):
    for s in json.load(open(f)).get('tmf5',[]):
        R.setdefault((s['start'],s['type']),{})[s['contract']]=s
key=sorted(R,key=lambda k:(k[0],0 if k[1]=='D' else 1))
B=[];front=None;H5=300
for k in key:
    m=R[k]; c=max(m,key=lambda x:sum(b[4] or 0 for b in m[x]['bars'] if b))
    if front and c<front: c=front if front in m else c
    if front and c!=front and front in m:      # 換月：前面的K棒平移價差
        a=[b for b in m[front]['bars'] if b][0][0]; z=[b for b in m[c]['bars'] if b][0][0]; g=z-a
        for b in B: b[1]+=g;b[2]+=g;b[3]+=g;b[4]+=g
    front=c
    y=dt.datetime.strptime(k[0],'%Y%m%d')+(dt.timedelta(hours=8,minutes=45) if k[1]=='D' else dt.timedelta(hours=15))
    last=None
    for i,b in enumerate(m[c]['bars']):
        if b: last=b[3]; B.append([y+dt.timedelta(minutes=5*i),*map(float,b[:4]),k,i])
        
N=len(B);C=[b[4] for b in B]
def wma(a): n=len(a); return sum(x*(j+1) for j,x in enumerate(a))/(n*(n+1)/2)
UP=[None]*N;LO=[None]*N;ER=[None]*N
for i in range(N):
    if i>=23: UP[i]=wma([b[2] for b in B[i-23:i+1]]);LO[i]=wma([b[3] for b in B[i-23:i+1]])
    if i>=24:
        s=sum(abs(C[j]-C[j-1]) for j in range(i-23,i+1)); ER[i]=abs(C[i]-C[i-24])/s if s else 0
# 帶狀
Z=[0]*N;FL=[0]*N;d=p=cn=0
for i in range(23,N):
    r=1 if C[i]>UP[i] else -1 if C[i]<LO[i] else 0
    if r and r!=d: cn=cn+1 if r==p else 1; p=r
    elif r: p=cn=0
    if p and cn>=2: d=p;p=cn=0;FL[i]=d
    Z[i]=d
# 60分吊燈
hb=[];endi=[]
for i,b in enumerate(B):
    q=(b[5],b[6]//12)
    if not hb or hb[-1]['q']!=q: hb.append(dict(q=q,h=b[2],l=b[3],c=b[4]));endi.append(i)
    else: x=hb[-1];x['h']=max(x['h'],b[2]);x['l']=min(x['l'],b[3]);x['c']=b[4];endi[-1]=i
CE=[0]*N;atr=None;acc=[];ls=ss=None;dd=0;ev={}
for i,x in enumerate(hb):
    if i:
        pc=hb[i-1]['c'];tr=max(x['h']-x['l'],abs(x['h']-pc),abs(x['l']-pc))
        if atr is None:
            acc.append(tr)
            if len(acc)==22: atr=sum(acc)/22
        else: atr=(tr+21*atr)/22
    if atr is None or i<21: continue
    w=[y['c'] for y in hb[i-21:i+1]];l=max(w)-3*atr;s=min(w)+3*atr;pl=l if ls is None else ls;ps=s if ss is None else ss
    if hb[i-1]['c']>pl:l=max(l,pl)
    if hb[i-1]['c']<ps:s=min(s,ps)
    c=x['c'];dd=1 if c>ps else -1 if c<pl else dd or (1 if c>=(l+s)/2 else -1);ls,ss=l,s;ev[endi[i]]=dd
cur=0
for i in range(N):
    cur=ev.get(i,cur);CE[i]=cur
def run(hold=None,re=0,remax=9,chase=.2,trail=180,ceexit=True,start=0,end=N):
    T=[];pos=None;lastx=None
    def close(i,px,why):
        nonlocal pos,lastx
        T.append(dict(t=pos['t'],x=B[i][0],s=pos['s'],e=pos['e'],px=px,pnl=(px-pos['e'])*pos['s']-5,why=why,re=pos['re']));lastx=(i,pos['s'],why);pos=None
    for i in range(24,N):
        t,o,h,l,c,_,_=B[i]
        if pos:
            s=pos['s'];st=pos['e']+5*s if pos['f'] else pos['b']-s*trail
            if (l<=st if s>0 else h>=st): close(i,min(o,st) if s>0 else max(o,st),'保本' if pos['f'] else '停損')
            else:
                pos['b']=max(pos['b'],h) if s>0 else min(pos['b'],l)
                if (pos['b']-pos['e'])*s>=350: pos['f']=True
        f=FL[i]; ce_prev=CE[i-1]; ce=CE[i]
        if pos and pos['s']!=Z[i] and (f or hold):
            s=pos['s']; keep=False
            if hold=='ce': keep=ce==s
            if hold=='er': keep=(ER[i]<.1) if f else True
            if hold=='er_ce': keep=ce==s and ((ER[i]<.1) if f else True)
            if not keep: close(i,c,'帶狀反翻' if f else '吊燈也反')
        if pos and pos['f']:
            s=pos['s'];pos['n']=pos['n']+1 if ER[i]<.1 else 0
            if pos['n']>=3: close(i,c,'斜率平')
            elif (c<LO[i] if s>0 else c>UP[i]): close(i,c,'破通道')
        # 進場：帶狀翻向，或吊燈剛轉而帶狀已同向
        sig=f if f and ce==f else ce if ce!=ce_prev and ce_prev and Z[i]==ce else 0
        if sig and (pos is None or pos['s']!=sig) and ER[i]>=.1:
            r=re and lastx and i-lastx[0]<=re and lastx[1]==sig and lastx[2]=='帶狀反翻' and ER[i]<remax
            if ER[i]<chase or r:
                if pos: close(i,c,'反手')
                pos=dict(s=sig,e=c,b=c,f=False,n=0,t=t,re=bool(r and ER[i]>=chase))
    return T
def show(n,T):
    q=pk=mdd=0
    for x in T: q+=x['pnl'];pk=max(pk,q);mdd=min(mdd,q-pk)
    P=[x['pnl'] for x in T];mid=dt.datetime(2026,10,29);top=sum(sorted(P)[-3:])
    r=[x['pnl'] for x in T if x['re']]
    mo={}
    for x in T: mo[x['t'].month]=mo.get(x['t'].month,0)+x['pnl']
    print(f"{n:<22}{len(P):>4}筆 勝{sum(p>0 for p in P)/len(P):.0%} {q:>+7.0f} 回落{mdd:>+6.0f} 去掉最大3筆{q-top:>+6.0f}",{k:round(v) for k,v in mo.items()},f"再進{len(r)}筆{sum(r):+.0f}" if r else '')
if __name__=='__main__':
    print(B[0][0],B[-1][0],N)
    b=run();show('現行',b)
    show('A 吊燈同向就不出',run('ce'));show('B 反翻但斜率平不出',run('er'));show('C A+B 都符合才不出',run('er_ce'))
    for w in (3,6,12): show(f'D {w*5}分內翻回,不限追價',run(re=w)); 
    show('D 15分內翻回,<0.35',run(re=3,remax=.35)); show('E 不限追價',run(chase=9)); show('E 追價<0.35',run(chase=.35))
    show('A+移停250',run('ce',trail=250));show('現行+移停250',run(trail=250))
    import collections
    x=[y for y in b if y['why']=='帶狀反翻'];print('現行因反翻出場',len(x),round(sum(y['pnl'] for y in x)))
    for y in b[-6:]: print(y['t'],y['x'],y['s'],y['e'],y['px'],round(y['pnl']),y['why'])
