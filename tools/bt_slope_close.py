
from bt_slope import *
from bisect import bisect_right
def run2(hold='ce',trail=180,cl=0,cat=0,start=None):
    """cl=0 碰到就停；cl=1/3/12 用 5/15/60 分K 收盤判斷；cat=盤中碰到就出的保險停損（離移動停損線再多幾點）"""
    T=[];pos=None
    def close(i,px,why):
        nonlocal pos
        T.append(dict(t=pos['t'],x=B[i][0],s=pos['s'],e=pos['e'],px=px,pnl=(px-pos['e'])*pos['s']-5,why=why,re=False,mae=pos['mae'],i0=pos['i'],i1=i));pos=None
    for i in range(24,N):
        t,o,h,l,c,k,j=B[i]
        if pos:
            s=pos['s'];pos['mae']=min(pos['mae'],(l-pos['e']) if s>0 else (pos['e']-h))
            if pos['f']: st=pos['e']+5*s
            else: st=pos['b']-s*trail
            barend=cl and ((j+1)%cl==0 or i+1==N or B[i+1][5]!=k)
            hard=st if (not cl or pos['f']) else (st-s*cat if cat else None)
            if hard is not None and (l<=hard if s>0 else h>=hard): close(i,min(o,hard) if s>0 else max(o,hard),'保本' if pos['f'] else '停損')
            elif cl and not pos['f'] and barend and (c<=st if s>0 else c>=st): close(i,c,'收盤停損')
            else:
                pos['b']=max(pos['b'],h) if s>0 else min(pos['b'],l)
                if (pos['b']-pos['e'])*s>=350: pos['f']=True
        f=FL[i];cp=CE[i-1];ce=CE[i]
        if pos and pos['s']!=Z[i] and (f or hold):
            if not (hold=='ce' and ce==pos['s']): close(i,c,'反翻')
        if pos and pos['f']:
            s=pos['s'];pos['n']=pos['n']+1 if ER[i]<.1 else 0
            if pos['n']>=3: close(i,c,'斜率平')
            elif (c<LO[i] if s>0 else c>UP[i]): close(i,c,'破通道')
        sig=f if f and ce==f else ce if ce!=cp and cp and Z[i]==ce else 0
        if sig and (pos is None or pos['s']!=sig) and .1<=ER[i]<.2:
            if pos: close(i,c,'反手')
            pos=dict(s=sig,e=c,b=c,f=False,n=0,t=t,i=i,mae=0)
    return T
def sh(n,T):
    q=pk=m=0
    for x in T: q+=x['pnl'];pk=max(pk,q);m=min(m,q-pk)
    P=[x['pnl'] for x in T];mid=dt.datetime(2026,10,29)
    print(f"{n:<26}{len(P):>4} 勝{sum(p>0 for p in P)/len(P):.0%} {q:>+6.0f} 回落{m:>+6.0f} 去3大{q-sum(sorted(P)[-3:]):>+6.0f} 單筆最慘{min(P):>+5.0f} 抱{sum(x['i1']-x['i0'] for x in T)/len(T)*5/60:.1f}h 前/後{sum(x['pnl'] for x in T if x['t']<mid):+.0f}/{sum(x['pnl'] for x in T if x['t']>=mid):+.0f} 12月{sum(x['pnl'] for x in T if x['t'].month==12):+.0f}")
if __name__=='__main__':
    sh('現行',run2(None));sh('先抱著',run2())
    for h,hn in((None,'現行'),('ce','先抱著')):
        for c,cn in((1,'5分收'),(3,'15分收'),(12,'60分收')):
            for cat in(0,200,400): sh(f'{hn} {cn} 保險+{cat}',run2(h,180,c,cat))
    for tr in(250,300,400,500,800): sh(f'先抱著 碰到停{tr}',run2('ce',tr))
    for tr in(120,150): sh(f'先抱著 5分收{tr}',run2('ce',tr,1,200))
