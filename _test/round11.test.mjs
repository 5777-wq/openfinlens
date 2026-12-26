/* round11.test.mjs —— Round 11：MCP 第 16 个工具 get_valuation（A 股估值快照 + 静态快照离线回退）（纯离线） */
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + (e && e.message || e)); }
}

const liveSrc = await import(pathToFileURL(path.join(ROOT, 'mcp/lib/live-sources.mjs')).href);
const toolsMod = await import(pathToFileURL(path.join(ROOT, 'mcp/lib/tools.mjs')).href);
const snap = JSON.parse(read('mcp/valuation-snapshot.json'));
const collectSrc = read('_scripts/collect-valuation.mjs');
await import(pathToFileURL(path.join(ROOT, '_scripts/collect-valuation.mjs')).href);

await test('parseValuation：字段映射 / "-" 缺失归一 null / 亏损负 PE 保留', () => {
  const json = { data: { f43: 1516.44, f57: '600519', f58: '贵州茅台', f116: 1895673743020.44, f117: 1895673743020.44, f162: 22.05, f163: 23.03, f164: 23.07, f167: 7.92, f168: 0.27, f173: 24.47, f184: 1.82, f185: -0.25, f186: 89.58, f187: 50.94, f188: 11.9 } };
  const v = liveSrc.parseValuation(json, 'sh600519');
  assert.equal(v.symbol, 'sh600519');
  assert.equal(v.code, '600519');
  assert.equal(v.name, '贵州茅台');
  assert.equal(v.price, 1516.44);
  assert.equal(v.totalMarketCap, 1895673743020.44);
  assert.equal(v.peDynamic, 22.05);
  assert.equal(v.peStatic, 23.03);
  assert.equal(v.peTtm, 23.07);
  assert.equal(v.pb, 7.92);
  assert.equal(v.turnoverPct, 0.27);
  assert.equal(v.roe, 24.47);
  assert.equal(v.revenueYoY, 1.82);
  assert.equal(v.netProfitYoY, -0.25);
  assert.equal(v.grossMargin, 89.58);
  assert.equal(v.netMargin, 50.94);
  assert.equal(v.debtRatio, 11.9);
  assert.equal(liveSrc.parseValuation(null), null);
  assert.equal(liveSrc.parseValuation({ data: null }), null);
  const dirty = liveSrc.parseValuation({ data: { f43: '-', f57: '600000', f58: 'X', f116: '', f162: -12.5, f167: null } }, 'sh600000');
  assert.equal(dirty.price, null);
  assert.equal(dirty.totalMarketCap, null);
  assert.equal(dirty.peDynamic, -12.5, '亏损股负 PE 必须保留');
  assert.equal(dirty.pb, null);
  assert.equal(dirty.peStatic, null);
});

await test('mcp/valuation-snapshot.json：28 只 A 股、14 指标字段类型合法、市值量级合理、PE 口径守卫、体积受控', () => {
  assert.ok(existsSync(path.join(ROOT, 'mcp/valuation-snapshot.json')), '缺少估值快照');
  assert.ok(snap.generatedAt && !isNaN(Date.parse(snap.generatedAt)), 'generatedAt 非法');
  const syms = Object.keys(snap.symbols);
  assert.equal(syms.length, 28);
  const keys = ['price', 'totalMarketCap', 'floatMarketCap', 'peDynamic', 'peStatic', 'peTtm', 'pb', 'turnoverPct', 'roe', 'revenueYoY', 'netProfitYoY', 'grossMargin', 'netMargin', 'debtRatio'];
  for (const sym of syms) {
    assert.match(sym, /^(sh|sz|bj)\d{6}$/);
    const e = snap.symbols[sym];
    assert.ok(e && typeof e.name === 'string' && e.name.length > 0, sym + ' 缺中文名');
    assert.equal(e.code, sym.slice(2), sym + ' code 与 symbol 不一致');
    for (const k of keys) assert.ok(k in e, sym + ' 缺字段 ' + k);
    for (const k of keys) assert.ok(e[k] === null || (typeof e[k] === 'number' && Number.isFinite(e[k])), sym + '.' + k + ' 类型非法');
    assert.ok(typeof e.totalMarketCap === 'number' && e.totalMarketCap > 1e9, sym + ' 总市值量级异常');
    assert.ok(typeof e.floatMarketCap === 'number' && e.floatMarketCap > 0 && e.floatMarketCap <= e.totalMarketCap + 1, sym + ' 流通市值应 ≤ 总市值');
    assert.ok(typeof e.pb === 'number' && e.pb > 0 && e.pb < 100, sym + ' PB 异常：' + e.pb);
    assert.ok(typeof e.price === 'number' && e.price > 0, sym + ' 价格异常');
  }
  const mt = snap.symbols.sh600519;
  assert.ok(mt.peDynamic > 0 && mt.peStatic > 0 && mt.peTtm > 0, '茅台 PE 应为正数');
  // 口径守卫：用 data/financials.json 的 2025 年报净利 823.2 亿 与 TTM 821.6 亿反推
  assert.ok(Math.abs(mt.totalMarketCap / 1e8 / mt.peStatic - 823.2) < 2, '静态 PE 应与 2025 年报净利 823.2 亿一致');
  assert.ok(Math.abs(mt.totalMarketCap / 1e8 / mt.peTtm - 821.6) < 2, 'TTM PE 应与 TTM 净利 821.6 亿一致');
  assert.ok(mt.peDynamic < mt.peStatic, '动态 PE（年化最新期）应低于静态 PE');
  const bytes = statSync(path.join(ROOT, 'mcp/valuation-snapshot.json')).size;
  assert.ok(bytes > 5 * 1024 && bytes < 40 * 1024, '估值快照体积异常：' + bytes);
});

await test('staticValuation：与快照一致、未知与非 A 股返回 null', () => {
  const v = liveSrc.staticValuation('sh600519');
  assert.equal(v.via, 'static');
  assert.equal(v.symbol, 'sh600519');
  assert.equal(v.peStatic, snap.symbols.sh600519.peStatic);
  assert.equal(v.totalMarketCap, snap.symbols.sh600519.totalMarketCap);
  assert.equal(liveSrc.staticValuation('sh600000'), null);
  assert.equal(liveSrc.staticValuation('AAPL'), null);
  assert.equal(liveSrc.staticValuation('BTCUSDT'), null);
});

await test('MCP get_valuation：离线回退静态快照 + 亿元换算自洽 + 合规口径', async () => {
  assert.equal(toolsMod.TOOLS.length, 22);
  const def = toolsMod.TOOLS.find((t) => t.name === 'get_valuation');
  assert.ok(def && def.inputSchema.required.includes('symbol'));
  const res = await toolsMod.callTool('get_valuation', { symbol: '贵州茅台' }, { offline: true });
  assert.ok(!res.isError, res.content[0].text.slice(0, 200));
  const j = JSON.parse(res.content[0].text);
  assert.equal(j.ok, true);
  assert.equal(j.symbol, 'sh600519');
  assert.equal(j.market, 'cn');
  assert.equal(j.via, 'static');
  assert.equal(j.meta.stale, true);
  assert.equal(j.meta.dataset, 'valuation.stock');
  const mt = snap.symbols.sh600519;
  assert.equal(j.peDynamic, mt.peDynamic);
  assert.equal(j.peStatic, mt.peStatic);
  assert.equal(j.peTtm, mt.peTtm);
  assert.equal(j.pb, mt.pb);
  assert.equal(j.totalMarketCap, mt.totalMarketCap);
  assert.equal(j.totalMarketCapYi, Math.round(mt.totalMarketCap / 1e8 * 100) / 100);
  assert.equal(j.floatMarketCapYi, Math.round(mt.floatMarketCap / 1e8 * 100) / 100);
  assert.ok(!/\bvolume\b/i.test(res.content[0].text), '估值结果不得出现交易活跃度字段');
  assert.ok(/不构成投资建议/.test(j.meta.license + j.meta.note));
  assert.ok(/不判断贵贱/.test(j.meta.note));
});

await test('MCP get_valuation：非 A 股 / 缺参 / 无快照标的给出可读错误', async () => {
  const aapl = await toolsMod.callTool('get_valuation', { symbol: 'AAPL' }, { offline: true });
  assert.equal(aapl.isError, true);
  assert.ok(aapl.content[0].text.includes('只支持 A 股'));
  const miss = await toolsMod.callTool('get_valuation', {}, { offline: true });
  assert.equal(miss.isError, true);
  assert.ok(miss.content[0].text.includes('symbol'));
  const none = await toolsMod.callTool('get_valuation', { symbol: 'sh600000' }, { offline: true });
  assert.equal(none.isError, true);
  assert.ok(none.content[0].text.includes('静态快照'));
});

await test('契约同步：22 工具文档 / Skill / AGENTS / 包清单 / 采集脚本复用骨架', () => {
  const docs = read('docs/API.md');
  const readme = read('mcp/README.md');
  const skill = read('skills/openfinlens/SKILL.md');
  const agents = read('AGENTS.md');
  assert.ok(docs.includes('| `get_valuation` |') && docs.includes('valuation（get_valuation）'));
  assert.ok(readme.includes('22 个工具') && readme.includes('`get_valuation`'));
  assert.ok(skill.includes('## MCP tools (22)') && skill.includes('### Valuation (`get_valuation`)'));
  assert.ok(agents.includes('当前 MCP 工具 22 个') && agents.includes('get_valuation'));
  assert.ok(read('README.md').includes('22 个 MCP 工具'));
  assert.ok(read('docs/ARCHITECTURE.md').includes('22 个工具'));
  assert.ok(read('docs/TV-ROADMAP.md').includes('22 个工具'));
  const pkg = JSON.parse(read('mcp/package.json'));
  assert.ok(pkg.files.includes('valuation-snapshot.json'), 'mcp/package.json 未收录估值快照');
  assert.ok(collectSrc.includes('collectUniverse') && collectSrc.includes('fetchValuation') && collectSrc.includes('valuation-snapshot.json'));
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
