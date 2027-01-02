/* overhaul-speed-ui.test.mjs —— 提速（IdbCache / K线深度翻页 / 代理 SWR）与 AI Docked Harness 专项离线测试 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
async function test(name, fn) {
  try {
    await fn();
    pass++;
    console.log('  ✓ ' + name);
  } catch (e) {
    fail++;
    console.log('  ✗ ' + name + '\n    ' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n    ') : e));
  }
}

function makeDom() {
  const docListeners = {};
  const createEl = (tag) => {
    const attrs = {};
    const listeners = {};
    const cls = new Set();
    let _html = '';
    const children = [];
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      id: '',
      hidden: false,
      disabled: false,
      checked: false,
      value: '',
      type: '',
      title: '',
      textContent: '',
      dataset: {},
      style: { setProperty() {} },
      scrollTop: 0,
      scrollHeight: 60,
      clientHeight: 420,
      isConnected: true,
      parentElement: null,
      nextSibling: null,
      children,
      classList: {
        add: (...ks) => ks.forEach((k) => cls.add(k)),
        remove: (...ks) => ks.forEach((k) => cls.delete(k)),
        contains: (k) => cls.has(k),
        toggle: (k, force) => {
          const on = force === undefined ? !cls.has(k) : !!force;
          if (on) cls.add(k); else cls.delete(k);
          return on;
        },
      },
      set className(v) {
        cls.clear();
        String(v || '').split(/\s+/).filter(Boolean).forEach((k) => cls.add(k));
      },
      get className() { return Array.from(cls).join(' '); },
      set innerHTML(v) { _html = String(v == null ? '' : v); },
      get innerHTML() { return _html; },
      setAttribute(k, v) {
        attrs[k] = String(v);
        if (k === 'id') el.id = String(v);
        if (k.startsWith('data-')) {
          const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          el.dataset[dk] = String(v);
        }
      },
      getAttribute(k) { return attrs[k] !== undefined ? attrs[k] : null; },
      appendChild(child) { child.parentElement = el; children.push(child); return child; },
      insertBefore(child) { child.parentElement = el; children.push(child); return child; },
      removeChild(child) {
        const i = children.indexOf(child);
        if (i >= 0) children.splice(i, 1);
      },
      select() {},
      focus() {},
      click() { el.dispatch('click', { target: el, preventDefault() {}, stopPropagation() {} }); },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 420, height: 800 }),
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      removeEventListener(type, fn) {
        const arr = listeners[type];
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      },
      dispatch(type, evt = {}) {
        const e = { target: el, preventDefault() {}, stopPropagation() {}, ...evt };
        for (const fn of (listeners[type] || [])) fn(e);
      },
      querySelector(sel) {
        if (sel.startsWith('#')) {
          const id = sel.slice(1);
          if (!el._byId) el._byId = new Map();
          if (!el._byId.has(id)) {
            const stub = createEl('div');
            stub.id = id;
            el._byId.set(id, stub);
          }
          return el._byId.get(id);
        }
        return createEl('div');
      },
      querySelectorAll() { return []; },
      closest() { return null; },
    };
    return el;
  };
  const body = createEl('body');
  const document = {
    body,
    activeElement: null,
    createElement: createEl,
    addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
    dispatch(type, evt) { for (const fn of (docListeners[type] || [])) fn(evt); },
    execCommand: () => true,
  };
  return { document, body, createEl };
}

console.log('◆ overhaul-speed-ui.test.mjs');

await test('1) IdbCache 内存回退读写、TTL 过期与无 indexedDB 安全降级', async () => {
  let failIfzqOnce = false;
  const ctx = vm.createContext({ console, Map, Number, String, Date, Promise, Math });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInContext(read('apps/terminal/js/idb-cache.js'), ctx, { filename: 'idb-cache.js' });
  await ctx.IdbCache.set('kline:sh600519|day', [{ time: '2026-01-01', close: 1500 }], 5000);
  const hit = await ctx.IdbCache.getFresh('kline:sh600519|day', 5000);
  assert.equal(hit.length, 1);
  // 人为回拨写入时间验证 getFresh 过期而 getStale 仍可秒开兜底
  ctx.IdbCache._mem.get('kline:sh600519|day').at = Date.now() - 60000;
  assert.equal(await ctx.IdbCache.getFresh('kline:sh600519|day', 5000), null);
  assert.equal((await ctx.IdbCache.getStale('kline:sh600519|day')).length, 1);
  await ctx.IdbCache.del('kline:sh600519|day');
  assert.equal(await ctx.IdbCache.getStale('kline:sh600519|day'), null);
});

await test('2) K线三源提速与向左翻页参数（东财 push2his 居首 / 腾讯美股预置后缀 / 币安 endTime）', async () => {
  const seen = [];
  let failIfzqOnce = false;
  const ctx = vm.createContext({
    console, Map, Set, Array, Object, String, Number, Boolean, RegExp, Math, Date, URL, URLSearchParams,
    encodeURIComponent, decodeURIComponent, Promise, Error, setTimeout, clearTimeout,
    localStorage: { getItem: () => null, setItem() {} },
    SourceState: { ok() {}, fail() {} },
    U: {
      num: (v) => (v === null || v === undefined || v === '' || v === '-') ? null : (Number.isFinite(Number(v)) ? Number(v) : null),
      toChartTime: (s) => Math.floor(s),
      fetchJSONP: async () => ({}),
      request: async (url) => {
        seen.push(url);
        if (url.includes('push2his.eastmoney.com')) {
          return { data: { klines: ['2024-01-02,10,11,12,9,100'] } };
        }
        if (url.includes('newfqkline/get')) {
          if (failIfzqOnce && url.includes('ifzq.gtimg.cn')) {
            failIfzqOnce = false;
            throw new Error('HTTP 501');
          }
          if (url.includes('us.IXIC')) {
            return { data: { 'us.IXIC': { day: [['2024-01-02', '15000', '15100', '15150', '14950', '100'], ['2024-01-03', '15100', '15200', '15250', '15050', '120']] } } };
          }
          return { data: { 'usAAPL.OQ': { qfqday: [['2024-01-02', '100', '102', '103', '99', '10'], ['2024-01-03', '102', '104', '105', '101', '10']] } } };
        }
        if (url.includes('klines')) {
          return [[1700000000000, '10', '12', '9', '11', '5']];
        }
        return '';
      },
    },
  });
  ctx.window = ctx;
  vm.runInContext(read('apps/terminal/js/sources/eastmoney.js'), ctx, { filename: 'eastmoney.js' });
  vm.runInContext(read('apps/terminal/js/sources/tencent.js'), ctx, { filename: 'tencent.js' });
  vm.runInContext(read('apps/terminal/js/sources/binance.js'), ctx, { filename: 'binance.js' });

  const em = await ctx.EastmoneySource.getKline('1.600519', 101, 1000, '20240105');
  assert.equal(em.length, 1);
  assert.ok(seen[0].startsWith('https://push2his.eastmoney.com/'), '东财 K 线必须先打 push2his 而非空镜像 push2delay');
  assert.ok(seen[0].includes('lmt=1000') && seen[0].includes('end=20240105'));

  seen.length = 0;
  const tc = await ctx.TencentSource.getKline('usAAPL', 'day', 640, '2024-01-03');
  assert.equal(seen.length, 1, '已预置的美股代码只应发 1 次带后缀请求');
  assert.ok(decodeURIComponent(seen[0]).includes('usAAPL.OQ,day,,2024-01-03,640,qfq'));
  assert.equal(tc.length, 1, 'endDate 过滤应剔除边界日 >= endDate 的 bar');

  seen.length = 0;
  const tcIdx = await ctx.TencentSource.getKline('usIXIC', 'day', 60);
  assert.equal(tcIdx.length, 2);
  assert.ok(decodeURIComponent(seen[0]).includes('us.IXIC,day,,,60,qfq'), 'usIXIC 应使用 us.IXIC 而非 usIXIC.OQ');

  seen.length = 0;
  failIfzqOnce = true;
  const tcFallback = await ctx.TencentSource.getKline('usAAPL', 'day', 60);
  assert.equal(tcFallback.length, 2, 'ifzq 501 时应回退 proxy.finance.qq.com 返回 K 线');
  assert.equal(seen.length, 2);
  assert.ok(seen[0].startsWith('https://ifzq.gtimg.cn/appstock/app/newfqkline/get?param='));
  assert.ok(seen[1].startsWith('https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param='));

  seen.length = 0;
  const bn = await ctx.BinanceSource.getKline('BTCUSDT', '1d', 1000, 1700000000000);
  assert.equal(bn.length, 1);
  assert.ok(seen[0].includes('limit=1000') && seen[0].includes('endTime=1700000000000'));
});

await test('3) charts.js prependData 零跳动向左翻页与 onNeedMoreHistory 触发', () => {
  const { document, createEl } = makeDom();
  let rangeCb = null;
  let lastSetRange = null;
  let visibleRange = { from: 10, to: 110 };
  const fakeChart = {
    addSeries: () => ({ setData() {}, setMarkers() {}, priceToCoordinate: () => 50, applyOptions() {} }),
    addCandlestickSeries: () => ({ setData() {}, setMarkers() {}, priceToCoordinate: () => 50, applyOptions() {} }),
    addBarSeries: () => ({ setData() {}, setMarkers() {}, applyOptions() {} }),
    addLineSeries: () => ({ setData() {}, applyOptions() {} }),
    addAreaSeries: () => ({ setData() {}, applyOptions() {} }),
    removeSeries() {},
    subscribeCrosshairMove() {},
    unsubscribeCrosshairMove() {},
    applyOptions() {},
    remove() {},
    timeScale: () => ({
      fitContent() {},
      subscribeVisibleLogicalRangeChange(fn) { rangeCb = fn; },
      unsubscribeVisibleLogicalRangeChange() {},
      getVisibleLogicalRange: () => visibleRange,
      setVisibleLogicalRange(r) { lastSetRange = r; visibleRange = r; },
      timeToCoordinate: () => 50,
    }),
  };
  let failIfzqOnce = false;
  const ctx = vm.createContext({
    console, Map, Set, Array, Object, String, Number, Boolean, RegExp, Math, Date, JSON,
    isFinite, setTimeout, clearTimeout, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    document,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    LightweightCharts: { createChart: () => fakeChart },
    Panes: { sanitizePaneList: () => [], PANE_H_MIN: 60, PANE_H_MAX: 220 },
  });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInContext(read('apps/terminal/js/charts.js'), ctx, { filename: 'charts.js' });

  const needCalls = [];
  const host = createEl('div');
  const h = ctx.Charts.createKline(host, { onNeedMoreHistory: (i) => needCalls.push(i) });
  h.setData([
    { time: '2026-01-03', open: 10, high: 12, low: 9, close: 11 },
    { time: '2026-01-04', open: 11, high: 13, low: 10, close: 12 },
  ]);
  const added = h.prependData([
    { time: '2026-01-01', open: 8, high: 10, low: 7, close: 9 },
    { time: '2026-01-02', open: 9, high: 11, low: 8, close: 10 },
    { time: '2026-01-03', open: 10, high: 12, low: 9, close: 11 }, // 重复应被丢弃
  ]);
  assert.equal(added, 2);
  assert.equal(h.getKlines().length, 4);
  assert.equal(h.getKlines()[0].time, '2026-01-01');
  assert.deepEqual(JSON.stringify(lastSetRange), JSON.stringify({ from: 12, to: 112 }));
  rangeCb({ from: 5, to: 50 });
  assert.equal(needCalls.length, 1);
  assert.equal(needCalls[0].earliestTime, '2026-01-01');
  h.setHistoryBadge('1,840 根 · 2018-09 起');
  assert.ok(host.children.some((c) => c.className.includes('k-hist-badge') && c.textContent.includes('1,840')));
});

await test('4) serve.mjs /proxy 历史分页长缓存与 STALE 兜底契约', () => {
  const src = read('scripts/serve.mjs');
  assert.ok(src.includes("if ((end && end !== '20500101') || endTime || /^\\d{4}-\\d{2}-\\d{2}$/.test(tcEnd)) return 1800000;"), '历史分页 K 线应长缓存 30 分钟');
  assert.ok(src.includes('const staleHit = proxyCache.get(cacheKey);'), '熔断前必须提取 staleHit');
  assert.ok((src.match(/'x-proxy-cache': 'STALE'/g) || []).length >= 2, '熔断与上游失败两处均需返回 STALE 旧数据');
});

await test('5) Store 隔离 aiProfiles/aiDock + AiDrawer 停靠侧栏/斜杠命令/分厂商档案/安全 Markdown', async () => {
  const storeData = new Map([
    ['gfd_watchlist', JSON.stringify([{ symbol: 'sh600519', name: '贵州茅台', market: 'cn' }])],
    ['gfd_aiProfilesV1', JSON.stringify({ openai: { apiKey: 'sk-prof-secret' } })],
    ['gfd_aiDockV1', JSON.stringify({ width: 520 })],
  ]);
  const ls = {
    get length() { return storeData.size; },
    key: (i) => Array.from(storeData.keys())[i] || null,
    getItem: (k) => (storeData.has(k) ? storeData.get(k) : null),
    setItem: (k, v) => storeData.set(k, v),
  };
  const sCtx = vm.createContext({
    console, JSON, Date, Set, Array, Object, String, Number, Boolean, RegExp, Math,
    localStorage: ls, location: { pathname: '/' },
    setTimeout: () => ({ unref() {} }), clearTimeout() {},
  });
  sCtx.window = sCtx;
  vm.runInContext(read('apps/terminal/js/store.js'), sCtx, { filename: 'store.js' });
  const exp = sCtx.Store.exportAllRecords();
  assert.equal(exp.other.aiProfilesV1, undefined);
  assert.equal(exp.other.aiDockV1, undefined);
  assert.ok(!JSON.stringify(exp).includes('sk-prof-secret'));

  const { document } = makeDom();
  const mem = new Map();
  const ctx = vm.createContext({
    console, Math, Date, JSON, Number, String, Boolean, Array, Object, Promise, Error,
    setTimeout, clearTimeout, requestAnimationFrame: (fn) => fn(),
    innerWidth: 1440, innerHeight: 900,
    document,
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    addEventListener() {},
    AppNav: { getLiveSnapshot: () => ({ view: { primary: 'market', tab: 'all' } }) },
    Store: { get: (k, d) => (mem.has(k) ? mem.get(k) : d), set: (k, v) => mem.set(k, v) },
    AiProviders: {
      PRESETS: [
        { id: 'opencode-go', name: 'OpenCode Go', protocol: 'openai-chat', baseUrl: 'https://go.example', defaultModel: 'm1', modelsHint: ['m1', 'm2'], authMode: 'bearer', extraHeaders: {} },
        { id: 'deepseek', name: 'DeepSeek', protocol: 'openai-chat', baseUrl: 'https://ds.example', defaultModel: 'deepseek-chat', modelsHint: ['deepseek-chat'], authMode: 'bearer', extraHeaders: {} },
      ],
      presetById: (id) => (id === 'deepseek'
        ? { id: 'deepseek', name: 'DeepSeek', protocol: 'openai-chat', baseUrl: 'https://ds.example', defaultModel: 'deepseek-chat', modelsHint: ['deepseek-chat'], authMode: 'bearer', extraHeaders: {} }
        : { id: 'opencode-go', name: 'OpenCode Go', protocol: 'openai-chat', baseUrl: 'https://go.example', defaultModel: 'm1', modelsHint: ['m1', 'm2'], authMode: 'bearer', extraHeaders: {} }),
      normalizeCfg: (c) => ({ preset: 'opencode-go', protocol: 'openai-chat', baseUrl: 'https://go.example', apiKey: '', model: 'm1', includeScreen: true, includeImage: false, enableTools: true, ...c }),
      recommendedBudget: () => 16000,
      resolveModelCaps: () => ({ contextLimit: 64000 }),
    },
    AiHarness: {
      SYSTEM_PROMPT: '', TOOL_SCHEMAS: [],
      createSession: () => ({ messages: [], compactedSummary: '', lastUsage: null, lastUsageMsgCount: 0, version: 2 }),
      estimateTokens: () => 100, buildModelMessages: (m) => m, sliceMessagesForPersistence: (m) => m,
    },
  });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInContext(read('apps/terminal/js/screen-snapshot.js'), ctx, { filename: 'screen-snapshot.js' });
  vm.runInContext(read('apps/terminal/js/ai-drawer.js'), ctx, { filename: 'ai-drawer.js' });

  ctx.AiDrawer.open({ openConfig: true });
  const orbEl = document.body.children.find((c) => c.id === 'aiOrbWrap');
  const drawerEl = document.body.children.find((c) => c.id === 'aiDrawer');
  assert.equal(orbEl.hidden, true, '侧栏展开时底部入口应自动隐藏，不遮挡输入框');
  assert.ok(drawerEl.innerHTML.includes('ai-resize-handle'), '桌面停靠侧栏应有左边缘拖宽手柄');

  // 分厂商配置档案自动保存/恢复
  drawerEl.querySelector('#aiCfgKey').value = 'sk-ogo-123';
  const dsBtn = { dataset: { aiprov: 'deepseek' }, closest: (s) => (s === '[data-aiprov]' ? dsBtn : null) };
  drawerEl.dispatch('click', { target: dsBtn });
  assert.equal(drawerEl.querySelector('#aiCfgPreset').value, 'deepseek');
  assert.equal(mem.get('aiProfilesV1')['opencode-go'].apiKey, 'sk-ogo-123');
  const ogoBtn = { dataset: { aiprov: 'opencode-go' }, closest: (s) => (s === '[data-aiprov]' ? ogoBtn : null) };
  drawerEl.dispatch('click', { target: ogoBtn });
  assert.equal(drawerEl.querySelector('#aiCfgKey').value, 'sk-ogo-123', '切回原服务商应自动恢复已填 Key');

  // 斜杠命令菜单触发与过滤
  const inp = drawerEl.querySelector('#aiInput');
  inp.value = '/co';
  inp.dispatch('input', { target: inp });
  const slashMenu = drawerEl.querySelector('#aiSlashMenu');
  assert.equal(slashMenu.hidden, false);
  assert.ok(slashMenu.innerHTML.includes('/compact') && slashMenu.innerHTML.includes('/copy'));

  // Markdown 表格/代码块/XSS 转义
  const md = ctx.AiDrawer._renderMarkdown('| 指标 | 数值 |\n| --- | --- |\n| PE | 20 |\n\n```js\nconst x = "<script>alert(1)</script>";\n```\n\n> 提示');
  assert.ok(md.includes('<table class="ai-table">') && md.includes('<th>指标</th>') && md.includes('<td>20</td>'));
  assert.ok(md.includes('<pre class="ai-pre"><code>') && !md.includes('<script>'));
  assert.ok(md.includes('<blockquote class="ai-bq">提示</blockquote>'));
});

console.log(`合计：${pass} 通过 / ${fail} 失败`);
if (fail) process.exit(1);
