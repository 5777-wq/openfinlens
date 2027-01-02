/* utils.js —— 请求封装 / 格式化 / 节流 / 缓存 */

// JSONP：用于只给 callback 不给 CORS 头的接口（东财 searchapi）
function fetchJSONP(url, cbParam = 'cb', timeout = 8000) {
  return new Promise((resolve, reject) => {
    // 回调名不能以下划线开头：新浪 roll 接口会拒绝（"callback illegal character"）
    const name = 'gfdcb' + Math.random().toString(36).slice(2, 10);
    const s = document.createElement('script');
    let done = false;
    const cleanup = (keepNoop) => {
      done = true;
      // 超时路径不能把回调真删掉：已发出的 <script> 稍后才到达时，会调用已删除的全局名
      // 抛未捕获 ReferenceError——留个空函数吸收迟到响应。成功/出错路径脚本已落幕，正常删。
      if (keepNoop) window[name] = () => {};
      else delete window[name];
      s.remove();
    };
    const timer = setTimeout(() => {
      if (!done) { cleanup(true); reject(new Error('jsonp timeout')); }
    }, timeout);
    window[name] = (data) => { clearTimeout(timer); cleanup(false); resolve(data); };
    s.onerror = () => { clearTimeout(timer); cleanup(false); reject(new Error('jsonp error')); };
    s.src = url + (url.includes('?') ? '&' : '?') + cbParam + '=' + name;
    document.head.appendChild(s);
  });
}

// 需要经本地 /proxy 网关优先转发的主机（补 Referer、走系统代理或服务端防封熔断）
const PROXY_FIRST_RE = /^https?:\/\/(hq\.sinajs\.cn|vip\.stock\.finance\.sina\.com\.cn|www\.okx\.com|aws\.okx\.com|www\.deribit\.com|api\.coinpaprika\.com|api\.coingecko\.com|api\.nasdaq\.com|fundmobapi\.eastmoney\.com|push2delay\.eastmoney\.com|push2\.eastmoney\.com|push2his\.eastmoney\.com|flash-api\.jin10\.com|m\.cls\.cn)\//i;

// 通用请求：直连 → window.PROXY 代理（本地/桌面 /proxy 环境下对特定主机优先走代理，避免 403/CORS/WAF 报错）
// 对瞬态网络错误、超时或 429/502/503/504 最多重试 retries 次（默认 1 次，带 120ms 抖动）；400/401/403/404 不重试。
async function request(url, { gbk = false, timeout = 7500, retries = 1 } = {}) {
  const isTransient = (err) => {
    const msg = String((err && err.message) || err || '');
    if (/HTTP (400|401|403|404)\b/.test(msg)) return false;
    if (/HTTP (429|502|503|504)\b/.test(msg)) return true;
    return /abort|timeout|network|fetch|reset|closed|ECONN/i.test(msg) || (err && err.name === 'AbortError');
  };
  const tryFetch = async (u) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    try {
      if (gbk) {
        const res = await fetch(u, { signal: ctl.signal });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return new TextDecoder('gbk').decode(await res.arrayBuffer());
      }
      const res = await fetch(u, { signal: ctl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } finally { clearTimeout(timer); }
  };
  const once = async () => {
    const preferLocalProxy = window.PROXY === '/proxy' && PROXY_FIRST_RE.test(String(url || ''));
    if (preferLocalProxy) {
      try { return await tryFetch(window.PROXY + '?url=' + encodeURIComponent(url)); }
      catch (e) {
        // 服务端明确返回熔断(503)或拒绝(403)时不再直连撞 WAF
        if (/HTTP (403|503)/.test(String(e && e.message || ''))) throw e;
        return tryFetch(url);
      }
    }
    try { return await tryFetch(url); }
    catch (e) {
      if (!window.PROXY) throw e;
      return tryFetch(window.PROXY + '?url=' + encodeURIComponent(url));
    }
  };
  const maxRetries = timeout > 3000 ? Math.max(0, Math.min(2, Number(retries) || 0)) : 0;
  let lastErr;
  for (let i = 0; i <= maxRetries; i++) {
    try {
      return await once();
    } catch (e) {
      lastErr = e;
      if (i >= maxRetries || !isTransient(e)) throw e;
      await new Promise(r => setTimeout(r, 100 + Math.floor(Math.random() * 80)));
    }
  }
  throw lastErr;
}

const throttle = (fn, ms) => {
  let t = 0;
  return (...a) => { const now = Date.now(); if (now - t > ms) { t = now; fn(...a); } };
};
const debounce = (fn, ms) => {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
};

// 缺失值判定：null / undefined / 空串 / 纯空白 / NaN / ±Infinity 一律算"没有数据"。
// 空串以前会被 isNaN 放过去（Number('') === 0），于是一个没填的格子会显示成 "0.00"——
// 那是在编数字。Infinity 同理（JSON.parse('1e400') 就能得到它）。
const isMissing = (v) => {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string' && v.trim() === '') return true;
  return !Number.isFinite(Number(v));
};
const num = (v) => {
  if (v === null || v === undefined || v === '-') return null;
  if (typeof v === 'string' && v.trim() === '') return null;   // 纯空白 = 没填
  const n = Number(v);
  return Number.isFinite(n) ? n : null;   // Infinity / -Infinity 同样算缺失
};
const fmt = (n, d = 2) => isMissing(n) ? '--' : Number(n).toFixed(d);
const fmtPct = n => isMissing(n) ? '--' : (n > 0 ? '+' : '') + Number(n).toFixed(2) + '%';
const fmtChg = (n, d = 2) => isMissing(n) ? '--' : (n > 0 ? '+' : '') + Number(n).toFixed(d);
const fmtVol = n => {
  if (isMissing(n)) return '--';
  return n >= 1e8 ? (n / 1e8).toFixed(2) + '亿' : n >= 1e4 ? (n / 1e4).toFixed(0) + '万' : String(Math.round(n));
};
// 价格小数位：加密/外汇小价格要多位
const priceDigits = (p) => {
  if (isMissing(p)) return 2;
  const a = Math.abs(Number(p));
  if (a >= 1000) return 2;
  if (a >= 1) return 2;   // A股 7.28 显示 7.28（去尾零）；外汇第 4 位由市场分支（fx→4）负责
  if (a >= 0.01) return 4;
  return 6;
};
const fmtPrice = (p) => fmt(p, priceDigits(p));

const fmtTime = (ts) => {
  if (!ts) return '--';
  const d = new Date(ts);
  const p = (x) => String(x).padStart(2, '0');
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
};
const fmtAgo = (ts) => {
  if (!ts) return '';
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
  return Math.floor(s / 86400) + ' 天前';
};

// 本地日期（YYYY-MM-DD）。不用 toISOString——它按 UTC 取日期，
// 中国时区早上八点前会把当天记成昨天
const fmtDay = (ts) => {
  if (!ts) return '--';
  const d = new Date(ts);
  const p = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
};

const escapeHTML = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/* ---- 美股代码规范化（2026-11-21 Wave 1）----
   us-signals 管线用裸 ticker（AAPL / BRK.B），终端统一命名空间是 usAAPL。
   两条链路（信号表 ↔ 自选/详情/搜索/hash）共用这一份规则，不再各写各的正则。 */
const BARE_US_RE = /^[A-Z]{1,6}(?:\.[A-Z]{1,2})?$/;
const isBareUsTicker = (s) => BARE_US_RE.test(String(s == null ? '' : String(s).trim()));
const normUsSymbol = (s) => {
  const t = String(s == null ? '' : s).trim();
  if (!t) return '';
  if (/^us[A-Z]/.test(t)) return t;        // 已是终端形态
  if (!BARE_US_RE.test(t)) return '';      // BTCUSDT / EM:171.US10Y / hk00700 都不是美股裸代码
  return 'us' + t;
};

/* 老数据迁移：us-signals 早期把裸 ticker 写进自选，与主终端同公司的 usAAPL 形成双记录
   （且裸 AAPL 拉不到行情、价格恒为 --）。幂等：已规范的条目原样保留；归一后 symbol
   撞车的保留第一条（脏记录让位）；非对象条目直接丢弃。 */
const migrateWatchlist = (list) => {
  const src = Array.isArray(list) ? list : [];
  const seen = new Set();
  const out = [];
  let changed = false;
  for (const it of src) {
    if (!it || typeof it !== 'object') { changed = true; continue; }
    let symbol = String(it.symbol || '');
    if (isBareUsTicker(symbol)) { symbol = 'us' + symbol; changed = true; }
    const market = symbol.indexOf('us') === 0 && /^us[A-Z]/.test(symbol) ? 'us' : it.market;
    if (market !== it.market) changed = true;
    if (seen.has(symbol)) { changed = true; continue; }
    seen.add(symbol);
    if (symbol !== it.symbol || market !== it.market) out.push(Object.assign({}, it, { symbol, market }));
    else out.push(it);
  }
  return { list: out, changed };
};

/* 跨站主题映射（Wave 1-4 裁定）：终端 nexus/daylight ↔ Academy night/day 双向约定。
   只做词表转换，不做读写——读写各自在两端 applyTheme 里，避免这里碰到 localStorage。 */
const themeToAcademy = (t) => (t === 'nexus' ? 'night' : 'day');
const themeToLens = (t) => (t === 'night' ? 'nexus' : 'daylight');

// 把"本地墙钟"编码成伪 UTC 秒级时间戳。
// lightweight-charts 对 UTCTimestamp 一律按 UTC 渲染：直接传真实 epoch 会让时间轴
// 平移一个时区（实测上证分时 09:30-15:00 显示成 02:00-07:00）。把墙钟分量用 Date.UTC
// 重新编码后，图表显示出来的就是用户本地时间。分时 / 分钟级 K线必用；日/周K用日期字符串不受影响。
function toChartTime(epochSec) {
  const d = new Date(epochSec * 1000);
  return Math.floor(Date.UTC(
    d.getFullYear(), d.getMonth(), d.getDate(),
    d.getHours(), d.getMinutes()
  ) / 1000);
}

// 内存缓存：最近一次成功数据（降级链兜底）。
// 关键前缀持久化到 localStorage：纯内存缓存刷新页面即清空，若此时主备源恰好都挂，
// 降级链最后一环等于不存在。持久化后跨会话仍有兜底（带时间戳，界面会标注缓存时间）。
const Cache = {
  _m: new Map(),
  // heat:us（美股全市场 ≈1.38 万行）持久化会同步字符串化 ~1.5MB 卡主线程、
  // 逼近 localStorage 5MB 配额（超了以后每次写入都静默失败），只留内存缓存；
  // heat:hk（~2900 行）与 lhb（日频 ~80 行）量级安全，照常持久化兜底。
  // heat:cn（A 股全市场 ≈5300 行）本来也在持久化名单里，字符串化约 913KB，
  // 而它每 30 秒就被重写一次 —— 光这一条就是每 30 秒往磁盘塞 913KB。
  // 它和 heat:us 是同一个量级问题，按同样的理由移出持久化（内存缓存照样有）。
  // events:/sb/brk/etf/fundholds/wbmacro 是各降级链的「静态 JSON → 缓存」最后一环
  // （gdelt/polymarket/南向/13F/ETF持股/世界银行，最大单 key ~80KB），刷新后仍可用；
  // crypto:cap 是加密流通市值富化（~250 条 [symbol,市值]，~10KB），旧市值仍比成交额代理诚实
  _persist: ['q:', 'heat:crypto', 'heat:hk', 'lhb', 'news', 'report:',
             'events:', 'sb', 'brk', 'etf', 'fundholds', 'wbmacro', 'macroCnUsV1', 'altIndicesV1', 'crypto:cap'],
  _canPersist(key) { return this._persist.some(p => key.startsWith(p)); },

  // 落盘攒批：**只对行情缓存（q:）攒批**。
  // 一次行情刷新会写上百个 q:<symbol>，每个都同步 setItem 一次 =
  // 上百次同步磁盘写，主线程直接卡一下。行情缓存是「有更好、没有也能跑」的兜底，
  // 攒 250ms 再统一刷出去，不影响任何降级链。
  // 其余 key（events:/sb/brk/etf/fundholds/wbmacro/heat:hk/…）是各降级链的最后一环，
  // 必须**写完就落盘**——否则「刷新页面后仍然可用」这条承诺就破了。
  _pending: new Map(),
  _flushTimer: null,
  _queue(key, entry) {
    this._pending.set(key, entry);
    if (this._flushTimer) return;
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      const pending = this._pending;
      this._pending = new Map();
      for (const [k, e] of pending) {
        try { localStorage.setItem('gfd_cache_' + k, JSON.stringify(e)); }
        catch { /* 超配额时退化为纯内存缓存 */ }
      }
    }, 250);
  },
  set(key, val) {
    const e = { val, at: Date.now() };
    this._m.set(key, e);
    if (!this._canPersist(key)) return;
    if (key.startsWith('q:')) { this._queue(key, e); return; }
    try { localStorage.setItem('gfd_cache_' + key, JSON.stringify(e)); }
    catch { /* 超配额时退化为纯内存缓存 */ }
  },
  get(key, maxAge) {
    const e = this._m.get(key);
    if (!e) return null;
    if (maxAge && Date.now() - e.at > maxAge) return null;   // 过期视为未命中
    return e;
  },
  raw(key) {
    let e = this._m.get(key);
    if (!e && this._canPersist(key)) {
      try {
        e = JSON.parse(localStorage.getItem('gfd_cache_' + key));
        if (e && e.val !== undefined) this._m.set(key, e); else e = null;
      } catch { e = null; }
    }
    return e || null;
  },
};

// 折叠状态持久化的净化：把 localStorage 里读回的折叠表收敛成 {id:true}，
// 只留「值为 true 且 id 在现存分区名单里」的键。读回来的可能是任何脏值
// （手改、旧版本结构、JSON 损坏之外的合法垃圾），恢复前先净化——
// 思路与 zones.resolveZone 一致：非法值收敛回落，不抛错也不猜。
function sanitizeFolds(raw, validIds) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const valid = validIds || [];
  Object.keys(raw).forEach(k => {
    if (raw[k] === true && valid.indexOf(k) >= 0) out[k] = true;
  });
  return out;
}

window.U = {
  fetchJSONP, request, throttle, debounce,
  num, fmt, fmtPct, fmtChg, fmtVol, fmtPrice, priceDigits, fmtTime, fmtAgo, isMissing,
  escapeHTML, Cache, toChartTime, fmtDay, sanitizeFolds,
  normUsSymbol, isBareUsTicker, migrateWatchlist, themeToAcademy, themeToLens,
};
