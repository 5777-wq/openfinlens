/* store.js —— localStorage：自选 / 设置 */

const Store = {
  get(key, def) {
    try {
      const v = JSON.parse(localStorage.getItem('gfd_' + key));
      return v === null || v === undefined ? def : v;
    } catch { return def; }
  },
  set(key, val) {
    try { localStorage.setItem('gfd_' + key, JSON.stringify(val)); } catch { /* 隐私模式忽略 */ }
    if (typeof scheduleLocalSync === 'function') scheduleLocalSync(key);
  },

  // 自选：统一存 { symbol, name, market }，symbol 跨市场唯一（sh600519 / usAAPL / BTCUSDT / EM:171.US10Y）
  watchlist: {
    all() { return Store.get('watchlist', []); },
    has(sym) { return this.all().some(x => x.symbol === sym); },
    toggle(item) {
      const a = this.all();
      const i = a.findIndex(x => x.symbol === item.symbol);
      if (i >= 0) { a.splice(i, 1); Store.set('watchlist', a); return false; }
      a.push({ symbol: item.symbol, name: item.name, market: item.market });
      Store.set('watchlist', a);
      return true;
    },
  },

  settings: {
    get() {
      // 默认主题 = 官方白底 daylight（瑞士哑光白纸 + 机构钴蓝）；老用户已存过设置（含 nexus）不受影响
      // academy：白话金融的科普入口（悬停「这是什么」+ 顶栏链接 + 详情页链接）
      return Object.assign(
        { updown: 'red', refresh: 10, showDegraded: true, theme: 'daylight', academy: true },
        Store.get('settings', {})
      );
    },
    set(s) { Store.set('settings', Object.assign(this.get(), s)); },
  },

  // 持仓跟踪（2026-10-18）：本机记账，行情 tick 里实时算市值/盈亏。
  // holding = { id, symbol, name, code, market, secid, shares, cost, createdAt }
  // cost 允许 null（用户没填成本价：只算市值，不算盈亏）
  portfolio: {
    all() { return Store.get('portfolio', []); },
    add(h) {
      const list = this.all();
      const rec = Object.assign({
        id: 'pf_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        createdAt: Date.now(), secid: '', cost: null,
      }, h);
      list.push(rec);
      Store.set('portfolio', list);
      return rec;
    },
    update(id, patch) {
      const list = this.all();
      const i = list.findIndex(x => x.id === id);
      if (i < 0) return null;
      Object.assign(list[i], patch);
      Store.set('portfolio', list);
      return list[i];
    },
    remove(id) { Store.set('portfolio', this.all().filter(x => x.id !== id)); },
    symbols() { return this.all().map(x => x.symbol).filter(Boolean); },
  },

  // 组合总市值的每日快照（资产曲线）。value 为人民币口径；同日覆盖、上限 400 条
  portSnaps: {
    all() { return Store.get('portSnaps', []); },
    push(dateStr, value) {
      const list = this.all().filter(x => x && x.d && typeof x.v === 'number');
      const i = list.findIndex(x => x.d === dateStr);
      if (i >= 0) list[i] = { d: dateStr, v: value };
      else list.push({ d: dateStr, v: value });
      list.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
      const trimmed = list.slice(-400);
      Store.set('portSnaps', trimmed);
      return trimmed;
    },
  },

  // 到价提醒（2026-09-17）：纯本地规则，行情 tick 里判定。
  // alert = { id, symbol, name, market, dir:'above'|'below', price, note,
  //           createdAt, triggeredAt:null, triggeredPrice:null }
  alerts: {
    all() { return Store.get('alerts', []); },
    active() { return this.all().filter(x => !x.triggeredAt); },
    add(a) {
      const list = this.all();
      const rec = Object.assign({
        id: 'al_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        createdAt: Date.now(), triggeredAt: null, triggeredPrice: null, note: '',
      }, a);
      list.push(rec);
      Store.set('alerts', list);
      return rec;
    },
    remove(id) { Store.set('alerts', this.all().filter(x => x.id !== id)); },
    update(id, patch) {
      const list = this.all();
      const i = list.findIndex(x => x.id === id);
      if (i < 0) return null;
      Object.assign(list[i], patch);
      Store.set('alerts', list);
      return list[i];
    },
  },
  exportAllRecords() {
    const named = new Set(['watchlist', 'portfolio', 'portSnaps', 'alerts', 'settings', 'newsPrefsV1', 'homeLayoutV1', 'breadth_hist', 'tabScopeV1']);
    const skip = /^(cache_|last_|quotes_|macroCnUs|aiCfg|aiChat|aiWin|aiOrb|aiSessions|aiProfiles|aiDock)/;
    const drawings = {};
    const other = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || k.indexOf('gfd_') !== 0) continue;
        const sub = k.slice(4);
        if (!sub || skip.test(sub) || named.has(sub)) continue;
        let v = null;
        try { v = JSON.parse(localStorage.getItem(k)); } catch { continue; }
        if (sub.indexOf('draw_') === 0) drawings[sub.slice(5)] = v;
        else other[sub] = v;
      }
    } catch { /* 忽略受限存储 */ }
    return {
      watchlist: this.watchlist.all(),
      portfolio: this.portfolio.all(),
      portSnaps: this.portSnaps.all(),
      alerts: this.alerts.all(),
      settings: this.settings.get(),
      newsPrefs: this.get('newsPrefsV1', null),
      homeLayout: this.get('homeLayoutV1', null),
      breadthHist: this.get('breadth_hist', []),
      tabScope: this.get('tabScopeV1', null),
      drawings,
      other,
      updatedAt: new Date().toISOString(),
      origin: (typeof location !== 'undefined' && location && location.pathname) ? location.pathname : '',
    };
  },
  syncLocalNow(useBeacon) {
    return flushLocalSync(useBeacon);
  },
};

let _syncTimer = null;
function canSyncLocal() {
  return typeof window !== 'undefined' && window.PROXY === '/proxy' && typeof fetch === 'function';
}
function flushLocalSync(useBeacon) {
  if (!canSyncLocal()) return false;
  if (_syncTimer) { clearTimeout(_syncTimer); _syncTimer = null; }
  try {
    const body = JSON.stringify(Store.exportAllRecords());
    if (body.length > 500000) return false;
    if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function' && typeof Blob === 'function') {
      return navigator.sendBeacon('/_desktop/records', new Blob([body], { type: 'application/json' }));
    }
    fetch('/_desktop/records', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
    return true;
  } catch { return false; }
}
function scheduleLocalSync(key) {
  if (!canSyncLocal()) return;
  if (key && /^(cache_|last_|quotes_|macroCnUs|aiCfg|aiChat|aiWin|aiOrb|aiSessions|aiProfiles|aiDock)/.test(String(key))) return;
  if (_syncTimer) clearTimeout(_syncTimer);
  _syncTimer = setTimeout(() => flushLocalSync(false), 600);
}
try {
  if (typeof window !== 'undefined' && typeof setTimeout === 'function') {
    const _initSync = setTimeout(() => flushLocalSync(false), 1200);
    if (_initSync && typeof _initSync.unref === 'function') _initSync.unref();
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', () => flushLocalSync(true));
      window.addEventListener('beforeunload', () => flushLocalSync(true));
    }
  }
} catch { /* 忽略测试沙箱 */ }

window.Store = Store;
