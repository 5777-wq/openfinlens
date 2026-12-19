/* round18.test.mjs —— Round 18：主站 index.html 注册 Service Worker（与 desktop.html 对齐，补 verifier D4 观察）+ 版本 o/v22（纯离线） */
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

const indexHtml = read('apps/terminal/index.html');
const desktopHtml = read('apps/terminal/desktop.html');
const swJs = read('apps/terminal/sw.js');

await test('主站 index.html 与 desktop.html 均注册 sw.js（离线壳对主站生效）', () => {
  const reg = "if('serviceWorker' in navigator)addEventListener('load',function(){navigator.serviceWorker.register('sw.js')})";
  assert.ok(indexHtml.includes(reg), 'index.html 缺 Service Worker 注册脚本');
  assert.ok(desktopHtml.includes(reg), 'desktop.html 的注册脚本应保持原样');
  // 注册脚本必须在 bundle.js 之后、</body> 之前
  const iReg = indexHtml.indexOf(reg);
  const iBundle = indexHtml.lastIndexOf('js/bundle.js?v=20261218p');
  const iBody = indexHtml.lastIndexOf('</body>');
  assert.ok(iReg > iBundle && iReg < iBody, '注册脚本应位于 bundle.js 之后、</body> 之前');
});

await test('sw.js 缓存版本 ofl-v23，precache 含 index.html（主站离线壳）', () => {
  assert.ok(swJs.includes("const CACHE = 'ofl-v23';"), 'sw.js CACHE 应为 ofl-v23');
  assert.ok(swJs.includes("'index.html'"), 'PRECACHE 应包含 index.html');
  assert.ok(swJs.includes("const CACHE_PREFIX = 'ofl-'"), 'activate 清理前缀应保留');
});

await test('发版版本：20261218p / ofl-v23（index/desktop/sw 一致，不再残留 o）', () => {
  for (const f of ['index.html', 'desktop.html']) {
    const h = read('apps/terminal/' + f);
    assert.ok(h.includes('20261218p'), f + ' 未 bump 到 20261218p');
    assert.ok(!h.includes('20261218o'), f + ' 仍有旧版本 o');
  }
  assert.ok(swJs.includes('20261218p'), 'sw.js 注释需注明 20261218p');
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
