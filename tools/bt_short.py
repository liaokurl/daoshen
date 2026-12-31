"""短打回測：固定停利／斜率變差就獲利了結（12/31 使用者問）。現行＝先抱著＋30分內拉回上緣停120。進出各滑 slip 點。"""
from bt_slope import *
def run5(tp=None,er=None,ern=1,minp=0,lock=None,win=6,pull=True,slip=5,ptrail=180,follow=350,trail=180,sop=True):
    """tp 固定停利點；er 效率低於此值連 ern 根且獲利≥minp 就出；lock=(賺a點, 停利縮成b點)；follow 賺多少改跟斜率"""
    T=[];pos=None;pend=None
    def close(i,px,why,lim=False):
        nonlocal pos
        s=pos['s'];px=px-(0 if lim else s*slip)
        T.append(dict(t=pos['t'],x=B[i][0],s=s,e=pos['e'],px=px,pnl=(px-pos['e'])*s-5,why=why,k=pos['k'],mfe=max(0,(pos['b']-pos['e'])*s),re=False));pos=None
    def op(s,px,i,k,tr): return dict(s=s,e=px+s*slip,b=px+s*slip,f=False,n=0,m=0,t=B[i][0],k=k,tr=tr)
    for i in range(25,N):
        t,o,h,l,c,_,_=B[i];new=False
        if pos is None and pend:
            s,i0=pend
            if i-i0>win or Z[i-1]!=s or CE[i-1]!=s: pend=None
            else:
                lv=UP[i-1] if s>0 else LO[i-1]
                if (l<=lv if s>0 else h>=lv): pos=op(s,min(o,lv) if s>0 else max(o,lv),i,'拉回',ptrail);pend=None;new=True
        if pos:
            s=pos['s'];g=(pos['b']-pos['e'])*s;tr=pos['tr']
            if lock and g>=lock[0]: tr=min(tr,lock[1])
            st=pos['e']+5*s if pos['f'] else pos['b']-s*tr
            if (l<=st if s>0 else h>=st): close(i,st if new else (min(o,st) if s>0 else max(o,st)),'停損')
            elif not new:
                if tp and (h>=pos['e']+tp if s>0 else l<=pos['e']-tp):
                    lv=pos['e']+s*tp;close(i,max(o,lv) if s>0 else min(o,lv),'停利',False)
                    T[-1]['mfe']=max(T[-1]['mfe'],tp)
                else:
                    pos['b']=max(pos['b'],h) if s>0 else min(pos['b'],l)
                    if (pos['b']-pos['e'])*s>=follow: pos['f']=True
        f=FL[i];cp=CE[i-1];ce=CE[i]
        if pos and pos['s']!=Z[i] and ce!=pos['s']: close(i,c,'反向')
        if pos and er and not pos['f']:
            pos['m']=pos['m']+1 if ER[i]<er else 0
            if pos['m']>=ern and (c-pos['e'])*pos['s']>=minp: close(i,c,'斜率變差')
        if pos and pos['f']:
            s=pos['s'];pos['n']=pos['n']+1 if ER[i]<.1 else 0
            if pos['n']>=3: close(i,c,'斜率平')
            elif (c<LO[i] if s>0 else c>UP[i]): close(i,c,'破通道')
        sig=f if f and ce==f else ce if ce!=cp and cp and Z[i]==ce else 0
        if sig and (pos is None or pos['s']!=sig) and ER[i]>=.1:
            if ER[i]<.2:
                if not sop: continue
                if pos: close(i,c,'反手')
                pos=op(sig,c,i,'原本',trail);pend=None
            elif pull and pos is None: pend=(sig,i)
    return T
def sh(n,T):
    q=pk=m=0;L=ml=0
    for x in T:
        q+=x['pnl'];pk=max(pk,q);m=min(m,q-pk);L=L+1 if x['pnl']<=0 else 0;ml=max(ml,L)
    P=[x['pnl'] for x in T];W=[p for p in P if p>0];X=[p for p in P if p<=0]
    mo=[round(sum(x['pnl'] for x in T if x['t'].month==k)) for k in(9,10,11,12)];d15=round(sum(x['pnl'] for x in T if x['t']>=dt.datetime(2026,12,14)))
    print(f"{n:<24}{len(P):>4}筆 勝{len(W)/len(P):.0%} 均賺{sum(W)/len(W):.0f}/均賠{sum(X)/len(X):.0f} {q:>+6.0f} 回落{m:>+6.0f} 連虧{ml} 去3大{q-sum(sorted(P)[-3:]):>+6.0f} 月{mo} 12/14起{d15:+d}")
if __name__=='__main__':
    print(B[0][0],B[-1][0],N);b=run5();sh('現行',b)
    for a in(50,80,100,150,200,250,300,400): sh(f'停利{a}',run5(tp=a))
    for e in(.1,.15,.2):
        for n in(1,3):
            for p in(5,50,100): sh(f'效率<{e}連{n}根 賺≥{p}出',run5(er=e,ern=n,minp=p))
    for a,z in((100,100),(150,100),(200,100),(200,120),(200,60),(250,100)): sh(f'賺{a}後停利縮{z}',run5(lock=(a,z)))
    for w in(200,250): sh(f'賺{w}就改跟斜率',run5(follow=w))
    print('--停利+停損縮');
    for a,tr in((200,100),(200,120),(150,100)): sh(f'停利{a} 停損{tr}',run5(tp=a,trail=tr,ptrail=tr))
    print('--最高曾賺分布')
    for nm,lo,hi in(('9月',9,9),('10月',10,10),('11月',11,11),('12月',12,12)):
        M=[x['mfe'] for x in b if lo<=x['t'].month<=hi];print(nm,len(M),{k:sum(v>=k for v in M) for k in(50,100,200,350,500)})
    P=sorted((x['pnl'],x['t'].strftime('%m/%d %H:%M')) for x in b)[-8:];print(P)
    D={}
    for x in B: k=x[5];D.setdefault(k,[-9e9,9e9]);D[k][0]=max(D[k][0],x[2]);D[k][1]=min(D[k][1],x[3])
    for mm in(9,10,11,12):
        for ty in sorted({k[1] for k in D}):
            v=sorted(z[0]-z[1] for k,z in D.items() if int(k[0][4:6])==mm and k[1]==ty)
            if v: print(mm,ty,len(v),'中位振幅',round(v[len(v)//2]))
    for s0 in(0,10): 
        print('slip',s0);sh('現行',run5(slip=s0));sh('停利200',run5(tp=200,slip=s0));sh('賺200後縮100',run5(lock=(200,100),slip=s0));sh('效率<.1 賺≥50',run5(er=.1,minp=50,slip=s0))
