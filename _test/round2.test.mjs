/* round2.test.mjs —— Round 2：Vegas 数据充分性门槛 + 三表/离线快照（纯离线） */
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const app = read('apps/terminal/js/app.js');
const charts = read('apps/terminal/js/charts.js');
const tools = read('mcp/lib/tools.mjs');
const live = read('mcp/lib/live-sources.mjs');
const skill = read('skills/openfinlens/SKILL.md');

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + e.message); }
}

test('Vegas 门槛：仅在日K且当前图表根数满足完整 EMA 通道时显示', () => {
  assert.match(charts, /barCount: \(\) => lastKlines\.length/, 'charts.js 应暴露 barCount');
  const fn = app.match(/function vegasChannels\(t\) \{[\s\S]*?\n  \}/);
  assert.ok(fn, '缺少 vegasChannels');
  const body = fn[0];
  assert.match(body, /state\.detailPeriod !== 'day'/, '非日K不应显示 Vegas');
  assert.match(body, /const bars = .*barCount/, '应读取当前图表根数');
  assert.match(body, /bars >= 144/, '至少需要 EMA144（144 根）');
  assert.match(body, /ns\.some\(n => n > bars\)/, '任一 EMA 超出当前根数则该通道不显示');
  assert.match(body, /pair\.insufficient/, '上游 insufficient 通道应跳过');
  assert.match(app, /vegasBtn\.hidden = true;/, '按钮初始应隐藏，数据够才显形');
  assert.match(app, /vegasBtn\.hidden = !show;/, '数据不足时按钮应隐藏');
  assert.match(app, /vegasBtn\.disabled = !show;/, '数据不足时按钮应禁用');
  assert.match(app, /h\.setOverlays\(null\);/, '无可用通道应清空叠线');
});

test('Vegas 数据：美股信号日K请求 700 根以覆盖 EMA676，普通标的仍 320', () => {
  assert.match(app, /const klineLimit = \(t\.usSignals && period === 'day'\) \? 700 : 320;/, '缺少按需 700 根逻辑');
  assert.match(app, /TencentSource\.getKline\(sym, period, klineLimit\)/, '腾讯 K 线应传入 klineLimit');
  assert.match(app, /EastmoneySource\.getKline\(t\.secid, klt, klineLimit\)/, '东财兜底应传入 klineLimit');
});

test('财报三表：get_financials 支持 indicators/income/balance/cashflow + 离线回退', () => {
  assert.match(tools, /enum: \['indicators', 'income', 'balance', 'cashflow'\]/, '工具 schema 应有 statement 枚举');
  assert.match(tools, /staticFinancials\(target, statement, periods\)/, '实时失败/离线应回退静态快照');
  assert.match(tools, /stale: fromStatic/, '静态回退应标记 stale');
  assert.match(live, /export function normalizeFinancialStatement/, '缺少三表归一函数');
  assert.match(live, /export function staticFinancials/, '缺少静态快照读取函数');
  assert.match(live, /RPT_F10_FINANCE_GINCOME/, '缺少利润表接口');
  assert.match(live, /RPT_F10_FINANCE_GBALANCE/, '缺少资产负债表接口');
  assert.match(live, /RPT_F10_FINANCE_GCASHFLOW/, '缺少现金流量表接口');
  assert.match(skill, /statement.*indicators.*income.*balance.*cashflow|indicators.*income.*balance.*cashflow/s, 'Skill 应说明四类 statement');
});

test('财报静态快照：28 只 A 股、四类口径、包含贵州茅台样例', () => {
  const fp = path.join(ROOT, 'mcp', 'financials-snapshot.json');
  assert.ok(existsSync(fp), '缺少 mcp/financials-snapshot.json（运行 _scripts/collect-financials.mjs）');
  assert.ok(statSync(fp).size > 50000, '快照体积异常偏小');
  const snap = JSON.parse(readFileSync(fp, 'utf8'));
  const syms = Object.keys(snap.symbols || {});
  assert.equal(syms.length, 28, '快照应覆盖 universe 内 28 只 A 股');
  assert.ok(!syms.some((s) => /^(sh000001|sz399001|sh000688|sz399006)$/.test(s)), '不应包含指数');
  const mt = snap.symbols.sh600519;
  assert.ok(mt && ['indicators', 'income', 'balance', 'cashflow'].every((k) => Array.isArray(mt[k]) && mt[k].length >= 2), '贵州茅台四类数据应齐全');
  assert.equal(mt.indicators[0].reportDate, '2026-09-30');
  assert.ok(typeof mt.income[0].totalRevenue === 'number');
  assert.ok(typeof mt.balance[0].totalAssets === 'number');
  assert.ok(typeof mt.cashflow[0].operatingNetCash === 'number');
  assert.ok(existsSync(path.join(ROOT, '_scripts', 'collect-financials.mjs')), '缺少采集脚本');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
