/* round19.test.mjs —— Round 19：D3 子集（移动端一级导航 32→36px + 持仓加仓条输入/按钮 32→36px）+ 版本 p/v23（纯离线） */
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

const shell = read('apps/terminal/css/ui/01-shell.css').replace(/\r\n/g, '\n');
const panels = read('apps/terminal/css/ui/03-panels.css').replace(/\r\n/g, '\n');

await test('移动端一级导航高度 36px（≤640 断点内），顶栏其余规则不变', () => {
  assert.ok(shell.includes('    height: 36px;   /* Round 19：一级导航触控高度 32→36（D3 子集） */'), '缺移动一级导航 36px 规则');
  const iMedia = shell.indexOf('@media (max-width: 640px) {\n  /* 第一行：品牌 + 动作');
  const iRule = shell.indexOf('height: 36px;   /* Round 19');
  assert.ok(iMedia > 0 && iRule > iMedia, '规则应在 ≤640 移动断点内');
  assert.ok(shell.includes('  .primary-nav {\n    order: 3;'), 'primary-nav 移动栅格结构不应被改动');
});

await test('移动端持仓加仓条输入/按钮 36px（≤640 断点内）', () => {
  const a = "  .port-addbar .search-input, .port-addbar .port-num, .port-addbar .icon-btn, .port-addbar .pill { height: 36px; min-height: 36px; }";
  assert.ok(panels.includes(a), '缺持仓加仓条 36px 规则');
  const iRule = panels.indexOf(a);
  assert.ok(iRule > 0, '缺持仓加仓条 36px 规则');
  const iOpen = panels.lastIndexOf('@media (max-width: 640px)', iRule);
  assert.ok(iOpen > 0, '规则前应有 ≤640 断点');
  const seg = panels.slice(iOpen, iRule);
  const depth = (seg.match(/\{/g) || []).length - (seg.match(/\}/g) || []).length;
  assert.ok(depth >= 1, '规则应在 ≤640 移动断点块内（花括号层级 ' + depth + '）');
  // 桌面规则仍是 32px，不被覆盖
  assert.ok(panels.includes('.port-addbar .pill { height: 32px; min-height: 32px; box-sizing: border-box; }'), '桌面 32px 规则应保留');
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
