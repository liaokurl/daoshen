from bt_slope import *
def run3(chase=.2,ctrail=180,pull=None,win=24,pmax=9,wash=0,ptrail=180,only=False,slip=0,fill='line'):
    """chase: 直接進的效率上限；超過 .2 的單用 ctrail 停損
       pull: 追價被跳過後掛單等拉回 'up'上軌 'mid'中線 'lo'下軌，win 根內有效
       wash: 剛出場 n 根內同方向再翻回，不管效率都進"""
    T=[];pos=None;pend=None;last=None
    def close(i,px,why):
        nonlocal pos,last
        T.append(dict(t=pos['t'],x=B[i][0],s=pos['s'],e=pos['e'],px=px,pnl=(px-pos['e'])*pos['s']-5,why=why,k=pos['k'],re=False));last=(i,pos['s']);pos=None
    for i in range(25,N):
        t,o,h,l,c,_,_=B[i];new=False
        if pos is None and pend:
            s,i0=pend
            if i-i0>win or Z[i-1]!=s or CE[i-1]!=s: pend=None
            else:
                u,d=UP[i-1],LO[i-1];lv=(u+d)/2 if pull=='mid' else (u if s>0 else d) if pull=='up' else (d if s>0 else u)
                if (l<=lv if s>0 else h>=lv):
                    e=min(o,lv) if s>0 else max(o,lv);e=(c if fill=='close' else e)+s*slip;pos=dict(s=s,e=e,b=e,f=False,n=0,t=t,k='拉回',tr=ptrail);pend=None;new=2 if fill=='close' else 1
        if pos and new!=2:
            s=pos['s'];st=pos['e']+5*s if pos['f'] else pos['b']-s*pos['tr']
            if (l<=st if s>0 else h>=st): close(i,st if new else (min(o,st) if s>0 else max(o,st)),'停損')
            elif not new:      # 進場那根不更新最高，避免偷看
                pos['b']=max(pos['b'],h) if s>0 else min(pos['b'],l)
                if (pos['b']-pos['e'])*s>=350: pos['f']=True
        f=FL[i];cp=CE[i-1];ce=CE[i]
        if pos and pos['s']!=Z[i] and ce!=pos['s']: close(i,c,'反向')
        if pos and pos['f']:
            s=pos['s'];pos['n']=pos['n']+1 if ER[i]<.1 else 0
            if pos['n']>=3: close(i,c,'斜率平')
            elif (c<LO[i] if s>0 else c>UP[i]): close(i,c,'破通道')
        sig=f if f and ce==f else ce if ce!=cp and cp and Z[i]==ce else 0
        if sig and (pos is None or pos['s']!=sig) and ER[i]>=.1:
            r=wash and last and i-last[0]<=wash and last[1]==sig
            if ER[i]<chase or r:
                if pos: close(i,c,'反手')
                hi=ER[i]>=.2;pos=dict(s=sig,e=c,b=c,f=False,n=0,t=t,k='追價' if hi else '原本',tr=ctrail if hi else 180);pend=None
            elif pull and ER[i]<pmax and pos is None: pend=(sig,i)
    return T
def sh(n,T):
    q=pk=m=0;mid=dt.datetime(2026,10,29)
    for x in T: q+=x['pnl'];pk=max(pk,q);m=min(m,q-pk)
    P=[x['pnl'] for x in T];X=[x['pnl'] for x in T if x['k']!='原本'];mo=[round(sum(x['pnl'] for x in T if x['t'].month==k)) for k in(9,10,11,12)]
    print(f"{n:<20}{len(P):>4}筆 勝{sum(p>0 for p in P)/len(P):.0%} {q:>+6.0f} 回落{m:>+6.0f} 去3大{q-sum(sorted(P)[-3:]):>+6.0f} {mo}"+(f" 新增{len(X)}筆 勝{sum(p>0 for p in X)/len(X):.0%} {sum(X):+.0f} 均{sum(X)/len(X):+.0f} 去最大{sum(X)-max(X):+.0f}" if X else ''))
if __name__=='__main__':
    sh('現在(先抱著)',run3())
    for c in(.22,.25,.3,.35,.4,.5,9): sh(f'效率<{c}',run3(c))
    for c in(.3,.35,9):
        for tr in(80,120): sh(f'效率<{c} 停{tr}',run3(c,tr))
    for w in(3,6,12): sh(f'洗出{w*5}分內翻回',run3(wash=w))
    for p in('up','mid','lo'):
        for w in(6,12,24): sh(f'拉回{p} {w*5}分內',run3(pull=p,win=w))
    for p in('up','mid','lo'):
        for tr in(100,250): sh(f'拉回{p} 60分 停{tr}',run3(pull=p,win=12,ptrail=tr))
    for p in('up','mid'): sh(f'拉回{p} 60分 效率<.35',run3(pull=p,win=12,pmax=.35))
