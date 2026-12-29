import sys; sys.path.insert(0,'tools')  # 在 repo 根目錄跑
from bt_chase import *
print(B[0][0],B[-1][0],N,[k for k in key if k[0]>='20261222'])
def adj(T,ex):  # 出場再滑 ex 點
    return [dict(x,pnl=x['pnl']-ex) for x in T]
print('== 進場滑0'); sh('不做拉回',run3())
W=(3,4,6,8,9,10,12,15,18,24,36)
for w in W: sh(f'等{w*5}分',run3(pull='up',win=w,ptrail=120))
print('== 進出各滑5（拉回進場滑5、所有出場滑5、原本進場滑5）')
def real(w,tr=120,sl=5):
    T=run3(pull='up' if w else None,win=w or 1,ptrail=tr,slip=sl); return [dict(x,pnl=x['pnl']-(sl if x['k']=='拉回' else 2*sl)) for x in T]
sh('不做拉回',real(0))
for w in W: sh(f'等{w*5}分',real(w))
print('== 滑10'); 
for w in (0,6,9,12,18,24): sh(f'等{w*5}分',real(w,sl=10))
print('== 5分收盤才進，滑5')
for w in (6,9,12,18,24):
    sh(f'等{w*5}分',adj(run3(pull='up',win=w,ptrail=120,slip=5,fill='close'),5))
print('== 停180 滑5')
for w in (6,12,18): sh(f'等{w*5}分',real(w,180))
a=real(6);b=real(12); ka={(x['t'],x['s'],x['k']) for x in a}; kb={(x['t'],x['s'],x['k']) for x in b}
n=[x for x in b if (x['t'],x['s'],x['k']) not in ka]; m=[x for x in a if (x['t'],x['s'],x['k']) not in kb]
print('60多出的',len(n),round(sum(x['pnl'] for x in n)),'勝',sum(x['pnl']>0 for x in n),sorted(round(x['pnl']) for x in n)); print('60少掉的',len(m),round(sum(x['pnl'] for x in m)))
for x in n[-6:]: print(x['t'],x['s'],round(x['e']),round(x['px']),round(x['pnl']),x['k'],x['why'])
mid=dt.datetime(2026,10,29)
for w in(0,6,9,12,18): 
    T=real(w);print(w*5,'前半',round(sum(x['pnl'] for x in T if x['t']<mid)),'後半',round(sum(x['pnl'] for x in T if x['t']>=mid)))
def wk(T):
    s=m=0
    for x in T: s=s+1 if x['pnl']<0 else 0;m=max(m,s)
    return m
print('連虧',{w*5:wk(real(w)) for w in(0,6,12)})
