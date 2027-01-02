#!/usr/bin/env node
/* audit-29-fixes.test.mjs —— 缺陷排查 29 项已复核问题防复发回归（纯离线，零外网） */

import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
async function test(name, fn) {
  try {
    await fn();
    pass++;
    console.log('  ✓ ' + name);
  } catch (e) {
    fail++;
    console.error('  ✗ ' + name + '\n    ' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n    ') : e));
  }
}

console.log('◆ audit-29-fixes.test.mjs');

const { startServer } = await import(pathToFileURL(path.join(ROOT, 'scripts/serve.mjs')).href);
const apiStore = await import(pathToFileURL(path.join(ROOT, 'mcp/lib/api-store.mjs')).href);
const toolsMod = await import(pathToFileURL(path.join(ROOT, 'mcp/lib/tools.mjs')).href);
const liveSrc = await import(pathToFileURL(path.join(ROOT, 'mcp/lib/live-sources.mjs')).href);

function copyTree(src, dst, filterNames) {
  if (!fs.existsSync(src)) return;
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const ent of fs.readdirSync(src)) {
      if (filterNames && !filterNames.includes(ent)) continue;
      copyTree(path.join(src, ent), path.join(dst, ent), null);
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

function rawGet(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method: 'GET' }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

await test('#15 /data 与 /api 路径穿越一律返回 403 且不在缓存目录外写盘', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-trav-'));
  const cacheDir = path.join(tmp, '.data-local');
  const srv = await startServer({ port: 0, host: '127.0.0.1', root: tmp, dataCacheDir: cacheDir, proxy: null });
  const port = new URL(srv.url).port;
  try {
    for (const p of [
      '/data/..%2f..%2fmain%2fREADME.md',
      '/api/..%2f..%2fmain%2fREADME.md',
      '/data/a%5c..%5c..%5cb.json',
      '/data/..%2fsecret.json',
    ]) {
      const r = await rawGet(port, p);
      assert.equal(r.status, 403, `${p} 应返回 403，实际 ${r.status}`);
    }
    const rNorm = await rawGet(port, '/data/../secret.json');
    assert.ok(rNorm.status === 403 || rNorm.status === 404, `/data/../secret.json 应为 403/404，实际 ${rNorm.status}`);
    assert.deepEqual(fs.readdirSync(tmp), [], '不应在 .data-local 之外创建任何目录或文件');
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await test('#3 streamUpstreamLlm 隧道 socket 不设 agent:false 且 Node createConnection 走代理链路', async () => {
  const serveSrc = read('scripts/serve.mjs');
  const fnIdx = serveSrc.indexOf('function streamUpstreamLlm');
  assert.ok(fnIdx > 0);
  const fnSlice = serveSrc.slice(fnIdx, fnIdx + 3200);
  assert.ok(fnSlice.includes('opts.createConnection = () => socketOpt;'), '缺少 createConnection');
  assert.ok(!fnSlice.includes('opts.agent = false'), '带 createConnection 时禁止设置 opts.agent = false');
  assert.ok(fnSlice.includes("res.once('close', onClientClose)"), '必须保留 res.once(close) 监听');
  assert.ok(fnSlice.includes("'accept-encoding': 'identity'"), '必须保留 accept-encoding: identity');
  assert.ok(fnSlice.includes('destroyTunnel()'), '必须有隧道 socket 销毁兜底防泄漏');

  // 验证 Node 运行时：不设 agent 时 createConnection 正确接入自定义 socket 而非 ENOTFOUND
  const targetSrv = http.createServer((req, res) => { res.writeHead(200); res.end('ok-via-tunnel'); });
  await new Promise((r) => targetSrv.listen(0, '127.0.0.1', r));
  const targetPort = targetSrv.address().port;
  try {
    const body = await new Promise((resolve, reject) => {
      const sock = net.connect(targetPort, '127.0.0.1');
      const req = http.request({
        hostname: 'llm.test.invalid',
        port: 80,
        path: '/v1/chat',
        method: 'GET',
        createConnection: () => sock,
      }, (res) => {
        let txt = '';
        res.on('data', (c) => { txt += c; });
        res.on('end', () => resolve({ status: res.statusCode, txt }));
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(body.status, 200);
    assert.equal(body.txt, 'ok-via-tunnel');
  } finally {
    targetSrv.close();
  }
});

await test('#4 desktop/package.json extraResources 包含 mcp/ 且隔离布局下 /_desktop/mcp-tools 返回 23 工具', async () => {
  const pkg = JSON.parse(read('desktop/package.json'));
  const extras = (pkg.build && pkg.build.extraResources) || [];
  assert.ok(extras.some((x) => x.from === '../mcp' && x.to === 'app-assets/mcp'), 'extraResources 必须打包 ../mcp');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-desktop-pkg-'));
  const appAssets = path.join(tmp, 'app-assets');
  const cacheDir = path.join(tmp, 'user-data-cache');
  for (const x of extras) {
    const src = path.resolve(ROOT, 'desktop', x.from);
    const dst = path.resolve(tmp, x.to);
    copyTree(src, dst, x.filter || null);
  }
  const srv = await startServer({ port: 0, host: '127.0.0.1', root: appAssets, dataCacheDir: cacheDir, proxy: null });
  try {
    const rList = await fetch(`${srv.url}/_desktop/mcp-tools`);
    assert.equal(rList.status, 200);
    const jList = await rList.json();
    assert.equal(jList.ok, true);
    assert.equal(jList.count, 23);

    const rCall = await fetch(`${srv.url}/_desktop/mcp-tool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'get_quotes', arguments: { symbols: ['sh600519'] }, offline: true }),
    });
    assert.equal(rCall.status, 200);
    const jCall = await rCall.json();
    assert.equal(jCall.ok, true);
    assert.equal(jCall.data.quotes[0].symbol, 'sh600519');
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await test('#16 desktop/main.mjs IPC 单次注册 + activate 复用 backend 不重入 startServer', () => {
  const src = read('desktop/main.mjs');
  assert.ok(/let ipcRegistered = false;/.test(src));
  assert.ok(/if \(ipcRegistered\) return;\s*ipcRegistered = true;/.test(src));
  assert.ok(/let trayCreated = false;/.test(src));
  assert.ok(/async function ensureBackend\(\)/.test(src));
  assert.ok(/async function createMainWindow\(\)/.test(src));
  const actMatch = src.match(/app\.on\('activate',[\s\S]{0,280}\}\);/);
  assert.ok(actMatch && actMatch[0].includes('ensureBackend()') && actMatch[0].includes('createMainWindow()') && !actMatch[0].includes('start()'));
});

await test('#2 + #24 MCP 静态解析禁止 ASCII 模糊错配且 live=false 零联网搜索', async () => {
  for (const bad of ['ANT', 'ARM', 'LI', 'usAM', 'Anthropic']) {
    assert.equal(apiStore.resolveSymbol(bad), null, `${bad} 不得被静态模糊匹配错配`);
  }
  assert.equal(apiStore.resolveSymbol('茅台').symbol, 'sh600519');
  assert.equal(apiStore.resolveSymbol('贵州茅台').symbol, 'sh600519');
  assert.equal(apiStore.resolveSymbol('gzmt').symbol, 'sh600519');
  assert.equal(apiStore.resolveSymbol('AAPL').symbol, 'usAAPL');

  let fetchCalls = 0;
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    fetchCalls++;
    return {
      ok: true,
      json: async () => ({
        QuotationCodeTable: {
          Data: [{ Code: 'ANT', Name: 'Anthropic', PinYin: 'ANTHROPIC', QuoteID: '105.ANT', MktNum: '105', SecurityTypeName: '美股', Classify: 'UsStock' }],
        },
      }),
    };
  };
  try {
    const qOff = await toolsMod.callTool('get_quotes', { symbols: ['Anthropic'], live: false }, { offline: false, timeoutMs: 2000 });
    assert.equal(qOff.isError, true);
    assert.equal(fetchCalls, 0, 'get_quotes live=false 不得发起实时搜索');

    const kOff = await toolsMod.callTool('get_klines', { symbol: 'Anthropic', live: false }, { offline: false, timeoutMs: 2000 });
    assert.equal(kOff.isError, true);
    assert.equal(fetchCalls, 0, 'get_klines live=false 不得发起实时搜索');

    const liveEntry = await liveSrc.resolveLiveSymbol('ANT', { timeoutMs: 2000 });
    assert.equal(liveEntry.symbol, 'usANT');
    assert.ok(fetchCalls >= 1);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

await test('#14 get_us_signals 的 symbolMatched 在 filter 前计算且文案区分“不满足 filter”', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-sig-'));
  const prevEnv = process.env.OPENFINLENS_US_SIGNALS;
  try {
    const fp = path.join(tmp, 'us-signals.json');
    fs.writeFileSync(fp, JSON.stringify({
      marketClock: { marketDate: '2026-12-30' },
      summary: { counts: { ob: 0, os: 0 }, obReturn: [], osReturn: [] },
      items: [{ symbol: 'AAPL', name: 'Apple', daily: { rsi6: { value: 52, state: 'neutral' } }, weekly: { rsi6: { value: 50, state: 'neutral' } }, tags: {} }],
    }), 'utf8');
    process.env.OPENFINLENS_US_SIGNALS = fp;
    const res = JSON.parse((await toolsMod.callTool('get_us_signals', { symbol: 'AAPL', filter: 'ob' }, { offline: true })).content[0].text);
    assert.equal(res.found, true);
    assert.equal(res.symbolMatched, true);
    assert.equal(res.count, 0);
    assert.ok(res.meta.note.includes('不满足 filter=ob'));
    assert.ok(!res.meta.note.includes('未命中请求的 symbol'));
  } finally {
    if (prevEnv === undefined) delete process.env.OPENFINLENS_US_SIGNALS;
    else process.env.OPENFINLENS_US_SIGNALS = prevEnv;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await test('#26 get_user_records 传非 all section 时 meta.asof 等于 syncedAt', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-rec-asof-'));
  try {
    const fp = path.join(tmp, 'user-records.json');
    fs.writeFileSync(fp, JSON.stringify({
      schemaVersion: 1,
      syncedAt: '2027-01-01T14:41:38.427Z',
      watchlist: [{ symbol: 'sh600519', name: '贵州茅台' }],
    }), 'utf8');
    const r = JSON.parse((await toolsMod.callTool('get_user_records', { section: 'watchlist', records_path: fp }, { offline: true })).content[0].text);
    assert.equal(r.found, true);
    assert.equal(r.meta.asof, '2027-01-01T14:41:38.427Z');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await test('#8 + #9 + #10 + #11 AI Harness 工具耗尽收尾与静态网页回退全链路修复', async () => {
  const ctx = {
    console, Math, Date, JSON, Number, String, Array, Object, Map, Set, Promise, Error, RegExp, setTimeout, clearTimeout,
    NewsSource: {
      getNews: async () => ({ list: [{ title: '黄金创新高', summary: '避险买盘升温' }, { title: '美债收益率走低', summary: '' }], via: 'multi' }),
    },
    MacroLiveSource: {
      getAll: async () => ({ cn: [{ label: 'CPI', text: '0.2%' }], us: [], calendar: [], via: 'live' }),
    },
    MacroLab: {
      STRESS_PRESETS: [{ id: 'hike', shocks: { rate: 50 } }],
      runStress: (shocks) => ({ preset: 'hike', shocks, assets: [{ id: 'ndx', estPct: -3.89 }] }),
    },
    AppNav: {
      getLiveSnapshot: () => ({
        capturedAt: '2027-01-02T10:00:00.000Z',
        asof: '2026-12-31T21:00:00.000Z',
        tape: [{ symbol: 'sh000001', name: '上证指数', price: 3300, changePct: 0.5 }],
      }),
    },
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('apps/terminal/js/ai-harness.js'), ctx, { filename: 'ai-harness.js' });
  const H = ctx.AiHarness;

  // #8 工具轮次耗尽 → 强制发一次 tools:[] 总结
  let calls = 0;
  const toolCounts = [];
  const resText = await H.runTurn(H.createSession(), '分析', {
    cfg: { preset: 'openai', apiKey: 'k', model: 'gpt-4.1', enableTools: true },
    maxSteps: 4,
    chatFn: async (_cfg, payload) => {
      calls++;
      toolCounts.push(payload.tools.length);
      if (calls <= 4) {
        return { text: '', reasoning: '', toolCalls: [{ id: 'c' + calls, name: 'get_quotes', arguments: JSON.stringify({ symbols: ['s' + calls] }) }] };
      }
      return { text: '汇总完毕', reasoning: '', toolCalls: [] };
    },
    executor: async () => ({ ok: true, data: { price: 1 } }),
  });
  assert.equal(calls, 5, '4 步工具后应补第 5 次 tools:[] 收尾');
  assert.equal(toolCounts[4], 0);
  assert.equal(resText.toolStepsExhausted, true);
  assert.equal(resText.text, '汇总完毕');

  const resEmpty = await H.runTurn(H.createSession(), '分析空', {
    cfg: { preset: 'openai', apiKey: 'k', model: 'gpt-4.1', enableTools: true },
    maxSteps: 2,
    chatFn: async () => ({ text: '', reasoning: '', toolCalls: [{ id: 'e' + Math.random(), name: 'get_quotes', arguments: '{}' }] }),
    executor: async () => ({ ok: true, data: {} }),
  });
  assert.equal(resEmpty.toolStepsExhausted, true);
  assert.equal(resEmpty.truncated, true);

  // #9 get_news 读 {list} 并支持 keyword 过滤
  const newsOut = await H.executeTool('get_news', { keyword: '黄金', limit: 5 });
  const newsJson = JSON.parse(newsOut.text);
  assert.equal(newsJson.count, 1);
  assert.equal(newsJson.items[0].title, '黄金创新高');

  // #10 get_quotes 使用 snap.asof 并诚实标 stale
  const qOut = await H.executeTool('get_quotes', {});
  const qJson = JSON.parse(qOut.text);
  assert.equal(qJson.meta.asof, '2026-12-31T21:00:00.000Z');
  assert.equal(qJson.meta.stale, true);

  // #11 get_macro_live stress 保留在 data 内，不被 executeTool 解包丢弃
  const mOut = await H.executeTool('get_macro_live', { stress_preset: 'hike' });
  const mJson = JSON.parse(mOut.text);
  assert.ok(mJson.stress && mJson.stress.assets[0].estPct === -3.89);
});

await test('#21 ScreenSnapshot.syncToLocal 支持 immediate:true 立即发起 POST', async () => {
  let posted = 0;
  const ctx = {
    console, Math, Date, JSON, Number, String, Array, Object, Promise, setTimeout, clearTimeout,
    PROXY: '/proxy',
    fetch: async () => { posted++; return { ok: true }; },
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('apps/terminal/js/screen-snapshot.js'), ctx, { filename: 'screen-snapshot.js' });
  const ok = await ctx.ScreenSnapshot.syncToLocal({ view: { tab: 'us' } }, { immediate: true });
  assert.equal(ok, true);
  assert.equal(posted, 1);
});

await test('#17 worker.js ALLOW_HOSTS 与 scripts/serve.mjs PROXY_ALLOW_HOSTS 1:1 对齐', () => {
  const serveSrc = read('scripts/serve.mjs');
  const workerSrc = read('worker.js');
  const pick = (src, re) => {
    const m = re.exec(src);
    assert.ok(m, '未找到主机白名单');
    return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort();
  };
  const sHosts = pick(serveSrc, /const PROXY_ALLOW_HOSTS = new Set\(\[([\s\S]*?)\]\);/);
  const wHosts = pick(workerSrc, /const ALLOW_HOSTS = \[([\s\S]*?)\];/);
  assert.deepEqual(wHosts, sHosts, 'worker.js 与 serve.mjs 白名单不一致');
  assert.ok(workerSrc.includes("'x-app-id': 'bVBF4FyRTn5NJF5n'") || workerSrc.includes("h['x-app-id'] = 'bVBF4FyRTn5NJF5n'"));
});

await test('#12 eastmoney getFullMarket 分页中断时返回 [] 并标 em-clist 失败', async () => {
  const calls = [];
  const stateMap = new Map();
  const ctx = {
    console, Math, Date, JSON, Number, String, Array, Object, Map, Set, Promise, Error, RegExp, setTimeout, clearTimeout,
    window: null,
    U: {
      num: (v) => (v === null || v === undefined || v === '' || v === '-' ? null : (Number.isFinite(Number(v)) ? Number(v) : null)),
      request: async (url) => {
        calls.push(url);
        if (url.includes('pn=1&')) {
          return { data: { total: 5581, diff: Array.from({ length: 100 }, (_, i) => ({ f12: String(600000 + i), f13: 1, f14: '股' + i, f2: 10, f3: 7.5 })) } };
        }
        throw new Error('page fail');
      },
      Cache: { get: () => null, set: () => {}, raw: () => null },
    },
    SourceState: {
      ok: (k) => stateMap.set(k, { ok: true }),
      fail: (k, msg) => stateMap.set(k, { ok: false, msg }),
      get: (k) => stateMap.get(k),
    },
    AUniverse: { isIndexRow: () => false },
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('apps/terminal/js/sources/eastmoney.js'), ctx, { filename: 'eastmoney.js' });
  const rows = await ctx.EastmoneySource.getFullMarket();
  assert.equal(rows.length, 0, '残缺分页样本不得当成完整全市场返回');
  assert.equal(stateMap.get('em-clist').ok, false, '必须标 em-clist fail');
});

await test('#13 macro-cn-us.js 通过 U.Cache 持久化 macroCnUsV1 并支持跨会话离线兜底', async () => {
  const storage = new Map();
  const makeCtx = (failNet) => {
    const c = {
      console, Math, Date, JSON, Number, String, Array, Object, Map, Set, Promise, Error, RegExp, setTimeout, clearTimeout,
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
      },
      fetch: async () => {
        if (failNet) throw new Error('offline');
        return { ok: true, json: async () => ({ result: { data: [{ REPORT_DATE: '2026-12-01', TIME: '2026年11月', NATIONAL_SAME: 0.2, NATIONAL_SEQUENTIAL: 0.1 }] } }) };
      },
      SourceState: { ok: () => {}, fail: () => {} },
    };
    c.window = c; c.globalThis = c;
    vm.createContext(c);
    vm.runInContext(read('apps/terminal/js/utils.js'), c, { filename: 'utils.js' });
    c.U.request = async () => {
      if (failNet) throw new Error('offline');
      return { result: { data: [{ REPORT_DATE: '2026-12-01', TIME: '2026年11月', NATIONAL_SAME: 0.2, NATIONAL_SEQUENTIAL: 0.1 }] } };
    };
    vm.runInContext(read('apps/terminal/js/sources/macro-cn-us.js'), c, { filename: 'macro-cn-us.js' });
    return c;
  };
  const c1 = makeCtx(false);
  assert.equal(c1.U.Cache._canPersist('macroCnUsV1'), true);
  const live = await c1.MacroLiveSource.getAll();
  assert.ok(live && live.cn.length > 0);
  assert.ok(storage.has('gfd_cache_macroCnUsV1'));

  const c2 = makeCtx(true);
  const cached = await c2.MacroLiveSource.getAll();
  assert.ok(cached && cached.via === 'cache' && cached.cn.length > 0);
});

await test('#1 + #5 + #20 + #22 + #23 + #30 终端首页与核心源码防复发', () => {
  // #20 home-layout visibleOnly
  const hlCtx = { console, Math, Date, JSON, Number, String, Array, Object, Set };
  hlCtx.window = hlCtx; hlCtx.globalThis = hlCtx;
  vm.createContext(hlCtx);
  vm.runInContext(read('apps/terminal/js/home-layout.js'), hlCtx, { filename: 'home-layout.js' });
  const cfg = hlCtx.HomeLayout.presetConfig('event-flow');
  const newsItem = cfg.items.find((x) => x.id === 'news');
  if (newsItem) newsItem.on = false;
  const visibleBefore = cfg.items.filter((x) => x.on).map((x) => x.id);
  const moved = hlCtx.HomeLayout.move(cfg, visibleBefore[0], 1, { visibleOnly: true });
  const visibleAfter = moved.items.filter((x) => x.on).map((x) => x.id);
  assert.equal(visibleAfter[0], visibleBefore[1], 'visibleOnly 应跳过隐藏项一次换位生效');

  // #1 HUB_DEFS 全带 secid 或 tencent；#22 0.00% 排序不出错
  const hwSrc = read('apps/terminal/js/home-widgets.js');
  const hubBlock = hwSrc.match(/const HUB_DEFS = \[([\s\S]*?)\];/);
  assert.ok(hubBlock);
  const lines = hubBlock[1].trim().split('\n').filter((l) => l.includes('symbol:'));
  assert.equal(lines.length, 7);
  for (const l of lines) assert.ok(l.includes('secid:') || l.includes('tencent:'), 'HUB_DEF 缺少 secid/tencent: ' + l);
  assert.ok(!hwSrc.includes('(Number(b.changePct) || -999)'));
  assert.ok(hwSrc.includes('{ visibleOnly: true }'));

  // #23 长快讯无【】不逐字重复
  const nCtx = { console, Math, Date, JSON, Number, String, Array, Object, Map, Set, Promise, Error, RegExp, setTimeout, clearTimeout, U: {} };
  nCtx.window = nCtx; nCtx.globalThis = nCtx;
  vm.createContext(nCtx);
  const newsSrc = read('apps/terminal/js/sources/news.js');
  vm.runInContext(newsSrc, nCtx, { filename: 'news.js' });
  const longTxt = '央行今日开展公开市场逆回购操作合计两千亿元利率维持不变，银行间市场流动性保持合理充裕。市场人士表示短期资金面平稳预期增强，跨季备付压力可控，国债收益率窄幅震荡，中长端配置盘稳步进场，整体交投秩序良好且波动幅度处于近期低位。';
  assert.ok(longTxt.length > 96, '夹具必须超过 96 字');
  assert.ok(!newsSrc.includes('return { title: clean.slice(0, 96).trim(), summary: clean };'));
  assert.ok(newsSrc.includes("if (cut > 0) {\n        return { title: clean.slice(0, cut).trim(), summary: clean.slice(cut).trim() };") || newsSrc.includes("return { title: head.trim() + '…', summary: '…' + clean.slice(96).trim() };"));

  // #5 + #30 + #1(app.js)
  const appSrc = read('apps/terminal/js/app.js');
  assert.ok(appSrc.includes("const onHomeNews = state.view === 'market' && state.tab === 'all' && window.HomeWidgets && window.HomeWidgets.isWidgetOn('news');"));
  const themeFn = appSrc.match(/function applyTheme\(t\) \{[\s\S]*?root\.dataset\.theme = t;/);
  assert.ok(themeFn && !themeFn[0].includes("addEventListener('storage'"), 'applyTheme 内不得重复注册 storage 监听');
  assert.ok(appSrc.includes('const inferred = targetFromHashSymbol(target.symbol);'));
});

await test('#27 + #29 Academy Cross 尊重空 lensSym 且相对路径不跳公网', () => {
  const ctx = {
    console, Math, Date, JSON, Number, String, Array, Object, encodeURIComponent, decodeURIComponent,
    location: { pathname: '/academy/', href: 'http://127.0.0.1:8765/academy/' },
    Store: { get: () => true },
    Fmt: { esc: (s) => String(s == null ? '' : s) },
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('apps/academy/js/site/base.js'), ctx, { filename: 'base.js' });
  vm.runInContext(read('apps/academy/js/site/cross.js'), ctx, { filename: 'cross.js' });

  const vixBar = ctx.Cross.bar({ sym: 'VIX', lensSym: '', moreHref: '#/assets' });
  assert.ok(!vixBar.includes('#symbol=VIX'), 'VIX 显式空 lensSym 不得生成终端链接');
  const etfBar = ctx.Cross.bar({ lens: '#etf=both' });
  assert.ok(etfBar.includes('href="../index.html#etf=both"'), '相对 lens 应拼成 ../index.html#etf=both，实际: ' + etfBar);
  assert.ok(!read('apps/academy/data/content/glossary.json').includes('https://5777-wq.github.io/openfinlens/#'));
  assert.ok(!read('content/_meta/glossary.json').includes('https://5777-wq.github.io/openfinlens/#'));
});

console.log(`\n通过 ${pass} / ${pass + fail}`);
if (fail) process.exit(1);
