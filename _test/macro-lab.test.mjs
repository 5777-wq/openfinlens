/* macro-lab.test.mjs —— 情绪归因 + 宏观压力推演：纯离线单测（node _test/macro-lab.test.mjs）
   覆盖：因子贡献之和恒等于 score−50 / 档位与翻转阈值（含市场广度换算）/ 数据缺失诚实处理/
   背离检测 / buildSentimentInput 的 Map 与对象两种行情池 / 压力推演线性叠加、预设值域、
   强度分级与合规措辞（无买卖建议词）。 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', 'apps', 'terminal');
let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + e.message); }
}
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, (msg || '') + ' 期望 ' + b + '±' + eps + '，实际 ' + a);
/* vm 里创建的对象/数组与宿主 realm 原型不同，assert.deepEqual 会按原型判不等；统一走 JSON 等值 */
const same = (a, b, msg) => assert.equal(JSON.stringify(a), JSON.stringify(b), msg);

const ctx = vm.createContext({ console, Math, Date, JSON, Number, String, Array, Object, isNaN, isFinite, parseInt, parseFloat, Infinity });
ctx.window = ctx; ctx.globalThis = ctx;
vm.runInContext(readFileSync(path.join(ROOT, 'js/engine/macro-lab.js'), 'utf8'), ctx, { filename: 'js/engine/macro-lab.js' });
const ML = ctx.window.MacroLab;

/* ---------------- 档位 ---------------- */

test('bandOf：边界值归属明确（20/40/60/80 含下界）', () => {
  assert.equal(ML.bandOf(0).key, 'freeze');
  assert.equal(ML.bandOf(19.9).key, 'freeze');
  assert.equal(ML.bandOf(20).key, 'cold');
  assert.equal(ML.bandOf(39.9).key, 'cold');
  assert.equal(ML.bandOf(40).key, 'neutral');
  assert.equal(ML.bandOf(59.9).key, 'neutral');
  assert.equal(ML.bandOf(60).key, 'warm');
  assert.equal(ML.bandOf(79.9).key, 'warm');
  assert.equal(ML.bandOf(80).key, 'hot');
  assert.equal(ML.bandOf(100).key, 'hot');
  assert.equal(ML.bandOf(null), null);
  assert.equal(ML.bandOf('junk'), null);
});

/* ---------------- 行情池抽取 ---------------- */

const Q = (price, change, changePct) => ({ price, change, changePct });
const quotesObj = {
  'sh000001': Q(3200, 20, 0.63),
  'usIXIC': Q(18000, 90, 0.50),
  'hkHSI': Q(19000, -50, -0.26),
  'BTCUSDT': Q(90000, 1200, 1.35),
  'EM:101.HG00Y': Q(4.3, 0.02, 0.47),
  'EM:100.UDI': Q(103.2, 0.2, 0.19),
  'EM:133.USDCNH': Q(7.25, 0.005, 0.07),
  'EM:119.USDJPY': Q(155.2, -0.4, -0.26),
  'EM:171.US10Y': Q(4.42, 0.05, 1.14),
};
const breadth = { total: 5000, up: 2250, down: 2750, flat: 0, limitUp: 30, limitDown: 10, score: 45, avgPct: 0.1, medianPct: -0.5 };

test('buildSentimentInput：从 Map / 普通对象取行情，US10Y 的 change ×100 转 bp', () => {
  const a = ML.buildSentimentInput(breadth, quotesObj);
  const b = ML.buildSentimentInput(breadth, new Map(Object.entries(quotesObj)));
  for (const x of [a, b]) {
    assert.equal(x.indexPct, 0.63);
    assert.equal(x.assets.ndxPct, 0.5);
    assert.equal(x.assets.hsiPct, -0.26);
    assert.equal(x.assets.btcPct, 1.35);
    assert.equal(x.assets.copperPct, 0.47);
    assert.equal(x.assets.dxyPct, 0.19);
    assert.equal(x.assets.usdcnhPct, 0.07);
    assert.equal(x.assets.usdjpyPct, -0.26);
    near(x.assets.us10yBps, 5, 1e-9, '0.05 个百分点 = 5bp');
    assert.equal(x.breadth.total, 5000);
    assert.equal(x.breadth.score, 45);
  }
  assert.deepEqual(a, b, 'Map 与对象输入必须得到同一份结果');
});

test('buildSentimentInput：缺行情 / 畸形行情 → null，且 breadth 不合法时置 null', () => {
  const empty = ML.buildSentimentInput(null, null);
  assert.equal(empty.breadth, null);
  assert.equal(empty.indexPct, null);
  assert.equal(empty.assets.us10yBps, null);
  const bad = ML.buildSentimentInput({ total: 0 }, { 'sh000001': 'oops', 'EM:171.US10Y': { change: 'x' } });
  assert.equal(bad.breadth, null);
  assert.equal(bad.indexPct, null);
  assert.equal(bad.assets.us10yBps, null);
});

/* ---------------- 情绪归因 ---------------- */

test('attributeSentiment：五个因子贡献之和恒等于 score − 50；权重上限之和为 50', () => {
  const out = ML.attributeSentiment({
    breadth: { total: 5000, up: 2250, down: 2750, flat: 0, limitUp: 30, limitDown: 10, score: 45, avgPct: 0.2, medianPct: -0.5 },
    indexPct: 1.0,
    assets: { ndxPct: -1.2, hsiPct: -0.4, btcPct: 0.8, copperPct: -1.0, dxyPct: 0.5, usdcnhPct: 0.25, usdjpyPct: 0.3, us10yBps: 10 }
  });
  assert.equal(out.factors.length, 5);
  const capSum = out.factors.reduce((s, f) => s + f.maxPoints, 0);
  assert.equal(capSum, 50, '权重上限之和必须为 50（保证 score ∈ [0,100] 无需截断）');
  const contribSum = out.factors.reduce((s, f) => s + f.contribution, 0);
  near(out.score - 50, contribSum, 0.051, '贡献之和 = score − 50');
  assert.ok(out.score >= 0 && out.score <= 100);
  assert.ok(out.band && out.band.key);
  same(out.coverage, { available: 5, total: 5 });
  same(out.missing, []);
  // 方向符号可解释：广度偏弱为负、涨跌停净流入为正、中位为负、指数为正、外部风险偏好为负
  const by = Object.fromEntries(out.factors.map(f => [f.id, f]));
  assert.ok(by.breadth.contribution < 0, '上涨占比 45% < 50 应贡献负分');
  assert.ok(by.limits.contribution > 0, '涨停 > 跌停 应贡献正分');
  assert.equal(by.limits.contribution, 7, '净涨停差 20 → 触顶 +7');
  assert.equal(by.median.contribution, -0.7, '-0.5% × 1.4 = -0.7');
  assert.equal(by.index.contribution, 1.2, '+1.0% × 1.2 = +1.2');
  assert.ok(by.cross.contribution < 0, '纳指跌 + 美元强 + 美债上 + 人民币贬 → 跨资产风险偏好为负');
  assert.ok(by.cross.parts.length >= 4 && by.cross.parts.some(s => s.indexOf('美债10Y') >= 0));
});

test('attributeSentiment：精确场景（只给广度与净涨停）分数与翻转阈值', () => {
  const out = ML.attributeSentiment({
    breadth: { total: 1000, up: 550, down: 450, flat: 0, limitUp: 10, limitDown: 10, score: 55, avgPct: 0, medianPct: 0 },
    indexPct: 0, assets: { ndxPct: 0 }
  });
  // 广度 (55-50)*0.5 = 2.5；涨跌停净差 0 → 0；其他 0 → score 52.5
  assert.equal(out.score, 52.5);
  assert.equal(out.band.key, 'neutral');
  assert.equal(out.coverage.available, 5, 'index=0/median=0/limits diff=0 都是真实观测');
  assert.equal(out.flips.up.threshold, 60);
  assert.equal(out.flips.up.gap, 7.5);
  assert.ok(out.flips.up.text.indexOf('偏暖') >= 0 && out.flips.up.text.indexOf('7.5') >= 0);
  // 仅由市场广度贡献：需求广度分 = 55 + 7.5×2 = 70；按 1000 家涨跌估算需多 150 家上涨
  assert.ok(out.flips.up.breadthText.indexOf('70.0%') >= 0, out.flips.up.breadthText);
  assert.ok(out.flips.up.breadthText.indexOf('多 150 家') >= 0, out.flips.up.breadthText);
  const gapDown = Math.round((52.5 - 39.9) * 10) / 10;
  assert.equal(out.flips.down.threshold, 40);
  assert.equal(out.flips.down.gap, gapDown);
  assert.ok(out.flips.down.text.indexOf('偏冷') >= 0 && out.flips.down.text.indexOf('跌破 40') >= 0);
});

test('attributeSentiment：最高档无向上翻转、最低档无向下翻转', () => {
  const hot = ML.attributeSentiment({ breadth: { total: 1000, up: 1000, down: 0, limitUp: 100, limitDown: 0, score: 100, medianPct: 5, avgPct: 6 }, indexPct: 5, assets: { ndxPct: 4 } });
  assert.equal(hot.band.key, 'hot');
  assert.equal(hot.score, 100, '所有因子触顶仍被钳在 100（权重上限和=50）');
  assert.equal(hot.flips.up, null);
  assert.ok(hot.flips.down && hot.flips.down.targetKey === 'warm');
  const freeze = ML.attributeSentiment({ breadth: { total: 1000, up: 0, down: 1000, limitUp: 0, limitDown: 100, score: 0, medianPct: -6, avgPct: -7 }, indexPct: -5, assets: { ndxPct: -4 } });
  assert.equal(freeze.band.key, 'freeze');
  assert.equal(freeze.score, 0);
  assert.equal(freeze.flips.down, null);
  assert.ok(freeze.flips.up && freeze.flips.up.targetKey === 'cold');
});

test('attributeSentiment：全部数据缺失 → score/band/flips 为 null（不伪造 50 分中性）', () => {
  const out = ML.attributeSentiment({});
  assert.equal(out.score, null);
  assert.equal(out.band, null);
  same(out.flips, { up: null, down: null });
  same(out.coverage, { available: 0, total: 5 });
  assert.equal(out.missing.length, 5);
  assert.ok(out.factors.every(f => f.available === false && f.contribution === 0 && f.valueText === '--'));
});

test('attributeSentiment：背离检测（指数涨但广度弱 / 涨停集中 / 外部强内部弱）', () => {
  const out = ML.attributeSentiment({
    breadth: { total: 5000, up: 2000, down: 3000, flat: 0, limitUp: 25, limitDown: 5, score: 40, medianPct: -0.8, avgPct: 0.2 },
    indexPct: 1.1,
    assets: { ndxPct: 1.2, hsiPct: 0.6, dxyPct: -0.3, usdcnhPct: -0.1, us10yBps: -2 }
  });
  const ids = out.divergences.map(d => d.id);
  assert.ok(ids.indexOf('index-breadth') >= 0, '指数涨 + 上涨占比 40% 应报背离');
  assert.ok(ids.indexOf('limit-concentration') >= 0, '涨停 25 家 + 中位 -0.8% 应报集中');
  assert.ok(ids.indexOf('external-internal') >= 0, '跨资产强 + 内部广度弱 应报外部/内部分化');
  assert.ok(out.divergences.every(d => typeof d.text === 'string' && d.text.length > 6));
  // 合规红线：归因文案不出现买卖建议词
  const all = JSON.stringify(out);
  assert.ok(!/(建议买|建议卖|推荐买|推荐卖|目标价|加仓|减仓|抄底|逃顶)/.test(all), '归因输出不得出现买卖建议措辞');
  assert.ok(out.disclaimer.indexOf('不构成') >= 0);
});

/* ---------------- 压力推演 ---------------- */

test('normalizeShocks：缺省按 0、越界按因子边界截断、字符串数字兼容', () => {
  const sh = ML.normalizeShocks({ rate: 999, oil: -999, dxy: '2.5', foo: 123 });
  assert.equal(sh.rate, 100);
  assert.equal(sh.oil, -30);
  assert.equal(sh.dxy, 2.5);
  assert.equal(sh.jpy, 0);
  assert.equal(sh.cnh, 0);
  assert.equal(sh.copper, 0);
  assert.equal(sh.foo, undefined);
  same(ML.normalizeShocks(null), { rate: 0, oil: 0, dxy: 0, jpy: 0, cnh: 0, copper: 0 });
});

test('runStress：中性冲击 → 全部 0、无主因、强度低；且输入不被修改', () => {
  const inp = {};
  const out = ML.runStress(inp);
  assert.deepEqual(inp, {}, '不得修改调用方入参');
  assert.equal(out.intensity, 0);
  assert.equal(out.avgAbs, 0);
  assert.equal(out.level.key, 'low');
  same(out.drivers, []);
  out.assets.forEach(a => {
    assert.equal(a.estPct, 0);
    assert.equal(a.direction, 'flat');
    assert.equal(a.topDriver, '—');
    assert.ok(a.contributions.every(c => c.estPct === 0));
  });
});

test('runStress：线性叠加——资产估算 = 各因子贡献（保留 2 位）之和；加息情景方向合理', () => {
  const hike = ML.STRESS_PRESETS.find(p => p.id === 'hike');
  assert.ok(hike, '缺少 hike 预设');
  const out = ML.runStress(hike.shocks);
  const map = Object.fromEntries(out.assets.map(a => [a.id, a]));
  out.assets.forEach(a => {
    const sum = Math.round(a.contributions.reduce((s, c) => s + c.estPct, 0) * 100) / 100;
    assert.equal(a.estPct, sum, a.id + ' 估算应等于贡献之和（无隐藏项）');
    assert.equal(a.direction, a.estPct > 0.05 ? 'up' : a.estPct < -0.05 ? 'down' : 'flat');
  });
  assert.ok(map['usIXIC'].estPct < 0, '加息/美元强 → 纳斯达克估算为负');
  assert.ok(map['sh000001'].estPct < 0, '加息/人民币贬 → 上证估算为负');
  assert.ok(Math.abs(map['usIXIC'].estPct) > Math.abs(map['sh000001'].estPct), '成长股对利率敏感度高于 A 股（弹性表口径）');
  assert.ok(map['EM:101.GC00Y'].estPct < 0, '实际利率上行 + 美元走强 → 黄金估算为负');
  assert.equal(map['sh000001'].topDriver, '美债10Y');
  assert.equal(out.drivers[0].id, 'rate');
  assert.ok(out.intensity > 0 && out.intensity <= 100);
  assert.ok(out.level.key === 'low' || out.level.key === 'mid' || out.level.key === 'high');
});

test('runStress：价格类因子对自身标的的传导直接（油价 +25% → 原油显著为正、铜 +5% 同理）', () => {
  const out = ML.runStress({ oil: 25, copper: 5 });
  const map = Object.fromEntries(out.assets.map(a => [a.id, a]));
  assert.ok(map['EM:102.CL00Y'].estPct > 15, '油价 +25% → WTI 标的估算约 +21%');
  assert.equal(map['EM:102.CL00Y'].direction, 'up');
  assert.ok(map['sh000001'].contributions.find(c => c.factor === 'copper').estPct > 0, '铜 +5% → 对上证是正贡献');
});

test('压力预设：全部字段在因子边界内、对象键完整、无买卖建议词、有免责声明', () => {
  const ids = ML.STRESS_PRESETS.map(p => p.id);
  ['neutral', 'hike', 'oilshock', 'riskoff', 'cnweak'].forEach(id => assert.ok(ids.indexOf(id) >= 0, '缺少预设 ' + id));
  ML.STRESS_PRESETS.forEach(p => {
    const norm = ML.normalizeShocks(p.shocks);
    assert.deepEqual(norm, p.shocks, p.id + ' 预设值必须在因子边界内且字段齐全');
    const keys = Object.keys(p.shocks).sort();
    assert.deepEqual(keys, ['cnh', 'copper', 'dxy', 'jpy', 'oil', 'rate'], p.id + ' 预设字段集合');
    const out = ML.runStress(p.shocks);
    assert.equal(out.assets.length, 6);
  });
  const all = JSON.stringify({ f: ML.STRESS_FACTORS, p: ML.STRESS_PRESETS, m: ML.STRESS_METHOD, d: ML.STRESS_DISCLAIMER });
  assert.ok(!/(建议买|建议卖|推荐买|推荐卖|目标价|加仓|减仓|抄底|逃顶)/.test(all), '压力推演文案不得出现买卖建议措辞');
  assert.ok(ML.STRESS_DISCLAIMER.indexOf('不构成预测') >= 0 && ML.STRESS_DISCLAIMER.indexOf('投资建议') >= 0);
  assert.ok(ML.SENTIMENT_METHOD.indexOf('±25') >= 0 && ML.SENTIMENT_METHOD.indexOf('缺数据') >= 0);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
