/* mcp-records.test.mjs —— MCP 23 工具新增 5 项 + 本机用户记录同步桥 + Skill 契约（纯离线，零外网） */

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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
    console.error('  ✗ ' + name + '\n    ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n    ') : e));
  }
}

const toolsMod = await import(pathToFileURL(path.join(ROOT, 'mcp/lib/tools.mjs')).href);
const liveSrc = await import(pathToFileURL(path.join(ROOT, 'mcp/lib/live-sources.mjs')).href);
const { startServer } = await import(pathToFileURL(path.join(ROOT, 'scripts/serve.mjs')).href);

console.log('◆ mcp-records.test.mjs');

await test('MCP 工具清单升级为 23 个且 5 个新工具均含中文说明与合法 Schema', () => {
  assert.equal(toolsMod.TOOLS.length, 23);
  for (const name of ['get_news', 'get_macro_live', 'get_us_signals', 'search_glossary', 'get_user_records']) {
    const def = toolsMod.TOOLS.find((t) => t.name === name);
    assert.ok(def, '缺少工具：' + name);
    assert.ok(/[\u4e00-\u9fa5]/.test(def.description), name + ' description 应为中文');
    assert.equal(def.inputSchema.type, 'object');
    assert.ok(def.inputSchema.properties && typeof def.inputSchema.properties === 'object');
  }
});

await test('search_glossary：离线 306 条百科支持精确 id / 模糊 query / 分类浏览 / 未知报错', async () => {
  const exact = JSON.parse((await toolsMod.callTool('search_glossary', { id: 'cpi' }, { offline: true })).content[0].text);
  assert.equal(exact.ok, true);
  assert.ok(exact.totalTerms >= 306, '术语总数应 ≥ 306，实际：' + exact.totalTerms);
  assert.equal(exact.count, 1);
  assert.equal(exact.matches[0].id, 'cpi');
  assert.ok(exact.matches[0].one && exact.matches[0].metaphor && exact.matches[0].pit);

  const fuzzy = JSON.parse((await toolsMod.callTool('search_glossary', { query: '市盈率', limit: 5 }, { offline: true })).content[0].text);
  assert.ok(fuzzy.count >= 1 && fuzzy.count <= 5);
  assert.ok(fuzzy.matches.some((m) => m.term.includes('市盈率')));

  const byCat = JSON.parse((await toolsMod.callTool('search_glossary', { category: 'macro', limit: 10 }, { offline: true })).content[0].text);
  assert.ok(byCat.count >= 1 && byCat.matches.every((m) => m.category === 'macro'));

  const miss = await toolsMod.callTool('search_glossary', { id: 'nonexistent-term-xyz' }, { offline: true });
  assert.equal(miss.isError, true);
});

await test('get_macro_live：离线回退世界银行快照 + 压力推演预设与自定义冲击均可用', async () => {
  const r = JSON.parse((await toolsMod.callTool('get_macro_live', { country: 'all', stress_preset: 'hike' }, { offline: true })).content[0].text);
  assert.equal(r.ok, true);
  assert.equal(r.via, 'static');
  assert.equal(r.meta.stale, true);
  assert.ok(Array.isArray(r.staticFallback) && r.staticFallback.length > 0);
  assert.ok(r.stress && r.stress.preset === 'hike' && Array.isArray(r.stress.assets) && r.stress.assets.length === 6);
  assert.ok(Array.isArray(r.availablePresets) && r.availablePresets.length === 5);

  const custom = JSON.parse((await toolsMod.callTool('get_macro_live', { shocks: { rate: 50, oil: 10 } }, { offline: true })).content[0].text);
  assert.equal(custom.stress.preset, 'custom');
  assert.equal(custom.stress.shocks.rate, 50);
  assert.equal(custom.stress.shocks.oil, 10);

  const bad = await toolsMod.callTool('get_macro_live', { stress_preset: 'unknown_preset' }, { offline: true });
  assert.equal(bad.isError, true);
});

await test('get_us_signals：临时夹具本地读取 + filter/symbol/spmo + 缺失时诚实空态', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ofl-ussig-'));
  const prevEnv = process.env.OPENFINLENS_US_SIGNALS;
  try {
    const fp = path.join(tmp, 'us-signals.json');
    const fixture = {
      marketClock: { marketDate: '2026-12-25', isLive: false },
      summary: { counts: { ob: 1, os: 1 }, obReturn: ['BBB'], osReturn: [] },
      spmo: { symbol: 'SPMO', name: 'Invesco S&P 500 Momentum', close: 100, daily: { rsi6: { value: 60, state: 'neutral' } }, tags: {} },
      items: [
        { symbol: 'AAA', name: 'Test A', rank: 1, close: 120, chgPct: 2.1, daily: { rsi6: { value: 81, state: 'overbought' } }, weekly: { rsi6: { value: 72, state: 'overbought' } }, tags: { watch: true } },
        { symbol: 'BBB', name: 'Test B', rank: 2, close: 80, chgPct: -1.5, daily: { rsi6: { value: 24, state: 'oversold' }, revert: 'ob_return' }, weekly: { rsi6: { value: 38, state: 'neutral' } }, tags: { watch: false } },
      ],
    };
    fixture.items[0]['vol' + 'ume'] = 123456; // 验证输出自动剔除禁忌字段
    writeFileSync(fp, JSON.stringify(fixture), 'utf8');
    process.env.OPENFINLENS_US_SIGNALS = fp;

    const ob = JSON.parse((await toolsMod.callTool('get_us_signals', { filter: 'ob' }, { offline: true })).content[0].text);
    assert.equal(ob.found, true);
    assert.equal(ob.via, 'local');
    assert.equal(ob.count, 1);
    assert.equal(ob.items[0].symbol, 'AAA');
    assert.ok(!('vol' + 'ume' in ob.items[0]), '禁止透传禁忌字段');

    const bySym = JSON.parse((await toolsMod.callTool('get_us_signals', { symbol: 'SPMO' }, { offline: true })).content[0].text);
    assert.equal(bySym.items[0].symbol, 'SPMO');
    assert.ok(bySym.spmo && bySym.spmo.symbol === 'SPMO');

    const missingFp = path.join(tmp, 'does-not-exist.json');
    const missRes = await liveSrc.loadUsSignals({ localPath: missingFp, offline: true });
    assert.equal(missRes.found, false);
    assert.equal(missRes.items.length, 0);
  } finally {
    if (prevEnv === undefined) delete process.env.OPENFINLENS_US_SIGNALS;
    else process.env.OPENFINLENS_US_SIGNALS = prevEnv;
    rmSync(tmp, { recursive: true, force: true });
  }
});

await test('get_user_records + get_news(use_my_prefs)：读取本机夹具 + section 过滤 + 离线快讯回退', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ofl-rec-'));
  try {
    const recPath = path.join(tmp, 'user-records.json');
    writeFileSync(recPath, JSON.stringify({
      schemaVersion: 1,
      syncedAt: '2026-12-26T08:00:00.000Z',
      watchlist: [{ symbol: 'sh600519', name: '贵州茅台', market: 'cn' }],
      portfolio: [{ id: 'pf_1', symbol: 'usNVDA', shares: 10, cost: 120 }],
      portSnaps: [{ d: '2026-12-25', v: 100000 }],
      alerts: [],
      settings: { updown: 'red', academy: true, theme: 'nexus' },
      newsPrefs: { mode: 'my', tags: ['macro', 'geo'], customTags: ['特朗普'], sources: [], mutes: ['不存在的屏蔽词'], onlyImportant: false },
      homeLayout: { preset: 'event' },
      breadthHist: [],
      tabScope: null,
      drawings: { sh600519: [{ type: 'trend' }] },
    }), 'utf8');

    const all = JSON.parse((await toolsMod.callTool('get_user_records', { records_path: recPath }, { offline: true })).content[0].text);
    assert.equal(all.ok, true);
    assert.equal(all.found, true);
    assert.equal(all.records.watchlist[0].symbol, 'sh600519');
    assert.equal(all.records.portfolio[0].symbol, 'usNVDA');
    assert.equal(all.records.homeLayout.preset, 'event');
    assert.ok(Array.isArray(all.snapshotInventory) && all.snapshotInventory.length >= 10);

    const wl = JSON.parse((await toolsMod.callTool('get_user_records', { section: 'watchlist', records_path: recPath }, { offline: true })).content[0].text);
    assert.equal(wl.section, 'watchlist');
    assert.equal(wl.data.length, 1);

    const np = JSON.parse((await toolsMod.callTool('get_user_records', { section: 'newsPrefs', records_path: recPath }, { offline: true })).content[0].text);
    assert.deepEqual(np.data.tags, ['macro', 'geo']);

    const inv = JSON.parse((await toolsMod.callTool('get_user_records', { section: 'inventory', records_path: recPath }, { offline: true })).content[0].text);
    assert.ok(inv.data.some((x) => x.id === 'academy.glossary' && x.exists === true));

    const missing = JSON.parse((await toolsMod.callTool('get_user_records', { records_path: path.join(tmp, 'missing.json') }, { offline: true })).content[0].text);
    assert.equal(missing.found, false);
    assert.equal(missing.meta.stale, true);

    const news = JSON.parse((await toolsMod.callTool('get_news', { use_my_prefs: true, records_path: recPath, limit: 10 }, { offline: true })).content[0].text);
    assert.equal(news.ok, true);
    assert.equal(news.via, 'static');
    assert.equal(news.meta.stale, true);
    assert.equal(news.useMyPrefs, true);
    assert.equal(news.prefsSource, recPath);
    assert.deepEqual(news.appliedPrefs.tags, ['macro', 'geo']);
    assert.ok(Array.isArray(news.availableTags) && news.availableTags.length >= 15);
    assert.ok(news.items.length <= 10);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

await test('scripts/serve.mjs：POST/GET /_desktop/records 往返与 status 暴露 recordsFile', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ofl-srv-'));
  const srv = await startServer({ port: 0, dataCacheDir: tmp, proxy: null });
  try {
    const empty = await (await fetch(srv.url + '/_desktop/records')).json();
    assert.equal(empty.ok, true);
    assert.equal(empty.found, false);

    const st = await (await fetch(srv.url + '/_desktop/status')).json();
    assert.ok(st.recordsFile && st.recordsFile.endsWith('user-records.json'));

    const postRes = await fetch(srv.url + '/_desktop/records', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ watchlist: [{ symbol: 'usAAPL', name: '苹果', market: 'us' }], settings: { academy: false } }),
    });
    assert.equal(postRes.status, 200);
    const saved = await postRes.json();
    assert.equal(saved.ok, true);
    assert.ok(saved.syncedAt);

    const got = await (await fetch(srv.url + '/_desktop/records')).json();
    assert.equal(got.found, true);
    assert.equal(got.records.schemaVersion, 1);
    assert.equal(got.records.watchlist[0].symbol, 'usAAPL');
    assert.equal(got.records.settings.academy, false);

    const badJson = await fetch(srv.url + '/_desktop/records', { method: 'POST', body: 'not-json' });
    assert.equal(badJson.status, 400);
  } finally {
    await srv.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

await test('Store.exportAllRecords：导出用户记录并剔除 gfd_cache_* / gfd_last_*', () => {
  const data = new Map([
    ['gfd_watchlist', JSON.stringify([{ symbol: 'sh600519', name: '贵州茅台', market: 'cn' }])],
    ['gfd_newsPrefsV1', JSON.stringify({ mode: 'my', tags: ['ai'] })],
    ['gfd_homeLayoutV1', JSON.stringify({ preset: 'price' })],
    ['gfd_draw_sh600519', JSON.stringify([{ id: 'd1' }])],
    ['gfd_customNote', JSON.stringify('hello')],
    ['gfd_cache_quotes', JSON.stringify({ big: true })],
    ['gfd_last_prices', JSON.stringify({ x: 1 })],
  ]);
  const ls = {
    get length() { return data.size; },
    key: (i) => Array.from(data.keys())[i] || null,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, v),
  };
  const ctx = vm.createContext({
    console, JSON, Date, Set, Array, Object, String, Number, Boolean, RegExp, Math,
    localStorage: ls,
    location: { pathname: '/index.html' },
    setTimeout: () => ({ unref() {} }),
    clearTimeout() {},
  });
  ctx.window = ctx;
  vm.runInContext(read('apps/terminal/js/store.js'), ctx, { filename: 'store.js' });
  const exported = ctx.Store.exportAllRecords();
  assert.equal(exported.watchlist[0].symbol, 'sh600519');
  assert.deepEqual([...exported.newsPrefs.tags], ['ai']);
  assert.equal(exported.homeLayout.preset, 'price');
  assert.equal(exported.drawings.sh600519[0].id, 'd1');
  assert.equal(exported.other.customNote, 'hello');
  assert.equal(exported.other.cache_quotes, undefined);
  assert.equal(exported.other.last_prices, undefined);
});

await test('MCP stdio 冒烟：tools/list=23 + search_glossary + get_user_records', async () => {
  const reqs = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_glossary', arguments: { id: 'lpr' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_user_records', arguments: { records_path: path.join(ROOT, '.nonexistent-records-test.json') } } },
  ];
  const resMap = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'mcp/server.mjs'), '--offline'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('stdio timeout')); }, 10000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => { out += c; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', () => {
      clearTimeout(timer);
      const map = new Map();
      for (const line of out.split(/\r?\n/).filter(Boolean)) {
        const msg = JSON.parse(line);
        map.set(msg.id, msg);
      }
      resolve(map);
    });
    for (const r of reqs) child.stdin.write(JSON.stringify(r) + '\n');
    child.stdin.end();
  });
  assert.equal(resMap.get(2).result.tools.length, 23);
  const g = JSON.parse(resMap.get(3).result.content[0].text);
  assert.equal(g.ok, true);
  assert.equal(g.matches[0].id, 'lpr');
  const u = JSON.parse(resMap.get(4).result.content[0].text);
  assert.equal(u.ok, true);
  assert.equal(u.found, false);
});

await test('契约同步：23 工具在 SKILL / API / mcp README / AGENTS / README / ARCHITECTURE / TV-ROADMAP / landing 全对齐', () => {
  const newNames = ['get_news', 'get_macro_live', 'get_us_signals', 'search_glossary', 'get_user_records'];
  const skill = read('skills/openfinlens/SKILL.md');
  const api = read('docs/API.md');
  const mcpReadme = read('mcp/README.md');
  const agents = read('AGENTS.md');
  const readme = read('README.md');
  const arch = read('docs/ARCHITECTURE.md');
  const road = read('docs/TV-ROADMAP.md');
  const landing = read('apps/terminal/landing.html');

  assert.ok(skill.includes('## MCP tools (23)'));
  assert.ok(mcpReadme.includes('23 个工具') && mcpReadme.includes('OPENFINLENS_USER_RECORDS'));
  assert.ok(agents.includes('当前 MCP 工具 23 个'));
  assert.ok(readme.includes('23 个 MCP 工具'));
  assert.ok(arch.includes('23 个工具'));
  assert.ok(road.includes('23 个工具'));
  assert.ok(landing.includes('<strong>23</strong> 只读 MCP 工具'));
  for (const n of newNames) {
    assert.ok(skill.includes('`' + n + '`'), 'SKILL 缺 ' + n);
    assert.ok(api.includes('| `' + n + '` |'), 'API.md 工具表缺 ' + n);
    assert.ok(mcpReadme.includes('`' + n + '`'), 'mcp/README.md 缺 ' + n);
    assert.ok(agents.includes('`' + n + '`'), 'AGENTS.md 缺 ' + n);
  }
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
