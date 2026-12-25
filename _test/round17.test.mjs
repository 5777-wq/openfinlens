/* round17.test.mjs —— Round 17：verifier 第 3 轮验收修复 2 项（币对提示文案 .sr-hint / 无图表时联动钮禁用含预存多图+K线失败）（纯离线） */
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

const portfolioJs = read('apps/terminal/js/portfolio.js');
const appJs = read('apps/terminal/js/app.js').replace(/\r\n/g, '\n');
const styleCss = read('apps/terminal/css/style.css');

await test('币对候选提示：paintResults 非空分支渲染 .sr-hint（不再被当空结果文案忽略）', () => {
  assert.ok(portfolioJs.includes("paintResults('', '币安币对（按回车选中）')"), 'runSearch 应把币对提示作为 hint 第二参数传入');
  assert.ok(portfolioJs.includes('function paintResults(emptyMsg, hintMsg)'), 'paintResults 需接收 hintMsg');
  assert.ok(portfolioJs.includes("(hintMsg ? '<div class=\"sr-hint\">' + escapeHTML(hintMsg) + '</div>' : '')"), '非空候选分支需在列表前渲染 .sr-hint');
  assert.ok(portfolioJs.includes("'<span class=\"sr-name\">' + escapeHTML(x.name) + '</span>'"), '候选行仍需保留 sr-name/sr-code/sr-mkt 结构');
  assert.ok(/\.sr-hint\s*\{\s*padding:\s*var\(--sp-8\) var\(--sp-12\) var\(--sp-4\);\s*color:\s*var\(--text-tertiary\);\s*font-size:\s*var\(--fs-12\);\s*\}/.test(styleCss), '缺 .sr-hint 样式（全令牌）');
});

await test('无图表时联动钮禁用：syncToggleNoChart + applyMultiLayoutUi 检查 chartBox.off + 两处失败分支调用', () => {
  assert.ok(appJs.includes('function syncToggleNoChart()'), '缺 syncToggleNoChart 统一收敛函数');
  assert.ok(appJs.includes("el.syncToggle.title = '联动：K 线数据未加载，暂不可用';"), '无图表态标题文案缺失');
  assert.ok(appJs.includes("if (el.chartBox && el.chartBox.classList && el.chartBox.classList.contains('off')) { syncToggleNoChart(); return; }"), 'applyMultiLayoutUi 需在 chartBox.off 时禁用联动（覆盖预存 1×2 边界）');
  assert.ok(appJs.includes('el.chartBox.classList.add(\'off\');\n      syncToggleNoChart();'), 'K 线无数据分支需调用 syncToggleNoChart');
  assert.ok(appJs.includes("setChartStatus(chartRetryHtml('图表库加载失败，请检查网络后重试。')); syncToggleNoChart(); return;"), '图表库加载失败分支需调用 syncToggleNoChart');
});

await test('发版版本：20261225a / ofl-v30（index/desktop/sw 一致，不再残留 p）', () => {
  for (const f of ['index.html', 'desktop.html']) {
    const h = read('apps/terminal/' + f);
    assert.ok(h.includes('20261225a'), f + ' 未 bump 到 20261225a');
    assert.ok(!h.includes('20261218p'), f + ' 仍有旧版本 p');
  }
  const sw = read('apps/terminal/sw.js');
  assert.ok(sw.includes("const CACHE = 'ofl-v30';") && sw.includes('20261225a'), 'sw.js 需 bump 到 ofl-v30 并注明 20261225a');
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
