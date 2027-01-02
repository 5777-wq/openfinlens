#!/usr/bin/env node
/* panorama-study.test.mjs —— 全景默认首页 + 热力图置顶各市场 + 学院带题看真图 & 点亮图鉴（纯离线） */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(path.join(REPO, rel), 'utf8');

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + e.message); }
}

await test('1) HomeLayout 默认预设为 panorama（指数+热力图置顶），classic 平滑兼容', () => {
  const ctx = vm.createContext({ console, Math, Date, JSON, Number, String, Array, Object, Boolean, Set, Map, isFinite, isNaN, parseInt, parseFloat, Infinity, RegExp });
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.runInContext(read('apps/terminal/js/home-layout.js'), ctx, { filename: 'home-layout.js' });
  const HL = ctx.HomeLayout;
  assert.equal(HL.DEFAULT_PRESET, 'panorama');
  assert.equal(HL.PRESETS.length, 4);
  const pano = HL.presetConfig('panorama');
  assert.equal(pano.items[0].id, 'indices');
  assert.equal(pano.items[0].on, true);
  assert.equal(pano.items[1].id, 'heatmap');
  assert.equal(pano.items[1].on, true);
  assert.equal(pano.items[1].col, 12);
  assert.equal(HL.presetByKey('classic').key, 'panorama');
  assert.ok(HL.presetByKey('event-flow'), '应保留 event-flow 预设');
});

await test('2) index.html 将 #heatSection 置顶于 overview 分区且微操图标齐全', () => {
  const html = read('apps/terminal/index.html');
  const iHeat = html.indexOf('id="heatSection"');
  const iCard = html.indexOf('id="cardWall"');
  const iWatch = html.indexOf('id="watchSection"');
  assert.ok(iHeat > 0 && iHeat < iWatch && iHeat < iCard, '#heatSection 必须排在 #watchSection 与 #cardWall 之前');
  assert.ok(/id="heatSection"[^>]*data-zone="overview"/.test(html), '#heatSection 必须属于 overview 分区以在各市场首屏直出');
  assert.ok(html.includes('id="heatPulse"'), '缺少 #heatPulse 涨跌分布微条');
  for (const id of ['detailBack', 'detailStar', 'heatTableToggle', 'heatFull', 'heatReset']) {
    const m = html.match(new RegExp(`<button[^>]*id="${id}"[^>]*>[\\s\\S]*?</button>`));
    assert.ok(m && m[0].includes('ui-ic'), `#${id} 应使用统一 .ui-ic SVG 图标`);
  }
});

await test('3) WikiDrawer 点亮图鉴记录/进度/下一步推荐及纯净模式隐藏', () => {
  const mem = new Map();
  const makeCtx = (academyState) => {
    const doc = {
      documentElement: { dataset: academyState === 'off' ? { academy: 'off' } : {} },
      body: { dataset: academyState === 'off' ? { academy: 'off' } : {}, appendChild() {} },
      activeElement: null,
      createElement: () => ({ className: '', innerHTML: '', hidden: false, setAttribute() {}, querySelector: () => null, addEventListener() {} }),
      addEventListener() {},
      getElementById: () => null,
    };
    const ctx = vm.createContext({
      console, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Set, Map, encodeURIComponent,
      document: doc,
      localStorage: {
        getItem: (k) => (mem.has(k) ? mem.get(k) : null),
        setItem: (k, v) => mem.set(k, String(v)),
      },
      fetch: () => Promise.reject(new Error('offline')),
      navigator: {},
      U: { escapeHTML: (s) => String(s == null ? '' : s) },
      Explain: { CONCEPT_NOTES: {} },
    });
    ctx.window = ctx; ctx.globalThis = ctx;
    vm.runInContext(read('apps/terminal/js/wiki-drawer.js'), ctx, { filename: 'wiki-drawer.js' });
    return ctx.window.WikiDrawer;
  };

  const wOn = makeCtx('on');
  assert.equal(wOn.recordRead('pe-ratio'), true);
  assert.equal(wOn.recordRead('rsi'), true);
  const prog = wOn.getProgress();
  assert.equal(prog.count, 2);
  assert.equal(prog.starterDone, 2);
  assert.equal(prog.starterTotal, 12);
  assert.equal(wOn.nextSuggestion(null), 'pb-ratio', '下一步应跳过已读 pe-ratio 推荐 pb-ratio');

  const wOff = makeCtx('off');
  assert.equal(wOff.isAcademyOff(), true);
  assert.equal(wOff.recordRead('roe'), false, '纯净模式不应写入点亮记录');
  assert.equal(wOff.getProgress().count, 2);
});

await test('4) Academy Cross.bar/link 支持 &study= 引导深链且保留原有文案兼容', () => {
  const ctx = vm.createContext({
    console, encodeURIComponent, String, Object, Array, RegExp,
    ACADEMY_SITE: { lensUrl: '../index.html' },
    Fmt: { esc: (s) => String(s == null ? '' : s) },
    Store: { get: () => true },
  });
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.runInContext(read('apps/academy/js/site/cross.js'), ctx, { filename: 'cross.js' });
  const bar = ctx.Cross.bar({ sym: 'sh600519', study: 'pe-ratio', fromLens: true });
  assert.ok(bar.includes('去看历史数据 →'), '须保留原有链接文案');
  assert.ok(bar.includes('回到 OpenFinLens'), 'fromLens 时须保留回链');
  assert.ok(bar.includes('#symbol=sh600519&study=pe-ratio'), '须附带 &study= 引导参数');
  const lensOnly = ctx.Cross.bar({ lens: '#tab=fxmacro', study: 'yield-curve', lensLabel: '带这个概念去终端看真图 →' });
  assert.ok(lensOnly.includes('#tab=fxmacro&study=yield-curve'));
});

await test('5) app.js 解析 &study= 并实现受纯净模式守卫的 applyGuidedStudy', () => {
  const app = read('apps/terminal/js/app.js');
  assert.ok(app.includes('function applyGuidedStudy('), '缺少 applyGuidedStudy');
  assert.ok(app.includes('[?&]study=([a-z0-9-]+)'), 'renderFromHash 未解析 &study= 参数');
  assert.ok(/dataset\.academy === 'off'/.test(app), 'applyGuidedStudy 须在纯净模式下静默跳过');
  assert.ok(app.includes('study-spotlight'), '缺少 .study-spotlight 高亮联动');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
