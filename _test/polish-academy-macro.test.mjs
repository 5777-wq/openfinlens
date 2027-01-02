/* polish-academy-macro.test.mjs —— 图标/动效/宏观压力实验室收起/白话金融深度联动专项离线测试 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.error('  ✗ ' + name + '\n    ' + (e && e.message || e)); }
}

console.log('◆ polish-academy-macro.test.mjs');

await test('1) 默认预设 event-flow 与 macro-fund 收起宏观压力滑杆，保留 10 小组件', () => {
  const ctx = vm.createContext({ console, Math, Date, JSON, Number, String, Array, Object, Boolean, Set, Map });
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.runInContext(read('apps/terminal/js/home-layout.js'), ctx, { filename: 'home-layout.js' });
  const HL = ctx.HomeLayout;
  assert.equal(HL.WIDGET_DEFS.length, 10);
  const ef = HL.presetConfig('event-flow');
  const mf = HL.presetConfig('macro-fund');
  assert.equal(ef.items.find((x) => x.id === 'macro-stress').on, false, '默认首页不得直接铺宏观压力滑杆');
  assert.equal(ef.items.find((x) => x.id === 'movers').on, true, 'event-flow 应启用 movers 保持专业对称');
  assert.equal(mf.items.find((x) => x.id === 'macro-stress').on, false, '宏观全局预设默认不展开滑杆玩具');
  assert.equal(mf.items.find((x) => x.id === 'news').on, true);
});

await test('2) macroview.js 与 macrolab.js/index.html 默认折叠情景压力推演，需手动展开', () => {
  const html = read('apps/terminal/index.html');
  assert.ok(/id="mlStressToggle"[^>]*aria-expanded="false"/.test(html), 'A股情绪区应有折叠触发按钮 #mlStressToggle');
  assert.ok(/<div id="mlStress" class="ml-stress" hidden><\/div>/.test(html), '#mlStress 默认必须带 hidden');

  const mv = read('apps/terminal/js/macroview.js');
  assert.ok(mv.includes('id="macStressToggle"') && mv.includes('<div id="macStressHost" hidden></div>'), '宏观页压力推演默认必须收起');
  const renderBlock = mv.slice(mv.indexOf('function render()'), mv.indexOf('const onEnter'));
  assert.ok(!renderBlock.includes('mountStressPanel()'), '宏观页 render() 不得自动挂载展开滑杆');

  const ml = read('apps/terminal/js/macrolab.js');
  assert.ok(ml.includes('function ensureStressBuilt()') && ml.includes('_el.stressToggle'), 'macrolab.js 应支持懒挂载与折叠切换');
});

await test('3) 顶栏 / 6 件画线工具 / #drawHide / AI 侧栏全部升级 1.75px 矢量 SVG，无粗制字符残留', () => {
  const html = read('apps/terminal/index.html');
  assert.ok(!html.includes('>⌕<'), 'search-icon 不应再残留 ⌕');
  assert.ok(!html.includes('>↻<'), '#manualRefresh 不应再残留 ↻');
  assert.ok(!html.includes('>☀<'), '#themeToggle 不应再残留 ☀');
  assert.ok(!html.includes('>⌘<'), '#cmdPalette .cmd-glyph 不应再残留 ⌘');
  for (const ch of ['>╱<', '>─<', '>│<', '>▭<', '>ƒ<', '>T<', '>◉<']) {
    assert.ok(!html.includes(ch), '画线工具条不应再残留粗制字符 ' + ch);
  }
  assert.equal((html.match(/data-draw="[^"]*"[^>]*><svg class="ui-ic"/g) || []).length, 6, '6 个画线按钮均需使用 .ui-ic SVG');
  assert.ok(/id="drawHide"[^>]*><svg class="ui-ic ic-eye"/.test(html) && html.includes('ic-eye-off'), '#drawHide 需双态 SVG 眼睛图标');
  assert.ok(/id="themeToggle"[^>]*><svg class="ui-ic ic-sun"/.test(html) && html.includes('ic-moon'), '#themeToggle 需双态 SVG 太阳/月亮图标');

  const app = read('apps/terminal/js/app.js');
  assert.ok(!app.includes("el.themeToggle.textContent ="), 'syncThemeChrome 不得用 textContent 覆盖掉双层 SVG 图标');

  const ai = read('apps/terminal/js/ai-drawer.js');
  assert.ok(ai.includes('var IC = {') && !ai.includes("els.expandBtn.textContent = expanded ? '收' : '⤢';"));
  const hw = read('apps/terminal/js/home-widgets.js');
  assert.ok(!hw.includes('>↻<'), 'home-widgets 快讯刷新钮不应再残留 ↻');
});

await test('4) 动效精修：--ease-drawer、subnav-ink、⌘K 极速、warm tooltip 与表格行禁缩放', () => {
  const style = read('apps/terminal/css/style.css');
  assert.ok(style.includes('--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);'));
  const shell = read('apps/terminal/css/ui/01-shell.css');
  assert.ok(shell.includes('.ui-ic {') && shell.includes('.subnav-ink {'));
  const motion = read('apps/terminal/css/ui/04-motion.css');
  assert.ok(motion.includes('.gloss-tip[data-instant] { animation: none; }'));
  assert.ok(motion.includes('@keyframes aiDrawerIn'));
  assert.ok(motion.includes('transform: scale(0.97);'));
  const motionJs = read('apps/terminal/js/ui/motion.js');
  assert.ok(motionJs.includes("attachInk(subHost, 'subnav-ink', 'subnavInk')"));
  const tipJs = read('apps/terminal/js/gloss-tip.js');
  assert.ok(tipJs.includes('lastVisibleAt') && tipJs.includes("t.dataset.instant = '1'"));
});

await test('5) WikiDrawer.openContext + 盘面指标直读 + command.js 双模式切换/站内打开术语', () => {
  const made = [];
  const createEl = (tag) => {
    const el = {
      tagName: String(tag).toUpperCase(),
      id: '', className: '', innerHTML: '', textContent: '', value: '', hidden: false,
      style: {}, dataset: {}, children: [],
      setAttribute() {}, getAttribute() { return ''; }, appendChild(c) { this.children.push(c); return c; },
      addEventListener() {}, focus() {}, closest() { return null; },
      querySelector(sel) { return this._q && this._q[sel] ? this._q[sel] : createEl('div'); },
    };
    return el;
  };
  const body = createEl('body');
  const doc = {
    body,
    activeElement: null,
    createElement: createEl,
    addEventListener() {},
    getElementById(id) {
      if (id === 'detailStats') return { textContent: 'PE(TTM): 21.3 换手率 0.45% 总市值 1.8万亿' };
      if (id === 'moodScore') return { textContent: '62.5' };
      return null;
    },
  };
  const wCtx = vm.createContext({
    console, Math, Date, JSON, Number, String, Array, Object, Boolean, Set, Map, RegExp, Promise,
    document: doc,
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ terms: { 'pe-ratio': { term: '市盈率', cat: 'data', one: '回本年限' } } }) }),
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    setTimeout, clearTimeout, encodeURIComponent,
    AppNav: { getLiveSnapshot: () => ({ view: { primary: 'market', tab: 'cn', view: 'detail' }, focus: { symbol: 'sh600519', name: '贵州茅台', price: 1485, changePct: 0.62 } }) },
    AcademyGloss: { BASE: 'academy/' },
    Explain: { CONCEPT_NOTES: { 'pe-ratio': '市盈率注释' } },
  });
  wCtx.window = wCtx; wCtx.globalThis = wCtx;
  vm.runInContext(read('apps/terminal/js/wiki-drawer.js'), wCtx, { filename: 'wiki-drawer.js' });
  const peCtx = wCtx.WikiDrawer._extractLiveMetric('pe-ratio', wCtx.AppNav.getLiveSnapshot());
  assert.ok(peCtx.includes('贵州茅台') && peCtx.includes('PE(TTM): 21.3'), 'Wiki 应能读取当前标的实时估值指标：' + peCtx);
  const brCtx = wCtx.WikiDrawer._extractLiveMetric('market-breadth', null);
  assert.ok(brCtx.includes('62.5'), 'Wiki 应能读取当前情绪温度：' + brCtx);
  assert.equal(wCtx.WikiDrawer.openContext(), true);
  const drawer = body.children.find((c) => c.id === 'wikiDrawer');
  assert.ok(drawer, 'openContext 应创建并展开 #wikiDrawer');
  made.push(drawer);

  // command.js: 校验含 openContext 与 AcademyGate.toggle 命令，以及有 WikiDrawer 时走站内打开
  const cmdSrc = read('apps/terminal/js/ui/command.js');
  assert.ok(cmdSrc.includes('本页金融概念速读（白话百科）'));
  assert.ok(cmdSrc.includes('切换白话伴学 / 纯净专业模式'));
  assert.ok(cmdSrc.includes('global.WikiDrawer.openTerm(id)'));
});

console.log(`\n合计：${pass} 通过 / ${fail} 失败`);
if (fail) process.exit(1);
