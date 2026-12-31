// 刀神×葵哥：即時行情中繼站＋TradingView 快訊接收器（貼到 Google 試算表的 Apps Script）
// 1. App 按「更新」→ 這裡向 Yahoo 抓台指期近一／微型台指近一分K → 回傳給 App（瀏覽器不能直接讀 Yahoo）
// 2. TradingView 快訊 → Webhook → 存進「快訊」工作表 → App 讀取最新 20 則
// 密碼存在「指令碼屬性」（專案設定 → 指令碼屬性），程式裡不放密碼；換新版程式時整份覆蓋就好，不用再複製貼上
const SECRETS_ = PropertiesService.getScriptProperties();
const KEY = SECRETS_.getProperty('KEY') || '請換成你自己的一串密碼';   // TradingView Webhook 網址要帶 ?key=這串，避免別人亂送
const SHEET = '快訊';
const SYMBOLS = { 'WTX&': 1, 'WTM&': 1 };   // 只允許這兩個代號，避免被拿去當萬用代理

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.action === 'chart') return chart_(p.symbol || 'WTX&');
  if (p.action === 'paper') {
    let pc = null; if (p.pc) { try { pc = pcBeat_(p, Date.now()); } catch (err) { console.warn('電腦回報失敗：' + err); } }
    const v = paperView_(); if (pc) v.pcWatch = pc; return json_(v);
  }
  if (p.action === 'pcack') return pcAckPage_(p);
  if (p.action === 'tvbars') return json_({ bars: JSON.parse(PropertiesService.getScriptProperties().getProperty('tvbars') || '[]').slice(-15), tvLast: Number(PropertiesService.getScriptProperties().getProperty('tvLast') || 0), tvBad: Number(PropertiesService.getScriptProperties().getProperty('tvBad') || 0) });
  if (p.action === 'nlog') return json_(nlogView_(Math.min(100, Number(p.limit) || 40)));
  if (p.action === 'review') return json_(reviewStats_(Number(p.days) || 28));
  if (p.action === 'reviewsend' && p.key === KEY) { weeklyReview_(); return json_({ ok: true }); }
  if (p.action === 'papertest' && p.key === KEY) return json_(paperTest_());
  if (p.action === 'charts') return json_({ WTX: chartData_('WTX&'), WTM: chartData_('WTM&'), at: new Date().toISOString() });
  return signals_(p);
}

// TradingView 的 Webhook 只等 3 秒，超過就顯示「發送失敗 request took too long」。
// 所以這裡只做一件事：把快訊丟進佇列就立刻回覆；寫試算表、判斷、推 Telegram 都交給每分鐘的 monitor（postDrain_）處理。
function doPost(e) {
  if (!e || !e.parameter || e.parameter.key !== KEY) return ContentService.createTextOutput('forbidden');
  const body = e.postData ? String(e.postData.contents || '') : '';
  const at = Date.now();
  SECRETS_.setProperty('q_' + at + '_' + Math.floor(Math.random() * 1e6), JSON.stringify({ t: at, b: body.slice(0, 8000) }));
  return ContentService.createTextOutput('ok');
}

/** 佇列裡的快訊照到達順序處理（monitor 每分鐘呼叫；已在鎖裡，不會兩則同時改狀態） */
function postDrain_() {
  const all = SECRETS_.getProperties();
  const keys = Object.keys(all).filter(k => k.indexOf('q_') === 0).sort();
  keys.forEach(k => {
    try { const it = JSON.parse(all[k]); postHandle_(it.b, it.t); } catch (err) { console.warn('快訊處理失敗：' + err); }
    SECRETS_.deleteProperty(k);
  });
  return keys.length;
}

// 傑哥通道原始數值：TradingView 快訊每根 5 分K 收盤傳「傑哥通道|時間|收盤|plot_0|plot_1|…」，存到「傑哥通道」分頁（不進快訊分頁、不推播），之後拿來回測真正的通道
function jgChannelPost_(body, at) {
  const parts = String(body).split('|').map(x => x.trim());
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName('傑哥通道');
  if (!sh) { sh = ss.insertSheet('傑哥通道'); sh.appendRow(['收到時間', 'K棒時間', '收盤', 'plot_0', 'plot_1', 'plot_2', 'plot_3', 'plot_4', 'plot_5', 'plot_6', 'plot_7', 'plot_8', 'plot_9']); }
  const num = x => { const v = Number(String(x).replace(/,/g, '')); return isFinite(v) ? v : (x || ''); };
  sh.appendRow([new Date(at || Date.now()), parts[1] || ''].concat(parts.slice(2, 13).map(num)));
}
function postHandle_(body, at) {
  if (/^\s*刀神行情\|/.test(body || '')) { try { tvBarPost_(body); } catch (err) { console.warn('TV 行情處理失敗：' + err); } return; }
  if (/^\s*傑哥通道\|/.test(body || '')) { try { jgChannelPost_(body, at); } catch (err) { console.warn('傑哥通道紀錄失敗：' + err); } return; }
  sheet_().appendRow([new Date(at || Date.now()), body]);
  if (plutusKind_(body)) { try { plutusPost_(body, at); } catch (err) { console.warn('Plutus 快訊處理失敗：' + err); } return; }
  try { sniperPost_(body); } catch (err) { console.warn('狙擊快訊處理失敗：' + err); }
  // TradingView 快訊（狙擊、傑哥…）也轉寄 Email；取樣器的資料不寄
  // 狙擊快訊只拿來做「雙重確認」，不另外轉發，避免通知太多
  if (body && body.indexOf('戰神通道') < 0 && !sniperSide_(body) && !/狙擊|Sniper/.test(body)) notify_('TradingView 快訊｜' + body.slice(0, 60), body, 'bell', 4);
}

// ===== 12/21 TradingView 即時 1 分K（TMF1!）：指標「刀神行情推送」每根收盤傳「刀神行情|開盤時間ms|開|高|低|收」 =====
// 存最近 150 根，監控時蓋在 Yahoo 的資料上（Yahoo 會延遲、偶爾回舊快取）；TV 斷掉就自動只用 Yahoo
const TV_KEEP = 150;
function tvBarPost_(body) {
  const x = String(body).split('|').map(v => Number(String(v).replace(/,/g, '').trim()));
  const t = x[1], o = x[2], h = x[3], l = x[4], c = x[5];
  if (!(t > 1e12) || ![o, h, l, c].every(v => isFinite(v) && v > 0)) return;
  const P = PropertiesService.getScriptProperties();
  // 12/22：微台一跳 1 點，出現小數＝圖表是平均K（Heikin Ashi）之類的換算值，不是真實價格 → 整批不用
  if (![o, h, l, c].every(v => Math.abs(v - Math.round(v)) < 1e-6)) { P.setProperty('tvBad', String(Date.now())); P.deleteProperty('tvbars'); P.deleteProperty('tvLast'); return; }
  const a = JSON.parse(P.getProperty('tvbars') || '[]');
  const m = Math.round(t / 60000), i = a.findIndex(r => r[0] === m), row = [m, o, h, l, c];
  if (i >= 0) a[i] = row; else a.push(row);
  a.sort((p, q) => p[0] - q[0]);
  P.setProperty('tvbars', JSON.stringify(a.slice(-TV_KEEP)));
  P.setProperty('tvLast', String(Date.now()));
}
/** 真實時間 → Yahoo 標的時間（跟 fixYahoo_ 相反）：夜盤標成「下一個交易日的前一天 15:00 ～ 下一個交易日 05:00」 */
function toYahoo_(ms) {
  const t = tpe_(ms), eve = t.m >= 15 * 60;
  if (!eve && t.m >= 5 * 60 + 5) return ms;
  const start = eve ? t.day : t.day - 86400000;          // 這個夜盤開盤那天
  return isTd_(start) ? ms + (nextTd_(start) - 86400000 - start) : ms;
}
/** 把 TV 的即時 1 分K 合進 Yahoo 的資料（同一分鐘以 TV 為準，Yahoo 還沒有的補在後面） */
function mergeTv_(d) {
  try {
    if (!d || !d.timestamp) return d;
    const P = PropertiesService.getScriptProperties(), tvLast = Number(P.getProperty('tvLast') || 0);
    if (Date.now() - tvLast > 10 * 60000) return d;            // TV 超過 10 分鐘沒送，不用（可能快訊停了）
    const a = JSON.parse(P.getProperty('tvbars') || '[]'); if (!a.length) return d;
    const q = d.indicators.quote[0], idx = {};
    d.timestamp.forEach((ts, i) => { idx[ts] = i; });
    let added = 0;
    a.forEach(r => {
      const ts = Math.round(toYahoo_(r[0] * 60000 + 60000) / 1000);   // Yahoo 標的是分鐘結束
      if (fixYahoo_(ts * 1000 - 60000) + 60000 > Date.now()) return;     // 還沒走完的不用
      const i = idx[ts];
      if (i != null) { q.open[i] = r[1]; q.high[i] = r[2]; q.low[i] = r[3]; q.close[i] = r[4]; }
      else if (!d.timestamp.length || ts > d.timestamp[d.timestamp.length - 1]) {
        d.timestamp.push(ts); q.open.push(r[1]); q.high.push(r[2]); q.low.push(r[3]); q.close.push(r[4]); if (q.volume) q.volume.push(0); idx[ts] = d.timestamp.length - 1; added++;
      }
    });
    d.src = added ? 'tv+' : 'tv';
  } catch (err) { console.warn('合併 TV 行情失敗：' + err); }
  return d;
}

// 12/22：TradingView 會員的快訊最長只能設 1 個月，「刀神行情推送」到期前 3 天發 Telegram 提醒延長（09:00～21:00 發，一個週期一次）。
// 過了到期日還有資料進來＝使用者已延長 → 自動排下一次；用最早可能的延長日（到期前 3 天）起算，寧可早提醒。
const TV_EXP_FIRST = Date.UTC(2027, 0, 21, 7, 36), TV_EXP_DAYS = 30, TV_EXP_WARN = 3, DAY_ = 86400000;   // 12/22 15:36 建立＋30 天
function tvExpiry_(now) {
  const P = PropertiesService.getScriptProperties();
  let st = JSON.parse(P.getProperty('tvExp') || 'null') || { exp: TV_EXP_FIRST, sent: false };
  if (now > st.exp && Number(P.getProperty('tvLast') || 0) > st.exp + 3600000) {
    const next = st.exp - TV_EXP_WARN * DAY_ + TV_EXP_DAYS * DAY_;
    st = { exp: next > now + 10 * DAY_ ? next : now + TV_EXP_DAYS * DAY_, sent: false };
    P.setProperty('tvExp', JSON.stringify(st));
  }
  const hr = new Date(now + 8 * 3600000).getUTCHours();
  if (st.sent || now < st.exp - TV_EXP_WARN * DAY_ || now > st.exp || hr < 9 || hr >= 21) return;
  const title = '⏰ TradingView 快訊快到期了', day = Utilities.formatDate(new Date(st.exp), 'Asia/Taipei', 'MM/dd');
  const msg = '「刀神行情推送」約 ' + day + ' 到期，請延長 1 個月。\nTradingView → 快訊清單 → 刀神行情推送 → 編輯 → 到期日往後延 → 儲存\n沒延的話，刀神會改用 Yahoo 報價，比較慢。';
  const res = telegram_(title, msg);
  if (!res || res.getResponseCode() !== 200) { console.warn('到期提醒沒送出，下一分鐘再試'); return; }
  st.sent = true; P.setProperty('tvExp', JSON.stringify(st));
  nlog_(title, msg, true);
}

function chartData_(symbol, doneOnly) {
  if (!SYMBOLS[symbol]) return { error: 'symbol not allowed' };
  const url = 'https://tw.stock.yahoo.com/_td-stock/api/resource/StockServices.chart;symbol=' + encodeURIComponent(symbol) + '?bkt=&device=desktop&ecma=modern&feature=ecmaModern';
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'accept': 'application/json', 'accept-language': 'zh-TW' } });
  if (res.getResponseCode() !== 200) return { error: 'HTTP ' + res.getResponseCode() };
  const j = JSON.parse(res.getContentText());
  if (doneOnly && j.timestamp) {   // 監控用：拿掉還沒走完的最後 1 分K（時間標的是分鐘結束），收盤才不會提早 1 分鐘算
    const now = Date.now(), q0 = j.indicators.quote[0];
    // 週五夜盤 Yahoo 會把時間標成週日／週一，要先用 fixYahoo_ 拉回來再比，不然整個夜盤都被當成未來丟掉
    let n = j.timestamp.length; while (n > 0 && fixYahoo_(j.timestamp[n - 1] * 1000 - 60000) + 60000 > now) n--;
    j.timestamp = j.timestamp.slice(0, n); ['open', 'high', 'low', 'close', 'volume'].forEach(k => { if (q0[k]) q0[k] = q0[k].slice(0, n); });
  }
  // 只回傳 App 需要的欄位，縮小傳輸量
  return { timestamp: j.timestamp, indicators: { quote: [{ open: j.indicators.quote[0].open, high: j.indicators.quote[0].high, low: j.indicators.quote[0].low, close: j.indicators.quote[0].close, volume: j.indicators.quote[0].volume }] }, meta: { regularMarketPrice: j.meta && j.meta.regularMarketPrice, regularMarketTime: j.meta && j.meta.regularMarketTime }, quote: { price: j.quote && j.quote.price, refreshedTs: j.quote && j.quote.refreshedTs } };
}

function chart_(symbol) { return json_(chartData_(symbol)); }

function signals_(p) {
  const limit = Math.min(100, Number(p.limit) || 20);
  const sh = sheet_();
  const n = sh.getLastRow();
  const count = Math.min(limit, Math.max(0, n - 1));
  const rows = count ? sh.getRange(n - count + 1, 1, count, 2).getValues() : [];
  const items = rows.reverse().map(r => ({ at: r[0] instanceof Date ? r[0].toISOString() : String(r[0]), text: String(r[1]) }));
  return json_({ items: items });
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function sheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(SHEET);
  if (!sh) { sh = ss.insertSheet(SHEET); sh.appendRow(['時間', '內容']); }
  return sh;
}

// 在編輯器選 testChart 按「執行」：第一次會要求授權，之後看執行紀錄有沒有抓到價格
function testChart() {
  const d = chartData_('WTM&');
  Logger.log(d.error || ('微台最新價 ' + d.quote.price + '，分K ' + d.timestamp.length + ' 根'));
}

// ================= 推播（ntfy）：戰神帶狀翻向＋多空主開關轉向 =================
// 每分鐘檢查一次微台 5 分K；帶狀「2 根收在另一側」翻向時推播到手機。
// 設定：把 NTFY_TOPIC 改成你訂閱的主題，然後在編輯器執行一次 setupMonitor。
const NTFY_TOPIC = '請換成你的推播主題';
const APP_URL = 'https://liaokurl.github.io/daoshen/';
const NOTIFY_WARN = false;   // true＝第 1 根收在另一側時也先預警
const NOTIFY_EMAIL = '';      // 也寄 Gmail 的話填你的信箱（留空＝不寄）
const TG_TOKEN = SECRETS_.getProperty('TG_TOKEN') || '';   // Telegram 機器人權杖（@BotFather 給的），存在指令碼屬性 TG_TOKEN；沒設＝不用 Telegram
const TG_CHAT = SECRETS_.getProperty('TG_CHAT') || '-1003815158569';   // 原本群組「Liao 和 車干刀神通知」；要換群組改指令碼屬性 TG_CHAT

function setupMonitor() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'monitor').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('monitor').timeBased().everyMinutes(1).create();
  const props = PropertiesService.getScriptProperties();
  props.deleteProperty('zs');
  props.deleteProperty('ce');
  const seeded = ceSeed_();
  monitor();
  const st = JSON.parse(props.getProperty('ce') || '{}');
  notify_('刀神×葵哥 通知已開啟', '之後「多空主開關（60 分K 吊燈）」轉多／轉空、戰神帶狀翻向都會推播到這裡。\n' + (seeded ? '主開關目前：' + (st.dir > 0 ? '多' : st.dir < 0 ? '空' : '未定') + '（已載入 ' + st.bars.length + ' 根 60 分K）' : '⚠ 讀不到 App 的歷史資料，主開關要等累積 36 根 60 分K 才會開始'), 'white_check_mark', 3);
}

function stopMonitor() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'monitor').forEach(t => ScriptApp.deleteTrigger(t));
}

function testNotify() { notify_('測試｜戰神帶狀翻多', '微台 46,626（11:05 收）\n上軌 46,681／下軌 46,592', 'red_circle', 4); }

// ================= 休市日（12/25）：週末以外的休市日都要列在這裡，每年底照證交所公告加下一年 =================
// 電腦的自動下單程式也讀這份（?action=paper 的 holi），颱風假臨時休市也加在這裡
const HOLI = ['2026-09-25', '2026-09-28', '2026-10-09', '2026-10-26', '2026-12-25',
  '2027-01-01', '2027-02-02', '2027-02-03', '2027-02-04', '2027-02-05', '2027-02-08', '2027-02-09', '2027-02-10', '2027-03-01', '2027-04-05', '2027-04-06',
  '2027-04-30', '2027-06-09', '2027-09-15', '2027-09-28', '2027-10-11', '2027-10-25', '2027-12-24', '2027-12-31'];
/** day＝台北日期當天 00:00 的 UTC 表示（Date.UTC(年,月,日)）：是不是交易日 */
function isTd_(day) { const w = new Date(day).getUTCDay(); return w !== 0 && w !== 6 && HOLI.indexOf(new Date(day).toISOString().slice(0, 10)) < 0; }
function prevTd_(day) { do day -= 86400000; while (!isTd_(day)); return day; }
function nextTd_(day) { do day += 86400000; while (!isTd_(day)); return day; }
/** 台北日期（同上格式）與當天第幾分鐘 */
function tpe_(ms) { const x = ms + 8 * 3600000, day = Math.floor(x / 86400000) * 86400000; return { day: day, m: Math.floor((x - day) / 60000) }; }

/** 台北時間是否在交易時段（含收盤後幾分鐘，讓最後一根能確認）；國定假日不算，凌晨看的是前一天有沒有開盤 */
function inSession_(ms) {
  const t = tpe_(ms || Date.now()), td = isTd_(t.day);
  return (td && t.m >= 8 * 60 + 45 && t.m <= 13 * 60 + 52) || (td && t.m >= 15 * 60) || (t.m <= 5 * 60 + 7 && isTd_(t.day - 86400000));
}

function monitor() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    try { postDrain_(); } catch (err) { console.warn('快訊佇列處理失敗：' + err); }
    try { tvExpiry_(Date.now()); } catch (err) { console.warn('TV 快訊到期提醒失敗：' + err); }   // 放在盤中判斷前面，假日也會提醒
    try { pcWatch_(Date.now()); } catch (err) { console.warn('電腦失聯檢查失敗：' + err); }   // 放在抓行情前面，Yahoo 掛掉也照樣檢查
    try { weeklyMaybe_(); } catch (err) { console.warn('每週復盤失敗：' + err); }   // 週五休市那週也要發
    try { holiFix_(); } catch (err) { console.warn('休市重播清理失敗：' + err); }
    if (!inSession_()) return;
    let d = chartData_('WTM&', true);
    if (d.error) d = { timestamp: [], indicators: { quote: [{ open: [], high: [], low: [], close: [], volume: [] }] } };   // Yahoo 掛了還有 TV
    d = mergeTv_(d);
    if (!d.timestamp.length) return;
    const props = PropertiesService.getScriptProperties();
    try { remindTick_(props); } catch (err) { console.warn('重複提醒失敗：' + err); }
    try { paperTick_(d); } catch (err) { console.warn('模擬交易更新失敗：' + err); }
    try { sigTick_(d); } catch (err) { console.warn('訊號紀錄更新失敗：' + err); }
    try { rollFix_(props); } catch (err) { console.warn('換月處理失敗：' + err); }
    const st = JSON.parse(props.getProperty('zs') || '{"bars":[],"dir":0,"pend":0,"cnt":0,"lastT":0}');
    // 1 分K → 5 分K（Yahoo 時間是分鐘結束）
    const ts = d.timestamp || [], q = d.indicators.quote[0];
    const map = {};
    let lastMin = 0;
    for (let i = 0; i < ts.length; i++) {
      const o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i];
      if ([o, h, l, c].some(v => v == null)) continue;
      const start = ts[i] * 1000 - 60000;
      lastMin = Math.max(lastMin, start);
      const k = Math.floor(start / 300000) * 300000;
      const b = map[k];
      if (!b) map[k] = { t: k, o: o, h: h, l: l, c: c, last: start };
      else { b.h = Math.max(b.h, h); b.l = Math.min(b.l, l); if (start >= b.last) { b.c = c; b.last = start; } }
    }
    // 只用已收完的 5 分K
    const fresh = Object.keys(map).map(k => map[k]).filter(b => b.t + 300000 <= lastMin + 60000).sort((a, b) => a.t - b.t);
    const byT = {};
    st.bars.forEach(b => { byT[b.t] = b; });
    fresh.forEach(b => { byT[b.t] = { t: b.t, h: b.h, l: b.l, c: b.c }; });
    const bars = Object.keys(byT).map(k => byT[k]).sort((a, b) => a.t - b.t).slice(-60);
    const first = st.lastT === 0, fiveQ = fresh.filter(b => b.t > st.lastT);   // 五線用整段新 K 棒（等主開關更新完再算），中間漏掉的也補上
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (b.t <= st.lastT || i < 23) continue;
      const quiet = first || fixYahoo_(b.t) + 300000 < Date.now() - 15 * 60000;   // 補算超過 15 分鐘前的 K 棒：只更新狀態，不補發舊通知
      const win = bars.slice(i - 23, i + 1);
      const up = wma_(win.map(x => x.h), 24), lo = wma_(win.map(x => x.l), 24);
      const raw = b.c > up ? 1 : b.c < lo ? -1 : 0;
      if (raw !== 0 && raw !== st.dir) { st.cnt = raw === st.pend ? st.cnt + 1 : 1; st.pend = raw; }
      else if (raw !== 0 && raw === st.dir) { st.pend = 0; st.cnt = 0; }
      const timeTxt = Utilities.formatDate(new Date(b.t + 300000), 'Asia/Taipei', 'HH:mm');
      if (st.pend && st.cnt >= 2) {
        const was = st.dir;
        st.dir = st.pend; st.pend = 0; st.cnt = 0;
        if (!quiet) { try { paperFlip_(st.dir, b.c); } catch (err) { console.warn('模擬出場失敗：' + err); } }
        props.setProperty('zsFlip', JSON.stringify({ t: b.t + 300000, side: st.dir, px: b.c, ce: (JSON.parse(props.getProperty('ce') || '{}').dir || 0) }));
        const er = effRatio_(bars.slice(0, i + 1).map(x => x.c));
        if (!quiet) {
          sigLog_('傑哥翻向', st.dir, b.c, { zs: st.dir, er: er });
          const title = (er != null && er >= CHASE_ER ? '⛔ 追價別進｜' : '') + entryTitle_(st.dir, b.c), body = entryBody_(st.dir, b.c, timeTxt, up, lo, props, d, b.t + 300000, er);
          notify_(title, body, st.dir > 0 ? 'red_circle' : 'green_circle', 5);
          const ce = JSON.parse(props.getProperty('ce') || '{}').dir || 0;
          if (ce === st.dir && er != null && er < CHASE_ER) entryAlert_(props, st.dir, b.c, body, er);
          else evLog_({ book: 'SOP', act: 'skip', side: st.dir, px: b.c, er: er, why: '傑哥翻' + (st.dir > 0 ? '多' : '空') + '，但' + (ce !== st.dir ? '逆 60 分K 吊燈（吊燈' + (ce > 0 ? '多' : ce < 0 ? '空' : '未定') + '）' : '追價（效率 ' + (er == null ? '?' : er.toFixed(2)) + ' ≥ ' + CHASE_ER + '）') + '，SOP 不成立' });
        }
      } else if (!quiet && NOTIFY_WARN && st.pend && st.cnt === 1) {
        notify_(`預警｜帶狀可能翻${st.pend > 0 ? '多' : '空'}`, `${timeTxt} 第 1 根收在帶狀${st.pend > 0 ? '上方' : '下方'}，再 1 根就翻向\n微台 ${fmt_(b.c)}`, 'warning', 3);
      }
      if (!quiet) { try { paperFollowBar_(b.c, up, lo, effRatio_(bars.slice(0, i + 1).map(x => x.c)), fixYahoo_(b.t) + 300000); } catch (err) { console.warn('斜率跟隨失敗：' + err); } }
      st.lastT = b.t;
    }
    st.bars = bars.slice(-40);
    props.setProperty('zs', JSON.stringify(st));
    try {
      const qq = d.indicators.quote[0], cl = qq.close || [];
      let lastC = null; for (let k = cl.length - 1; k >= 0; k--) if (cl[k] != null) {
        lastC = cl[k]; const nt = fixYahoo_(d.timestamp[k] * 1000), old = JSON.parse(props.getProperty('lastPx') || 'null');
        // 12/21：Yahoo 偶爾回舊的快取資料，時間不准倒退（不然電腦端會誤判「刀神報價停住」）
        if (!old || nt >= old.t) props.setProperty('lastPx', JSON.stringify({ t: nt, c: lastC }));
        break;
      }
      xbTick_(props, fresh.map(b => ({ t: fixYahoo_(b.t), c: b.c })), bars.map(b => ({ t: fixYahoo_(b.t), c: b.c })), lastC);   // 週五夜盤 Yahoo 時間要先拉回
    } catch (err) { console.warn('小賓5/60 失敗：' + err); }
    ceUpdate_(d, props);
    try { paperHoldCheck_(props); } catch (err) { console.warn('抱單檢查失敗：' + err); }
    try { paperPull_(d, props); } catch (err) { console.warn('拉回上緣失敗：' + err); }
    try { paperMid_(props); } catch (err) { console.warn('傑哥中線失敗：' + err); }
    fiveQ.forEach(b => { try { fivePush_(props, b); } catch (err) { console.warn('五線收盤累加失敗：' + err); } });
    try { h30Update_(d, props); } catch (err) { console.warn('30 分K 更新失敗：' + err); }
    try { springMinutes_(d, props); } catch (err) { console.warn('破底翻 5／15 分失敗：' + err); }
  } finally {
    lock.releaseLock();
  }
}

// 追價濾網：近 24 根 5 分K 效率＝淨走幅 ÷ 來回總走幅。回測 9/2～10/30：效率 ≥ 0.2 才翻向的單拿掉後，停利 180 由 −131 → +1,971 點、最大回落 −2,037 → −855
const CHASE_ER = 0.2, CHASE_BARS = 24;
function effRatio_(closes) {
  const n = closes.length; if (n <= CHASE_BARS) return null;
  let s = 0; for (let k = n - CHASE_BARS; k < n; k++) s += Math.abs(closes[k] - closes[k - 1]);
  return s ? Math.abs(closes[n - 1] - closes[n - 1 - CHASE_BARS]) / s : 0;
}
// 📐 斜率（傑哥：通道要有斜率才做、盤整不做）＝翻向前 2 小時的效率。
// 11/16～12/17 SOP-180 模擬單 96 筆：效率 ≥0.1 → 44 筆勝 41%、平均 +100；<0.1 → 52 筆勝 29%、平均 −27。
const SLOPE_ER = 0.1;
function slopeLine_(er) {
  if (er == null) return '';
  return er >= SLOPE_ER
    ? '📐 有斜率 ✅（效率 ' + er.toFixed(2) + '）｜過去這類 44 筆勝 41%、平均 +100 點（10 筆約 6 筆停損是正常的）'
    : '📐 偏平 ⚠️ 盤整味重（效率 ' + er.toFixed(2) + '）｜過去這類 52 筆勝 29%、平均 −27 點';
}
function chaseLine_(er) {
  if (er == null) return '';
  return er >= CHASE_ER
    ? '⛔ 追價：翻向前 2 小時已單邊走（效率 ' + er.toFixed(2) + ' ≥ ' + CHASE_ER + '），回測跳過比較好，這筆不做'
    : '✅ 不是追價（翻向前 2 小時來回震盪，效率 ' + er.toFixed(2) + '）';
}
// ================= 五線（均線加減碼）：獨立策略，只發到原本群組（先觀察） =================
// 2026/11/13 改版：用 15 分K 算、只做 60 分K 吊燈（主開關）方向、新三線才進場、進場一律 1 口。
// 回測 9/2～11/12（每口每次扣 5 點）：166 筆、勝率 31%、+10,467 點、最大回落 −2,826；前半段只 +499，大多來自 11 月趨勢
// SMA 5／10／20／60／120／240，從短到長連續幾條「收盤在線上＋線上揚（收盤 > n 根前收盤）」＝幾線多
// 三線進場 1 口 → 四線加碼到 2 口（最多 2 口）→ 五線／全線提示；收盤破 5MA 減碼 1 口（只剩 1 口續抱）；破 10MA 出清；反向三線反手
// 回測 9/2～11/10（每口每次扣 5 點）：936 筆、勝率 30%、−3,660 點、最大回落 −12,678
const FIVE_LENS = [5, 10, 20, 60, 120, 240], FIVE_KEEP = 260, NOTIFY_FIVE = true, FIVE_VER = 2, FIVE_MS = 900000;   // 15 分K
const FIVE_NAME = ['', '', '', '三線', '四線', '五線', '全線'];
function fiveCount_(C, i, side) {
  let k = 0;
  for (let j = 0; j < FIVE_LENS.length; j++) { const n = FIVE_LENS[j]; let s = 0; for (let x = i - n + 1; x <= i; x++) s += C[x]; const m = s / n, up = C[i] > C[i - n]; if (side > 0 ? C[i] > m && up : C[i] < m && !up) k++; else break; }
  return k;
}
function fiveStep_(pos, C, i, dir) {
  const ev = [], c = C[i], sma = n => { let s = 0; for (let x = i - n + 1; x <= i; x++) s += C[x]; return s / n; };
  const pnlOf = p => p.real + p.lots.reduce((a, e) => a + (c - e) * p.side, 0);
  if (pos) {
    const sd = pos.side;
    if ((sd > 0 && c < sma(10)) || (sd < 0 && c > sma(10))) { ev.push({ k: sd > 0 ? '多單出清' : '空單出清', p: c, pnl: pnlOf(pos), lots: pos.lots.length }); pos = null; }
    else if (!pos.cut && ((sd > 0 && c < sma(5)) || (sd < 0 && c > sma(5)))) {
      pos.cut = true;
      if (pos.lots.length === 2) { const e = pos.lots.pop(); pos.real += (c - e) * sd; ev.push({ k: '減碼', p: c, part: (c - e) * sd }); }
    }
  }
  const up = fiveCount_(C, i, 1), dn = fiveCount_(C, i, -1);
  for (const sd of [1, -1]) {
    const k = sd > 0 ? up : dn, nm = FIVE_NAME[k] + (sd > 0 ? '多' : '空');
    if (k < 3) continue;
    const fresh = fiveCount_(C, i - 1, sd) < 3 && dir === sd;   // 新訊號：上一根還不到三線，而且跟主開關同方向
    if (pos && pos.side !== sd) { if (!fresh) break; ev.push({ k: (pos.side > 0 ? '多單' : '空單') + '出清（反手）', p: c, pnl: pnlOf(pos), lots: pos.lots.length }); pos = null; }
    if (!pos) { if (!fresh) break; pos = { side: sd, lots: [c], lvl: 3, cut: false, real: 0, hinted: k >= 5 }; ev.push({ k: nm + '進場', p: c, lots: 1, side: sd }); if (k >= 5) ev.push({ k: nm + '提示', p: c, side: sd }); }
    else if (k > pos.lvl) {
      if (k >= 4 && pos.lots.length < 2) { pos.lots.push(c); pos.cut = false; ev.push({ k: nm + '加碼', p: c, lots: 2, side: sd }); }
      if (k >= 5 && !pos.hinted) { pos.hinted = true; ev.push({ k: nm + '提示', p: c, side: sd }); }
      pos.lvl = k;
    }
    break;
  }
  return { pos: pos, ev: ev };
}
function fiveSeed_(props) {
  const res = UrlFetchApp.fetch(APP_URL + 'data/bundle.json?t=' + Date.now(), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return null;
  const recs = (JSON.parse(res.getContentText()).tmf5 || []).filter(r => r.complete !== false);
  const b15 = ceSeedBars_(recs, 3, FIVE_MS), b60 = ceSeedBars_(recs);
  if (b15.length < 245 || b60.length < CE_N + 5) return null;
  const d60 = chandelier_(b60).dirs, c = b15.map(x => x.c);
  // 每根 15 分K 收盤時，用已收完的最後一根 60 分K 方向
  let pos = null, j = -1;
  for (let i = 0; i < b15.length; i++) {
    const end = b15[i].t + FIVE_MS;
    while (j + 1 < b60.length && b60[j + 1].t + H <= end) j++;
    if (i >= 241) pos = fiveStep_(pos, c, i, j >= 0 ? d60[j] : 0).pos;   // 用完整歷史默默跑一次，得到目前倉位（不推播）
  }
  const last = b15[b15.length - 1];
  const f5 = { v: FIVE_VER, c: c.slice(-FIVE_KEEP), t: last.t + FIVE_MS - 300000, contract: frontAt_(Date.now()), pos: pos };
  props.setProperty('f5', JSON.stringify(f5));
  return f5;
}
// ================= 小賓5/60：5 分K 的 5MA 與 60MA 交叉 =================
// 盤中「即穿」：用現價當作還沒收完那根的收盤，5MA 一穿過 60MA 就通知；來回穿每次都通知。
// 收K確認：5 分K 收盤後 5MA 真的在另一側才算交叉，再發一則確認（收回去就發「假穿」）。
const XB_KEEP = 80, XB_NAME = '小賓5/60';
function xbSeed_() {
  const res = UrlFetchApp.fetch(APP_URL + 'data/bundle.json?t=' + Date.now(), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return null;
  const b5 = ceSeedBars_(JSON.parse(res.getContentText()).tmf5 || [], 1, 300000);
  if (b5.length < 61) return null;
  const tail = b5.slice(-XB_KEEP);
  return { c: tail.map(x => x.c), t: tail[tail.length - 1].t, side: 0, live: 0, flips: 0, contract: frontAt_(Date.now()) };
}
function xbMa_(c, n, extra) {
  const a = extra == null ? c.slice(-n) : c.slice(-(n - 1)).concat([extra]);
  return a.length < n ? null : a.reduce((x, y) => x + y, 0) / n;
}
/** monitor 每分鐘呼叫：closed＝剛收完的 5 分K（舊到新），px＝現價 */
function xbTick_(props, closed, allBars, px) {
  let xb = JSON.parse(props.getProperty('xb') || 'null');
  if (!xb || !xb.c || Date.now() - xb.t > 4 * 24 * H || xb.contract !== frontAt_(Date.now())) xb = xbSeed_();
  if (!xb) return;
  // 補上種子之後、monitor 已收過的 5 分K（zs 存的最近 40 根）
  allBars.concat(closed).filter(b => b.t > xb.t).sort((a, b) => a.t - b.t).forEach(b => {
    if (b.t <= xb.t) return;
    const live = fixYahoo_(b.t) + 300000 > Date.now() - 15 * 60000;
    xb.c.push(b.c); xb.t = b.t; if (xb.c.length > XB_KEEP) xb.c = xb.c.slice(-XB_KEEP);
    const m5 = xbMa_(xb.c, 5), m60 = xbMa_(xb.c, 60); if (m5 == null || m60 == null) return;
    const side = m5 > m60 ? 1 : m5 < m60 ? -1 : xb.side;
    const tm = Utilities.formatDate(new Date(b.t + 300000), 'Asia/Taipei', 'HH:mm');
    if (xb.side && side !== xb.side) {
      if (live) {
        sigLog_('小賓5/60', side, b.c, {});
        notify_((side > 0 ? '✅🔴 ' : '✅🟢 ') + XB_NAME + '｜收K確認' + (side > 0 ? '上穿（偏多）' : '下穿（偏空）'),
          tm + ' 5 分K 收盤 ' + fmt_(b.c) + '\n5MA ' + fmt_(Math.round(m5)) + ' ' + (side > 0 ? '＞' : '＜') + ' 60MA ' + fmt_(Math.round(m60)) + '\n交會點約 ' + fmt_(Math.round(m60)) + '\n' + (side > 0 ? '空單出場／可試多' : '多單出場／可試空') + (xb.flips > 1 ? '\n（這根K棒盤中來回穿了 ' + xb.flips + ' 次）' : ''), side > 0 ? 'red_circle' : 'green_circle', 5);
      }
    } else if (live && xb.flips > 0 && xb.side) {
      notify_('↩️ ' + XB_NAME + '｜收K沒確認（假穿）', tm + ' 5 分K 收盤 ' + fmt_(b.c) + '，5MA 又回到 60MA ' + (xb.side > 0 ? '上方，維持偏多' : '下方，維持偏空') + '\n5MA ' + fmt_(Math.round(m5)) + '／60MA ' + fmt_(Math.round(m60)), 'leftwards_arrow_with_hook', 4);
    }
    xb.side = side; xb.live = side; xb.flips = 0;
  });
  // 盤中即穿：現價當作這根還沒收完的收盤
  if (px && xb.side) {
    const m5 = xbMa_(xb.c, 5, px), m60 = xbMa_(xb.c, 60, px);
    if (m5 != null && m60 != null) {
      const ls = m5 > m60 ? 1 : m5 < m60 ? -1 : xb.live;
      if (ls !== xb.live) {
        xb.flips++;
        const back = ls === xb.side;   // 穿回原本那一側
        notify_('⚡' + (ls > 0 ? '🔴 ' : '🟢 ') + XB_NAME + '｜即穿' + (ls > 0 ? '上穿' : '下穿') + (back ? '（又穿回來）' : '') + ' ' + fmt_(px),
          '5MA ' + fmt_(Math.round(m5)) + ' ' + (ls > 0 ? '＞' : '＜') + ' 60MA ' + fmt_(Math.round(m60)) + '\n交會點約 ' + fmt_(Math.round(m60)) + '\n尚未收K，等這根 5 分K 收盤再確認', ls > 0 ? 'red_circle' : 'green_circle', 4);
        xb.live = ls;
      }
    }
  }
  props.setProperty('xb', JSON.stringify(xb));
}
/** 每根收完的 5 分K 呼叫一次；剛好收完一根 15 分K 時才算五線 */
function fivePush_(props, b) {
  let f5 = JSON.parse(props.getProperty('f5') || 'null');
  if (!f5 || !f5.c || f5.v !== FIVE_VER || Date.now() - f5.t > 4 * 24 * H) f5 = fiveSeed_(props);   // 第一次、改版或太久沒更新就從網站資料補齊
  if (!f5 || b.t <= f5.t) return;
  if ((b.t + 300000) % FIVE_MS !== 0) return;   // 還不是 15 分K 的最後一根
  f5.c.push(b.c); f5.t = b.t; if (f5.c.length > FIVE_KEEP) f5.c = f5.c.slice(-FIVE_KEEP);
  if (f5.c.length > 241) {
    const dir = (JSON.parse(props.getProperty('ce') || '{}').dir) || 0;
    const r = fiveStep_(f5.pos, f5.c, f5.c.length - 1, dir);
    f5.pos = r.pos;
    const live5 = fixYahoo_(b.t) + 300000 > Date.now() - 20 * 60000;
    if (live5) r.ev.filter(e => /進場/.test(e.k)).forEach(e => sigLog_('五線進場', e.side, e.p, {}));
    if (NOTIFY_FIVE && r.ev.length && live5) fiveNotify_(r.ev, r.pos, b);   // 補算的舊 K 棒不發
  }
  props.setProperty('f5', JSON.stringify(f5));
}
/** 同一根 K 棒的事件合成一則通知（例如：出清＋反手進場、進場＋全線提示） */
function fiveNotify_(evs, pos, b) {
  if (!Array.isArray(evs)) evs = [evs];
  const tm = Utilities.formatDate(new Date(b.t + 300000), 'Asia/Taipei', 'HH:mm');
  const plan = (s, lots, now4) => (lots >= 2 ? '' : '加碼：' + (now4 ? '下一根 15 分K 收盤還是' : '15 分K 收盤出現') + '四線' + (s > 0 ? '多' : '空') + '以上，就加到 2 口\n') + '減碼：收盤' + (s > 0 ? '跌破' : '站上') + ' 5MA 出 1 口\n出清：收盤' + (s > 0 ? '跌破' : '站上') + ' 10MA 全出';
  const hint = evs.filter(e => /提示/.test(e.k)), main = evs.filter(e => !/提示/.test(e.k));
  const hintTxt = hint.length ? (hint[0].k.indexOf('全線') >= 0 ? '6 條均線全部同方向' : '6 條均線大多同方向') + '（只提示，不加碼）' : '';
  const titles = [], bodies = [];
  main.forEach(e => {
    if (/進場/.test(e.k)) { titles.push((e.side > 0 ? '🔴 五線｜' : '🟢 五線｜') + e.k + ' ' + e.lots + ' 口 ' + fmt_(e.p)); bodies.push(plan(e.side, e.lots, !/^三線/.test(e.k))); }
    else if (/加碼/.test(e.k)) { titles.push('➕ 五線｜' + e.k + '到 2 口 ' + fmt_(e.p)); bodies.push(plan(e.side, 2)); }
    else if (e.k === '減碼') { titles.push('➖ 五線｜減碼 1 口 ' + fmt_(e.p)); bodies.push('收盤破 5MA，這口 ' + (e.part >= 0 ? '+' : '') + Math.round(e.part) + ' 點，剩 1 口'); }
    else { titles.push((e.pnl >= 0 ? '✅ 五線｜' : '❌ 五線｜') + e.k + ' ' + fmt_(e.p)); bodies.push('本筆合計 ' + (e.pnl >= 0 ? '+' : '') + Math.round(e.pnl) + ' 點（' + e.lots + ' 口持有到最後，含已減碼）'); }
  });
  if (!titles.length) { titles.push('📣 五線｜' + hint[0].k.replace('提示', '') + ' ' + fmt_(hint[0].p)); }
  if (hintTxt) bodies.push(hintTxt);
  notify_(titles.join('\n'), tm + ' 15 分K 收盤\n' + bodies.join('\n'), 'chart', 3);
}
function testFiveNotify() { fiveNotify_([{ k: '全線空進場', p: 43100, lots: 1, side: -1 }, { k: '全線空提示', p: 43100, side: -1 }], null, { t: Date.now() - 300000 }); }
/** 在編輯器執行：看五線目前倉位（第一次會從網站資料補齊） */
function testFive() { const p = PropertiesService.getScriptProperties(); const f5 = fiveSeed_(p); console.log('收盤數 ' + (f5 ? f5.c.length : 0) + '｜倉位 ' + JSON.stringify(f5 && f5.pos)); }

// ================= 「要下單」群組：只收照 SOP 的進場（順主開關＋不追價），每分鐘再提醒，共 3 次 =================
// 設定：Telegram 開一個新群組（例如「⚡ 刀神要下單」），把機器人拉進去，在群組裡傳 /setentry，回 Apps Script 執行 setupEntryGroup
const ENTRY_REPEAT = 3;
function entryChat_() { return PropertiesService.getScriptProperties().getProperty('tgEntryChat'); }
function tgSendTo_(chat, html) {
  if (!TG_TOKEN || !chat) return;
  UrlFetchApp.fetch('https://api.telegram.org/bot' + TG_TOKEN + '/sendMessage', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ chat_id: chat, text: html, parse_mode: 'HTML', disable_web_page_preview: true }),
  });
}
function entryAlert_(props, dir, px, body, er) {
  sigLog_('⚡SOP', dir, px, { zs: dir });
  try { paperOrder_('SOP', dir, px, '⚡ SOP 全部符合', false, er); } catch (err) { console.warn('模擬下單失敗：' + err); }
  // 原本群組也另發一則短的「⚡ 可立刻下單」，跟一般翻向通知分開，一眼就看得到
  try {
    const flat = er != null && er < SLOPE_ER, side = (dir > 0 ? '🔴 做多 ' : '🟢 做空 ') + fmt_(px);
    notify_(flat ? '⚠️ SOP 偏平｜' + side : '⚡' + (er != null ? '⭐' : '') + ' 可立刻下單｜' + side,
      verdict_(er, fiveState_(dir, props)) + '\n\nSOP 全部符合：傑哥帶狀翻' + (dir > 0 ? '多' : '空') + '＋順 60 分K 吊燈＋不追價\n' + slopeLine_(er) + '\n🛡 智慧單：移動停利 ' + TRAIL + ' 點（初始停損 ' + fmt_(px - dir * TRAIL) + '）\n' + fiveAlign_(dir, props),
      'zap', 5);
  } catch (err) { console.warn('⚡ 通知失敗：' + err); }
  const chat = entryChat_();
  if (!chat) return;
  const flat2 = er != null && er < SLOPE_ER, head = (flat2 ? '⚠️ SOP 偏平｜' : '🚨 要下單｜') + (dir > 0 ? '🔴 做多 ' : '🟢 做空 ') + fmt_(px) + (er != null && !flat2 ? ' ⭐有斜率' : '');
  tgSendTo_(chat, '<b>' + esc_(head) + '</b>\n' + esc_(verdict_(er, fiveState_(dir, props))) + '\n' + esc_(slopeLine_(er)) + '\n' + esc_(body) + '\n<a href="' + APP_URL + '">打開 App</a>');
  props.setProperty('remind', JSON.stringify({ head: head, left: ENTRY_REPEAT - 1, n: 1, at: Date.now() }));
}
function remindTick_(props) {
  const r = JSON.parse(props.getProperty('remind') || 'null');
  if (!r || r.left <= 0) return;
  if (Date.now() - r.at < 50000) return;   // 每分鐘一次
  r.n += 1; r.left -= 1; r.at = Date.now();
  tgSendTo_(entryChat_(), '<b>⏰ 第 ' + r.n + ' 次提醒｜' + esc_(r.head) + '</b>\n（智慧單：移動停利 ' + TRAIL + ' 點）');
  props.setProperty('remind', JSON.stringify(r));
}
/** 在編輯器執行：抓「傳了 /setentry 的群組」當要下單群組 */
function setupEntryGroup() {
  const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + TG_TOKEN + '/getUpdates', { muteHttpExceptions: true });
  const ups = (JSON.parse(res.getContentText()).result || []).filter(u => u.message && u.message.chat && /\/setentry/.test(u.message.text || ''));
  if (!ups.length) { console.log('找不到：請先在新群組裡傳 /setentry，再執行一次'); return; }
  const id = String(ups[ups.length - 1].message.chat.id);
  PropertiesService.getScriptProperties().setProperty('tgEntryChat', id);
  tgSendTo_(id, '<b>✅ 這個群組設定完成</b>\n之後只有「照 SOP 要下單」的訊號會發到這裡，並每分鐘再提醒，共 ' + ENTRY_REPEAT + ' 次。');
  console.log('要下單群組：' + id);
}
/** 在編輯器執行：測試要下單群組（會發 3 次） */
function testEntryAlert() { entryAlert_(PropertiesService.getScriptProperties(), 1, 40045, '【測試】順主開關＋不是追價'); }
function wma_(arr, n) { let a = 0; for (let k = 0; k < n; k++) a += arr[arr.length - 1 - k] * (n - k); return a / (n * (n + 1) / 2); }
function fmt_(v) { return Math.round(v).toLocaleString('en-US'); }

// 12/03 使用者要求：Telegram 群組暫時只發「小賓5/60」（和每週復盤）；其他訊號照常記錄、跑模擬單，只是不推群組。改回 false 就恢復。
// 12/17 使用者改：群組只發「吊燈＋帶狀」SOP（⚡ 可立刻下單）和每週復盤；小賓5/60 與其他訊號照常記錄、不推。改回 false＝全部恢復。
const TG_ONLY_XB = true;
const TG_ALLOW = /可立刻下單|SOP 偏平|斜率跟隨|每週復盤/;
function tgAllowed_(title) { return !TG_ONLY_XB || TG_ALLOW.test(String(title || '')); }
// 12/22：每則推播（含群組沒發的）都記到「推播紀錄」分頁，電腦自動下單視窗的資訊欄讀 ?action=nlog 顯示
function nlog_(title, message, sent) {
  try {
    const ss = SpreadsheetApp.getActive(); let sh = ss.getSheetByName('推播紀錄');
    if (!sh) { sh = ss.insertSheet('推播紀錄'); sh.appendRow(['時間', '標題', '內容', '有發群組']); }
    sh.appendRow([new Date(), String(title || ''), String(message || '').slice(0, 1500), sent ? '是' : '否']);
    const n = sh.getLastRow(); if (n > 3000) sh.deleteRows(2, n - 2500);
  } catch (err) { console.warn('推播紀錄失敗：' + err); }
}
function nlogView_(limit) {
  const sh = SpreadsheetApp.getActive().getSheetByName('推播紀錄'); if (!sh) return { items: [] };
  const n = sh.getLastRow(), k = Math.min(limit || 40, Math.max(0, n - 1));
  const rows = k ? sh.getRange(n - k + 1, 1, k, 4).getValues() : [];
  return { items: rows.reverse().map(r => ({ t: r[0] instanceof Date ? r[0].getTime() : null, title: String(r[1]), text: String(r[2]), sent: r[3] === '是' })) };
}
function notify_(title, message, tag, priority) {
  nlog_(title, message, tgAllowed_(title));
  if (!tgAllowed_(title)) { console.log('（群組暫停）' + title); return; }
  if (TG_TOKEN) {
    try { telegram_(title, message); } catch (err) { console.warn('Telegram 失敗：' + err); }
  }
  if (NOTIFY_EMAIL) {
    try {
      // 同一天的通知用同一個標題，Gmail 會疊成一串，不會洗版
      const day = Utilities.formatDate(new Date(), 'Asia/Taipei', 'MM/dd');
      MailApp.sendEmail({ to: NOTIFY_EMAIL, subject: '【刀神×葵哥】' + day + ' 通知', body: title + '\n' + message + '\n\n打開 App：' + APP_URL, name: '刀神×葵哥' });
    } catch (err) { console.warn('寄信失敗：' + err); }
  }
  if (!NTFY_TOPIC || NTFY_TOPIC.indexOf('請換成') === 0) return;
  try {
    UrlFetchApp.fetch('https://ntfy.sh', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ topic: NTFY_TOPIC, title: title, message: message, tags: [tag], priority: priority, click: APP_URL }),
    });
  } catch (err) { console.warn('ntfy 推播失敗：' + err); }
}

// ================= 多空主開關：60 分K 吊燈出場 Chandelier Exit(22,3) =================
// 跟 App 刀神分頁最上面那張卡同一套規則；60 分K 收盤轉多／轉空時推播。
// 歷史 60 分K 由 App 網站的資料（微台連續月、已做換月調整）載入，之後每分鐘用 Yahoo 分K 接上。
const CE_N = 22, CE_M = 3, CE_KEEP = 120;
const H = 3600000;

/** 台北時間的交易時段起點（毫秒）；不在盤中回傳 null */
function sessionStartOf_(ms) {
  const t = new Date(ms + 8 * H), m = t.getUTCHours() * 60 + t.getUTCMinutes();
  const day0 = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()) - 8 * H;   // 台北當天 00:00
  if (m >= 8 * 60 + 45 && m < 13 * 60 + 45) return day0 + (8 * 60 + 45) * 60000;
  if (m >= 15 * 60) return day0 + 15 * H;
  if (m < 5 * 60) return day0 - 9 * H;   // 前一天 15:00
  return null;
}
/** 60 分K 的起點（每盤從開盤起算：日盤 08:45、09:45…；夜盤 15:00、16:00…） */
function hourKey_(ms) { const s = sessionStartOf_(ms); return s == null ? null : s + Math.floor((ms - s) / H) * H; }
/** Yahoo 把夜盤標成「下一個交易日的前一天」：週五夜盤變週日、國定假日前一晚也會往後搬 → 拉回真正開盤那天（真實時間丟進來不會變） */
function fixYahoo_(ms) {
  const t = tpe_(ms), eve = t.m >= 15 * 60;
  if (!eve && t.m >= 5 * 60 + 5) return ms;
  const start = eve ? t.day : t.day - 86400000;
  return isTd_(start + 86400000) ? ms - (start - prevTd_(start + 86400000)) : ms;
}

/** 從 App 網站載入近 12 個交易日的微台 5 分K → 60 分K */
function ceSeed_() {
  const res = UrlFetchApp.fetch(APP_URL + 'data/bundle.json?t=' + Date.now(), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return false;
  const B = JSON.parse(res.getContentText());
  const bars = ceSeedBars_(B.tmf5 || []);
  if (bars.length < CE_N + 5) return false;
  const props = PropertiesService.getScriptProperties();
  const st = { bars: bars.slice(-CE_KEEP), dir: 0, lastT: 0 };
  const e = chandelier_(st.bars);
  st.dir = e.dir; st.lastT = st.bars[st.bars.length - 1].t;
  props.setProperty('ce', JSON.stringify(st));
  return true;
}

/** tmf5 紀錄（每盤一筆，bars 為 5 分K 陣列，null＝沒成交）→ 60 分K；沒成交的格子沿用前收，跟 App 一樣 */
function ceSeedBars_(recs, per, span) {
  per = per || 12; span = span || H;
  const out = [];
  recs.filter(r => r.complete !== false).forEach(r => {
    const y = +r.start.slice(0, 4), mo = +r.start.slice(4, 6) - 1, d = +r.start.slice(6, 8);
    const base = Date.UTC(y, mo, d) - 8 * H + (r.type === 'D' ? (8 * 60 + 45) * 60000 : 15 * H);
    const first = r.bars.find(b => b);
    if (!first) return;
    let last = first[0], cur = null;
    r.bars.forEach((b, i) => {
      const k = base + Math.floor(i / per) * span;
      const v = b || [last, last, last, last];
      last = v[3];
      if (!cur || cur.t !== k) { if (cur) out.push(cur); cur = { t: k, h: v[1], l: v[2], c: v[3] }; }
      else { cur.h = Math.max(cur.h, v[1]); cur.l = Math.min(cur.l, v[2]); cur.c = v[3]; }
    });
    if (cur) out.push(cur);
  });
  return out.sort((a, b) => a.t - b.t);
}

/** Chandelier Exit：照 TradingView 版本（ATR 用 RMA、最高最低用收盤），回傳最後方向、防守線與轉向紀錄 */
function chandelier_(bars) {
  const n = CE_N, m = CE_M, C = bars.map(b => b.c);
  let atr = null, trSum = 0, trCnt = 0, dir = 0, ls = null, ss = null;
  const flips = [], dirs = [];
  for (let i = 0; i < bars.length; i++) {
    if (i > 0) {
      const tr = Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - C[i - 1]), Math.abs(bars[i].l - C[i - 1]));
      if (atr == null) { trSum += tr; trCnt++; if (trCnt === n) atr = trSum / n; }
      else atr = (tr + (n - 1) * atr) / n;
    }
    if (atr == null || i < n - 1) { dirs.push(dir); continue; }
    const win = C.slice(i - n + 1, i + 1);
    let l = Math.max.apply(null, win) - m * atr, s = Math.min.apply(null, win) + m * atr;
    const pl = ls == null ? l : ls, ps = ss == null ? s : ss;
    if (C[i - 1] > pl) l = Math.max(l, pl);
    if (C[i - 1] < ps) s = Math.min(s, ps);
    const nd = C[i] > ps ? 1 : C[i] < pl ? -1 : (dir || (C[i] >= (l + s) / 2 ? 1 : -1));
    if (nd !== dir) { if (dir !== 0) flips.push({ t: bars[i].t, side: nd, price: C[i] }); dir = nd; }
    ls = l; ss = s; dirs.push(dir);
  }
  return { dir: dir, longStop: ls, shortStop: ss, flips: flips, dirs: dirs };
}

/** 每分鐘：把 Yahoo 1 分K 併成已收完的 60 分K，算吊燈，轉向就推播 */
function ceUpdate_(d, props) {
  let st = JSON.parse(props.getProperty('ce') || 'null');
  if (!st || !st.bars || st.bars.length < CE_N + 5) { if (!ceSeed_()) return; st = JSON.parse(props.getProperty('ce')); }
  const ts = d.timestamp || [], q = d.indicators.quote[0];
  const map = {};
  let lastMin = 0;
  for (let i = 0; i < ts.length; i++) {
    const h = q.high[i], l = q.low[i], c = q.close[i];
    if ([h, l, c].some(v => v == null)) continue;
    const start = fixYahoo_(ts[i] * 1000 - 60000);
    const k = hourKey_(start);
    if (k == null) continue;
    lastMin = Math.max(lastMin, start);
    const b = map[k];
    if (!b) map[k] = { t: k, h: h, l: l, c: c, first: start, last: start };
    else { b.h = Math.max(b.h, h); b.l = Math.min(b.l, l); if (start >= b.last) { b.c = c; b.last = start; } b.first = Math.min(b.first, start); }
  }
  const byT = {};
  st.bars.forEach(b => { byT[b.t] = b; });
  let added = false;
  Object.keys(map).map(k => map[k]).forEach(b => {
    const end = b.t + H, sEnd = sessionStartOf_(b.t) + (new Date(b.t + 8 * H).getUTCHours() >= 15 || new Date(b.t + 8 * H).getUTCHours() < 5 ? 14 : 5) * H;
    const done = Math.min(end, sEnd) <= lastMin + 60000;   // 這根 60 分K 已收完
    const whole = b.first <= b.t + 5 * 60000;               // Yahoo 資料有涵蓋這根的開頭
    if (done && whole && b.t > st.lastT) { byT[b.t] = { t: b.t, h: b.h, l: b.l, c: b.c }; added = true; }
  });
  if (!added) return;
  const bars = Object.keys(byT).map(k => byT[k]).sort((a, b) => a.t - b.t).slice(-CE_KEEP);
  const e = chandelier_(bars);
  const last = bars[bars.length - 1];
  if (st.dir !== 0 && e.dir !== st.dir) {
    const timeTxt = Utilities.formatDate(new Date(last.t + H), 'Asia/Taipei', 'MM/dd HH:mm');
    const line = e.dir > 0 ? e.longStop : e.shortStop;
    sigLog_('主開關轉向', e.dir, last.c, { ce: e.dir });
    notify_(`🔔 主開關轉${e.dir > 0 ? '多' : '空'}｜微台 ${fmt_(last.c)}`,
      `${timeTxt} 60 分K 收盤${e.dir > 0 ? '站上空方防守線' : '跌破多方防守線'}\n之後只找${e.dir > 0 ? '多' : '空'}單；60 分K 收盤${e.dir > 0 ? '跌破' : '站上'} ${fmt_(line)} 才再轉向` + reentryLine_(e.dir, props),
      e.dir > 0 ? 'red_circle' : 'green_circle', 5);
  }
  st.bars = bars; st.dir = e.dir; st.lastT = last.t;
  props.setProperty('ce', JSON.stringify(st));
  try { swingNotify_(bars, 60, props); } catch (err) { console.warn('前低檢查失敗：' + err); }
}

/** 主開關轉向時，傑哥帶狀如果已經同方向＝補進場；順便判斷是不是追價 */
function reentryLine_(dir, props) {
  const zs = JSON.parse(props.getProperty('zs') || '{}');
  if (zs.dir !== dir || !zs.bars) return '';
  const er = effRatio_(zs.bars.map(x => x.c));
  if (er != null && er < CHASE_ER) { const last = zs.bars[zs.bars.length - 1]; try { entryAlert_(props, dir, last.c, '主開關轉' + (dir > 0 ? '多' : '空') + '，傑哥帶狀已同方向＝補進場\n' + chaseLine_(er), er); } catch (err) { console.warn(err); } }
  return '\n\n傑哥帶狀已經同方向' + (er != null && er >= CHASE_ER ? '，但' + chaseLine_(er).replace('⛔ 追價：', '⛔ 屬於追價：') : '→ 可補進場\n' + chaseLine_(er));
}

/** 在編輯器執行：看主開關目前狀態（不推播） */
function testCe() {
  const ok = ceSeed_();
  const st = JSON.parse(PropertiesService.getScriptProperties().getProperty('ce') || '{}');
  const e = st.bars ? chandelier_(st.bars) : null;
  Logger.log(ok ? `主開關：${e.dir > 0 ? '多' : '空'}｜多方防守線 ${fmt_(e.longStop)}／空方防守線 ${fmt_(e.shortStop)}｜最後一根 ${Utilities.formatDate(new Date(st.lastT), 'Asia/Taipei', 'MM/dd HH:mm')} 收 ${fmt_(st.bars[st.bars.length - 1].c)}` : '讀不到 App 資料');
}

/** 第一次用 Gmail 通知：執行這個，會跳出授權（要勾選「傳送電子郵件」），然後寄一封測試信 */
function setupEmail() {
  Logger.log('今天還能寄 ' + MailApp.getRemainingDailyQuota() + ' 封');
  MailApp.sendEmail({ to: NOTIFY_EMAIL, subject: '【刀神×葵哥】Gmail 通知已開啟', body: '之後多空主開關轉向、戰神帶狀翻向都會寄到這裡。\n\n打開 App：' + APP_URL, name: '刀神×葵哥' });
}

// ================= Telegram =================
// 設定：把 TG_TOKEN 填上，先在 Telegram 對你的機器人按「開始」並傳一句話，再執行一次 setupTelegram
function tgChatId_() {
  if (TG_CHAT) return TG_CHAT;
  const props = PropertiesService.getScriptProperties();
  let id = props.getProperty('tgChat');
  if (id) return id;
  const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + TG_TOKEN + '/getUpdates', { muteHttpExceptions: true });
  const j = JSON.parse(res.getContentText());
  const ups = (j.result || []).filter(u => u.message && u.message.chat);
  if (!ups.length) return null;
  id = String(ups[ups.length - 1].message.chat.id);
  props.setProperty('tgChat', id);
  return id;
}
function esc_(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function telegram_(title, message) {
  const chat = tgChatId_();
  if (!chat) { console.warn('還沒拿到 Telegram 聊天室：請先對機器人傳一句話'); return; }
  const text = '<b>' + esc_(title) + '</b>\n' + esc_(message) + '\n<a href="' + APP_URL + '">打開 App</a>\n<i>僅供參考，非投資建議</i>';
  return UrlFetchApp.fetch('https://api.telegram.org/bot' + TG_TOKEN + '/sendMessage', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ chat_id: chat, text: text, parse_mode: 'HTML', disable_web_page_preview: true }),
  });
}
function setupTelegram() {
  PropertiesService.getScriptProperties().deleteProperty('tgChat');
  const chat = tgChatId_();
  Logger.log(chat ? '找到聊天室 ' + chat : '找不到：請先在 Telegram 對機器人按「開始」並傳一句話，再執行一次');
  if (chat) telegram_('✅ 刀神×葵哥 通知已接上 Telegram', '之後帶狀翻向、主開關轉向、TradingView 快訊都會傳到這裡。');
}

// ================= 進場訊息格式（帶狀翻向） =================
// 目標用固定點數：回測 9/2～10/19 微台 5 分K，只做順主開關的翻向時，+20 點達標率約 90%、+80 點約 59%（未達標就在下一次反向翻時出場）
const TP1 = 20, TP2 = 80, TRAIL = 180;   // 回測（9/2～10/20，順主開關）：移動停利 180 合計 +1,621 點、140 合計 +2,866 點
function entryTitle_(dir, px) { return (dir > 0 ? '🔴 進場多單 ' : '🟢 進場空單 ') + fmt_(px); }
function entryBody_(dir, px, timeTxt, up, lo, props, d, at, er) {
  const ce = JSON.parse(props.getProperty('ce') || '{}').dir || 0;
  const with_ = ce === dir;
  return [
    chaseLine_(er),
    '🛡 智慧單：移動停利 ' + TRAIL + ' 點（初始停損 ' + fmt_(px - dir * TRAIL) + '）',
    targetLine_(dir, px, d, at),
    (with_ ? '✅ 順主開關（60 分K 吊燈＝' : '⚠️ 逆主開關（60 分K 吊燈＝') + (ce > 0 ? '多' : ce < 0 ? '空' : '未定') + '）' + (with_ ? '' : '，回測逆勢這側勝率低，建議不做'),
    fiveAlign_(dir, props),
    '',
    '戰神帶狀 5 分K｜' + timeTxt + ' 收盤確認',
    '上軌 ' + fmt_(up) + '／下軌 ' + fmt_(lo),
  ].join('\n');
}
/** 傑哥進場時，五線（15 分K）是不是同方向。回測 9/2～11/12：SOP＋五線 ≥5 條同向勝率 50%、每筆 +82；沒同向的 146 筆合計只 +439 */
function fiveState_(dir, props) {
  const f5 = JSON.parse(props.getProperty('f5') || 'null');
  if (!f5 || !f5.c || f5.c.length < 242) return null;
  const i = f5.c.length - 1, k = fiveCount_(f5.c, i, dir), o = fiveCount_(f5.c, i, -dir);
  return { k: k, o: o, s: k >= 3 ? 1 : o >= 3 ? -1 : 0 };   // 1＝同向、-1＝反向、0＝還沒表態
}
// 12/17：「還沒表態」和「反向」分開。11/16～12/17 SOP-180：有斜率＋未表態 37 筆勝 41%、平均 +92，跟有斜率整體一樣，所以未表態是中性，不再寫「幾乎不賺」
function fiveAlign_(dir, props) {
  const f = fiveState_(dir, props);
  if (!f) return '五線：資料不足';
  const w = d => d > 0 ? '多' : '空';
  return f.s > 0 ? '✅ 五線同向（' + (FIVE_NAME[f.k] || f.k + ' 條') + w(dir) + '，15 分K）'
    : f.s < 0 ? '⚠️ 五線反向（15 分K 已經是' + (FIVE_NAME[f.o] || f.o + ' 條') + w(-dir) + '）'
    : '➖ 五線還沒表態（15 分K 比較慢，中性，看斜率就好）';
}
/** ⚡ 通知最上面的一行總結：先看斜率，再看五線 */
function verdict_(er, f) {
  const fv = !f ? '' : f.s > 0 ? '五線同向' : f.s < 0 ? '五線反向' : '五線未表態';
  if (er == null) return fv;
  if (er >= SLOPE_ER) return '⭐ 有斜率' + (fv ? '，' + fv : '') + (f && f.s < 0 ? ' → 可做，留意反向' : ' → 照 SOP 做');
  return '⚠️ 偏平' + (fv ? '，' + fv : '') + (f && f.s > 0 ? ' → 可做可不做' : ' → 建議跳過');
}
function testEntry() { const p = PropertiesService.getScriptProperties(), d = chartData_('WTM&'), px = Number(d.quote && d.quote.price) || 47000; notify_('【測試】' + entryTitle_(1, px), entryBody_(1, px, '測試', px + 20, px - 20, p, d, Date.now()), 'red_circle', 4); }

// ================= 前低第二支腳（60 分K 主訊號、30 分K 提早提醒） =================
// 回測 9/2～10/21 微台：60 分K 回測前低且收盤守住，之後先漲 1.5 ATR 的比例 79～87%（隨機價位 50～64%）；30 分K 75～84%（隨機 66～74%）
const SW_PIV = 3, SW_LOOK = 60, SW_TOL = 0.3, H30_KEEP = 140, M30 = 30 * 60000;

function swingSignal_(bars) {
  const N = bars.length; if (N < 20) return null;
  const C = bars.map(b => b.c), Hh = bars.map(b => b.h), Ll = bars.map(b => b.l);
  const tr = bars.map((b, i) => i ? Math.max(b.h - b.l, Math.abs(b.h - C[i - 1]), Math.abs(b.l - C[i - 1])) : b.h - b.l);
  const atr = i => { if (i < 14) return null; let a = 0; for (let k = i - 13; k <= i; k++) a += tr[k]; return a / 14; };
  const piv = [];
  for (let i = SW_PIV; i < N - SW_PIV; i++) { let ok = true; for (let k = i - SW_PIV; k <= i + SW_PIV; k++) if (k !== i && Ll[k] < Ll[i]) { ok = false; break; } if (ok) piv.push({ i: i, p: Ll[i], broken: false, touched: false }); }
  let sig = null;
  for (let j = 0; j < N; j++) { const a = atr(j); if (!a) continue; const tol = SW_TOL * a;
    piv.forEach(v => { if (v.broken || v.touched || j <= v.i + SW_PIV || j - v.i > SW_LOOK) return;
      if (Ll[j] < v.p - tol) { v.broken = true; return; }
      if (Ll[j] <= v.p + tol) { v.touched = true; if (C[j] > v.p && j === N - 1) sig = { t: bars[j].t, level: v.p, low: Ll[j], close: C[j], stop: v.p - 0.5 * a, trail: 2 * a }; } }); }
  return sig;
}

function swingNotify_(bars, tf, props) {
  const sig = swingSignal_(bars); if (!sig) return;
  const key = 'swing' + tf; if (Number(props.getProperty(key) || 0) >= sig.t) return;
  props.setProperty(key, String(sig.t));
  const ce = JSON.parse(props.getProperty('ce') || '{}').dir || 0;
  const span = tf === 60 ? H : M30;
  const timeTxt = Utilities.formatDate(new Date(sig.t + span), 'Asia/Taipei', 'MM/dd HH:mm');
  const title = tf === 60 ? '🔴 60分K 前低守住｜做多參考 ' + fmt_(sig.close) : '🟠 30分K 前低守住（提早提醒）' + fmt_(sig.close);
  notify_(title, [
    '📍 回測前低 ' + fmt_(sig.level) + '（最低 ' + fmt_(sig.low) + '），' + timeTxt + ' 收 ' + fmt_(sig.close) + ' 守住',
    '🛡 停損 ' + fmt_(sig.stop) + '｜移動停利約 ' + fmt_(sig.trail) + ' 點',
    ce > 0 ? '✅ 主開關＝多' : ce < 0 ? '⚠️ 主開關＝空（逆勢，小量或等 60 分K 確認）' : '主開關未定',
    tf === 60 ? '回測 60 分K 守住率約 8 成' : '30 分K 只是提早提醒，等 60 分K 收盤確認更穩',
  ].join('\n'), 'red_circle', 4);
}

function h30Key_(ms) { const s = sessionStartOf_(ms); return s == null ? null : s + Math.floor((ms - s) / M30) * M30; }

function h30Update_(d, props) {
  let st = JSON.parse(props.getProperty('h30') || 'null');
  if (!st || !st.bars || st.bars.length < 40) {
    const res = UrlFetchApp.fetch(APP_URL + 'data/bundle.json?t=' + Date.now(), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return;
    const bars0 = ceSeedBars_(JSON.parse(res.getContentText()).tmf5 || [], 6, M30);
    if (bars0.length < 40) return;
    st = { bars: bars0.slice(-H30_KEEP), lastT: bars0[bars0.length - 1].t };
    props.setProperty('h30', JSON.stringify(st));
    return;
  }
  const ts = d.timestamp || [], q = d.indicators.quote[0];
  const map = {}; let lastMin = 0;
  for (let i = 0; i < ts.length; i++) {
    const h = q.high[i], l = q.low[i], c = q.close[i];
    if ([h, l, c].some(v => v == null)) continue;
    const start = fixYahoo_(ts[i] * 1000 - 60000), k = h30Key_(start);
    if (k == null) continue;
    lastMin = Math.max(lastMin, start);
    const b = map[k];
    if (!b) map[k] = { t: k, h: h, l: l, c: c, first: start, last: start };
    else { b.h = Math.max(b.h, h); b.l = Math.min(b.l, l); if (start >= b.last) { b.c = c; b.last = start; } b.first = Math.min(b.first, start); }
  }
  const byT = {}; st.bars.forEach(b => { byT[b.t] = b; });
  let added = false;
  Object.keys(map).map(k => map[k]).forEach(b => {
    const hr = new Date(b.t + 8 * H).getUTCHours();
    const sEnd = sessionStartOf_(b.t) + (hr >= 15 || hr < 5 ? 14 : 5) * H;
    const done = Math.min(b.t + M30, sEnd) <= lastMin + 60000, whole = b.first <= b.t + 5 * 60000;
    if (done && whole && b.t > st.lastT) { byT[b.t] = { t: b.t, h: b.h, l: b.l, c: b.c }; added = true; }
  });
  if (!added) return;
  const bars = Object.keys(byT).map(k => byT[k]).sort((a, b) => a.t - b.t).slice(-H30_KEEP);
  st.bars = bars; st.lastT = bars[bars.length - 1].t;
  props.setProperty('h30', JSON.stringify(st));
  swingNotify_(bars, 30, props);
  try { springNotify_(bars, 30, props); } catch (err) { console.warn('破底翻 30 分失敗：' + err); }
}

// ================= 雙重確認：狙擊（TradingView 快訊）＋傑哥帶狀，3 根 5 分K 內同方向 =================
// 回測 9/2～10/21：雙重確認＋順主開關，勝率約 44%、每天約 1.4 次（只看帶狀＋主開關是 37%）
const NOTIFY_SNIPER = false;
const DUAL_MS = 3 * 5 * 60000 + 2 * 60000;   // 3 根 5 分K（多留 2 分鐘給快訊延遲）

function sniperSide_(text) {
  const t = String(text || '');
  if (/停利|出場|平倉/.test(t)) return 0;
  if (/(狙擊|Sniper)[^空]*多|LONG/i.test(t)) return 1;
  if (/(狙擊|Sniper)[^多]*空|SHORT/i.test(t)) return -1;
  return 0;
}

/** 進場訊息裡加一行：最近 3 根內有沒有同方向的狙擊 */
function dualLine_(dir, props) {
  const sn = JSON.parse(props.getProperty('snipe') || 'null');
  if (sn && sn.side === dir && Date.now() - sn.t <= DUAL_MS) return '⭐ 雙重確認：狙擊' + (dir > 0 ? '多' : '空') + '已在 ' + Utilities.formatDate(new Date(sn.t), 'Asia/Taipei', 'HH:mm') + ' 出現（回測勝率較高，可加碼）';
  return '☆ 尚未雙重確認（狙擊還沒同向，3 根 K 內出現會再通知）';
}

/** 收到 TradingView 狙擊快訊：記下來；如果傑哥剛翻同方向（3 根內），補一則「雙重確認成立」 */
function sniperPost_(body) {
  const side = sniperSide_(body); if (!side) return;
  const props = PropertiesService.getScriptProperties();
  props.setProperty('snipe', JSON.stringify({ t: Date.now(), side: side }));
  const f = JSON.parse(props.getProperty('zsFlip') || 'null');
  if (!NOTIFY_SNIPER) return;   // 狙擊（我的指標）暫停推播
  if (!f || f.side !== side || Date.now() - f.t > DUAL_MS) return;
  if (props.getProperty('dualSent') === String(f.t)) return;
  props.setProperty('dualSent', String(f.t));
  const ce = JSON.parse(props.getProperty('ce') || '{}').dir || 0;
  notify_('⭐ 雙重確認成立｜' + (side > 0 ? '多單' : '空單') + ' ' + fmt_(f.px), [
    '傑哥帶狀 ' + Utilities.formatDate(new Date(f.t), 'Asia/Taipei', 'HH:mm') + ' 翻' + (side > 0 ? '多' : '空') + '（' + fmt_(f.px) + '），狙擊隨後同向',
    '🛡 移動停利 ' + TRAIL + ' 點（停損 ' + fmt_(f.px - side * TRAIL) + '）',
    targetLine_(side, f.px, null, f.t),
    ce === side ? '✅ 順主開關' : '⚠️ 逆主開關，雙重確認也建議小量',
  ].join('\n'), 'star', 5);
}


// ================= 換月：每月第三個週三 13:45 結算後，Yahoo「近一」換成次月合約 =================
// 存著的 5 分K／30 分K／60 分K 都還是舊合約價位，要整段平移「新−舊」價差，不然會出現假突破、假翻向。
// 價差從 App 網站的 bundle.json 拿（GitHub 用期交所兩個合約的日盤收盤算好）。
function tdAt_(ms) {   // 這個時間點屬於哪個交易日（夜盤算下一個交易日，跳過週末和國定假日）
  const t = tpe_(ms); let d = t.day;
  if (t.m >= 15 * 60) d += 24 * H;
  while (!isTd_(d)) d += 24 * H;
  return d;
}
function ym_(d) { const x = new Date(d); return x.getUTCFullYear() * 100 + x.getUTCMonth() + 1; }
function thirdWedOf_(ym) {
  const y = Math.floor(ym / 100), mo = ym % 100 - 1, first = Date.UTC(y, mo, 1);
  const w = first + (((3 - new Date(first).getUTCDay() + 7) % 7) + 14) * 24 * H;
  return isTd_(w) ? w : nextTd_(w);   // 遇假日順延到下一個交易日
}
function frontAt_(ms) {
  const td = tdAt_(ms); let ym = ym_(td);
  if (td > thirdWedOf_(ym)) ym = ym % 100 === 12 ? ym + 89 : ym + 1;
  return String(ym);
}
function rollFix_(props) {
  const cur = frontAt_(Date.now());
  if (props.getProperty('contract') === cur) { rollRefine_(props, cur); return; }
  const keys = ['zs', 'ce', 'h30'];
  const states = {}; let stale = false;
  keys.forEach(k => {
    const st = JSON.parse(props.getProperty(k) || 'null');
    states[k] = st;
    if (st && st.bars && st.bars.some(b => frontAt_(b.t) !== cur)) stale = true;
  });
  if (!stale) { props.setProperty('contract', cur); return; }
  const res = UrlFetchApp.fetch(APP_URL + 'data/bundle.json?t=' + Date.now(), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return;
  const B = JSON.parse(res.getContentText());
  const sp = B.next && B.next.contract === cur ? B.next.spread : B.roll && B.roll.to === cur ? B.roll.spread : null;
  if (sp == null) return;   // 網站還沒算出價差，下一分鐘再試
  keys.forEach(k => {
    const st = states[k];
    if (!st || !st.bars) return;
    st.bars = st.bars.map(b => frontAt_(b.t) === cur ? b : Object.assign({}, b, { h: b.h + sp, l: b.l + sp, c: b.c + sp, o: b.o == null ? b.o : b.o + sp }));
    if (k === 'ce' && st.bars.length > CE_N) st.dir = chandelier_(st.bars).dir;   // 重算主開關，不推播
    props.setProperty(k, JSON.stringify(st));
  });
  const f = JSON.parse(props.getProperty('zsFlip') || 'null');
  const f5 = JSON.parse(props.getProperty('f5') || 'null');
  if (f5 && f5.c && f5.contract !== cur) { f5.c = f5.c.map(x => x + sp); f5.contract = cur; props.setProperty('f5', JSON.stringify(f5)); }
  if (f && frontAt_(f.t) !== cur) { f.px += sp; props.setProperty('zsFlip', JSON.stringify(f)); }
  props.setProperty('contract', cur);
  props.setProperty('rollSp', String(sp));
  notify_('📅 期貨換月｜' + cur.slice(4) + ' 月合約',
    '近月改成 ' + cur.slice(0, 4) + '/' + cur.slice(4) + '，換月價差 ' + (sp > 0 ? '+' : '') + sp + ' 點\n傑哥帶狀、60 分K 主開關、前低點位都已平移到新合約價位', 'calendar', 3);
}

/** 換月後 3 天內每 15 分鐘：拿網站已平移好的 60 分K 跟自己存的舊合約 K 棒比，有差就補平移（網站價差算得更準時會自動修正） */
function rollRefine_(props, cur) {
  const now = Date.now(), last = Number(props.getProperty('rollChk') || 0);
  if (now - last < 15 * 60000) return;
  const ce = JSON.parse(props.getProperty('ce') || 'null');
  if (!ce || !ce.bars || !ce.bars.some(b => frontAt_(b.t) !== cur)) return;
  props.setProperty('rollChk', String(now));
  const B = JSON.parse(UrlFetchApp.fetch(APP_URL + 'data/bundle.json?t=' + now, { muteHttpExceptions: true }).getContentText() || '{}');
  if (!B.roll || B.roll.to !== cur || B.contract !== cur) return;
  const ref = {};
  ceSeedBars_((B.tmf5 || []).filter(r => r.complete !== false)).forEach(x => { ref[x.t] = x.c; });
  const diffs = ce.bars.filter(x => frontAt_(x.t) !== cur && ref[x.t] != null).map(x => ref[x.t] - x.c).sort((p, q) => p - q);
  if (diffs.length < 5) return;
  const delta = diffs[Math.floor(diffs.length / 2)];
  if (Math.abs(delta) < 3) return;   // Yahoo 跟官方資料本來就會差一兩點
  ['zs', 'ce', 'h30'].forEach(k => {
    const st = JSON.parse(props.getProperty(k) || 'null');
    if (!st || !st.bars) return;
    st.bars = st.bars.map(x => frontAt_(x.t) === cur ? x : Object.assign({}, x, { h: x.h + delta, l: x.l + delta, c: x.c + delta, o: x.o == null ? x.o : x.o + delta }));
    if (k === 'ce' && st.bars.length > CE_N) st.dir = chandelier_(st.bars).dir;
    props.setProperty(k, JSON.stringify(st));
  });
  const f = JSON.parse(props.getProperty('zsFlip') || 'null');
  if (f && frontAt_(f.t) !== cur) { f.px += delta; props.setProperty('zsFlip', JSON.stringify(f)); }
  props.setProperty('rollSp', String(Number(props.getProperty('rollSp') || 0) + delta));
  console.log('換月價差補正 ' + delta);
}

/** 在編輯器執行：看現在判斷的近月合約與換月狀態 */
function testRoll() {
  const p = PropertiesService.getScriptProperties();
  const cur = frontAt_(Date.now()), ce = JSON.parse(p.getProperty('ce') || '{}');
  const old = (ce.bars || []).filter(b => frontAt_(b.t) !== cur).pop();
  console.log('近月 ' + cur + '｜已處理到 ' + p.getProperty('contract') + '｜已平移 ' + p.getProperty('rollSp') +
    '｜舊合約最後一根 60 分K ' + (old ? Utilities.formatDate(new Date(old.t), 'Asia/Taipei', 'MM/dd HH:mm') + ' 收 ' + old.c : '無'));
}


// ================= 參考目標：六層點位（日）的下一階、下下階 =================
// 跟 App「葵哥」分頁的六層「日」一樣：前兩盤的高低當基準，這一盤破高／破底就跟著擴大。
const SIX_MODE = 'D';
const SIX_R = [0.382, 0.618, 0.786, 1, 1.272, 1.618];
function ymdOf_(ms) { return Utilities.formatDate(new Date(ms), 'UTC', 'yyyyMMdd'); }
function sixAnchor_(mode, tdMs) {
  if (mode === 'D') return ymdOf_(tdMs - 24 * H);
  if (mode === 'W') { const back = (new Date(tdMs).getUTCDay() - 3 + 7) % 7 || 7; return ymdOf_(tdMs - back * 24 * H); }
  const ym = ym_(tdMs), tw = thirdWedOf_(ym);
  if (tdMs > tw) return ymdOf_(tw);
  return ymdOf_(thirdWedOf_(ym % 100 === 1 ? ym - 89 : ym - 1));
}
function sixSummaries_() {
  const cache = CacheService.getScriptCache(), hit = cache.get('sixSum');
  if (hit) return JSON.parse(hit);
  const res = UrlFetchApp.fetch(APP_URL + 'data/bundle.json?t=' + Date.now(), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return [];
  const rows = (JSON.parse(res.getContentText()).summaries || []).slice(-60).map(x => ({ td: x.td, type: x.type, h: x.h, l: x.l }));
  cache.put('sixSum', JSON.stringify(rows), 600);
  return rows;
}
/** 回傳 { mode, hi, lo, t: [下一階, 下下階] }；at＝訊號時間（毫秒），d＝Yahoo 分K
 *  日＝前兩盤（現在日盤 → 前一天日盤＋昨晚夜盤；現在夜盤 → 今天日盤＋昨晚夜盤）的高低，這一盤到訊號為止破高／破底就納入 */
function sessTypeOf_(ms) { const t = new Date(ms + 8 * H), m = t.getUTCHours() * 60 + t.getUTCMinutes(); return m >= 15 * 60 || m < 5 * 60 + 5 ? 'N' : 'D'; }
function sixTargets_(dir, px, d, at) {
  const sess = {};
  const add = (k, h, l) => { const x = sess[k]; if (!x) sess[k] = { h: h, l: l }; else { x.h = Math.max(x.h, h); x.l = Math.min(x.l, l); } };
  sixSummaries_().forEach(x => add(x.td + (x.type === 'N' ? '0' : '1'), x.h, x.l));
  if (d && d.timestamp) {
    const q = d.indicators.quote[0];
    d.timestamp.forEach((t, i) => {
      const ms = fixYahoo_(t * 1000 - 60000);
      if (q.high[i] == null || ms >= at || sessionStartOf_(ms) == null) return;
      const ty = sessTypeOf_(ms);
      add(ymdOf_(tdAt_(ms)) + (ty === 'N' ? '0' : '1'), q.high[i], q.low[i]);
    });
  }
  const curMs = at - 60000, cur = ymdOf_(tdAt_(curMs)) + (sessTypeOf_(curMs) === 'N' ? '0' : '1');
  const base = Object.keys(sess).filter(k => k < cur).sort().slice(-2);
  if (!base.length) return null;
  let hi = Math.max.apply(null, base.map(k => sess[k].h)), lo = Math.min.apply(null, base.map(k => sess[k].l));
  if (sess[cur]) { hi = Math.max(hi, sess[cur].h); lo = Math.min(lo, sess[cur].l); }
  hi = Math.max(hi, px); lo = Math.min(lo, px);
  if (!(hi > lo)) return null;
  const mid = (hi + lo) / 2, half = hi - mid;
  const lv = [mid].concat(SIX_R.map(r => mid + half * r), SIX_R.map(r => mid - half * r)).map(Math.round).sort((p, q) => p - q);
  const t = dir > 0 ? lv.filter(v => v > px + 1) : lv.filter(v => v < px - 1).reverse();
  return { mode: 'D', hi: hi, lo: lo, t: t.slice(0, 2) };
}
function targetLine_(dir, px, d, at) {
  let r = null;
  try { r = sixTargets_(dir, px, d, at); } catch (err) { console.warn('六層目標失敗：' + err); }
  const pts = v => (v - px > 0 ? '+' : '−') + Math.abs(Math.round(v - px));
  if (!r || !r.t.length) return '🎯 參考目標 ' + fmt_(px + dir * TP1) + '（' + pts(px + dir * TP1) + '）／' + fmt_(px + dir * TP2) + '（' + pts(px + dir * TP2) + '）';
  const name = { D: '日', W: '週', M: '月' }[r.mode];
  return '🎯 六層目標（' + name + '）' + r.t.map(v => fmt_(v) + '（' + pts(v) + '）').join('／') + (r.t.length < 2 ? '，再上去看移動停利' : '');
}


// ================= 破底翻：低點被跌破 → 站回 → 往上 → 回測低點不破（5／15／30 分K） =================
// 回測 9/2～10/27 微台：5／15／30 分K 的破底翻，之後先漲 1R 的比例跟隨機進場差不多（沒有明顯優勢），所以通知只當提醒。
const SPR = { piv: 3, look: 80, breakAtr: 0.1, reclaimBars: 12, rallyAtr: 1.0, retestAtr: 0.35, retestBars: 40 };
function springAtr_(bars) {
  const out = []; let a = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i], p = bars[i - 1];
    const tr = p ? Math.max(b.h - b.l, Math.abs(b.h - p.c), Math.abs(b.l - p.c)) : b.h - b.l;
    if (i < 13) { out.push(null); continue; }
    a = a == null ? tr : (a * 13 + tr) / 14; out.push(a);
  }
  return out;
}
/** 回傳最後一根剛好觸發的破底翻（沒有就 null） */
function springLast_(bars) {
  const N = bars.length, A = springAtr_(bars), last = N - 1;
  for (let i = SPR.piv; i < N - SPR.piv; i++) {
    let isLow = true;
    for (let k = i - SPR.piv; k <= i + SPR.piv; k++) if (k !== i && bars[k].l < bars[i].l) { isLow = false; break; }
    if (!isLow || last - i > SPR.look + SPR.reclaimBars + SPR.retestBars) continue;
    const level = bars[i].l;
    let brk = -1;
    for (let j = i + SPR.piv + 1; j < N && j - i <= SPR.look; j++) { if (A[j] && bars[j].l < level - SPR.breakAtr * A[j]) { brk = j; break; } }
    if (brk < 0) continue;
    let low2 = bars[brk].l, rec = -1;
    for (let k = brk; k < N && k - brk <= SPR.reclaimBars; k++) { low2 = Math.min(low2, bars[k].l); if (bars[k].c > level) { rec = k; break; } }
    if (rec < 0) continue;
    let rallied = false, hi = bars[rec].h;
    for (let k = rec + 1; k < N && k - rec <= SPR.retestBars; k++) {
      const a = A[k]; if (!a) continue;
      const b = bars[k];
      if (b.c < level || b.l < low2) break;
      hi = Math.max(hi, b.h);
      if (!rallied) { if (hi >= level + SPR.rallyAtr * a) rallied = true; continue; }
      if (b.l <= level + SPR.retestAtr * a) {
        if (k === last) return { level: level, low2: low2, close: b.c, t: b.t, stop: low2 - 0.2 * a, target: b.c + (hi - low2), from: bars[i].t };
        break;
      }
    }
  }
  return null;
}
/** Yahoo 1 分K → 已收完的 per 分K（每盤從開盤起算） */
function minuteBars_(d, per) {
  const span = per * 60000, ts = d.timestamp || [], q = d.indicators.quote[0], map = {};
  let lastMin = 0;
  for (let i = 0; i < ts.length; i++) {
    const h = q.high[i], l = q.low[i], c = q.close[i];
    if ([h, l, c].some(v => v == null)) continue;
    const ms = fixYahoo_(ts[i] * 1000 - 60000), s = sessionStartOf_(ms);
    if (s == null) continue;
    lastMin = Math.max(lastMin, ms);
    const k = s + Math.floor((ms - s) / span) * span, b = map[k];
    if (!b) map[k] = { t: k, h: h, l: l, c: c, last: ms, s: s };
    else { b.h = Math.max(b.h, h); b.l = Math.min(b.l, l); if (ms >= b.last) { b.c = c; b.last = ms; } }
  }
  return Object.keys(map).map(k => map[k]).filter(b => {
    const hr = new Date(b.s + 8 * H).getUTCHours();
    const sEnd = b.s + (hr >= 15 ? 14 : 5) * H;
    return Math.min(b.t + span, sEnd) <= lastMin + 60000;
  }).sort((a, b) => a.t - b.t);
}
function springMinutes_(d, props) {
  [5, 15].forEach(tf => springNotify_(minuteBars_(d, tf), tf, props));
}
function springNotify_(bars, tf, props) {
  if (!bars || bars.length < 30) return;
  const sig = springLast_(bars); if (!sig) return;
  const key = 'spring' + tf; if (Number(props.getProperty(key) || 0) >= sig.t) return;
  props.setProperty(key, String(sig.t));
  const ce = JSON.parse(props.getProperty('ce') || '{}').dir || 0;
  const timeTxt = Utilities.formatDate(new Date(sig.t + tf * 60000), 'Asia/Taipei', 'MM/dd HH:mm');
  notify_('🔄 破底翻｜' + tf + '分K 回測不破，做多參考 ' + fmt_(sig.close), [
    '📍 低點 ' + fmt_(sig.level) + ' 被跌破到 ' + fmt_(sig.low2) + '，站回後往上，' + timeTxt + ' 回測不破（收 ' + fmt_(sig.close) + '）',
    '🛡 停損 ' + fmt_(sig.stop) + '（破底低點下方，風險約 ' + fmt_(sig.close - sig.stop) + ' 點）',
    '🎯 N 字目標 ' + fmt_(sig.target),
    ce > 0 ? '✅ 主開關＝多（順勢）' : ce < 0 ? '⚠️ 主開關＝空（逆勢，回測勝率更低，建議不做）' : '主開關未定',
    '回測 9/2～10/27：破底翻勝率跟隨機進場差不多，當提醒用，進場還是看傑哥＋主開關',
  ].join('\n'), 'red_circle', 4);
}



// ================= Plutus Core（TradingView 快訊 → 雙訊號推播） =================
// 使用者的看法：三角形＝提前預警（會變動）；三角形＋頂／底同向＝「雙訊號」是主要進場依據；副圖「狀態轉強／轉弱」同向更穩。
// TradingView 每個 Plutus 快訊都打到同一個 Webhook 網址；訊息只要含「向上三角／向下三角／底／頂／狀態轉強／狀態轉弱」等字就認得。
const PL_PAIR_MIN = 30, PL_CONFIRM_MIN = 60;   // 三角與頂底相隔 30 分鐘內算雙訊號；雙訊號後 60 分鐘內副圖轉向算確認
function plutusKind_(t) {
  t = String(t || '');
  if (!/Plutus|三角|狀態轉|輔助標記/.test(t) && !/^\s*(Plutus\s*)?(訊號)?[｜|]?\s*(底|頂|支撐|阻力)\s*$/.test(t)) return null;
  if (/向上三角|上三角/.test(t)) return { k: 'tri', side: 1, name: '向上三角' };
  if (/向下三角|下三角/.test(t)) return { k: 'tri', side: -1, name: '向下三角' };
  if (/狀態轉強/.test(t)) return { k: 'sub', side: 1, name: '副圖轉強' };
  if (/狀態轉弱/.test(t)) return { k: 'sub', side: -1, name: '副圖轉弱' };
  if (/輔助標記/.test(t)) return { k: 'misc', side: 0, name: '輔助標記更新' };
  if (/支撐/.test(t)) return { k: 'sr', side: 1, name: '撐' };
  if (/阻力/.test(t)) return { k: 'sr', side: -1, name: '阻' };
  if (/頂/.test(t)) return { k: 'tb', side: -1, name: '頂' };
  if (/底/.test(t)) return { k: 'tb', side: 1, name: '底' };
  return null;
}
function plutusPrice_(t, props) {
  const m = String(t).match(/(\d{2},?\d{3}(?:\.\d+)?)/);
  if (m) return Number(m[1].replace(',', ''));
  const zs = JSON.parse(props.getProperty('zs') || '{}');
  return zs.bars && zs.bars.length ? zs.bars[zs.bars.length - 1].c : null;
}
function plutusCtx_(side, props) {
  const ce = JSON.parse(props.getProperty('ce') || '{}').dir || 0, zs = JSON.parse(props.getProperty('zs') || '{}').dir || 0;
  const w = d => d > 0 ? '多' : d < 0 ? '空' : '未定';
  return [
    (ce === side ? '✅' : '⚠️') + ' 主開關（60 分K 吊燈）＝' + w(ce),
    (zs === side ? '✅' : '⚠️') + ' 傑哥帶狀（5 分K）＝' + w(zs),
    fiveAlign_(side, props),
  ].join('\n');
}
function plutusPost_(body, at) {
  const kd = plutusKind_(body); if (!kd) return;
  const props = PropertiesService.getScriptProperties(), now = at || Date.now(), M = 60000;   // at＝快訊到達時間（佇列晚 1 分鐘處理也不影響配對）
  const st = JSON.parse(props.getProperty('plutus') || '{}');
  const key = kd.k + kd.side;
  if (st.last && st.last[key] && now - st.last[key] < 3 * M) return;   // TradingView 重送就略過
  st.last = st.last || {}; st.last[key] = now;
  const px = plutusPrice_(body, props), pxTxt = px ? ' ' + fmt_(px) : '';
  const dirTxt = s => s > 0 ? '多' : '空';
  const subLine = side => st.sub ? (st.sub.side === side ? '✅ 副圖同向（' + st.sub.name + '）' : '⚠️ 副圖還沒配合（目前' + st.sub.name + '）') : '副圖：還沒收到狀態快訊';
  if (kd.k === 'tri' || kd.k === 'tb') {
    st[kd.k] = { side: kd.side, t: now, name: kd.name, px: px };
    const other = st[kd.k === 'tri' ? 'tb' : 'tri'];
    const paired = other && other.side === kd.side && now - other.t <= PL_PAIR_MIN * M;
    const dupDbl = st.dbl && st.dbl.side === kd.side && now - st.dbl.t < PL_CONFIRM_MIN * M;
    if (paired && !dupDbl) {
      st.dbl = { side: kd.side, t: now, px: px, confirmed: st.sub && st.sub.side === kd.side };
      sigLog_('Plutus雙訊號', kd.side, px, {});
      notify_((kd.side > 0 ? '🔷▲ Plutus 雙訊號｜做多' : '🔷▼ Plutus 雙訊號｜做空') + pxTxt,
        (kd.side > 0 ? '向上三角＋底' : '向下三角＋頂') + '\n' + subLine(kd.side) + '\n' + plutusCtx_(kd.side, props), kd.side > 0 ? 'red_circle' : 'green_circle', 5);
    } else if (kd.k === 'tri') {
      // 三角單獨＝預警：只在 App 的 Plutus 卡片顯示，不推 Telegram（避免太吵）
      sigLog_('Plutus三角', kd.side, px, {});
    }
  }
  // 三角＋撐／阻（社群用法：先列入關注，等上副圖同向再加強）；只在沒有同向雙訊號時才發
  if (kd.k === 'tri' || kd.k === 'sr') {
    if (kd.k === 'sr') { st.sr = { side: kd.side, t: now, name: kd.name, px: px }; sigLog_('Plutus撐阻', kd.side, px, {}); }
    const a = st.tri, b = st.sr;
    const pair = a && b && a.side === b.side && Math.abs(a.t - b.t) <= PL_PAIR_MIN * M;
    const dupF = st.focus && st.focus.side === kd.side && now - st.focus.t < PL_CONFIRM_MIN * M;
    const dblNow = st.dbl && st.dbl.side === kd.side && now - st.dbl.t < PL_CONFIRM_MIN * M;
    if (pair && !dupF && !dblNow) {
      st.focus = { side: kd.side, t: now, px: px, confirmed: st.sub && st.sub.side === kd.side && now - st.sub.t <= PL_CONFIRM_MIN * M };
      sigLog_('Plutus關注', kd.side, px, {});
      notify_('🔶 Plutus 關注｜' + (kd.side > 0 ? '向上三角＋撐' : '向下三角＋阻') + pxTxt,
        '先列入關注，等上副圖同向再加強\n' + subLine(kd.side) + '\n' + plutusCtx_(kd.side, props), 'large_orange_diamond', 3);
    }
  }
  // 💎 三合一：三角＋頂／底＋撐／阻 同向、30 分鐘內都出現 → Plutus 模擬單才進場（使用者 11/19 決定：頂底配三角較穩，三個到齊再進）
  if (kd.k === 'tri' || kd.k === 'tb' || kd.k === 'sr') {
    const all3 = [st.tri, st.tb, st.sr].every(x => x && x.side === kd.side && now - x.t <= PL_PAIR_MIN * M);
    const dup3 = st.tri3 && st.tri3.side === kd.side && now - st.tri3.t < PL_CONFIRM_MIN * M;
    if (all3 && !dup3) {
      st.tri3 = { side: kd.side, t: now, px: px };
      sigLog_('Plutus三合一', kd.side, px, {});
      const ce3 = JSON.parse(props.getProperty('ce') || '{}').dir || 0;   // 11/21 起：還要順主開關（60 分K 吊燈）才下模擬單
      if (ce3 === kd.side) { try { paperOrder_('Plutus', kd.side, px, '💎 Plutus 三合一＋順主開關'); } catch (err) { console.warn('模擬下單失敗：' + err); } }
      notify_((kd.side > 0 ? '💎▲ Plutus 三合一｜做多' : '💎▼ Plutus 三合一｜做空') + pxTxt,
        (kd.side > 0 ? '向上三角＋底＋撐' : '向下三角＋頂＋阻') + '，30 分鐘內到齊' + (ce3 === kd.side ? '' : '（逆主開關，模擬單不進場）') + '\n' + subLine(kd.side) + '\n' + plutusCtx_(kd.side, props), kd.side > 0 ? 'red_circle' : 'green_circle', 5);
    }
  }
  if (kd.k === 'sub') {
    sigLog_('Plutus副圖', kd.side, px, {});
    st.sub = { side: kd.side, t: now, name: kd.name };
    if (st.focus && !st.focus.confirmed && st.focus.side === kd.side && now - st.focus.t <= PL_CONFIRM_MIN * M && !(st.dbl && now - st.dbl.t <= PL_CONFIRM_MIN * M)) {
      st.focus.confirmed = true;
      notify_('✅ Plutus 關注加強｜' + (kd.side > 0 ? '三角＋撐＋副圖轉強' : '三角＋阻＋副圖轉弱') + pxTxt, '跟 ' + Math.round((now - st.focus.t) / M) + ' 分鐘前的關注同向\n' + plutusCtx_(kd.side, props), 'white_check_mark', 4);
    }
    if (st.dbl && !st.dbl.confirmed && now - st.dbl.t <= PL_CONFIRM_MIN * M) {
      if (st.dbl.side === kd.side) {
        st.dbl.confirmed = true;
        notify_('✅ Plutus 副圖確認｜雙訊號做' + dirTxt(kd.side) + pxTxt, kd.name + '，跟 ' + Math.round((now - st.dbl.t) / M) + ' 分鐘前的雙訊號同向\n' + plutusCtx_(kd.side, props), 'white_check_mark', 4);
      } else {
        notify_('⚠️ Plutus 副圖反向｜' + kd.name + pxTxt, '跟 ' + Math.round((now - st.dbl.t) / M) + ' 分鐘前的雙訊號（做' + dirTxt(st.dbl.side) + '）相反，有單考慮減碼', 'warning', 4);
      }
    }
  }
  props.setProperty('plutus', JSON.stringify(st));
}
function testPlutus() {
  PropertiesService.getScriptProperties().deleteProperty('plutus');
  ['Plutus 訊號｜狀態轉強', 'Plutus 訊號｜向上三角 43705', 'Plutus 訊號｜底 43705'].forEach(t => plutusPost_(t));
}


// ================= 模擬交易（紙上下單）：訊號 → 下單佇列 → 模擬成交 → Telegram＋App =================
// 每本帳 1 口微台、每筆扣 PAPER_COST 點：
//   SOP-斜率跟隨（真單跟這本）：12/24 起帶狀反翻但吊燈同方向就先抱著，兩個都反向才出場
//   SOP-120／SOP-180／SOP-ATR：⚡ SOP 全部符合就進場；移動停利 120／180／3×ATR，或傑哥帶狀反向翻就出場（跟回測同規則）
//   Plutus-180：💎 三合一＋順主開關才進場；移動停利 180，或反向三合一反手
// 之後接真單：電腦上的下單程式讀 orders（doGet action=paper），照單送到券商；模擬照常記錄當對照。
const PAPER_COST = 5, PAPER_SHEET = '模擬交易', PAPER_TRAIL = 180;
const PAPER_BOOKS = {
  'SOP-120': { src: 'SOP', trail: 120, note: '傑哥 SOP｜移動停利 120' },
  'SOP-180': { src: 'SOP', trail: 180, note: '傑哥 SOP｜移動停利 180' },
  'SOP-ATR': { src: 'SOP', trail: 'atr', note: '傑哥 SOP｜移動停利 3×ATR' },
  // 12/18 回測 9/2～12/17 只做有斜率：固定 180 → 95 筆 +4,409；賺 350 後改跟斜率 → 95 筆 +6,063，回落同為 −809
  'SOP-斜率跟隨': { src: 'SOP', trail: 180, minEr: 0.1, follow: 350, hold: true, note: '有斜率才進｜先移動停利 180，賺 350 點後改跟斜率＋保本（成本+5；斜率連續 3 根變平、收盤破通道、回保本才出場）；帶狀反翻但 60 分K 吊燈還同方向就先抱著，兩個都反向才出場｜追價（效率 ≥ 0.2）先不做，30 分鐘內拉回通道上緣（空單下緣）才進，移動停利一樣 180｜進場和「斜率變差先獲利」由電腦小視窗的策略開關決定' },
  // 12/24 兩本對照模擬帳（拉回上緣 12/25 起真單帳也做，這本留著單獨看成績）：追價被跳過後，30 分鐘內拉回通道上緣（空單下緣）才進；有斜率時拉回中線、收盤收回來才進
  '拉回上緣': { src: '拉回', trail: 120, follow: 350, hold: true, sim: true, note: '帶狀翻向但算追價（效率 ≥ 0.2）沒做的單，30 分鐘內拉回通道邊緣才進｜移動停利 120，賺 350 點後跟斜率' },
  '傑哥中線': { src: '中線', trail: 120, follow: 350, hold: true, sim: true, note: '帶狀與吊燈同向、效率 ≥ 0.2，5 分K 拉回通道中線又收回來才進，每段帶狀一次｜移動停利 120，賺 350 點後跟斜率' },
  'Plutus-180': { src: 'Plutus', trail: 180, note: 'Plutus 三合一＋順主開關｜移動停利 180' },
};
// SOP-ATR：進場當下用最近 14 根 5 分K 平均高低差 ×3 當移動停利（盤靜窄、盤亂寬），夾在 120～600 點
const PAPER_ATR_MULT = 3, PAPER_ATR_MIN = 120, PAPER_ATR_MAX = 600;
function paperAtrTrail_() {
  const zs = JSON.parse(PropertiesService.getScriptProperties().getProperty('zs') || '{}'), b = (zs.bars || []).slice(-14).filter(x => x.h != null && x.l != null);
  if (b.length < 5) return 180;
  const atr = b.reduce((a, x) => a + (x.h - x.l), 0) / b.length;
  return Math.round(Math.min(PAPER_ATR_MAX, Math.max(PAPER_ATR_MIN, atr * PAPER_ATR_MULT)));
}
function paperState_() { return JSON.parse(PropertiesService.getScriptProperties().getProperty('paper') || '{"books":{},"orders":[],"seq":0}'); }
/** 指令碼屬性一格最多 9KB：訂單太多就從最舊的刪，避免整本帳存不進去 */
function paperSave_(st) {
  st.orders = (st.orders || []).slice(-50);
  const size = x => unescape(encodeURIComponent(x)).length;
  let j = JSON.stringify(st); while (size(j) > 7800 && st.orders.length > 10) { st.orders.shift(); j = JSON.stringify(st); }
  PropertiesService.getScriptProperties().setProperty('paper', j);
}
function paperSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(PAPER_SHEET);
  if (!sh) { sh = ss.insertSheet(PAPER_SHEET); sh.appendRow(['時間', '策略', '動作', '方向', '價格', '損益點（已扣成本）', '備註']); }
  return sh;
}
function paperLastPx_() {
  const zs = JSON.parse(PropertiesService.getScriptProperties().getProperty('zs') || '{}');
  return zs.bars && zs.bars.length ? zs.bars[zs.bars.length - 1].c : null;
}
/** 平倉一本帳，回傳一行說明（呼叫端決定要不要合併成一則通知） */
function paperClose_(st, book, px, why, at) {
  const pos = st.books[book]; if (!pos) return null;
  const pnl = (px - pos.px) * pos.side - PAPER_COST;
  if (!(PAPER_BOOKS[book] || {}).sim) st.orders.push({ id: ++st.seq, at: at, book: book, act: 'close', side: -pos.side, qty: 1, px: px, why: why });
  paperSheet_().appendRow([new Date(at), book, '出場（' + why + '）', pos.side > 0 ? '多' : '空', px, pnl, '進場 ' + pos.px + (pos.test ? '｜測試' : '')]);
  delete st.books[book];
  if (!pos.test) evLog_({ book: book, act: 'close', side: -pos.side, px: px, why: why + '｜進場 ' + fmt_(pos.px) + '，' + (pnl >= 0 ? '+' : '') + Math.round(pnl) + ' 點' });
  return { book: book, pnl: pnl, line: (pnl >= 0 ? '✅ ' : '❌ ') + book + ' ' + (pos.side > 0 ? '多單' : '空單') + '：' + fmt_(pos.px) + ' → ' + fmt_(px) + '，' + (pnl >= 0 ? '+' : '') + Math.round(pnl) + ' 點（' + why + '）' };
}
function paperNotifyClose_(rs, title) {
  rs = rs.filter(Boolean); if (!rs.length) return;
  const tot = rs.reduce((a, r) => a + r.pnl, 0);
  notify_((tot >= 0 ? '🧪✅ ' : '🧪❌ ') + title, rs.map(r => r.line).join('\n') + '\n（已扣 ' + PAPER_COST + ' 點成本，模擬交易）', 'test_tube', 3);
}
/** 策略訊號 → 這個訊號來源的每本帳都下單（同方向已有單就不動；反向先平倉再反手），合併成一則通知 */
function paperOrder_(src, side, px, why, test, er) {
  px = px || paperLastPx_(); if (!px || !side) return;
  const st = paperState_(), now = Date.now();
  st.books = st.books || {}; st.orders = st.orders || [];
  const cfg = test ? { '測試': { src: src, trail: PAPER_TRAIL } } : PAPER_BOOKS;
  const opened = [], closed = [], off = b => !test && src === 'SOP' && b === PULL_REAL && !strat_().sop;   // 真單帳沒選策略 1
  if (!test) Object.keys(cfg).filter(b => cfg[b].src === src && cfg[b].minEr && !(er != null && er >= cfg[b].minEr)).forEach(book =>
    evLog_({ book: book, act: 'skip', side: side, px: px, er: er, why: why + '，但偏平（效率 ' + (er == null ? '?' : er.toFixed(2)) + ' < ' + cfg[book].minEr + '），這本只做有斜率' + (st.books[book] ? '；原本的' + (st.books[book].side > 0 ? '多單' : '空單') + '照抱' : '') }));
  Object.keys(cfg).filter(b => cfg[b].src === src && !(cfg[b].minEr && !(er != null && er >= cfg[b].minEr))).forEach(book => {
    const pos = st.books[book], tr = cfg[book].trail === 'atr' ? paperAtrTrail_() : cfg[book].trail;
    if (off(book)) { evLog_({ book: book, act: 'skip', side: side, px: px, er: er, why: why + '，但目前沒選「SOP 斜率吊燈」策略，不進場' }); return; }
    if (pos && pos.side === side) { if (!test) evLog_({ book: book, act: 'skip', side: side, px: px, er: er, why: why + '，但已經有同方向' + (side > 0 ? '多單' : '空單') + '（' + fmt_(pos.px) + '），不加碼' }); return; }
    if (pos) closed.push(paperClose_(st, book, px, '反向訊號反手', now));
    if (!cfg[book].sim) st.orders.push({ id: ++st.seq, at: now, book: book, act: 'open', side: side, qty: 1, px: px, why: why, trail: tr, k: '1' });
    st.books[book] = { side: side, px: px, t: now, best: px, lastT: now, trail: tr, test: !!test, er: er };
    if (!test) evLog_({ book: book, act: 'open', side: side, px: px, er: er, why: why + '｜移動停利 ' + tr + '，初始停損 ' + fmt_(px - side * tr) });
    paperSheet_().appendRow([new Date(now), book, '進場', side > 0 ? '多' : '空', px, '', why + (test ? '｜測試' : '')]);
    opened.push(book + '：停損 ' + fmt_(px - side * tr) + '（移動 ' + tr + ' 點）');
  });
  if (closed.length) paperNotifyClose_(closed, '模擬反手平倉｜' + src);
  if (opened.length) notify_('🧪 模擬下單｜' + src + ' ' + (side > 0 ? '做多' : '做空') + ' ' + fmt_(px), why + '\n' + opened.join('\n') + '\n（模擬交易，沒有真的下單）', 'test_tube', 3);
  paperSave_(st);
}
/** 群組只推真單跟的那本（標題含「斜率跟隨」），對照用的模擬帳標自己的名字，不會進群組 */
function paperTag_(book) { return book === 'SOP-斜率跟隨' ? '斜率跟隨' : '對照模擬 ' + book; }
function paperNotifyByBook_(rs, tail) { rs.filter(Boolean).forEach(r => paperNotifyClose_([r], paperTag_(r.book) + ' 出場' + (tail || ''))); }
/** 傑哥帶狀翻向：SOP 帳上反方向的單出場（回測就是這樣出場） */
function paperFlip_(dir, px) {
  const st = paperState_(); if (!st.books) return;
  // 12/24 使用者決定：斜率跟隨帳（hold）遇到帶狀反翻，60 分K 吊燈還同方向就先抱著（停損照舊碰到 180 就出）；兩個都反向才出場
  const ce = JSON.parse(PropertiesService.getScriptProperties().getProperty('ce') || '{}').dir || 0;
  const keep = Object.keys(st.books).filter(b => (PAPER_BOOKS[b] || {}).hold && st.books[b].side !== dir && ce === st.books[b].side);
  keep.forEach(b => {
    const p = st.books[b], w = p.side > 0 ? '多' : '空', s = paperStatus_({ x: p }, px).x;
    evLog_({ book: b, act: 'hold', side: p.side, px: px, why: '帶狀翻' + (dir > 0 ? '多' : '空') + '，但 60 分K 吊燈還是' + w + '，' + w + '單先抱著' });
    notify_('🧪 ' + paperTag_(b) + '｜帶狀翻' + (dir > 0 ? '多' : '空') + '，' + w + '單先抱著', '60 分K 吊燈還是' + w + '，先不出場\n' + fmt_(p.px) + ' → ' + fmt_(px) + '，' + s.text, 'test_tube', 3);
  });
  const rs = Object.keys(st.books).filter(b => (PAPER_BOOKS[b] || {}).src === 'SOP' && st.books[b].side !== dir && keep.indexOf(b) < 0).map(b => paperClose_(st, b, px, '傑哥反向翻', Date.now()));
  if (rs.length) {
    const fw = rs.filter(x => x && x.book && PAPER_BOOKS[x.book] && PAPER_BOOKS[x.book].follow), other = rs.filter(x => fw.indexOf(x) < 0);
    paperNotifyClose_(other, '模擬出場｜傑哥翻' + (dir > 0 ? '多' : '空'));
    paperNotifyClose_(fw, '斜率跟隨 出場｜傑哥反向翻' + (dir > 0 ? '多' : '空'));
    paperSave_(st);
  }
}
/** 某根 5 分K 收完時的通道（WMA24 高／低） */
function bandAt_(bars, i) { const w = bars.slice(i - 23, i + 1); return i < 23 ? null : { up: wma_(w.map(x => x.h), 24), lo: wma_(w.map(x => x.l), 24) }; }
// 12/31 真單策略開關（電腦小視窗選，隨 pcBeat_ 的 m 送上來，存屬性 stratM）：
//   1＝SOP 斜率吊燈進場、2＝追價後拉回進場、3＝斜率變差、有小賺就先走（出場方式；沒選 2 時用 1 的進場）。沒設定＝'12'（原本的規則）
const STRAT_WEAK_ER = 0.2, STRAT_WEAK_N = 3, STRAT_WEAK_MIN = 20;   // 效率連續 3 根 5 分K < 0.2，而且比成本多 20 點以上才走
function stratOk_(m) { return /^(1?2?3?)$/.test(m || '') && !!m; }
function strat_() {
  const v = PropertiesService.getScriptProperties().getProperty('stratM'), m = stratOk_(v) ? v : '12', has = k => m.indexOf(k) >= 0;
  return { m: m, sop: has('1') || !has('2'), pull: has('2'), weak: has('3') };
}
const PULL_BARS = 6, MID_ER = 0.2, PULL_REAL = 'SOP-斜率跟隨', PULL_TRAIL = 180, PULL_REAL_ON = true;   // 12/25 使用者決定真單也做拉回上緣；12/31 移動停利 120 → 180，平常用策略開關 2 控制
/** 對照帳「拉回上緣」：翻向（或吊燈剛轉、帶狀已同向）但算追價，30 分鐘內拉回通道邊緣、方向都沒變就進 */
function paperPull_(d, props) {
  const zs = JSON.parse(props.getProperty('zs') || '{}'), ce = JSON.parse(props.getProperty('ce') || '{}').dir || 0, B = zs.bars || [];
  if (B.length < 25 || !zs.dir) return;
  const had = props.getProperty('pullP'), S = JSON.parse(had || '{}'), last = B[B.length - 1];
  const key = zs.dir + '/' + ce, first = S.key == null;
  if (S.key !== key) {
    S.key = key; delete S.p;
    const er = effRatio_(B.map(x => x.c));
    const bk = paperState_().books || {}, sim = !bk['拉回上緣'], real = PULL_REAL_ON && strat_().pull && !bk[PULL_REAL];
    if (!first && ce === zs.dir && er != null && er >= CHASE_ER && (sim || real)) {
      S.p = { side: ce, t: last.t, seen: last.t + 240000, er: er, sim: sim, real: real };
      if (real) evLog_({ book: PULL_REAL, act: 'wait', side: ce, px: last.c, er: er, why: '追價先不做，30 分鐘內拉回通道' + (ce > 0 ? '上緣' : '下緣') + '才進' });
    }
  }
  const p = S.p;
  if (p) {
    const q = d.indicators.quote[0], ts = d.timestamp || [];
    for (let i = 0; i < ts.length && S.p; i++) {
      const h = q.high[i], l = q.low[i], o = q.open[i]; if (h == null || l == null || o == null) continue;
      const t = ts[i] * 1000 - 60000; if (t <= p.seen) continue; p.seen = t;
      const k = Math.floor(t / 300000) * 300000, prev = B.filter(b => b.t < k), after = prev.filter(b => b.t > p.t).length;
      if (after >= PULL_BARS) { delete S.p; break; }
      const c = bandAt_(prev, prev.length - 1); if (!c) continue;
      const lv = p.side > 0 ? c.up : c.lo;
      if (p.side > 0 ? l <= lv : h >= lv) {
        const px = Math.round(p.side > 0 ? Math.min(o, lv) : Math.max(o, lv)); delete S.p;
        props.setProperty('pullP', JSON.stringify(S));
        const why = '追價沒做，拉回通道' + (p.side > 0 ? '上緣' : '下緣') + '（原效率 ' + p.er.toFixed(2) + '）';
        if (p.sim) paperOrder_('拉回', p.side, px, why, false, p.er);
        // 真單用市價進：以最新一分鐘收盤當成交價；碰線超過 3 分鐘才發現就不追
        let j = ts.length - 1; while (j > i && q.close[j] == null) j--;
        if (p.real && q.close[j] != null && (ts[j] - ts[i]) <= 180) paperPullReal_(p.side, q.close[j], why, p.er);
      }
    }
  }
  const now = JSON.stringify(S); if (now !== had) props.setProperty('pullP', now);
}
/** 真單帳的拉回進場：空手才進、最多 1 口，移動停利 PULL_TRAIL；電腦讀 orders 照單送出 */
function paperPullReal_(side, px, why, er) {
  const st = paperState_(), now = Date.now(); st.books = st.books || {}; st.orders = st.orders || [];
  if (st.books[PULL_REAL] || !strat_().pull) return;   // 等待中關掉策略 2 就不進
  st.orders.push({ id: (st.seq = (st.seq || 0) + 1), at: now, book: PULL_REAL, act: 'open', side: side, qty: 1, px: px, why: why, trail: PULL_TRAIL, k: '2' });
  st.books[PULL_REAL] = { side: side, px: px, t: now, best: px, lastT: now, trail: PULL_TRAIL, er: er };
  paperSave_(st);   // 先存單再發通知，通知失敗也不影響下單
  evLog_({ book: PULL_REAL, act: 'open', side: side, px: px, er: er, why: why + '｜移動停利 ' + PULL_TRAIL + '，初始停損 ' + fmt_(px - side * PULL_TRAIL) });
  paperSheet_().appendRow([new Date(now), PULL_REAL, '進場', side > 0 ? '多' : '空', px, '', why]);
  notify_('⚡ 斜率跟隨｜拉回進場 ' + (side > 0 ? '做多 ' : '做空 ') + fmt_(px), why + '\n帶狀和 60 分K 吊燈都是' + (side > 0 ? '多' : '空') + '\n🛡 移動停利 ' + PULL_TRAIL + '，初始停損 ' + fmt_(px - side * PULL_TRAIL) + '；賺 350 點後改跟斜率', side > 0 ? 'red_circle' : 'green_circle', 5);
}
/** 對照帳「傑哥中線」：帶狀與吊燈同向、有斜率，5 分K 從外面拉回碰到中線、收盤又收回來就進；每段帶狀只做一次 */
function paperMid_(props) {
  const zs = JSON.parse(props.getProperty('zs') || '{}'), ce = JSON.parse(props.getProperty('ce') || '{}').dir || 0, B = zs.bars || [], n = B.length - 1;
  if (n < 26) return;
  const S = JSON.parse(props.getProperty('midP') || '{}'), b = B[n], seg = (JSON.parse(props.getProperty('zsFlip') || '{}').t || 0) + '/' + zs.dir;
  if (S.lastT === b.t) return;
  const start = S.lastT == null; S.lastT = b.t;
  const s = zs.dir, er = effRatio_(B.slice(0, n).map(x => x.c)), c = bandAt_(B, n - 1);
  if (!start && s && ce === s && S.used !== seg && er != null && er >= MID_ER && c && fixYahoo_(b.t) + 300000 > Date.now() - 15 * 60000 && !(paperState_().books || {})['傑哥中線']) {
    const m = (c.up + c.lo) / 2, pc = B[n - 1].c;
    if (s > 0 ? (pc > m && b.l <= m && b.c >= m) : (pc < m && b.h >= m && b.c <= m)) {
      S.used = seg; props.setProperty('midP', JSON.stringify(S));
      paperOrder_('中線', s, b.c, '拉回通道中線 ' + fmt_(m) + ' 又收回（效率 ' + er.toFixed(2) + '）', false, er);
    }
  }
  props.setProperty('midP', JSON.stringify(S));
}
/** 吊燈更新完再看一次：抱著的單，帶狀和吊燈都反向了就出場 */
function paperHoldCheck_(props) {
  const st = paperState_(); if (!st.books) return;
  const zs = JSON.parse(props.getProperty('zs') || '{}'), zd = zs.dir || 0, ce = JSON.parse(props.getProperty('ce') || '{}').dir || 0;
  const lp = JSON.parse(props.getProperty('lastPx') || 'null'), px = lp ? lp.c : paperLastPx_(); if (!px) return;
  const rs = Object.keys(st.books).filter(b => (PAPER_BOOKS[b] || {}).hold && zd === -st.books[b].side && ce === -st.books[b].side).map(b => paperClose_(st, b, px, '帶狀和 60 分K 吊燈都反向', Date.now()));
  if (rs.length) { paperNotifyByBook_(rs, '｜帶狀和吊燈都反向'); paperSave_(st); }
}
/** 每分鐘：用 Yahoo 走完的 1 分K 更新最有利價，碰到移動停利就出場 */
function paperTick_(d) {
  const st = paperState_(); if (!st.books || !Object.keys(st.books).length) return;
  const ts = d.timestamp || [], q = d.indicators.quote[0];
  let changed = false;
  Object.keys(st.books).forEach(book => {
    const pos = st.books[book], tr = pos.trail || PAPER_TRAIL;
    for (let i = 0; i < ts.length && st.books[book]; i++) {
      const h = q.high[i], l = q.low[i]; if (h == null || l == null) continue;
      const t = fixYahoo_(ts[i] * 1000 - 60000); if (t < pos.lastT) continue;
      const stop = pos.best - pos.side * tr;
      // 12/21 使用者要求：賺 350 改跟斜率後加保本（成本 +5 點），防突然大洗
      const be = pos.px + pos.side * FOLLOW_BE;
      if (pos.follow && ((pos.side > 0 && l <= be) || (pos.side < 0 && h >= be))) {
        const o = q.open && q.open[i] != null ? q.open[i] : be, gap = pos.side > 0 ? o < be : o > be, px = gap ? o : be;
        paperNotifyClose_([paperClose_(st, book, px, gap ? '跳空越過保本（成本+' + FOLLOW_BE + '），開盤價成交' : '回到保本（成本+' + FOLLOW_BE + '）出場', t + 60000)], '模擬出場｜' + book); changed = true; break;
      }
      if (!pos.follow && ((pos.side > 0 && l <= stop) || (pos.side < 0 && h >= stop))) {
        // 12/18：跳空開盤直接越過停損時，真實會用開盤價成交（例：12/18 08:45 開 39,578，停損 39,931 → 真實約 −419，不是 −66）
        const o = q.open && q.open[i] != null ? q.open[i] : stop, gap = pos.side > 0 ? o < stop : o > stop, px = gap ? o : stop;
        paperNotifyClose_([paperClose_(st, book, px, gap ? '跳空越過移動停利 ' + tr + '，開盤價成交' : '打到移動停利 ' + tr, t + 60000)], '模擬出場｜' + book); changed = true; break;
      }
      pos.best = pos.side > 0 ? Math.max(pos.best, h) : Math.min(pos.best, l);
      pos.lastT = t + 60000; changed = true;
      const fc = PAPER_BOOKS[book] && PAPER_BOOKS[book].follow;
      if (fc && !pos.follow && (pos.best - pos.px) * pos.side >= fc) {
        pos.follow = true;
        evLog_({ book: book, act: 'follow', side: pos.side, px: pos.best, why: '賺到 ' + fc + ' 點，停用移動停利，改跟斜率出場' });
        notify_('🧪 ' + paperTag_(book) + '｜賺 ' + fc + ' 點，改跟斜率', (pos.side > 0 ? '多單 ' : '空單 ') + fmt_(pos.px) + '，目前最有利 ' + fmt_(pos.best) + '\n不再用移動停利 ' + tr + '，改設保本 ' + fmt_(pos.px + pos.side * FOLLOW_BE) + '（成本+' + FOLLOW_BE + '）；之後 5 分K 斜率連續 ' + FOLLOW_FLAT_N + ' 根變平、收盤' + (pos.side > 0 ? '跌破下軌' : '站上上軌') + '、回到保本，或帶狀和吊燈都反向才出場\n（模擬交易）', 'test_tube', 3);
      }
    }
  });
  if (changed) paperSave_(st);
}
/** 有沒有賺，看電腦回報的真實成交價；沒有（假下單、沒跟到）才用模擬帳進場價 */
function paperCost_(pos) {
  const hb = JSON.parse(PropertiesService.getScriptProperties().getProperty('pcHb') || 'null');
  return hb && !hb.d && hb.v === pos.side && hb.e > 0 && Math.abs(hb.e - pos.px) < 300 ? hb.e : pos.px;
}
/** 每根收完的 5 分K：斜率跟隨帳已切換的話，斜率變平或收盤破通道就出場 */
function paperFollowBar_(c, up, lo, er, end) {
  const st = paperState_(); if (!st.books) return;
  const rs = []; let changed = false;
  Object.keys(st.books).forEach(book => {
    const pos = st.books[book]; if (!pos) return;
    if (!pos.follow) {   // 12/31 策略 3（只有真單帳）：還沒賺到 350、斜率變差而且有小賺就先走；斜率還在就繼續抱
      if (book !== PC_BOOK || (end && end <= pos.t)) return;   // 進場那根 K 棒不算
      pos.weakN = er != null && er < STRAT_WEAK_ER ? (pos.weakN || 0) + 1 : 0; changed = true;
      const cost = paperCost_(pos), g = (c - cost) * pos.side;
      if (strat_().weak && pos.weakN >= STRAT_WEAK_N && g >= STRAT_WEAK_MIN) rs.push(paperClose_(st, book, c, '斜率變差先獲利（效率 ' + er.toFixed(2) + '，連續 ' + pos.weakN + ' 根 < ' + STRAT_WEAK_ER + '）', Date.now()));
      return;
    }
    // 12/21：斜率變平要連續 FOLLOW_FLAT_N 根（15 分鐘）才出場；回測 9/2～12/18 一根就出 +5,435 → 連續 3 根 +5,696（只差在 8 筆斜率出場）
    pos.flatN = er != null && er < SLOPE_ER ? (pos.flatN || 0) + 1 : 0;
    const why = pos.flatN >= FOLLOW_FLAT_N ? '斜率連續 ' + pos.flatN + ' 根變平（效率 ' + er.toFixed(2) + '）' : (pos.side > 0 && c < lo) ? '收盤跌破通道下軌' : (pos.side < 0 && c > up) ? '收盤站上通道上軌' : '';
    if (why) rs.push(paperClose_(st, book, c, why, Date.now()));
    else changed = true;
  });
  if (rs.length) { paperNotifyByBook_(rs); paperSave_(st); }
  else if (changed) paperSave_(st);
}
const FOLLOW_FLAT_N = 3, FOLLOW_BE = 5;
/** 給自動下單程式的事件紀錄：每個訊號做了什麼、沒做的理由（最近 60 則） */
function evLog_(e) {
  try {
    const p = PropertiesService.getScriptProperties(), a = JSON.parse(p.getProperty('atev') || '[]');
    e.at = e.at || Date.now(); a.push(e);
    let s = JSON.stringify(a.slice(-60)); while (s.length > 8500) { a.shift(); s = JSON.stringify(a.slice(-60)); }
    p.setProperty('atev', s);
  } catch (err) { console.warn('事件紀錄失敗：' + err); }
}
/** 每本帳目前的狀態文字：移動停利還是跟斜率、停損在哪、浮動損益 */
function paperStatus_(books, px) {
  const o = {};
  Object.keys(books).forEach(b => {
    const p = books[b], tr = p.trail || PAPER_TRAIL, fc = (PAPER_BOOKS[b] || {}).follow;
    const pnl = px != null ? Math.round((px - p.px) * p.side) : null, stop = p.best - p.side * tr;
    o[b] = { side: p.side, entry: p.px, best: p.best, pnl: pnl, mode: p.follow ? 'follow' : 'trail', stop: p.follow ? null : stop,
      text: p.follow ? '跟斜率中：保本 ' + fmt_(p.px + p.side * FOLLOW_BE) + '｜斜率連續 ' + FOLLOW_FLAT_N + ' 根變平（效率 < ' + SLOPE_ER + '）、收盤' + (p.side > 0 ? '跌破下軌' : '站上上軌') + '，或帶狀和吊燈都反向才出場'
                     : '移動停利 ' + tr + '：停損 ' + fmt_(Math.round(stop)) + (fc ? '｜再賺到 ' + fc + ' 點（' + fmt_(p.px + p.side * fc) + '）改跟斜率' : '') + (b === PC_BOOK && strat_().weak ? '｜斜率變差（效率連 ' + STRAT_WEAK_N + ' 根 < ' + STRAT_WEAK_ER + '）且賺 ' + STRAT_WEAK_MIN + ' 點以上就先走' : '') };
  });
  return o;
}
/** App 讀取：目前倉位、最近成交、下單佇列 */
function paperView_() {
  const st = paperState_(), sh = paperSheet_(), n = sh.getLastRow(), k = Math.min(300, Math.max(0, n - 1));
  const rows = k ? sh.getRange(n - k + 1, 1, k, 7).getValues() : [];
  const P = PropertiesService.getScriptProperties(), lp = JSON.parse(P.getProperty('lastPx') || 'null'), zs = JSON.parse(P.getProperty('zs') || '{}'), ce = JSON.parse(P.getProperty('ce') || '{}');
  const px = lp ? lp.c : paperLastPx_();
  return { books: st.books || {}, cfg: PAPER_BOOKS, orders: (st.orders || []).slice(-20), trail: PAPER_TRAIL, cost: PAPER_COST, px: px, pxAt: lp ? lp.t : null, now: Date.now(), holi: HOLI, strat: strat_().m, tvLast: Number(P.getProperty('tvLast') || 0) || null,
    status: paperStatus_(st.books || {}, px), events: JSON.parse(P.getProperty('atev') || '[]'),
    market: { zs: zs.dir || 0, ce: ce.dir || 0, er: zs.bars && zs.bars.length > 24 ? effRatio_(zs.bars.map(x => x.c)) : null, slopeEr: SLOPE_ER },
    trades: rows.filter(r => String(r[1]).indexOf(VOID) !== 0).map(r => ({ at: r[0] instanceof Date ? r[0].toISOString() : String(r[0]), book: r[1], act: r[2], side: r[3], px: r[4], pnl: r[5] === '' ? null : Number(r[5]), note: r[6] })) };
}
/** 測試：開一張測試多單、馬上平倉，確認 Telegram 和 App 都收得到（網址加 ?action=papertest&key=密碼） */
function paperTest_() {
  const px = paperLastPx_() || 43700;
  paperOrder_('測試', 1, px, '🧪 串接測試', true);
  const st = paperState_(); paperNotifyClose_([paperClose_(st, '測試', px + 20, '測試平倉', Date.now())], '模擬出場｜測試'); paperSave_(st);
  return { ok: true, px: px };
}


// ================= 訊號紀錄：每個訊號記下當時條件，之後 240 分鐘追蹤走勢，用來找「什麼訊號值得下單」 =================
// 結果欄位（點數都是「順訊號方向」）：30／60／120／240 分後、240 分內最大順向（MFE）、最大逆向（MAE＝進場成本好不好）、先到 +180 還是 −180
const SIG_SHEET = '訊號紀錄', SIG_HORIZON = 240, SIG_HIT = 180;
const SIG_HEAD = ['時間', '類型', '方向', '價格', '主開關', '傑哥', '五線同向', '副圖', '追價效率', '時段', '30分', '60分', '120分', '240分', '最大順向', '最大逆向', '先到', '順勢分數'];
// 追蹤清單分段存（指令碼屬性單筆上限約 9KB，訊號多的日子一筆放不下）
function sigqGet_(props) {
  const n = Number(props.getProperty('sigqN') || 0);
  if (!n) return JSON.parse(props.getProperty('sigq') || '[]');   // 舊格式
  let t = ''; for (let k = 0; k < n; k++) t += props.getProperty('sigq' + k) || '';
  try { return JSON.parse(t || '[]'); } catch (err) { return []; }
}
function sigqSet_(props, q) {
  const t = JSON.stringify(q.slice(-120)), n = Math.max(1, Math.ceil(t.length / 4000)), old = Number(props.getProperty('sigqN') || 0);
  for (let k = 0; k < n; k++) props.setProperty('sigq' + k, t.slice(k * 4000, (k + 1) * 4000));
  for (let k = n; k < old; k++) props.deleteProperty('sigq' + k);
  props.setProperty('sigqN', String(n)); props.deleteProperty('sigq');
}
function sigSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(SIG_SHEET);
  if (!sh) { sh = ss.insertSheet(SIG_SHEET); sh.appendRow(SIG_HEAD); sh.setFrozenRows(1); }
  return sh;
}
function sigCtx_(side, o) {
  const props = PropertiesService.getScriptProperties();
  const zsSt = JSON.parse(props.getProperty('zs') || '{}');
  const ce = o.ce != null ? o.ce : (JSON.parse(props.getProperty('ce') || '{}').dir || 0);
  const zs = o.zs != null ? o.zs : (zsSt.dir || 0);
  let five = null;
  const f5 = JSON.parse(props.getProperty('f5') || 'null');
  if (f5 && f5.c && f5.c.length >= 242) five = fiveCount_(f5.c, f5.c.length - 1, side);
  const pl = JSON.parse(props.getProperty('plutus') || '{}');
  const sub = pl.sub && Date.now() - pl.sub.t < 180 * 60000 ? pl.sub.side : 0;
  const er = o.er != null ? o.er : (zsSt.bars && zsSt.bars.length > 25 ? effRatio_(zsSt.bars.map(x => x.c)) : null);
  const tp = new Date(Date.now() + 8 * H), m = tp.getUTCHours() * 60 + tp.getUTCMinutes();
  const sess = m >= 8 * 60 + 45 && m < 13 * 60 + 45 ? '日盤' : '夜盤';
  const score = (ce === side ? 1 : 0) + (zs === side ? 1 : 0) + (five != null && five >= 3 ? 1 : 0) + (sub === side ? 1 : 0);
  return { ce: ce, zs: zs, five: five, sub: sub, er: er, sess: sess, score: score };
}
/** 記一個訊號：先放進追蹤清單，240 分鐘後寫進試算表 */
function sigLog_(type, side, px, o) {
  try {
    px = px || paperLastPx_(); if (!px || !side) return;
    const props = PropertiesService.getScriptProperties(), q = sigqGet_(props), now = Date.now();
    if (q.some(x => x.type === type && x.side === side && now - x.t < 3 * 60000)) return;
    q.push({ t: now, type: type, side: side, px: px, ctx: sigCtx_(side, o || {}), mfe: 0, mae: 0, at: {}, first: '', lastT: now });
    sigqSet_(props, q);
  } catch (err) { console.warn('記錄訊號失敗：' + err); }
}
function sigTick_(d) {
  const props = PropertiesService.getScriptProperties();
  let q = sigqGet_(props); if (!q.length) return;
  const ts = d.timestamp || [], qq = d.indicators.quote[0], now = Date.now(), done = [];
  q.forEach(x => {
    for (let i = 0; i < ts.length; i++) {
      const h = qq.high[i], l = qq.low[i], c = qq.close[i]; if (h == null || l == null || c == null) continue;
      const t = fixYahoo_(ts[i] * 1000 - 60000); if (t < x.lastT || t >= x.t + SIG_HORIZON * 60000) continue;
      const fav = x.side > 0 ? h - x.px : x.px - l, adv = x.side > 0 ? x.px - l : h - x.px;
      if (!x.first) { if (adv >= SIG_HIT && fav >= SIG_HIT) x.first = '同根'; else if (fav >= SIG_HIT) x.first = '+' + SIG_HIT; else if (adv >= SIG_HIT) x.first = '-' + SIG_HIT; }
      x.mfe = Math.max(x.mfe, fav); x.mae = Math.max(x.mae, adv);
      const mins = (t + 60000 - x.t) / 60000;
      [30, 60, 120, 240].forEach(k => { if (mins >= k && x.at[k] == null) x.at[k] = Math.round((c - x.px) * x.side); });
      x.lastT = t + 60000;
    }
    if (now - x.t >= SIG_HORIZON * 60000) done.push(x);
  });
  if (done.length) {
    const sh = sigSheet_(), w = v => v > 0 ? '多' : v < 0 ? '空' : '—';
    done.forEach(x => sh.appendRow([new Date(x.t), x.type, w(x.side), x.px, w(x.ctx.ce), w(x.ctx.zs), x.ctx.five == null ? '' : x.ctx.five, w(x.ctx.sub),
      x.ctx.er == null ? '' : Math.round(x.ctx.er * 100) / 100, x.ctx.sess, x.at[30] != null ? x.at[30] : '', x.at[60] != null ? x.at[60] : '', x.at[120] != null ? x.at[120] : '', x.at[240] != null ? x.at[240] : '',
      Math.round(x.mfe), Math.round(x.mae), x.first || '都沒到', x.ctx.score]));
    q = q.filter(x => done.indexOf(x) < 0);
  }
  sigqSet_(props, q);
}
/** 統計：依「類型」與「類型×順勢分數」分組，算勝率（240 分後為正）、平均點數、先到 +180 的比例、平均逆向（進場成本） */
function reviewStats_(days) {
  const sh = sigSheet_(), n = sh.getLastRow(); if (n < 2) return { groups: [], n: 0, pending: JSON.parse(PropertiesService.getScriptProperties().getProperty('sigq') || '[]').length };
  const from = Date.now() - days * 24 * H;
  const rows = sh.getRange(2, 1, n - 1, SIG_HEAD.length).getValues().filter(r => r[0] instanceof Date && r[0].getTime() >= from && String(r[1]).indexOf(VOID) !== 0);
  const g = {};
  const add = (k, r) => {
    const v = Number(r[13]); if (r[13] === '' || isNaN(v)) return;
    const o = g[k] = g[k] || { key: k, n: 0, win: 0, sum: 0, hitUp: 0, hitDn: 0, mae: 0, mfe: 0 };
    o.n++; o.sum += v; if (v > 0) o.win++; if (r[16] === '+' + SIG_HIT) o.hitUp++; if (r[16] === '-' + SIG_HIT) o.hitDn++; o.mae += Number(r[15]) || 0; o.mfe += Number(r[14]) || 0;
  };
  rows.forEach(r => {
    add(r[1], r);
    add(r[1] + '｜順勢 ' + r[17] + '/4', r);
    add(r[1] + '｜' + (r[4] === r[2] ? '順主開關' : '逆主開關'), r);
    add(r[1] + '｜' + r[9], r);
  });
  const groups = Object.keys(g).map(k => { const o = g[k]; return { key: k, n: o.n, winRate: o.win / o.n, avg: o.sum / o.n, hitUp: o.hitUp / o.n, hitDn: o.hitDn / o.n, mae: o.mae / o.n, mfe: o.mfe / o.n }; })
    .sort((a, b) => b.avg - a.avg);
  return { days: days, n: rows.length, groups: groups, pending: JSON.parse(PropertiesService.getScriptProperties().getProperty('sigq') || '[]').length };
}
/** 每週復盤：週六夜盤收盤後（05:00 起）自動發一次；網址 ?action=reviewsend&key=密碼 可手動觸發 */
function weeklyMaybe_() {
  const t = new Date(Date.now() + 8 * H); if (t.getUTCDay() !== 6 || t.getUTCHours() !== 5) return;
  const props = PropertiesService.getScriptProperties(), wk = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd');
  if (props.getProperty('weeklyDone') === wk) return;
  props.setProperty('weeklyDone', wk);
  weeklyReview_();
}
function weeklyReview_() {
  const R = reviewStats_(7), A = reviewStats_(28), sg = v => (v >= 0 ? '+' : '') + Math.round(v);
  const line = o => o.key + '：' + o.n + ' 筆｜勝率 ' + Math.round(o.winRate * 100) + '%｜平均 ' + sg(o.avg) + '｜先到+180 ' + Math.round(o.hitUp * 100) + '%｜平均逆向 ' + Math.round(o.mae);
  const main = R.groups.filter(o => o.key.indexOf('｜') < 0);
  const best = A.groups.filter(o => o.key.indexOf('｜') >= 0 && o.n >= 5).slice(0, 5);
  const worst = A.groups.filter(o => o.key.indexOf('｜') >= 0 && o.n >= 5).slice(-3).reverse();
  // 模擬單本週成績
  const P = paperView_(), wk = Date.now() - 7 * 24 * H, books = {};
  P.trades.filter(t => t.pnl != null && Date.parse(t.at) >= wk && !/測試/.test(String(t.note) + t.book)).forEach(t => { const b = books[t.book] = books[t.book] || { n: 0, w: 0, s: 0 }; b.n++; b.s += t.pnl; if (t.pnl > 0) b.w++; });
  const paper = Object.keys(books).map(k => k + '：' + books[k].n + ' 筆｜勝率 ' + Math.round(books[k].w / books[k].n * 100) + '%｜' + sg(books[k].s) + ' 點').join('\n') || '本週沒有模擬成交';
  notify_('📊 每週復盤｜' + Utilities.formatDate(new Date(), 'Asia/Taipei', 'MM/dd'),
    '【本週各訊號（240 分後順向點數）】\n' + (main.map(line).join('\n') || '本週訊號還沒滿 240 分鐘') +
    '\n\n【近 4 週最值得做（至少 5 筆）】\n' + (best.map(line).join('\n') || '資料還不夠') +
    '\n\n【近 4 週最不值得做】\n' + (worst.map(line).join('\n') || '資料還不夠') +
    '\n\n【模擬單本週】\n' + paper, 'bar_chart', 3);
}

// ================= 電腦失聯警報（12/24）：自動下單程式每 15 秒來讀 ?action=paper 時順便回報部位，太久沒來就發私人 Telegram =================
// 只通知、不下單。pcHb＝最後回報（只有 doGet 寫）、pcAl＝警報狀態（只有 monitor 寫）、pcAck＝使用者按過「我已處理」的代碼（只有 pcack 寫），分開存才不會互相蓋掉
const PC_BOOK = 'SOP-斜率跟隨', PC_CHAT = '8521383399', PC_EXEC = 'https://script.google.com/macros/s/AKfycbzY6h-eIX_es-psdZHyHeEDh9zA_OKph5yCeWOrht4xy3g6lLsjb6LvKC0quTkbu9DLKw/exec';
const PC_LOST = 180000, PC_EXIT = 120000, PC_FAST = 10, PC_SLOW = 600000;   // 3 分鐘沒來＝失聯；出場訊號後 2 分鐘沒平倉要提醒；前 10 次每分鐘一則，之後每 10 分鐘一則
/** 收電腦回報。第一台回報的電腦會被記住，別人拿網址亂送不會蓋掉；原本那台超過一天沒來才換新的 */
function pcBeat_(p, now) {
  const P = PropertiesService.getScriptProperties(), id = String(p.pc || '');
  if (!/^[a-f0-9]{32}$/.test(id)) return null;
  const old = JSON.parse(P.getProperty('pcHb') || 'null');
  if (old && old.id !== id && now - old.t < 86400000) return 'other';
  if (stratOk_(p.m) && P.getProperty('stratM') !== p.m) { P.setProperty('stratM', p.m); evLog_({ book: PC_BOOK, act: 'strat', px: null, why: '真單策略改成 ' + p.m.split('').join('＋') }); }
  const v = Math.max(-1, Math.min(1, Math.round(Number(p.v) || 0))), e = Number(p.e) || 0, dry = p.d === '1' ? 1 : 0, own = p.o === '1' ? 1 : 0;   // own＝電腦接手晚成交的單，用自己的停損，模擬帳本來就沒有這口
  if (old && old.id === id && old.v === v && old.e === e && old.d === dry && (old.o || 0) === own && now - old.t < 25000) return 'ok';   // 沒變就不用每次都寫
  P.setProperty('pcHb', JSON.stringify({ id: id, t: now, v: v, e: e, d: dry, o: own }));
  return 'ok';
}
/** 交易時段，加上開盤前 15 分鐘（來得及重開電腦） */
function pcHours_(now) {
  if (inSession_(now)) return true;
  const t = tpe_(now);
  return isTd_(t.day) && ((t.m >= 8 * 60 + 30 && t.m < 8 * 60 + 45) || (t.m >= 14 * 60 + 45 && t.m < 15 * 60));
}
/** 能送單、而且開盤已滿 4 分鐘：電腦會在開盤有報價後自己平，太早催會誤導 */
function pcTrade_(now) {
  const t = tpe_(now), td = isTd_(t.day);
  return (td && t.m >= 8 * 60 + 49 && t.m < 13 * 60 + 45) || (td && t.m >= 15 * 60 + 4) || (t.m < 5 * 60 && isTd_(t.day - 86400000));
}
function pcSend_(title, body, ackId) {
  const text = '<b>' + esc_(title) + '</b>\n' + esc_(body) + (ackId ? '\n\n<a href="' + PC_EXEC + '?action=pcack&amp;id=' + ackId + '">我已處理，停止提醒</a>' : '');
  const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + TG_TOKEN + '/sendMessage', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ chat_id: PC_CHAT, text: text, parse_mode: 'HTML', disable_web_page_preview: true }),
  });
  return res.getResponseCode() === 200;
}
function pcWatch_(now) {
  const P = PropertiesService.getScriptProperties(), hb = JSON.parse(P.getProperty('pcHb') || 'null');
  if (!hb || !pcHours_(now)) return;
  const st = paperState_(), pos = (st.books || {})[PC_BOOK] || null, lost = now - hb.t > PC_LOST, real = !hb.d;
  const had = P.getProperty('pcAl'), al = JSON.parse(had || '{}');
  const missing = real && hb.v && !pos && !hb.o;   // 模擬帳已出場、電腦還回報有部位
  const trade = pcTrade_(now);
  if (missing && trade) al.exitSeen = al.exitSeen || now; else delete al.exitSeen;
  let kind = null;
  if (missing && now - al.exitSeen >= PC_EXIT) kind = 'exit';
  else if (lost && real && hb.v) kind = 'pos';
  else if (lost && real && pos && Math.abs(hb.t - pos.t) < 60000) kind = 'maybe';   // 剛出進場訊號就斷線，可能已經下單但來不及回報
  else if (lost) kind = 'flat';
  const save = () => { const t = JSON.stringify(al); if (t === '{}') { if (had) P.deleteProperty('pcAl'); } else if (t !== had) P.setProperty('pcAl', t); };
  if (!kind && missing && al.kind) { save(); return; }   // 還沒平掉，只是休市或剛開盤：不要誤報「已平倉」
  if (!kind) {
    if (al.kind) {
      const side0 = hb.v > 0 ? '多單 1 口' : hb.v < 0 ? '空單 1 口' : '空手';
      const title = al.kind === 'exit' ? '✅ 電腦已回報平倉' : '✅ 電腦恢復連線', body = '自動下單程式目前回報：' + side0 + (al.kind === 'flat' ? '' : '\n請用手機確認一次券商實際部位。');
      if (!pcSend_(title, body)) { save(); return; }
      nlog_(title, '', true); delete al.kind; delete al.n; delete al.last; delete al.ack;
    }
    save(); return;
  }
  const urgent = kind !== 'flat';
  if (al.kind !== kind) {
    const wasUrgent = al.kind && al.kind !== 'flat';
    al.kind = kind; al.n = 0; al.last = 0;
    if (!urgent) delete al.ack; else if (!wasUrgent || !al.ack) al.ack = Utilities.getUuid().replace(/-/g, '');   // 有部位的警報互相轉換時沿用同一個代碼，按過就不再吵
  }
  const acked = urgent && P.getProperty('pcAck') === al.ack;
  const due = urgent ? now - al.last >= (al.n < PC_FAST ? 50000 : PC_SLOW - 10000) : al.n === 0;
  if (acked || !due) { save(); return; }
  const min = Math.floor((now - hb.t) / 60000), at = Utilities.formatDate(new Date(hb.t), 'Asia/Taipei', 'HH:mm');
  const side = hb.v || (pos ? pos.side : 0), name = side > 0 ? '多單' : '空單', undo = side > 0 ? '賣出' : '買進';
  const lp = JSON.parse(P.getProperty('lastPx') || 'null'), pxTxt = lp ? '\n刀神最新價 ' + fmt_(lp.c) : '';
  const info = pos ? (paperStatus_({ x: Object.assign({}, pos) }, null).x) : null;
  const seen = lost ? '電腦最後回報 ' + at + '（' + min + ' 分鐘前）' : '電腦還在線上，但沒有回報平倉';
  let title, body;
  if (kind === 'exit') {
    title = '🚨 該平倉了，電腦沒有平掉'; body = name + ' 1 口' + (hb.e ? '，進場 ' + fmt_(hb.e) : '') + pxTxt + '\n出場訊號已經發出。' + seen + '。\n👉 打開手機期貨 App 先看部位，還在的話請' + undo + ' 1 口平倉。';
  } else if (kind === 'flat') {
    title = '⚠️ 電腦失聯（目前空手）'; body = seen + '。\n恢復之前，有訊號也不會自動下單。請看電腦是不是關機、睡眠、斷網，或自動下單程式沒開。\n空手只通知這一次。';
  } else {
    title = kind === 'pos' ? '🚨 電腦失聯，手上還有' + name + ' 1 口' : '🚨 電腦失聯，可能剛進了' + name + ' 1 口';
    body = seen + '。' + '\n進場 ' + fmt_(hb.e || pos.px) + pxTxt + (info ? '\n' + (info.stop != null ? '停損 ' + fmt_(info.stop) + '（移動停利）' : info.text) : '') + '\n⚠️ 恢復之前，停損不會自動執行。\n👉 打開手機期貨 App 確認部位，再決定要平倉（' + undo + ' 1 口）還是趕快恢復電腦。';
  }
  if (!pcSend_(title, body, urgent ? al.ack : null)) { console.warn('失聯警報沒送出，下一分鐘再試'); save(); return; }
  if (al.n === 0) nlog_(title, '', true);
  al.n += 1; al.last = now; save();
}
/** 「我已處理」頁：要再按一次才算，避免連結被預覽就自動關掉警報 */
function pcAckPage_(p) {
  const P = PropertiesService.getScriptProperties(), al = JSON.parse(P.getProperty('pcAl') || '{}'), id = String(p.id || '');
  const page = b => HtmlService.createHtmlOutput('<div style="font:20px/1.7 sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem">' + b + '</div>').addMetaTag('viewport', 'width=device-width, initial-scale=1');
  if (!al.ack || id !== al.ack) return page('這個警報已經結束，不用再處理。');
  if (p.ok === '1') { P.setProperty('pcAck', id); return page('<b>已停止這次提醒。</b><br>電腦恢復連線時會再通知你。'); }
  return page('<b>要停止這次的失聯提醒嗎？</b><br>請先確認部位已經處理好。<br><br><a target="_top" style="display:inline-block;padding:.8rem 1.4rem;background:#b3261e;color:#fff;border-radius:.5rem;text-decoration:none" href="' + PC_EXEC + '?action=pcack&amp;ok=1&amp;id=' + id + '">已處理，停止提醒</a>');
}

// ================= 12/25 休市重播清理（只跑一次） =================
// 12/25 休市，但舊版不認得國定假日：Yahoo 把 12/24 夜盤標成週日，被拉回 48 小時變成 12/25 晚上，整盤重播一次。
// 這裡把 12/25 15:00 之後的假訊號、假模擬單作廢（試算表只在名稱前加「作廢｜」，不刪列），指標狀態還原成 12/24 夜盤收盤時的樣子。
const VOID = '作廢｜';
function holiFix_() {
  const P = PropertiesService.getScriptProperties(), T0 = Date.UTC(2026, 11, 25, 7) /* 12/25 15:00 */, T1 = Date.UTC(2026, 11, 26, 0);
  if (P.getProperty('holiFix') === '1225') return;
  if (Date.now() < T0 || Date.now() > Date.UTC(2026, 11, 28, 0, 40)) return;   // 只在這次連假、週一開盤前做
  const fake = t => t >= T0 && t < T1;
  const d = chartData_('WTM&', true); if (d.error || !d.timestamp || d.timestamp.length < 800) return;   // 要拿到完整夜盤才做，不然下一分鐘再試
  const q = d.indicators.quote[0], map = {}; let end = 0, lastC = null;
  d.timestamp.forEach((ts, i) => {
    const h = q.high[i], l = q.low[i], c = q.close[i]; if (h == null || l == null || c == null) return;
    const t = ts * 1000 - 60000, k = Math.floor(t / 300000) * 300000, b = map[k];
    if (!b) map[k] = { t: k, h: h, l: l, c: c }; else { b.h = Math.max(b.h, h); b.l = Math.min(b.l, l); b.c = c; }
    if (t + 60000 > end) { end = t + 60000; lastC = c; }
  });
  if (tpe_(fixYahoo_(end - 60000)).day !== Date.UTC(2026, 11, 25) || fixYahoo_(end - 60000) > Date.UTC(2026, 11, 24, 21, 5)) return;   // 必須停在 12/25 凌晨收盤
  // 帶狀：從目前狀態把這個夜盤剩下的 K 棒安靜跑完
  const st = JSON.parse(P.getProperty('zs') || 'null'); if (!st || !st.bars) return;
  const byT = {}; st.bars.forEach(b => { const t = toYahoo_(fixYahoo_(b.t)); byT[t] = { t: t, h: b.h, l: b.l, c: b.c }; });
  Object.keys(map).forEach(k => { byT[k] = map[k]; });
  const bars = Object.keys(byT).map(k => byT[k]).sort((a, b) => a.t - b.t); let flip = null;
  bars.forEach((b, i) => {
    if (b.t <= st.lastT || i < 23) return;
    const w = bars.slice(i - 23, i + 1), up = wma_(w.map(x => x.h), 24), lo = wma_(w.map(x => x.l), 24), raw = b.c > up ? 1 : b.c < lo ? -1 : 0;
    if (raw !== 0 && raw !== st.dir) { st.cnt = raw === st.pend ? st.cnt + 1 : 1; st.pend = raw; } else if (raw !== 0) { st.pend = 0; st.cnt = 0; }
    if (st.pend && st.cnt >= 2) { st.dir = st.pend; st.pend = 0; st.cnt = 0; flip = { t: b.t + 300000, side: st.dir, px: b.c }; }
    st.lastT = b.t;
  });
  st.bars = bars.slice(-40);
  // 吊燈、30 分K：拿掉重播那幾根，方向重算
  const ce = JSON.parse(P.getProperty('ce') || 'null'), h30 = JSON.parse(P.getProperty('h30') || 'null');
  if (ce && ce.bars) { ce.bars = ce.bars.filter(b => !fake(b.t)); if (ce.bars.length < CE_N + 5) return; ce.dir = chandelier_(ce.bars).dir; ce.lastT = ce.bars[ce.bars.length - 1].t; P.setProperty('ce', JSON.stringify(ce)); }
  if (h30 && h30.bars) { h30.bars = h30.bars.filter(b => !fake(b.t)); h30.lastT = h30.bars[h30.bars.length - 1].t; P.setProperty('h30', JSON.stringify(h30)); }
  P.setProperty('zs', JSON.stringify(st));
  if (flip) { flip.ce = ce ? ce.dir : 0; P.setProperty('zsFlip', JSON.stringify(flip)); }
  P.setProperty('lastPx', JSON.stringify({ t: fixYahoo_(end - 60000) + 60000, c: lastC }));
  P.setProperty('pullP', JSON.stringify({ key: st.dir + '/' + (ce ? ce.dir : 0) }));
  P.setProperty('midP', JSON.stringify({ lastT: st.lastT }));
  ['f5', 'xb', 'remind'].forEach(k => P.deleteProperty(k));   // 開盤後會從網站資料重新補齊
  // 模擬帳、事件、訊號佇列
  const ps = paperState_();
  Object.keys(ps.books || {}).forEach(b => { if (fake(ps.books[b].t)) delete ps.books[b]; });
  ps.orders = (ps.orders || []).filter(o => !fake(o.at)); paperSave_(ps);
  P.setProperty('atev', JSON.stringify(JSON.parse(P.getProperty('atev') || '[]').filter(e => !fake(e.at))));
  sigqSet_(P, sigqGet_(P).filter(x => !fake(x.t)));
  let n = 0;
  [paperSheet_(), sigSheet_()].forEach(sh => {
    const last = sh.getLastRow(), k = Math.min(300, last - 1); if (k < 1) return;
    const r = sh.getRange(last - k + 1, 1, k, 2), v = r.getValues();
    v.forEach((x, i) => { if (x[0] instanceof Date && fake(x[0].getTime()) && String(x[1]).indexOf(VOID) !== 0) { sh.getRange(last - k + 1 + i, 2).setValue(VOID + x[1]); n++; } });
  });
  P.setProperty('holiFix', '1225');
  pcSend_('✅ 休市重播已清乾淨', '今天 15:00 之後的進出場訊號都是昨晚行情重播，已作廢 ' + n + ' 列，不算進成績。\n目前狀態還原成 12/25 05:00 收盤：帶狀' + (st.dir > 0 ? '多' : '空') + '、吊燈' + (ce && ce.dir > 0 ? '多' : '空') + '。\n週一 12/28 08:45 開盤才會再有訊號。');
}
