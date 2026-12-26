/* round4.test.mjs —— Round 4：build-api 部分源失败合并/stale 语义 + 详情页财报摘要 + MCP get_stock_brief（纯离线） */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, cpSync, rmSync, mkdtempSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const rj = (base, rel) => JSON.parse(readFileSync(path.join(base, rel), 'utf8'));
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + (e && e.message || e)); }
}

/* ---- 1. build-api 纯函数合并助手 ---- */
const buildMod = await import(pathToFileURL(path.join(ROOT, '_scripts/build-api.mjs')).href);

await test('build-api：mergeQuotesWithPrev 逐标的优先实时、缺失补齐、按宇宙顺序', () => {
  const uni = [{ symbol: 'A' }, { symbol: 'B' }, { symbol: 'C' }];
  const live = [{ symbol: 'B', price: 2 }, { symbol: 'A', price: 1 }];
  const prev = [{ symbol: 'A', price: 0 }, { symbol: 'B', price: 0 }, { symbol: 'C', price: 3 }, { symbol: 'X', price: 9 }];
  const out = buildMod.mergeQuotesWithPrev(uni, live, prev);
  assert.deepEqual(out.rows.map(r => r.symbol), ['A', 'B', 'C']);
  assert.deepEqual(out.rows.map(r => r.price), [1, 2, 3]);
  assert.equal(out.reused, 1);
  assert.equal(out.liveCount, 2);
  const none = buildMod.mergeQuotesWithPrev(uni, [], []);
  assert.equal(none.rows.length, 0);
  assert.equal(none.reused, 0);
  assert.equal(none.liveCount, 0);
});

await test('build-api：mergeSeriesWithPrev 保留实时、按 id 补旧序列', () => {
  const live = [{ id: 'a', v: 1 }];
  const prev = [{ id: 'a', v: 0 }, { id: 'b', v: 2 }];
  const out = buildMod.mergeSeriesWithPrev(live, prev);
  assert.deepEqual(out.series.map(s => s.id), ['a', 'b']);
  assert.equal(out.series[0].v, 1);
  assert.equal(out.reused, 1);
  const off = buildMod.mergeSeriesWithPrev([], prev);
  assert.equal(off.reused, 2);
  assert.equal(off.series.length, 2);
  assert.deepEqual(buildMod.mergeSeriesWithPrev(live, []), { series: [{ id: 'a', v: 1 }], reused: 0 });
});

await test('build-api：reusePrevEnvelope 重写 generatedAt/stale/note 且保留旧 data 与自定义 meta', () => {
  const prev = { ok: true, data: { a: 1 }, meta: { dataset: 'x', asof: '2026-01-01T00:00:00.000Z', generatedAt: '2026-01-01T00:00:00.000Z', source: 's', stale: false, license: 'l', note: 'old', via: 'snapshot' } };
  const env = buildMod.reusePrevEnvelope(prev, 'events.global', '沿用测试');
  assert.equal(env.meta.stale, true);
  assert.ok(env.meta.note.includes('old') && env.meta.note.includes('沿用测试'));
  assert.equal(env.meta.via, 'snapshot');
  assert.equal(env.meta.asof, prev.meta.asof);
  assert.notEqual(env.meta.generatedAt, prev.meta.generatedAt);
  assert.deepEqual(env.data, prev.data);
  assert.equal(buildMod.reusePrevEnvelope(null, 'x', 'y'), null);
});

/* ---- 2. 临时夹具实跑 build-api ---- */
await test('build-api 夹具：事件/预测缺源沿用旧快照标 stale；机构缺 13F 仍更新 ETF；manifest/health 自洽', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ofl-r4-'));
  try {
    cpSync(path.join(ROOT, 'api'), path.join(tmp, 'api'), { recursive: true });
    cpSync(path.join(ROOT, 'data'), path.join(tmp, 'data'), { recursive: true });
    const prevEvents = rj(tmp, 'api/v1/events/global.json');
    const prevPred = rj(tmp, 'api/v1/prediction/markets.json');
    const prevInst = rj(tmp, 'api/v1/institutions/holdings.json');
    rmSync(path.join(tmp, 'data/events/global-events.json'));
    rmSync(path.join(tmp, 'data/events/polymarket.json'));
    rmSync(path.join(tmp, 'data/actors/13f.json'));   // 13F 源缺失：应沿用旧机构块，但 ETF 仍用本轮新鲜数据
    const etf = rj(tmp, 'data/actors/etf.json');
    etf.asOf = '2099-01-02';
    writeFileSync(path.join(tmp, 'data/actors/etf.json'), JSON.stringify(etf));
    const now = '2026-12-18T12:00:00.000Z';
    const r1 = spawnSync(process.execPath, [path.join(ROOT, '_scripts/build-api.mjs'), '--offline'], { env: { ...process.env, BUILD_API_ROOT: tmp, BUILD_API_NOW: now }, encoding: 'utf8' });
    assert.equal(r1.status, 0, 'fixture build failed: ' + (r1.stderr || r1.stdout).slice(-400));
    const ev = rj(tmp, 'api/v1/events/global.json');
    assert.equal(ev.meta.stale, true);
    assert.equal(ev.meta.generatedAt, now);
    assert.equal(ev.meta.asof, prevEvents.meta.asof);
    assert.deepEqual(ev.data, prevEvents.data);
    assert.ok(ev.meta.note.includes('沿用上一次提交的快照'));
    const pr = rj(tmp, 'api/v1/prediction/markets.json');
    assert.equal(pr.meta.stale, true);
    assert.equal(pr.meta.generatedAt, now);
    assert.deepEqual(pr.data, prevPred.data);
    const inst = rj(tmp, 'api/v1/institutions/holdings.json');
    assert.equal(inst.meta.stale, true);
    assert.equal(inst.data.etf.asOf, '2099-01-02', 'ETF 新鲜数据必须进产物，不能被旧 13F 回退整块吞掉');
    assert.deepEqual(inst.data.institutions, prevInst.data.institutions, '13F 缺失沿用旧块');
    assert.ok(inst.meta.note.includes('13F 机构持仓') && inst.meta.note.includes('沿用上一次提交的快照'));
    const q = rj(tmp, 'api/v1/quotes/latest.json');
    assert.equal(q.meta.stale, true);
    assert.equal(q.data.via, 'snapshot');
    assert.equal(q.data.reusedFromSnapshot, q.data.count);
    assert.ok(q.data.count > 0);
    const kl = rj(tmp, 'api/v1/markets/klines.json');
    assert.equal(kl.meta.stale, true);
    const mac = rj(tmp, 'api/v1/macro/series.json');
    assert.equal(mac.meta.stale, true);
    assert.ok(mac.data.series.length > 0);
    assert.ok(mac.meta.note.includes('沿用上一次提交的快照'));
    const man = rj(tmp, 'api/v1/manifest.json');
    const health = rj(tmp, 'api/v1/health.json');
    const index = rj(tmp, 'api/v1/index.json');
    for (const ds of man.data.datasets) {
      assert.ok(ds.sample && typeof ds.sample === 'object', 'sample 缺失：' + ds.id);
      for (const f of ds.fields) assert.ok(Object.prototype.hasOwnProperty.call(ds.sample, f.name), ds.id + ' sample 缺字段 ' + f.name);
    }
    const staleIds = man.data.datasets.filter(d => d.stale).map(d => d.id).sort();
    assert.deepEqual(index.data.datasets.map(d => d.id).sort(), man.data.datasets.map(d => d.id).sort());
    assert.deepEqual(health.data.datasets.map(d => d.id).sort(), man.data.datasets.map(d => d.id).sort());
    assert.deepEqual([...health.data.staleDatasets].sort(), staleIds);
    assert.equal(health.data.status, 'degraded');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

await test('build-api 夹具：事件/预测无源且无旧快照 → 诚实空态 + 合成 sample，不抛错', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ofl-r4e-'));
  try {
    cpSync(path.join(ROOT, 'api'), path.join(tmp, 'api'), { recursive: true });
    cpSync(path.join(ROOT, 'data'), path.join(tmp, 'data'), { recursive: true });
    rmSync(path.join(tmp, 'data/events/global-events.json'));
    rmSync(path.join(tmp, 'data/events/polymarket.json'));
    rmSync(path.join(tmp, 'api/v1/events/global.json'));
    rmSync(path.join(tmp, 'api/v1/prediction/markets.json'));
    const r = spawnSync(process.execPath, [path.join(ROOT, '_scripts/build-api.mjs'), '--offline'], { env: { ...process.env, BUILD_API_ROOT: tmp, BUILD_API_NOW: '2026-12-18T12:00:00.000Z' }, encoding: 'utf8' });
    assert.equal(r.status, 0, 'empty fixture build failed: ' + (r.stderr || r.stdout).slice(-400));
    const ev = rj(tmp, 'api/v1/events/global.json');
    assert.equal(ev.meta.stale, true);
    assert.equal(ev.data.count, 0);
    assert.deepEqual(ev.data.events, []);
    const pr = rj(tmp, 'api/v1/prediction/markets.json');
    assert.equal(pr.meta.stale, true);
    assert.equal(pr.data.count, 0);
    assert.deepEqual(pr.data.events, []);
    const man = rj(tmp, 'api/v1/manifest.json');
    for (const id of ['events.global', 'prediction.markets']) {
      const ds = man.data.datasets.find(x => x.id === id);
      assert.ok(ds && ds.sample && typeof ds.sample === 'object', id + ' 空态下 sample 应为合成对象');
      for (const f of ds.fields) assert.ok(Object.prototype.hasOwnProperty.call(ds.sample, f.name), id + ' 合成 sample 缺字段 ' + f.name);
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

/* ---- 3. 财报摘要数据 + 前端接线 ---- */
await test('compactFinancials：最新一期 + 近 4 期，缺失保持 null，跳过无指标标的', async () => {
  const { compactFinancials } = await import(pathToFileURL(path.join(ROOT, '_scripts/collect-financials.mjs')).href);
  const out = compactFinancials({ generatedAt: '2026-01-01T00:00:00.000Z', source: 's', symbols: {
    sh600000: { name: '甲', code: '600000', indicators: [
      { reportDate: '2026-09-30', reportName: 'Q3', revenue: 10, revenueYoY: null, netProfit: 2, netProfitYoY: 5, roe: 3, eps: 0.1 },
      { reportDate: '2026-06-30', reportName: 'H1', revenue: 9, revenueYoY: 4, netProfit: 1, netProfitYoY: 2, roe: 2 },
    ] },
    sz000001: { name: '乙', code: '000001', indicators: [] },
  } });
  assert.equal(out.schemaVersion, 1);
  assert.deepEqual(Object.keys(out.symbols), ['sh600000']);
  const rec = out.symbols.sh600000;
  assert.equal(rec.latest.reportDate, '2026-09-30');
  assert.equal(rec.latest.grossMargin, null);
  assert.equal(rec.latest.revenueYoY, null);
  assert.equal(rec.history.length, 2);
  assert.equal(rec.history[1].reportDate, '2026-06-30');
  assert.equal(rec.history[0].roe, 3);
});

await test('data/financials.json：28 只 A 股轻量快照，字段完整且体积可控', () => {
  const fp = path.join(ROOT, 'data/financials.json');
  assert.ok(existsSync(fp), '缺少 data/financials.json');
  assert.ok(statSync(fp).size < 60 * 1024, 'data/financials.json 过大：' + statSync(fp).size);
  const j = JSON.parse(readFileSync(fp, 'utf8'));
  assert.equal(j.schemaVersion, 1);
  const syms = Object.keys(j.symbols);
  assert.equal(syms.length, 28);
  const mt = j.symbols.sh600519;
  assert.ok(mt && mt.latest && mt.latest.reportDate === '2026-09-30', '贵州茅台最新报告期应为 2026-09-30');
  assert.ok(typeof mt.latest.roe === 'number' && typeof mt.latest.revenue === 'number');
  assert.ok(Array.isArray(mt.history) && mt.history.length >= 2 && mt.history.length <= 4);
  for (const s of syms) {
    const rec = j.symbols[s];
    assert.ok(rec.latest && rec.latest.reportDate, s + ' 缺最新报告期');
    for (const k of ['revenue', 'revenueYoY', 'netProfit', 'netProfitYoY', 'roe', 'grossMargin', 'netMargin', 'debtRatio', 'eps']) {
      assert.ok(Object.prototype.hasOwnProperty.call(rec.latest, k), s + ' 缺字段 ' + k);
      assert.ok(rec.latest[k] === null || typeof rec.latest[k] === 'number', s + '.' + k + ' 必须是 number 或 null');
    }
  }
});

await test('详情页财报摘要接线：ensureFinView / financialBlockHTML / loadDetailFinancials + #detailFin + CSS', () => {
  const app = read('apps/terminal/js/app.js');
  const panelCss = read('apps/terminal/css/ui/03-panels.css');
  assert.ok(app.includes('async function loadDetailFinancials(t)') && app.includes("fetch('data/financials.json', { cache: 'no-store' })"));
  assert.ok(app.includes('function financialBlockHTML(name, rec)') && app.includes('财报摘要 · 「'));
  assert.ok(app.includes('id="detailFin"') && app.includes('void loadDetailFinancials(t);'), 'loadTechnical 需挂 #detailFin 并异步补齐');
  assert.ok(app.includes('function finKeyOf(t)') && app.includes('/^(sh|sz|bj)\\d{6}$/'), '仅 A 股拉取财报快照（finKeyOf 归一 sh/sz/bj 与 EM:secid，Round 6）');
  assert.ok(app.includes('const key = finKeyOf(t);') && app.includes('if (!key) return;'), '仅 A 股拉取财报快照（非 A 股 key 为空直接返回）');
  assert.ok(app.includes('if (state.detail !== t) return;'), 'await 后竞态守卫');
  assert.ok(panelCss.includes('.fin-block {') && panelCss.includes('.fin-block .tech-hint {'));
  // 顺带修复：主题切换时图表包装 API 也要重读主题（旧实现只认底层实例，换肤后图表停在旧底色）
  const charts = read('apps/terminal/js/charts.js');
  assert.ok(charts.includes('function retheme(handle)') && charts.includes("typeof handle.applyTheme === 'function'"), 'retheme 必须兼容包装 API 并调用 applyTheme');
  assert.ok(charts.includes('handle.chart.applyOptions(baseOptions())'), 'retheme 需先更新底层图表背景/网格/文字色');
});

/* ---- 4. MCP get_stock_brief ---- */
await test('MCP get_stock_brief：22 工具注册 + 离线 A 股简报（行情/K线统计/财报/事件）', async () => {
  const { TOOLS, callTool } = await import(pathToFileURL(path.join(ROOT, 'mcp/lib/tools.mjs')).href);
  assert.equal(TOOLS.length, 22);
  const def = TOOLS.find(t => t.name === 'get_stock_brief');
  assert.ok(def && def.inputSchema.required.includes('symbol'));
  assert.equal(def.inputSchema.properties.days.maximum, 250);
  const r = await callTool('get_stock_brief', { symbol: 'sh600519', days: 60 }, { offline: true });
  assert.ok(!r.isError, r.content[0].text.slice(0, 200));
  const j = JSON.parse(r.content[0].text);
  assert.equal(j.ok, true);
  assert.equal(j.symbol, 'sh600519');
  assert.equal(j.market, 'cn');
  assert.ok(j.quote && Number.isFinite(j.quote.price) && ['static', 'live', 'mixed'].includes(j.quote.via));
  assert.ok(j.kline && j.kline.count >= 2 && j.kline.count <= 60);
  for (const k of ['returnPct', 'maxDrawdownPct', 'volatilityAnnualPct', 'high', 'low']) assert.ok(Number.isFinite(j.kline[k]), 'kline.' + k + ' 不是数字');
  assert.ok(j.kline.maxDrawdownPct >= 0 && j.kline.volatilityAnnualPct >= 0);
  assert.ok(j.financials && j.financials.reportDate === '2026-09-30' && typeof j.financials.roe === 'number');
  assert.ok(j.valuation && j.valuation.via === 'static' && j.valuation.stale === true, 'A 股简报应含估值分项（离线回退静态快照）');
  assert.ok(typeof j.valuation.peStatic === 'number' && typeof j.valuation.totalMarketCapYi === 'number' && j.valuation.totalMarketCapYi > 100, '估值分项字段非法');
  assert.ok(j.announcements && j.announcements.via === 'static' && j.announcements.stale === true, 'A 股简报应含公告分项');
  assert.equal(j.announcements.count, 5);
  assert.equal(j.announcements.rows[0].noticeDate, '2026-12-12');
  assert.ok(j.earnings && j.earnings.via === 'static' && j.earnings.stale === true, 'A 股简报应含财报披露安排分项');
  assert.equal(j.earnings.rows.length, 4);
  assert.equal(j.earnings.latestReportName, '2026年三季报');
  assert.ok(Array.isArray(j.events));
  assert.equal(j.meta.stale, true, '财报走静态快照 → stale=true');
  assert.ok(j.meta.note.includes('滞后分项'));
  assert.ok(!/\bvolume\b/i.test(r.content[0].text), '简报不得出现交易活跃度字段');
});

await test('MCP get_stock_brief：非 A 股 financials=null；未知标的与缺参报错', async () => {
  const { callTool } = await import(pathToFileURL(path.join(ROOT, 'mcp/lib/tools.mjs')).href);
  const r = await callTool('get_stock_brief', { symbol: 'AAPL' }, { offline: true });
  assert.ok(!r.isError, r.content[0].text.slice(0, 160));
  const j = JSON.parse(r.content[0].text);
  assert.equal(j.market, 'us');
  assert.equal(j.financials, null);
  assert.equal(j.valuation, null, '非 A 股不应有估值分项');
  assert.equal(j.announcements, null, '非 A 股不应有公告分项');
  assert.equal(j.earnings, null, '非 A 股不应有财报披露安排分项');
  assert.ok(j.quote && j.kline);
  assert.ok(Array.isArray(j.events));
  const bad = await callTool('get_stock_brief', { symbol: '完全不存在XYZ' }, { offline: true });
  assert.equal(bad.isError, true);
  assert.ok(bad.content[0].text.includes('无法识别标的'));
  const miss = await callTool('get_stock_brief', {}, { offline: true });
  assert.equal(miss.isError, true);
});

await test('契约同步：22 工具文档/AGENTS/README/Skill 与测试根说明', () => {
  const docs = read('docs/API.md');
  const agents = read('AGENTS.md');
  const readme = read('mcp/README.md');
  const skill = read('skills/openfinlens/SKILL.md');
  assert.ok(docs.includes('| `get_stock_brief` |') && docs.includes('### 5.1 参数细节'));
  assert.ok(docs.includes('逐标的合并') && docs.includes('13F / 因子 ETF / 基金合计 任一块源缺失'));
  assert.ok(docs.includes('BUILD_API_ROOT') && docs.includes('data/financials.json'));
  assert.ok(agents.includes('当前 MCP 工具 22 个') && agents.includes('get_stock_brief') && agents.includes('get_money_flow') && agents.includes('get_announcements') && agents.includes('get_valuation') && agents.includes('get_earnings_calendar'));
  assert.ok(readme.includes('22 个工具') && readme.includes('`get_stock_brief`') && readme.includes('`get_money_flow`') && readme.includes('`get_announcements`') && readme.includes('`get_valuation`') && readme.includes('`get_earnings_calendar`'));
  assert.ok(skill.includes('## MCP tools (22)') && skill.includes('`get_stock_brief`') && skill.includes('`get_money_flow`') && skill.includes('`get_announcements`') && skill.includes('`get_valuation`') && skill.includes('`get_earnings_calendar`'));
  assert.ok(!existsSync(path.join(ROOT, '_scripts/repoint-frontend-tests.mjs')), '一次性迁移脚本应已删除');
  assert.ok(read('_scripts/build-api.mjs').includes('BUILD_API_ROOT') && read('_scripts/build-api.mjs').includes('function reusePrevEnvelope'));
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
