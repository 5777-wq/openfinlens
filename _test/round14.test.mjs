/* round14.test.mjs —— Round 14：按 verifier 第 2 轮复测报告修复 5 项（尾行对齐/币对正则/联动初始禁用/布局菜单收起/移动触控目标）（纯离线） */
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

const panelsCss = read('apps/terminal/css/ui/03-panels.css');
const shellCss = read('apps/terminal/css/ui/01-shell.css');
const appJs = read('apps/terminal/js/app.js');
const portfolioJs = read('apps/terminal/js/portfolio.js');
const indexHtml = read('apps/terminal/index.html');
const appLf = appJs.replace(/\r\n/g, '\n');
const shellLf = shellCss.replace(/\r\n/g, '\n');

await test('预测独立问句尾行「不可相加」贴右：auto 外边距规则在定宽规则之后', () => {
  const a = '.pm-out-rest .pm-out-na { margin-left: auto; }';
  assert.ok(panelsCss.includes(a), '缺 .pm-out-rest .pm-out-na 的 margin-left:auto（尾行没有进度条撑开）');
  assert.ok(panelsCss.includes('.pm-out .pm-out-na { flex: 0 0 auto; }'), '「不可相加」应按内容宽而非 44px');
  const iRule = panelsCss.indexOf(a);
  const iBase = panelsCss.indexOf('.pm-out .pm-out-p { flex: 0 0 44px; }');
  assert.ok(iBase > 0 && iRule > iBase, 'auto 外边距规则必须在 44/48px 定宽规则之后');
});

await test('持仓币对本地直达：正则前缀 3~11 位覆盖 BTCUSDT / ETHUSDT', () => {
  assert.ok(portfolioJs.includes('if (/^[A-Z0-9]{3,11}USDT$/i.test(kw)) {'), '币对正则应为 {3,11}');
  assert.ok(!portfolioJs.includes('{4,11}USDT'), '旧的 {4,11} 正则仍在（BTCUSDT/ETHUSDT 落不进本地分支）');
  // 用真实正则语义核对样例
  const re = /^[A-Z0-9]{3,11}USDT$/i;
  for (const ok of ['BTCUSDT', 'ETHUSDT', 'DOGEUSDT', 'btcusdt']) assert.ok(re.test(ok), ok + ' 应命中');
  for (const bad of ['USDT', 'BTC', 'AUSDT']) assert.ok(!re.test(bad), bad + ' 不应命中');
});

await test('联动按钮初始 disabled + openDetail 先收敛三态（K 线源失败也不会停在可点未选中）', () => {
  assert.ok(/<button[^>]*id="syncToggle"[^>]*aria-pressed="false"[^>]*disabled>/.test(indexHtml), 'index.html #syncToggle 初始应同时 disabled + aria-pressed=false');
  const anchor = '    ensureCompareBtn();\n    syncCompareBtn();\n    // 布局/联动三态在作图前先收敛一次';
  assert.ok(appLf.includes(anchor), 'openDetail 需在作图前调用 applyMultiLayoutUi()');
  assert.ok(appLf.includes('    applyMultiLayoutUi();\n    // 周期按钮 active 与 state 同步'), 'applyMultiLayoutUi 调用位置不在 openDetail 早段');
});

await test('布局菜单选完自动收起', () => {
  const a = "        if (row) { saveMultiLayout(row.dataset.layout); setDetailMenu(el.layoutToggle, false); }";
  assert.ok(appJs.includes(a), 'layoutMenu change 处理后应 setDetailMenu(el.layoutToggle, false) 收起菜单');
});

await test('移动触控目标 ≥36px：顶栏动作钮 / 命令钮 / 品牌入口 / 二级页签', () => {
  assert.ok(/\.topbar \.icon-btn \{ min-height: 36px; min-width: 36px; justify-content: center; \}/.test(shellCss), '顶栏 icon-btn 需 min 36×36');
  assert.ok(/\.topbar \.cmd-btn \{ min-height: 36px; \}/.test(shellCss), '命令钮需 min-height 36');
  assert.ok(/#brandHome \{ min-width: 36px; min-height: 36px;/.test(shellCss), '品牌入口需 36×36 可点区');
  assert.ok(/\.subnav-tabs \.tab \{ min-height: 36px; display: inline-flex; align-items: center; \}/.test(shellCss), '二级页签需 min-height 36 并垂直居中');
  // 规则必须在 ≤640 移动断点块内（在 @media (max-width: 640px) 之后）
  const iMobile = shellLf.indexOf('@media (max-width: 640px) {\n  /* 第一行：品牌 + 动作');
  const iTap = shellLf.indexOf('.topbar .icon-btn { min-height: 36px;');
  assert.ok(iMobile > 0 && iTap > iMobile, '触控目标规则应位于 ≤640 移动断点内');
});

await test('发版版本：20261218s / ofl-v26（index/desktop/sw 一致，且不再残留 p）', () => {
  for (const f of ['index.html', 'desktop.html']) {
    const h = read('apps/terminal/' + f);
    assert.ok(h.includes('20261218s'), f + ' 未 bump 到 20261218s');
    assert.ok(!h.includes('20261218p'), f + ' 仍有旧版本 p');
  }
  const sw = read('apps/terminal/sw.js');
  assert.ok(sw.includes("const CACHE = 'ofl-v26';") && sw.includes('20261218s'), 'sw.js 需 bump 到 ofl-v26 并注明 20261218s');
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
