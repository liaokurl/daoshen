from bt_slope import *
from bt_chase import sh
def run4(line='mid',er=.1,erhi=9,trail=120,maxn=1,base=True,conf=False,maxage=999,cool=1,own=False):
    """有斜率+帶狀/吊燈同向時，空手就在通道線等拉回。每段帶狀最多 maxn 次。
       斜率：這段帶狀翻向後效率曾 >= er 且現在 >= er（用前一根，不偷看）
       conf: 碰線後，收盤還在通道內(沒破下軌)且收回線上才用收盤價進； own: 只做拉回單"""
    T=[];pos=None;cnt=0;zi=0;lx=-99
    def close(i,px,why):
        nonlocal pos,lx
        T.append(dict(t=pos['t'],x=B[i][0],s=pos['s'],e=pos['e'],px=px,pnl=(px-pos['e'])*pos['s']-5,why=why,k=pos['k'],re=False));lx=i;pos=None
    for i in range(26,N):
        t,o,h,l,c,_,_=B[i];new=False
        if FL[i-1]: cnt=0;zi=i-1
        s=Z[i-1]
        if pos is None and s and CE[i-1]==s and cnt<maxn and i-zi<=maxage and i-lx>=cool and er<=ER[i-1]<erhi:
            u,d=UP[i-1],LO[i-1];lv=(u+d)/2 if line=='mid' else (u if s>0 else d) if line=='up' else (d if s>0 else u)
            away=(o>lv if s>0 else o<lv)      # 要從外面拉回來碰線
            if away and (l<=lv if s>0 else h>=lv):
                if not conf: pos=dict(s=s,e=lv,b=lv,f=False,n=0,t=t,k='拉回',tr=trail);new=True;cnt+=1
                elif (c>=lv if s>0 else c<=lv): pos=dict(s=s,e=c,b=c,f=False,n=0,t=t,k='拉回',tr=trail);new=2;cnt+=1
        if pos and new!=2:
            s=pos['s'];st=pos['e']+5*s if pos['f'] else pos['b']-s*pos['tr']
            if (l<=st if s>0 else h>=st): close(i,st if new else (min(o,st) if s>0 else max(o,st)),'停損')
            elif not new:
                pos['b']=max(pos['b'],h) if s>0 else min(pos['b'],l)
                if (pos['b']-pos['e'])*s>=350: pos['f']=True
        f=FL[i];cp=CE[i-1];ce=CE[i]
        if pos and pos['s']!=Z[i] and ce!=pos['s']: close(i,c,'反向')
        if pos and pos['f']:
            s=pos['s'];pos['n']=pos['n']+1 if ER[i]<.1 else 0
            if pos['n']>=3: close(i,c,'斜率平')
            elif (c<LO[i] if s>0 else c>UP[i]): close(i,c,'破通道')
        if own: continue
        sig=f if f and ce==f else ce if ce!=cp and cp and Z[i]==ce else 0
        if sig and (pos is None or pos['s']!=sig) and .1<=ER[i]<.2:
            if pos: close(i,c,'反手')
            pos=dict(s=sig,e=c,b=c,f=False,n=0,t=t,k='原本',tr=180)
    return T
if __name__=='__main__':
    for own in(False,True):
        print('== 只看拉回單' if own else '== 原本＋拉回')
        for ln in('up','mid','lo'):
            for er in(.1,.2,.3): 
                for tr in(120,180): sh(f'{ln} 效率≥{er} 停{tr} 1次',run4(ln,er,trail=tr,own=own))
    print('== 次數/確認')
    for ln in('up','mid'):
        for m in(2,3,99): sh(f'{ln} ≥.2 停120 {m}次',run4(ln,.2,maxn=m))
        for er in(.1,.2,.3): sh(f'{ln} ≥{er} 收回才進',run4(ln,er,conf=True))
        for er in(.1,.2,.3): sh(f'{ln} ≥{er} 收回 停180',run4(ln,er,conf=True,trail=180))
