/* round5.test.mjs —— Round 5：UI 排版对称性整修（源码契约守卫，纯离线） */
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

const styleCss = read('apps/terminal/css/style.css');
const shellCss = read('apps/terminal/css/ui/01-shell.css');
const marketCss = read('apps/terminal/css/ui/02-market.css');
const panelsCss = read('apps/terminal/css/ui/03-panels.css');
const ussigCss = read('apps/terminal/css/ussig.css');
const html = read('apps/terminal/index.html');
const desktopHtml = read('apps/terminal/desktop.html');
const swJs = read('apps/terminal/sw.js');
const appJs = read('apps/terminal/js/app.js');
const chartsJs = read('apps/terminal/js/charts.js');
const compareJs = read('apps/terminal/js/compareview.js');
const pmviewJs = read('apps/terminal/js/pmview.js');
const portfolioJs = read('apps/terminal/js/portfolio.js');
const macroJs = read('apps/terminal/js/macroview.js');

await test('bd-cell 内边距统一：旧版首个/第三格 padding-left:0 泄漏已移除，tech-kpi 3 列规则圈进桌面媒体查询', () => {
  assert.ok(!/\.bd-cell:first-child\s*\{[^}]*padding-left:\s*0/.test(styleCss), 'style.css 仍把 :first-child 的 padding-left 清零');
  assert.ok(!/\.bd-cell:nth-child\(3\)\s*\{[^}]*padding-left:\s*0/.test(styleCss), 'style.css 仍把 nth-child(3) 的 padding-left 清零');
  assert.ok(/@media \(min-width: 861px\)\s*\{[^}]*\.tech-kpi\s*\{[^}]*repeat\(3/.test(panelsCss), 'tech-kpi 3 列规则必须只在 >860px 生效（否则窄屏 2 列第 4 格左边框被抹掉）');
});

await test('小节头副标题不抢弹性空间、空态隐藏；折叠头在窄屏箭头归第一行', () => {
  assert.ok(/\.section-head \.section-sub\s*\{[^}]*flex:\s*0 1 auto/.test(shellCss), 'section-sub 必须 flex:0 1 auto');
  assert.ok(!/\.section-head \.section-sub\s*\{[^}]*flex:\s*1 1 auto/.test(shellCss), 'section-sub 不能是 flex:1 1 auto（会把细线压成半截）');
  assert.ok(/\.section-head \.section-sub:empty\s*\{[^}]*display:\s*none/.test(shellCss), '空副标题必须隐藏');
  assert.ok(/\[data-fold\] > \.section-head::after\s*\{[^}]*order:\s*1/.test(marketCss), '折叠箭头需 order:1 留在标题行');
  assert.ok(/\[data-fold\] > \.section-head \.section-sub\s*\{[^}]*order:\s*2/.test(marketCss), '折叠头的副标题需 order:2 独占第二行');
});

await test('详情页头部分组 + 390px 三行网格（星标固定右上角）', () => {
  ['detail-title', 'detail-quote', 'detail-links'].forEach((c) => assert.ok(html.includes('class="' + c + '"'), 'index.html 缺少 .' + c + ' 分组'));
  const headBlock = marketCss.slice(marketCss.indexOf('.detail-head {'), marketCss.indexOf('#detailStar {'));
  assert.ok(headBlock.includes('.detail-quote {') && headBlock.includes('margin-left: auto'), '桌面版 .detail-quote 负责右推');
  assert.ok(/\.detail-price\s*\{[^}]*margin-left:\s*0/.test(marketCss), '.detail-price 不再自己 margin-left:auto');
  assert.ok(/\.detail-head\s*>\s*#detailStar\s*\{[^}]*grid-column:\s*3;\s*grid-row:\s*1/.test(marketCss), '窄屏星标必须钉在第 1 行第 3 列');
  assert.ok(/\.detail-head > \.detail-quote\s*\{[^}]*grid-row:\s*2/.test(marketCss), '窄屏报价行占第 2 行');
  assert.ok(/\.detail-head > \.detail-links\s*\{[^}]*grid-row:\s*3/.test(marketCss), '窄屏链接行占第 3 行');
});

await test('详情页 k-legend 让出右轴宽 / 联动选中态 / 科普块不叠双线 / 行情表列宽分摊', () => {
  assert.ok(/\.k-legend\s*\{[^}]*max-width:\s*calc\(100% - 64px - var\(--sp-16\)\)/.test(marketCss), '窄屏 k-legend 必须让出 64px 价格轴');
  assert.ok(/#view-detail \.heat-toolbar \.pill\[aria-pressed="true"\]/.test(marketCss), '工具栏 pill[aria-pressed=true] 需要选中态（联动手动开启时不能灰着）');
  assert.ok(/#view-detail \.explain-box\s*\{[^}]*border-bottom:\s*0/.test(panelsCss), '详情科普块要去掉底边，避免与页脚顶边夹空带');
  assert.ok(/grid-template-columns:\s*minmax\(180px, 1\.35fr\) repeat\(3, minmax\(96px, \.7fr\)\) minmax\(112px, \.9fr\) 32px/.test(marketCss), '行情表首列不再 1fr 吞掉全部余量');
});

await test('对比页控件：分组标签 + 移动两列网格 + 全按钮语义 + 状态贴右', () => {
  assert.ok(html.includes('id="cmpControls"'), 'index.html 缺少 #cmpControls');
  ['视图', '区间', '粒度', '归一', '起点', '坐标'].forEach((cap) => assert.ok(html.includes('>' + cap + '</span>'), '缺少控件组标签：' + cap));
  assert.ok(/id="cmpModeBar"[^>]*>[\s\S]*?cmp-seg-fill/.test(html), '视图切换需包进 .cmp-seg-fill 以便窄屏三等分');
  assert.ok(/\.cmp-toolbar \.pill,\s*\n\.cmp-controls \.pill\s*\{[^}]*border:\s*1px solid var\(--border\)/.test(panelsCss), '对比页 pill 统一为描边按钮');
  assert.ok(/\.cmp-ctl-row > \.cmp-seg \.pill,\s*#cmpModeBar \.cmp-seg-fill \.pill\s*\{[^}]*flex:\s*1 1 0/.test(panelsCss), '窄屏分段按钮等宽铺满');
  assert.ok(/\.cmp-bar \.cmp-retry\s*\{[^}]*margin-left:\s*0/.test(panelsCss), 'cmp-retry 不能再抢 auto 边距');
  assert.ok(html.includes('placeholder="搜代码或名称，如 SPY / 510300"'), '对比搜索框占位文案需缩短到 390px 不截断');
});

await test('持仓页：隐藏画布/取消编辑/空状态不留占位与空洞，控件统一 32px', () => {
  assert.ok(/\.port-curve-wrap canvas\[hidden\]\s*\{[^}]*display:\s*none/.test(panelsCss), 'hidden 画布必须 display:none');
  assert.ok(/#portCurveSec\s*\{[^}]*margin-top:\s*var\(--sp-24\)/.test(panelsCss), '资产曲线小节需补 24px 上边距');
  assert.ok(/\.port-search \.search-input\s*\{[^}]*width:\s*100%/.test(panelsCss), '搜索框需填满 wrapper');
  assert.ok(/\.port-addbar \.search-input,\s*\n\.port-addbar \.port-num,\s*\n\.port-addbar \.icon-btn,\s*\n\.port-addbar \.pill\s*\{[^}]*height:\s*32px/.test(panelsCss), '工具条四件套统一 32px');
  assert.ok(/\.heat-toolbar > \.pill\[hidden\]/.test(marketCss), 'heat-toolbar 内的 pill[hidden] 必须真的隐藏（取消编辑）');
  assert.ok(/\.tool-status:empty\s*\{[^}]*display:\s*none/.test(panelsCss), '空状态位需隐藏');
  assert.ok(portfolioJs.includes('<span class="tool-status" id="portStatus"></span>'), 'portStatus 初始不写 "—"');
  assert.ok(!/setStatus\('—'\)/.test(portfolioJs), '重置状态不再写 "—"');
});

await test('全球指数骨架失败收口：catch 兜底 + 空 Map 触发 60s 重试 + 诚实空态行', () => {
  const fn = appJs.slice(appJs.indexOf('async function loadGlobe()'), appJs.indexOf('function renderGlobe()'));
  assert.ok(fn.includes('catch (e) { qs = []; }'), 'loadGlobe 必须 catch 取数异常');
  assert.ok(fn.includes('state.globeQuotes = new Map();'), '首拉失败要置空 Map（让调度器照常重试）');
  assert.ok(appJs.includes('<span class="gcell">全球指数暂不可用 · 稍后自动重试</span>'), '空态需用整行跨满的 .gcell');
  assert.ok(!appJs.includes('class="empty">全球指数暂不可用'), '旧 fallback（.empty 只占 1 列）已移除');
});

await test('期权表空态：is-empty 撤掉最小宽度，失败态状态位写「行情暂不可用」', () => {
  assert.ok(appJs.includes("box.classList.add('is-empty')"), '空态需加 .is-empty');
  assert.ok(appJs.includes("box.classList.remove('is-empty')"), '有数据时要摘掉 .is-empty');
  assert.ok(/\.opt-table\.is-empty\s*\{[^}]*min-width:\s*0/.test(panelsCss), '.opt-table.is-empty 需撤掉 640/760 最小宽度');
  assert.ok(appJs.includes("setText(el.optUnder, '行情暂不可用')"), '失败态给出可读状态');
  assert.ok(!/setText\(el\.optUnder, '—'\)/.test(appJs), '加载态不再写孤零零的 "—"');
  assert.ok(html.includes('<span class="tool-status num" id="optUnder"></span>'), 'optUnder 初始为空');
});

await test('美股信号窄屏卡片行 + chips 行铺满 + 导出按钮与 chip 同形', () => {
  assert.ok(/grid-template-areas:\s*\n\s*"star ticker price"\s*\n\s*"star company chg"\s*\n\s*"rsi rsi sig"/.test(ussigCss), '窄屏卡片行 grid-areas 不对');
  assert.ok(/\.ussig-chips \{[^}]*flex:\s*1 0 100%/.test(ussigCss), '.ussig-chips 需占满整行');
  assert.ok(/\.ussig-chips \.ussig-act \{[^}]*border-radius:\s*var\(--r-sm\)/.test(ussigCss), '导出按钮需与 .chip 同圆角');
  assert.ok(/\.ussig-table tr\.ussig-row td\.rank,[\s\S]*?\{[^}]*display:\s*none/.test(ussigCss), '次要列在卡片行内必须以更高特异性隐藏');
});

await test('预测市场：档位百分比列定宽对齐（无变化也占位）+ 总览图例均摊', () => {
  assert.ok(pmviewJs.includes('<span class="pm-chg num" aria-hidden="true"></span>'), '无 24h 变化档位需输出空占位 span');
  const emptySpans = (pmviewJs.match(/class="pm-chg num" aria-hidden="true"/g) || []).length;
  assert.ok(emptySpans >= 2, '普通档位与「其他」行都要保留空占位');
  assert.ok(/\.pm-out-p \{[^}]*flex:\s*0 0 44px/.test(panelsCss), '.pm-out-p 定宽 44px');
  assert.ok(/\.pm-chg \{[^}]*flex:\s*0 0 48px/.test(panelsCss), '.pm-chg 定宽 48px');
  assert.ok(/\.pm-ov-leg \{[^}]*width:\s*100%[^}]*justify-content:\s*space-between/.test(panelsCss), '总览图例需占满并均摊');
});

await test('宏观网格：大类资产固定 6 轨 / 读数卡 auto-fit / 空副标题不留破折号', () => {
  assert.ok(/\.mac-chips \{[^}]*grid-template-columns:\s*repeat\(6, minmax\(0, 1fr\)\)/.test(panelsCss), 'mac-chips 需固定 6 轨');
  assert.ok(/\.mac-sig-grid \{[^}]*repeat\(auto-fit, minmax\(190px, 1fr\)\)/.test(panelsCss), 'mac-sig-grid 用 auto-fit 均摊');
  assert.ok(macroJs.includes("els.sigSub.textContent = filled ?") && !/els\.sigSub\.textContent = filled \?[^;]*: '—'/.test(macroJs), '无读数时 sigSub 应留空');
});

await test('热力复位隐藏不占位；产业链窄屏两行表；页头/导航铺满', () => {
  assert.ok(/#heatReset\[hidden\]\s*\{\s*display:\s*none;\s*\}/.test(styleCss), 'style.css heatReset[hidden] 必须 display:none');
  assert.ok(/#heatReset\[hidden\]\s*\{\s*display:\s*none;\s*\}/.test(marketCss), '02-market heatReset[hidden] 必须 display:none');
  assert.ok(/grid-template-areas:\s*\n\s*"no name avg arrow"\s*\n\s*"no mix mix arrow"/.test(panelsCss), '产业链窄屏 grid-areas 不对');
  assert.ok(/\.crow \.cr-best, \.crow \.cr-worst, \.crow \.cr-heat \{ display:\s*none; \}/.test(panelsCss), '窄屏隐藏领涨/领跌/热度条');
  assert.ok(/\.primary-nav \{[^}]*justify-content:\s*space-between/.test(shellCss), '窄屏一级导航需两端铺满');
  assert.ok(/\.page-sub \{[^}]*text-wrap:\s*pretty/.test(shellCss), 'page-sub 需均衡折行');
  assert.ok(/\.nowrap \{ white-space:\s*nowrap; \}/.test(shellCss), '缺少 .nowrap 工具类');
});

await test('图表：K 线右侧轴留刻度边距 / 对比图多年只剩年刻度 / 冷启动对比页自拉 vendor', () => {
  assert.ok(/rightPriceScale:\s*\{[^}]*scaleMargins:\s*\{\s*top:\s*0\.08,\s*bottom:\s*0\.08\s*\}/.test(chartsJs), 'baseOptions 右侧轴需留上下边距');
  assert.ok(chartsJs.includes('tickMarkFormatter'), '对比图需自定义 tickMarkFormatter');
  assert.ok(chartsJs.includes('longSpan'), '需按数据跨度切换年/月刻度');
  assert.ok(appJs.includes('window.Charts.ensureVendor = loadChartVendor'), 'app.js 需向 Charts 暴露 ensureVendor');
  assert.ok(compareJs.includes("window.Charts.ensureVendor().then"), '对比页冷启动需自拉图表库后重画');
  assert.ok(compareJs.includes('!window.LightweightCharts && window.Charts'), '对比页需判断 vendor 未到位分支');
});

await test('发布版本戳自洽：index/desktop 的 ?v= 与 sw.js CACHE 注释同步升级', () => {
  const stamp = (html.match(/css\/bundle\.css\?v=([0-9a-z]+)/) || [])[1];
  assert.ok(stamp, 'index.html 缺少 bundle.css 版本戳');
  assert.ok(desktopHtml.includes('css/bundle.css?v=' + stamp) && desktopHtml.includes('js/bundle.js?v=' + stamp), 'desktop.html 版本戳与 index 不一致');
  assert.ok(html.includes('js/bundle.js?v=' + stamp), 'index.html js/bundle.js 版本戳不一致');
  const cache = (swJs.match(/const CACHE = '([^']+)'/) || [])[1];
  assert.ok(/^ofl-v\d+$/.test(cache || ''), 'sw.js CACHE 形态不对：' + cache);
  assert.ok(swJs.includes(stamp), 'sw.js 注释需注明本次版本戳 ' + stamp);
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
