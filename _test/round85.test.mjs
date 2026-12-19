/* round85.test.mjs —— Round 8.5：按 verifier 真实用户模拟验收抓到的 6 项缺陷做二次修复（纯离线源码契约） */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + (e && e.message || e)); }
}

const appJs = read('apps/terminal/js/app.js');
const compareJs = read('apps/terminal/js/compareview.js');
const chartsJs = read('apps/terminal/js/charts.js');
const portfolioJs = read('apps/terminal/js/portfolio.js');
const panelsCss = read('apps/terminal/css/ui/03-panels.css');
const indexHtml = read('apps/terminal/index.html');

await test('预测档位百分比列定宽，不再被后置 flex:none 覆盖', () => {
  assert.ok(!/\.pm-out \.pm-chg,\s*\.pm-out \.pm-out-p\s*\{\s*flex:\s*none;\s*\}/.test(panelsCss), '旧的 flex:none 覆盖规则仍在');
  assert.ok(/\.pm-out \.pm-out-p\s*\{\s*flex:\s*0 0 44px;\s*\}/.test(panelsCss), '.pm-out-p 应定宽 44px');
  assert.ok(/\.pm-out \.pm-chg\s*\{\s*flex:\s*0 0 48px;\s*\}/.test(panelsCss), '.pm-chg 应定宽 48px');
  assert.ok(/\.pm-out \.pm-out-na\s*\{\s*flex:\s*0 0 auto;\s*\}/.test(panelsCss), '「不可相加」按内容宽');
  // 新定宽块必须晚于 .pm-out-bar 基础规则，且「+/−48px」列位写在「44px」之后
  const iBar = panelsCss.indexOf('.pm-out-bar { flex: 1 1 auto; min-width: 24px; }');
  const iNa = panelsCss.indexOf('.pm-out .pm-out-na');
  assert.ok(iBar > 0 && iNa > iBar, '定宽规则块位置异常');
});

await test('对比图跟随日光/暗色换肤重绘（canvas 背景不再停在深色）', () => {
  assert.ok(chartsJs.includes('rightPriceScale: { scaleMargins: { top: 0.10, bottom: 0.04 } }'), 'createCompare.applyTheme 需重压价格轴上下边距');
  assert.ok(compareJs.includes('function retheme()') && /state, addItem, removeItem, PRESETS, MAX_FUNDS, retheme \}/.test(compareJs), 'CompareView 需导出 retheme');
  const at = appJs.indexOf('window.CompareView.retheme()');
  assert.ok(at > 0, 'app.js applyTheme 缺 CompareView.retheme 调用');
  const fnStart = appJs.lastIndexOf('function applyTheme', at);
  assert.ok(fnStart > 0 && at - fnStart < 4000, 'CompareView.retheme 必须位于 applyTheme 函数体内');
});

await test('联动按钮禁用态不残留选中外观（初始 + 两处状态同步三态一致）', () => {
  assert.ok(/id="syncToggle"[^>]*title="[^"]*1×2 \/ 2×2 多图布局后可用"[^>]*aria-pressed="false"/.test(indexHtml), 'index.html #syncToggle 初始应为未选中 + 可用条件提示');
  assert.ok(appJs.includes("el.syncToggle.setAttribute('aria-pressed', String(on))"), 'applyMultiLayoutUi 需同步 aria-pressed');
  assert.ok(appJs.includes("el.syncToggle.setAttribute('aria-pressed', String(onSync))"), '图表类型切换处需同步 aria-pressed');
  assert.ok(appJs.includes('el.syncToggle.title = offSync ?'), '禁用态 title 需说明原因');
  assert.ok(!appJs.includes('el.syncToggle.disabled = kind === \'trend\' || state.multiLayout === \'1x1\';'), '旧的仅改 disabled 写法仍在');
});

await test('对比页快捷区间按钮按 start/end 反推命中选中态', () => {
  const s = compareJs.indexOf('function syncControls()');
  assert.ok(s > 0);
  const block = compareJs.slice(s, s + 3600);
  assert.ok(block.includes("querySelectorAll('[data-range]')"), 'syncControls 需遍历快捷区间按钮');
  assert.ok(block.includes("b.classList.toggle('active', on)") && block.includes("b.setAttribute('aria-pressed', String(on))"), '需切换 active 与 aria-pressed');
  assert.ok(block.includes('startFor(+b.dataset.range) === state.start'), '需由 start/end 反推命中的预设');
  const quick = compareJs.indexOf("closest('[data-range]')");
  assert.ok(quick > s, '缺少快捷区间点击处理');
  const clickBlock = compareJs.slice(quick, compareJs.indexOf('persist(); refresh();', quick));
  assert.ok(clickBlock.includes('syncControls();'), '快捷区间点击后需立刻 syncControls 点亮（不等 refresh 返回）');
});

await test('持仓保存成功提示不被 setEdit(null) 的 setStatus 空串同步覆盖', () => {
  const s = portfolioJs.indexOf('function save()');
  assert.ok(s > 0);
  const block = portfolioJs.slice(s, s + 3200);
  assert.ok(block.includes('let okMsg = '), '保存流程需先收集成功文案');
  const iReset = block.indexOf('setEdit(null)');
  const iMsg = block.indexOf('setStatus(okMsg)');
  assert.ok(iReset > 0 && iMsg > iReset, 'setStatus(okMsg) 必须在 setEdit(null) 之后');
});

await test('持仓统计副文案：有持仓但行情/汇率未到位时不再写「还没有记录」', () => {
  assert.ok(portfolioJs.includes("n > 0 ? '行情/汇率未到位，暂无法折算' : '还没有记录'"), 'renderStats 副文案三元式缺失');
  const s = portfolioJs.indexOf("行情/汇率未到位，暂无法折算");
  assert.ok(portfolioJs.lastIndexOf('const n = ', s) > 0 && s - portfolioJs.lastIndexOf('const n = ', s) < 6000, '副文案需在有持仓数 n 的作用域内');
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
