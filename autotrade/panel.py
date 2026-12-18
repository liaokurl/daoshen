# -*- coding: utf-8 -*-
"""車干自動下單｜數據面板
- 每 15 秒讀 Apps Script ?action=paper：現價、跟單帳倉位、移動停利／跟斜率狀態、每個訊號做了什麼（含不做的理由）
- 所有收到的事件都寫進 logs/events_YYYYMMDD.csv（含當下現價）
- 也顯示 autotrade.py 的最新紀錄（logs/YYYYMMDD.txt）
- 只顯示資料，不碰新全球達人、不搶前景
"""
import os, sys, json, csv, datetime, configparser, threading, urllib.request
import tkinter as tk
from tkinter import ttk

HERE = os.path.dirname(os.path.abspath(__file__))
LOGDIR = os.path.join(HERE, 'logs'); os.makedirs(LOGDIR, exist_ok=True)
cfg = configparser.ConfigParser(); cfg.read(os.path.join(HERE, 'config.ini'), encoding='utf-8')
C = cfg['main'] if 'main' in cfg else {}
GAS = C.get('gas_url', '')
BOOK = C.get('book', 'SOP-斜率跟隨')
DRY = str(C.get('dry_run', 'true')).lower() in ('1', 'true', 'yes', 'on')
POLL = 15
SEEN = os.path.join(LOGDIR, 'panel_seen.json')

ACT = {'open': '進場', 'skip': '不做', 'close': '出場', 'follow': '改跟斜率'}
def side_txt(s): return '多' if s and s > 0 else '空' if s and s < 0 else '—'
def fmt(v):
    try: return f'{round(float(v)):,}'
    except Exception: return '—'
def tstr(ms, f='%m/%d %H:%M:%S'):
    try: return datetime.datetime.fromtimestamp(ms / 1000).strftime(f)
    except Exception: return ''

def fetch():
    u = GAS + ('&' if '?' in GAS else '?') + 'action=paper'
    with urllib.request.urlopen(u, timeout=25) as r:
        return json.loads(r.read().decode('utf-8'))

def load_seen():
    try: return set(json.load(open(SEEN, encoding='utf-8')))
    except Exception: return set()

class Panel:
    def __init__(self, root):
        self.root = root; self.seen = load_seen(); self.data = None; self.all_books = tk.BooleanVar(value=False)
        root.title('車干自動下單｜數據面板')
        try: root.iconbitmap(os.path.join(HERE, 'icon.ico'))
        except Exception: pass
        root.geometry('1280x820'); root.minsize(900, 600); root.configure(bg='#0f1b2d')
        st = ttk.Style(); st.theme_use('clam')
        st.configure('Treeview', font=('Microsoft JhengHei UI', 12), rowheight=30, background='#13233a', fieldbackground='#13233a', foreground='#e8eef7')
        st.configure('Treeview.Heading', font=('Microsoft JhengHei UI', 12, 'bold'), background='#1d3557', foreground='white')
        st.map('Treeview', background=[('selected', '#2a4a7a')])
        F = ('Microsoft JhengHei UI', 13); FB = ('Microsoft JhengHei UI', 22, 'bold'); FM = ('Microsoft JhengHei UI', 15, 'bold')

        top = tk.Frame(root, bg='#0f1b2d'); top.pack(fill='x', padx=14, pady=(12, 4))
        self.l_px = tk.Label(top, text='現價 —', font=('Microsoft JhengHei UI', 30, 'bold'), fg='#ffd166', bg='#0f1b2d'); self.l_px.pack(side='left')
        self.l_mode = tk.Label(top, text=('🧪 假下單（不會真的按）' if DRY else '★ 真單 ★'), font=FM, fg=('#8ecae6' if DRY else '#ff4d4d'), bg='#0f1b2d'); self.l_mode.pack(side='right')
        self.l_mkt = tk.Label(root, text='', font=F, fg='#cfd8e3', bg='#0f1b2d', anchor='w'); self.l_mkt.pack(fill='x', padx=16)

        card = tk.Frame(root, bg='#1b2b44', bd=0); card.pack(fill='x', padx=14, pady=8)
        tk.Label(card, text=f'跟單帳：{BOOK}', font=FM, fg='white', bg='#1b2b44').pack(anchor='w', padx=12, pady=(8, 0))
        self.l_pos = tk.Label(card, text='空手', font=FB, fg='white', bg='#1b2b44', anchor='w'); self.l_pos.pack(fill='x', padx=12)
        self.l_stat = tk.Label(card, text='', font=F, fg='#cfd8e3', bg='#1b2b44', anchor='w', justify='left', wraplength=1200); self.l_stat.pack(fill='x', padx=12, pady=(0, 8))

        bar = tk.Frame(root, bg='#0f1b2d'); bar.pack(fill='x', padx=14)
        tk.Label(bar, text='訊號紀錄（收到什麼都記，不做也寫理由）', font=FM, fg='white', bg='#0f1b2d').pack(side='left')
        tk.Checkbutton(bar, text='顯示其他帳', variable=self.all_books, command=self.render, font=F, fg='#cfd8e3', bg='#0f1b2d', selectcolor='#0f1b2d', activebackground='#0f1b2d').pack(side='right')

        cols = ('time', 'book', 'act', 'side', 'px', 'er', 'why')
        wid = (150, 130, 90, 50, 90, 70, 650)
        head = ('時間', '帳', '動作', '多空', '價格', '效率', '理由／內容')
        fr = tk.Frame(root, bg='#0f1b2d'); fr.pack(fill='both', expand=True, padx=14, pady=6)
        self.tv = ttk.Treeview(fr, columns=cols, show='headings')
        for c, w, h in zip(cols, wid, head):
            self.tv.heading(c, text=h); self.tv.column(c, width=w, anchor='w' if c == 'why' else 'center', stretch=(c == 'why'))
        sb = ttk.Scrollbar(fr, orient='vertical', command=self.tv.yview); self.tv.configure(yscrollcommand=sb.set)
        self.tv.pack(side='left', fill='both', expand=True); sb.pack(side='right', fill='y')
        for k, col in (('open', '#ff6b6b'), ('close', '#ffd166'), ('skip', '#8d99ae'), ('follow', '#06d6a0')):
            self.tv.tag_configure(k, foreground=col)

        tk.Label(root, text='下單程式紀錄', font=FM, fg='white', bg='#0f1b2d', anchor='w').pack(fill='x', padx=16)
        self.t_log = tk.Text(root, height=7, font=('Consolas', 11), bg='#0b1422', fg='#b8c4d6', bd=0); self.t_log.pack(fill='x', padx=14, pady=(2, 6))
        self.l_upd = tk.Label(root, text='', font=('Microsoft JhengHei UI', 10), fg='#7a8aa3', bg='#0f1b2d', anchor='e'); self.l_upd.pack(fill='x', padx=16, pady=(0, 6))
        self.tick()

    # ---------- 資料 ----------
    def tick(self):
        threading.Thread(target=self.pull, daemon=True).start()
        self.root.after(POLL * 1000, self.tick)

    def pull(self):
        try:
            d = fetch(); err = None
        except Exception as e:
            d, err = None, e
        self.root.after(0, lambda: self.got(d, err))

    def got(self, d, err):
        now = datetime.datetime.now().strftime('%H:%M:%S')
        if err is not None:
            self.l_upd.config(text=f'{now} 讀取失敗：{err}（下次自動重試）', fg='#ff8c8c'); self.show_log(); return
        self.data = d; self.record(d); self.render(); self.show_log()
        self.l_upd.config(text=f'{now} 已更新（每 {POLL} 秒）', fg='#7a8aa3')

    def record(self, d):
        """新事件寫進 CSV（含當下現價）"""
        new = [e for e in d.get('events', []) if self.key(e) not in self.seen]
        if not new: return
        path = os.path.join(LOGDIR, 'events_' + datetime.date.today().strftime('%Y%m%d') + '.csv')
        first = not os.path.exists(path)
        with open(path, 'a', newline='', encoding='utf-8-sig') as f:
            w = csv.writer(f)
            if first: w.writerow(['事件時間', '記錄時間', '帳', '動作', '多空', '價格', '效率', '理由', '記錄當下現價'])
            for e in new:
                w.writerow([tstr(e.get('at')), datetime.datetime.now().strftime('%m/%d %H:%M:%S'), e.get('book'), ACT.get(e.get('act'), e.get('act')),
                            side_txt(e.get('side')), e.get('px'), '' if e.get('er') is None else f"{e['er']:.2f}", e.get('why'), d.get('px')])
                self.seen.add(self.key(e))
        try: json.dump(sorted(self.seen)[-500:], open(SEEN, 'w', encoding='utf-8'))
        except Exception: pass

    @staticmethod
    def key(e): return f"{e.get('at')}|{e.get('book')}|{e.get('act')}"

    # ---------- 畫面 ----------
    def render(self):
        d = self.data
        if not d: return
        self.l_px.config(text=f"現價 {fmt(d.get('px'))}" + (f"（{tstr(d['pxAt'], '%H:%M')}）" if d.get('pxAt') else ''))
        m = d.get('market', {}); er = m.get('er'); thr = m.get('slopeEr', 0.1)
        slope = '—' if er is None else (f'有斜率 ✅（{er:.2f}）' if er >= thr else f'偏平 ⚠️（{er:.2f}，不到 {thr}）')
        self.l_mkt.config(text=f"傑哥帶狀：{side_txt(m.get('zs'))}　｜　60 分K 吊燈：{side_txt(m.get('ce'))}　｜　目前斜率：{slope}")
        s = (d.get('status') or {}).get(BOOK)
        if s:
            pnl = s.get('pnl'); col = '#ff6b6b' if s['side'] > 0 else '#06d6a0'
            self.l_pos.config(text=f"{'多單' if s['side'] > 0 else '空單'} 1 口｜進場 {fmt(s['entry'])}｜浮動 {'+' if (pnl or 0) >= 0 else ''}{fmt(pnl)} 點", fg=col)
            self.l_stat.config(text=('🧭 ' if s.get('mode') == 'follow' else '🛡 ') + s.get('text', '') + f"｜最有利 {fmt(s.get('best'))}")
        else:
            self.l_pos.config(text='空手，等下一個「⚡⭐ 可立刻下單」', fg='white')
            self.l_stat.config(text='這本只做有斜率的 SOP：先移動停利 180，賺 350 點後改跟斜率出場')
        self.tv.delete(*self.tv.get_children())
        for e in reversed(d.get('events', [])):
            if not self.all_books.get() and e.get('book') not in (BOOK, 'SOP'): continue
            er = e.get('er')
            self.tv.insert('', 'end', values=(tstr(e.get('at')), e.get('book'), ACT.get(e.get('act'), e.get('act')), side_txt(e.get('side')),
                                               fmt(e.get('px')), '' if er is None else f'{er:.2f}', e.get('why', '')), tags=(e.get('act'),))

    def show_log(self):
        p = os.path.join(LOGDIR, datetime.date.today().strftime('%Y%m%d') + '.txt')
        try: lines = open(p, encoding='utf-8').read().splitlines()[-30:]
        except Exception: lines = ['（今天還沒有下單程式紀錄）']
        self.t_log.delete('1.0', 'end'); self.t_log.insert('end', '\n'.join(lines)); self.t_log.see('end')

def main():
    if sys.platform == 'win32':
        try:
            import ctypes; ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID('chegan.autotrade.panel')
            ctypes.windll.shcore.SetProcessDpiAwareness(1)
        except Exception: pass
    root = tk.Tk(); Panel(root); root.mainloop()

if __name__ == '__main__':
    main()
