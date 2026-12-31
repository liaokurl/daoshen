const fs=require('fs'),vm=require('vm'),assert=require('assert');
let NOW=Date.UTC(2026,11,31,2,0);const P={},msgs=[],rows=[];
const props={getProperty:k=>k in P?P[k]:null,setProperty:(k,v)=>{P[k]=String(v)},deleteProperty:k=>{delete P[k]}};
class D extends Date{constructor(...a){a.length?super(...a):super(NOW)} static now(){return NOW}}
const sh={appendRow:r=>rows.push(r),getLastRow:()=>1};
const c={Date:D,console,Math,JSON,PropertiesService:{getScriptProperties:()=>props},SpreadsheetApp:{getActive:()=>({getSheetByName:()=>sh,insertSheet:()=>sh})},Utilities:{formatDate:()=>'',getUuid:()=>'x'},UrlFetchApp:{fetch:(u,o)=>({getResponseCode:()=>200,getContentText:()=>'{}'})},LockService:{},ContentService:{MimeType:{},createTextOutput:t=>({setMimeType:()=>t})},HtmlService:{},unescape,encodeURIComponent};
vm.createContext(c);vm.runInContext(fs.readFileSync(process.argv[2] || "tradingview/webhook.gs",'utf8')+'\n;notify_=(t,b)=>{__m.push(t)};',Object.assign(c,{__m:msgs}));
const B='SOP-斜率跟隨',ID='a'.repeat(32),st=()=>JSON.parse(P.paper||'{"books":{}}'),clr=()=>{delete P.paper};
const beat=(m,v=0,e=0)=>{NOW+=30000;return c.pcBeat_({pc:ID,m,v,e,d:0},NOW)};
// 預設＝原本
assert.equal(c.strat_().m,'12');assert(c.strat_().sop&&c.strat_().pull&&!c.strat_().weak);
beat('');assert.equal(c.strat_().m,'12');beat('9');beat('21');assert.equal(c.strat_().m,'12');
c.pcBeat_({pc:'b'.repeat(32),m:'3'},NOW);assert.equal(c.strat_().m,'12','別台電腦不能改');
const exp={'1':[1,0,0],'2':[0,1,0],'3':[1,0,1],'12':[1,1,0],'13':[1,0,1],'23':[0,1,1],'123':[1,1,1]};
for(const m in exp){clr();beat(m);const s=c.strat_();assert.deepEqual([+s.sop,+s.pull,+s.weak],exp[m],m);
 c.paperOrder_('SOP',1,39000,'t',false,.15);assert.equal(!!st().books[B],!!exp[m][0],'sop '+m);assert(st().books['SOP-180'],'對照帳照跑');
 clr();c.paperPullReal_(1,39000,'p',.3);assert.equal(!!st().books[B],!!exp[m][1],'pull '+m);
 if(exp[m][1]){assert.equal(st().books[B].trail,180);assert.equal(st().orders[0].k,'2');}}
// 策略3 出場
function bars(ers,cl,{m='3',v=1,e=39010,side=1}={}){clr();beat(m);c.paperOrder_('SOP',side,39000,'t',false,.15);beat(m,v,e);const t0=NOW;
 c.paperFollowBar_(cl[0],39500,38500,.1,t0-60000);assert(!st().books[B].weakN,'進場那根不算');
 let n=0;for(let i=0;i<ers.length;i++){NOW+=300000;c.paperFollowBar_(cl[i],39500,38500,ers[i],NOW);n++;if(!st().books[B])return n}return 0}
assert.equal(bars([.15,.15,.15],[39050,39050,39050]),3);
assert.equal(bars([.15,.15,.15],[39050,39050,39029]),0,'比真實成本只賺19點不走');
assert.equal(bars([.15,.15,.15,.1],[39050,39050,39020,39030]),4,'賺夠了才走');
assert.equal(bars([.15,.15,.25,.15,.15,.1],Array(6).fill(39100)),6,'斜率回來重新算');
assert.equal(bars([.3,.3,.3,.3],Array(4).fill(39200)),0,'斜率還在繼續抱');
assert.equal(bars([.1,.1,.1,.1],Array(4).fill(39200),{m:'12'}),0,'沒選3不走');
assert.equal(bars([.1,.1,.1],Array(3).fill(38950),{side:-1,v:-1,e:38995}),3,'空單');
assert.equal(bars([.1,.1,.1],Array(3).fill(39025),{v:0,e:0}),3,'沒真單用模擬價');
// 出場單會進 orders；已改跟斜率的不受影響
let o=st().orders.filter(x=>x.book===B).pop();assert.equal(o.act,'close');
clr();beat('123');c.paperOrder_('SOP',1,39000,'t',false,.15);let s=st();s.books[B].follow=true;P.paper=JSON.stringify(s);
for(let i=0;i<4;i++){NOW+=300000;c.paperFollowBar_(39400,39500,38500,.15,NOW)}assert(st().books[B],'350 後照跟斜率');
// 反向：沒選1時，拉回單不會被 SOP 訊號反手
clr();beat('2');c.paperPullReal_(1,39000,'p',.3);c.paperOrder_('SOP',-1,38950,'t',false,.15);assert.equal(st().books[B].side,1);
const v=c.paperView_();assert.equal(v.strat,'2');console.log('刀神端全部通過',c.paperStatus_(st().books,39010)[B].text);
beat('123');console.log(c.paperStatus_(st().books,39010)[B].text);
