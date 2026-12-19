/* round22.test.mjs —— Round 22：verifier 第 8 轮修复 #cmpAdd 粗指针 40px→36px（与对比条输入/重试同高）+ 版本 s/v26（纯离线） */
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

const panels = read('apps/terminal/css/ui/03-panels.css').replace(/\r\n/g, '\n');
const style = read('apps/terminal/css/style.css').replace(/\r\n/g, '\n');

await test('对比条移动规则显式 height:36px，压过 pointer:coarse 的 .icon-btn 40px（#cmpAdd 与输入/重试同高）', () => {
  const rule = '.cmp-bar .search-input, .cmp-bar .icon-btn, .cmp-bar .cmp-retry { height: 36px; min-height: 36px; }';
  const iRule = panels.indexOf(rule);
  assert.ok(iRule >= 0, '缺对比条 36px 显式高度规则');
  const iOpen = panels.lastIndexOf('@media (max-width: 640px)', iRule);
  assert.ok(iOpen >= 0, '规则应在 ≤640 断点内');
  const seg = panels.slice(iOpen, iRule);
  const depth = (seg.match(/\{/g) || []).length - (seg.match(/\}/g) || []).length;
  assert.ok(depth >= 1, '规则应在 ≤640 断点块内');
  // 旧粗指针规则仍在（.icon-btn 桌面/其他按钮 40px），所以必须显式 height 覆盖而非只写 min-height
  assert.ok(style.includes('@media (pointer: coarse) {') && style.includes('.icon-btn { height: 40px; }'), 'pointer:coarse 的 .icon-btn 40px 规则应保留');
  assert.ok(rule.includes('.cmp-bar .icon-btn') && rule.includes('height: 36px'), '需用更高特异性 .cmp-bar .icon-btn 显式压回 36px');
});

await test('发版版本：20261218t / ofl-v27（index/desktop/sw 一致，残留 r 清零）', () => {
  for (const f of ['index.html', 'desktop.html']) {
    const h = read('apps/terminal/' + f);
    assert.ok(h.includes('20261218t'), f + ' 未 bump 到 20261218t');
    assert.ok(!h.includes('20261218r'), f + ' 仍有旧版本 r');
  }
  const sw = read('apps/terminal/sw.js');
  assert.ok(sw.includes("const CACHE = 'ofl-v27';") && sw.includes('20261218t'), 'sw.js 需 bump 到 ofl-v27 并注明 20261218t');
  assert.ok(!sw.includes('ofl-v25'), 'sw.js 不应残留 ofl-v25');
});

await test('Round 23 补修：移动 .cmp-chip-x 36×36 不收缩（flex: 0 0 36px + min-width: 36px，防 4 字母代码被 flex 压到 34.9px）', () => {
  const rule = '.cmp-chip-x { flex: 0 0 36px; width: 36px; min-width: 36px; height: 36px; min-height: 36px; }';
  const iRule = panels.indexOf(rule);
  assert.ok(iRule >= 0, '缺 .cmp-chip-x 不收缩规则');
  const iOpen = panels.lastIndexOf('@media (max-width: 640px)', iRule);
  assert.ok(iOpen >= 0, '规则应在 ≤640 断点内');
  const seg = panels.slice(iOpen, iRule);
  const depth = (seg.match(/\{/g) || []).length - (seg.match(/\}/g) || []).length;
  assert.ok(depth >= 1, '规则应在 ≤640 断点块内');
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
