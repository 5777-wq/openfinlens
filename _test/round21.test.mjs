/* round21.test.mjs —— Round 21：D3 第二批（移动端 chip/事件页签/热力 pill/对比页输入控件 36px + 问号与分享透明命中区 36px）+ 版本 r/v25（纯离线） */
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

const market = read('apps/terminal/css/ui/02-market.css').replace(/\r\n/g, '\n');
const panels = read('apps/terminal/css/ui/03-panels.css').replace(/\r\n/g, '\n');
const style = read('apps/terminal/css/style.css').replace(/\r\n/g, '\n');

function inMobileBlock(src, needle) {
  const iRule = src.indexOf(needle);
  assert.ok(iRule >= 0, '缺少规则：' + needle.slice(0, 60));
  const iOpen = src.lastIndexOf('@media (max-width: 640px)', iRule);
  assert.ok(iOpen >= 0, '规则前应有 ≤640 断点');
  const seg = src.slice(iOpen, iRule);
  const depth = (seg.match(/\{/g) || []).length - (seg.match(/\}/g) || []).length;
  assert.ok(depth >= 1, '规则应在 ≤640 断点块内（花括号层级 ' + depth + '）');
}

await test('移动端 chip / 事件页签 / 热力工具 pill 36px（≤640 内），pm-share 透明命中区外扩', () => {
  inMobileBlock(market, '.chip { min-height: 36px; }');
  inMobileBlock(market, '.seg.seg-lg button { flex: 1 1 0; justify-content: center; text-align: center; min-height: 36px; }');
  inMobileBlock(market, '.heat-toolbar > #heatFull { flex: 1 1 calc(50% - var(--sp-4)); justify-content: center; min-height: 36px; }');
  inMobileBlock(market, ".pm-share::after { content: ''; position: absolute; inset: -8px -2px; }");
  for (const id of ['#heatSizeToggle', '#heatTopToggle', '#heatTableToggle', '#heatFull']) {
    assert.ok(market.includes('> ' + id), '热力工具 4 按钮应共用同一条半行规则：' + id);
  }
  assert.ok(market.includes('.heat-toolbar > #heatTableToggle,\n  .heat-toolbar > #heatFull { flex: 1 1 calc(50% - var(--sp-4)); justify-content: center; min-height: 36px; }'), '4 按钮分组选择器应共享 min-height 36px');
});

await test('移动端对比页输入/添加/重试/删芯片 36px（≤640 内），主输入与添加按钮同高', () => {
  inMobileBlock(panels, '.cmp-bar .search-input, .cmp-bar .icon-btn, .cmp-bar .cmp-retry { height: 36px; min-height: 36px; }');
  inMobileBlock(panels, '.cmp-chip-x { flex: 0 0 36px; width: 36px; min-width: 36px; height: 36px; min-height: 36px; }');
  assert.ok(panels.includes('.cmp-chip { min-height: 44px; padding: var(--sp-8) var(--sp-12); }'), '对比标的胶囊 44px 规则应保留');
});

await test('行情「?」透明命中区扩到 36×36（视觉 26×26 不变）', () => {
  inMobileBlock(style, '.ask::after { left: -5px; top: -5px; width: 36px; height: 36px; }');
  assert.ok(style.includes('.ask {\n    position: relative; width: 26px; height: 26px;'), '视觉按钮应保持 26×26');
  assert.ok(style.includes('.ask::before {\n    content: \'?\'; position: absolute; left: 5px; top: 5px;'), '问号视觉圆圈定位应保留');
});

await test('发版版本：20261225c / ofl-v32（index/desktop/sw 一致，且不再残留 q）', () => {
  for (const f of ['index.html', 'desktop.html']) {
    const h = read('apps/terminal/' + f);
    assert.ok(h.includes('20261225c'), f + ' 未 bump 到 20261225c');
    assert.ok(!h.includes('20261218q'), f + ' 仍有旧版本 q');
  }
  const sw = read('apps/terminal/sw.js');
  assert.ok(sw.includes("const CACHE = 'ofl-v32';") && sw.includes('20261225c'), 'sw.js 需 bump 到 ofl-v32 并注明 20261225c');
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
