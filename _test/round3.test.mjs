/* round3.test.mjs —— Round 3：删 Vegas Tunnel + 详情即时打开 + 导航「点哪里显示哪里」（纯离线） */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const app = read('apps/terminal/js/app.js');
const charts = read('apps/terminal/js/charts.js');
const tabscope = read('apps/terminal/js/tabscope.js');
const shellCss = read('apps/terminal/css/ui/01-shell.css');
const styleCss = read('apps/terminal/css/style.css');

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + e.message); }
}

test('Vegas Tunnel 主图叠线已删除：无开关/无 overlay/无 700 根特例', () => {
  assert.ok(!/vegasToggle|applyVegasOverlay|vegasChannels|vegasEmaList|detailVegas|syncVegasBtn|ensureVegasToggle/.test(app), 'app.js 残留 Vegas 叠线代码');
  assert.ok(!/setOverlays|renderOverlays|overlaySeries|OVERLAY_COLORS/.test(charts), 'charts.js 残留叠加层代码');
  assert.ok(!/barCount: \(\) => lastKlines\.length/.test(charts), 'charts.js 仍暴露 barCount 叠线出口');
  assert.ok(!/klineLimit|\? 700 : 320/.test(app), '不得再保留 Vegas 700 根特例');
  assert.ok(app.includes('TencentSource.getKline(sym, period, 640)'), '腾讯 K 线已提速扩容至 640（并配东财 1000 + 向左翻页）');
});

test('详情即时反馈：先切详情视图 + 占位，再异步补图（不再在切页前 await 懒加载）', () => {
  const fn = app.match(/async function openDetail\(target, opts\) \{[\s\S]*?\r?\n  \}/);
  assert.ok(fn, '缺少 openDetail');
  const body = fn[0];
  assert.ok(!/await loadLazyBundle\(\)[\s\S]{0,400}?setView\('detail'\)/.test(body), 'openDetail 仍在切页前阻塞等待懒加载/图表库');
  const setIdx = body.indexOf("setView('detail')");
  const awaitIdx = body.indexOf('await Promise.allSettled([');
  assert.ok(setIdx > 0 && awaitIdx > setIdx, '必须先切详情视图再等待数据');
  assert.ok(body.includes('showChartLoading()'), '打开即给图表加载占位');
  assert.ok(body.includes('refreshDetailChartSurface(target)') && body.includes('refreshDetailTechSurface(target)'), '图表与读数分开异步填充');
  assert.ok(body.includes('正在载入关键读数'), '读数区先给占位');
  assert.ok(body.includes('if (prevSymbol !== target.symbol)'), '换标的先清掉旧图/旧读数');
  assert.ok(app.includes('function chartRetryHtml') && app.includes('data-chart-retry'), '图表失败要可重试');
  assert.ok(app.includes('function setChartStatus') && app.includes("box.id = 'chartStatus'"));
});

test('Bus symbol:open 提前到模块尾注册（早于 DOMContentLoaded/任何 await）且唯一', () => {
  assert.equal((app.match(/Bus\.on\('symbol:open'/g) || []).length, 1, 'symbol:open 监听只能注册一次');
  assert.equal((app.match(/Bus\.on\('chart:event'/g) || []).length, 1, 'chart:event 监听只能注册一次');
  assert.equal((app.match(/Bus\.on\('chart:event-hover'/g) || []).length, 1, 'chart:event-hover 监听只能注册一次');
  const regIdx = app.indexOf("window.Bus.on('symbol:open'");
  const bootIdx = app.indexOf("if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init)");
  assert.ok(regIdx > 0 && bootIdx > regIdx, 'Bus 监听必须在 init 启动之前注册');
});

test('导航：ussig 纳入 tabscope；syncNavDom 不再重入 setTab；隐藏一级整枚收起', () => {
  const ctx = vm.createContext({ console, Math, JSON, Array, Object, Set, Map, isNaN, parseInt, String, Number });
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.runInContext(tabscope, ctx, { filename: 'js/tabscope.js' });
  const T = ctx.window.TabScope;
  assert.ok(T.DEFAULT_HIDDEN.includes('ussig') && !T.visibleTabs(null, true).includes('ussig'), 'ussig 默认隐藏');
  assert.ok(T.visibleTabs({ hidden: [] }, true).includes('ussig'), 'ussig 可在设置里开启');
  assert.equal(T.labelOf('ussig'), '美股信号');
  const syncFn = app.match(/function syncNavDom\(\) \{[\s\S]*?\r?\n  \}/);
  assert.ok(syncFn, '缺少 syncNavDom');
  assert.ok(!/setTab\(/.test(syncFn[0]), 'syncNavDom 不得重入 setTab（旧 bug 把 ussig 打回 all）');
  assert.ok(syncFn[0].includes('b.hidden = !hasVisible'), '子项全隐藏的一级应整枚收起');
  assert.ok(app.includes("style.setProperty('--nav-n'"), '一级轨道数随可见按钮更新');
  assert.ok(shellCss.includes('repeat(var(--nav-n, 6)') && shellCss.includes('.nav-primary[hidden] { display: none; }'));
  const stFn = app.match(/function setTab\(tab, opts\) \{[\s\S]*?\r?\n  \}/);
  assert.ok(stFn && stFn[0].includes("if (keys.indexOf(tab) < 0) tab = 'all';"), 'setTab 负责隐藏板块归位 all');
});

test('详情占位样式令牌化（chart-status / detail-wait）', () => {
  assert.ok(styleCss.includes('.chart-status {') && styleCss.includes('.chart-status[hidden] { display: none; }'));
  assert.ok(styleCss.includes('.detail-wait {'));
});


test('交互整修：热力/榜单腾讯备源、基金持仓、搜索候选、术语徽标、菜单与折叠', () => {
  assert.ok(app.includes('function heatTargetOf(p)') && app.includes('const t = heatTargetOf(state.moversRows.get('), '热力/榜单点击必须走统一目标构造');
  assert.ok(!/const sym = 'EM:' \+ r\.secid;/.test(app), '榜单行键不能无条件拼 EM:（腾讯备源行会互相覆盖）');
  assert.ok(app.includes('const t = targetFromHashSymbol(sym);'), '基金持仓行必须构造完整 tencent/secid');
  assert.ok(app.includes("e.target.closest('#searchResults .sr-item')"), '全局 .sr-item 委托必须限定主搜索');
  assert.ok(app.includes('setDetailMenu(') && app.includes('closeDetailMenus(') && app.includes("x.toggle.setAttribute('aria-expanded', 'false')"), '详情下拉要有统一开合/Esc/外部点击关闭');
  assert.ok(!/el\.scaleMenu\.hidden = !open;/.test(app), '菜单开合不得再各自翻转 hidden');
  assert.ok(app.includes('closeDetailMenus(true)'), 'Esc 应关闭详情菜单');
  assert.ok(app.includes("mode === 'channel' ? ' srow-static' : ''"), '通道合计行应使用静态样式');
  assert.ok(!/\.brow:hover \{ background: var\(--bg-hover\); \}/.test(styleCss), '13F 行不可点，不应有 hover 反馈');
  assert.ok(!/<div class="brow" tabindex="0" role="button"/.test(app), '13F 行不应再冒充可点按钮');
  assert.equal((app.match(/data-fold\] > \.section-head/g) || []).length, 2, '折叠标题只保留 click 委托 + 初始化 role/aria 两处');
});
test('交互整修：us-signals / 持仓 / 基金画像 / PM / 桌面版', () => {
  const uss = read('apps/terminal/js/us-signals.js');
  assert.ok(uss.includes("!e.target.closest('[data-star], [data-gloss], button, a')"), '美股信号行点击须放行术语徽标与按钮');
  assert.ok(!/view\.addEventListener\('keydown'/.test(uss), '美股信号视图级 keydown 已删除（避免双触发）');
  const pf = read('apps/terminal/js/portfolio.js');
  assert.ok(pf.includes("els.results.classList.contains('active')") && pf.includes('scrollIntoView'), '持仓候选焦点/Esc 与编辑聚焦到位');
  const fp = read('apps/terminal/js/fundprofile.js');
  assert.ok(fp.includes('fp-sec-') && fp.includes('aria-expanded="true"'), '基金画像动态折叠区块要带 id 与键盘属性');
  assert.ok(fp.includes("document.addEventListener('click'") && fp.includes("e.key === 'Escape'"), '基金画像候选下拉要支持外部点击与 Esc 关闭');
  const pm = read('apps/terminal/js/pmview.js');
  assert.ok(pm.includes('aria-pressed="${on}"'), '预测市场档位按钮要有 aria-pressed');
  assert.ok(app.includes('again.focus({ preventScroll: true })'), 'PM 档位切换后要恢复焦点');
  const cmp = read('apps/terminal/js/compareview.js');
  assert.ok(!/el\.legend\.addEventListener\('keydown'/.test(cmp), '对比图例不再局部 keydown 双触发');
  const dsk = read('apps/terminal/js/desktop.js');
  assert.ok(dsk.includes('.filter(function (it) { return self.matches(it); }).slice(0, 24)'), '桌面版信号先筛选再截断');
  assert.ok(dsk.includes('if (gen !== self.gen) return;') && dsk.includes("list.innerHTML = ''"), '桌面版搜索要有请求代号与清空旧候选');
});
test('导航深链/历史：compare 高亮、深链不压历史、空 hash 后退、数字键=一级', () => {
  assert.ok(app.includes("if (NM()) lastSubOfPrimary[NM().tabToPrimary('compare')] = 'compare';"), 'compare 深链先落 state.tab 再 syncNavDom');
  assert.ok(app.includes("setTab('us', { push: false })") && app.includes("setTab('ussig', { push: false })"), '深链还原不新增历史');
  assert.ok(app.includes("if (state.view === 'detail') leaveDetail();") && app.includes("else if (state.view === 'actor') leaveActor();"), '空 hash 后退要还原 detail/actor');
  assert.ok(app.includes("history.replaceState(null, '', '#tab='"), '深链返回用 replaceState 替换当前条目');
  assert.ok(app.includes('const primaries = primaryButtons().filter(b => !b.hidden).map(b => b.dataset.primary);'), '数字键 1–6 切可见一级（与 ? 速查表一致）');
  assert.ok(app.includes('closeDetailMenus(false)'), '点击菜单外关闭');
});
test('详情来源修正 + 后端修复：EM K线/超时透传/财报快照安全', () => {
  assert.ok(app.includes('const originTab = (hashTab && VIEW_OF_TAB[hashTab]) ? hashTab : state.tab;'), '深链早点击时来源 tab 以地址栏为准');
  const toolsSrc = read('mcp/lib/tools.mjs');
  assert.ok(toolsSrc.includes('EM:[A-Za-z0-9.]{2,24}'), 'get_klines 应允许 EM: 前缀');
  assert.ok(toolsSrc.includes('fetchQuotes(target.map((t) => t.symbol), { offline: false, timeoutMs: ctx.timeoutMs })'), 'get_quotes 应透传 timeoutMs');
  assert.ok(toolsSrc.includes('fetchKlines(entry.symbol, period, limit, { offline: false, timeoutMs: ctx.timeoutMs })'), 'get_klines 应透传 timeoutMs');
  assert.ok(toolsSrc.includes('fetchFundProfile(code, { offline: ctx.offline, timeoutMs: ctx.timeoutMs })'), 'get_fund_profile 应透传 timeoutMs');
  assert.ok(toolsSrc.includes('income/balance/cashflow 最多 8 期'), 'periods schema 描述应与实现上限一致');
  assert.ok(!/export const TOOL_NAMES/.test(toolsSrc), '无消费方的 TOOL_NAMES 应删除');
  const liveSrc = read('mcp/lib/live-sources.mjs');
  assert.ok(liveSrc.includes('function normalizeFinancialRows(') && !/function normalizeFinancialIndicators[\s\S]{0,200}const src = finRowsOf/.test(liveSrc), '财报两个 normalizer 应共用骨架');
  const cf = read('_scripts/collect-financials.mjs');
  assert.ok(cf.includes('mergedFromPrevious') && cf.includes('if (!freshRows)') && cf.includes('process.exit(1)'), '财报采集整轮失败不得覆盖旧快照');
  assert.ok(read('mcp/package.json').includes('"financials-snapshot.json"'), 'mcp 打包清单应包含财报快照');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
