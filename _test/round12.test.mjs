/* round12.test.mjs —— Round 12：详情页「估值快照」区块（data/valuation.json 轻量视图 + 懒加载 + 6 格读数复用 finKpi）（纯离线） */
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

const collectVal = await import(pathToFileURL(path.join(ROOT, '_scripts/collect-valuation.mjs')).href);
const valSnap = JSON.parse(read('mcp/valuation-snapshot.json'));
const view = JSON.parse(read('data/valuation.json'));
const appJs = read('apps/terminal/js/app.js');
const panelsCss = read('apps/terminal/css/ui/03-panels.css');

await test('compactValuation：每只 8 字段 + name/code 白名单、非有限值归一 null、负 PE 保留', () => {
  const out = collectVal.compactValuation(valSnap);
  assert.equal(out.schemaVersion, 1);
  assert.equal(Object.keys(out.symbols).length, 28);
  const mt = out.symbols.sh600519;
  assert.equal(mt.name, '贵州茅台', '快照中文名应来自 universe（不带 XD 前缀）');
  assert.equal(mt.code, '600519');
  assert.deepEqual(Object.keys(mt).sort(), ['code', 'floatMarketCap', 'name', 'pb', 'peDynamic', 'peStatic', 'peTtm', 'roe', 'totalMarketCap', 'turnoverPct']);
  const lg = out.symbols.sh601012;
  assert.ok(lg.peTtm < 0 && lg.peStatic < 0, '亏损股负 PE 需原样保留');
  const dirty = collectVal.compactValuation({ symbols: { sh600000: { name: 'X', code: '600000', totalMarketCap: NaN, peTtm: '12', pb: undefined, roe: -3.5 } } });
  assert.equal(dirty.symbols.sh600000.totalMarketCap, null);
  assert.equal(dirty.symbols.sh600000.peTtm, null);
  assert.equal(dirty.symbols.sh600000.pb, null);
  assert.equal(dirty.symbols.sh600000.roe, -3.5);
  assert.deepEqual(collectVal.compactValuation({}).symbols, {});
});

await test('data/valuation.json：与 compactValuation 一致、体积受控、合规 note', () => {
  assert.ok(existsSync(path.join(ROOT, 'data/valuation.json')), '缺少 data/valuation.json');
  assert.deepEqual(view.symbols, collectVal.compactValuation(valSnap).symbols, '落盘视图与 compactValuation 不一致');
  assert.equal(view.schemaVersion, 1);
  assert.ok(/不构成投资建议/.test(view.note || ''));
  const bytes = statSync(path.join(ROOT, 'data/valuation.json')).size;
  assert.ok(bytes > 3 * 1024 && bytes < 20 * 1024, '估值视图体积异常：' + bytes);
});

await test('详情页估值区块接线：ensureValView + valuationBlockHTML 复用 finKpi + 两处骨架 + 竞态守卫', () => {
  assert.ok(appJs.includes("fetch('data/valuation.json', { cache: 'no-store' })"), 'ensureValView 未拉取估值视图');
  assert.ok(appJs.includes('valViewCache') && appJs.includes('valViewPromise'), '估值视图需缓存与在飞去重');
  const fn = appJs.slice(appJs.indexOf('function valuationBlockHTML'), appJs.indexOf('async function loadDetailValuation'));
  assert.ok(fn.includes('估值快照 · 「') && fn.includes('只陈述事实，不判断贵贱'), '估值区块标题/副标题缺失');
  for (const k of ['总市值', '流通市值', '市盈率（TTM）', '市净率', '净资产收益率', '换手率']) assert.ok(fn.includes("'" + k + "'"), '缺读数格：' + k);
  assert.ok(fn.includes('finKpi('), '读数格应复用 finKpi（与财报摘要同语言）');
  assert.ok(fn.includes("peT < 0 ? '亏损'"), '亏损股 PE 应显示「亏损」并注明为负');
  assert.equal(appJs.split('<div id="detailFin"></div><div id="detailVal"></div><div id="detailAnn"></div>').length - 1, 2, '两处详情骨架都要挂 #detailVal（位于财报与公告之间）');
  const ld = appJs.slice(appJs.indexOf('async function loadDetailValuation'), appJs.indexOf('async function loadDetailValuation') + 1200);
  assert.ok(ld.includes('const key = finKeyOf(t)') && ld.includes('state.detail !== t') && ld.includes('host.isConnected'), '仅 A 股 + 竞态/离页守卫');
  assert.ok(appJs.includes('void loadDetailValuation(t);') && appJs.includes('if (finKeyOf(target) && !valViewCache) void ensureValView();'), '详情打开预取 + 财报流程触达');
  assert.ok(!/\bvolume\b/i.test(fn), '估值区块不得出现交易活跃度字段');
});

await test('样式契约：估值区块 24px 段间距 + 复用 tech-kpi 网格（桌面 3×2 / 窄屏 2×3）', () => {
  assert.ok(/\.val-block\s*\{\s*margin-top:\s*var\(--sp-24\);\s*\}/.test(panelsCss));
  assert.ok(/\.val-block > \.breadth-grid\s*\{\s*margin-top:\s*var\(--sp-12\);\s*\}/.test(panelsCss));
  assert.ok(/\.tech-kpi\s*\{\s*grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\);\s*\}/.test(panelsCss));
  assert.ok(/\.tech-kpi\s*\{\s*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\);\s*\}/.test(panelsCss));
});

await test('版本保持 20261225c / ofl-v32（Round 10–19 同一发版）', () => {
  for (const f of ['index.html', 'desktop.html']) assert.ok(read('apps/terminal/' + f).includes('20261225c'), f + ' 版本不一致');
  assert.ok(read('apps/terminal/sw.js').includes("const CACHE = 'ofl-v32';"));
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
