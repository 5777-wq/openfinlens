/* round20.test.mjs —— Round 20：离线壳加固（预缓存 css/js/lazy/vendor；静态 cache-first + ignoreSearch；缓存写入 await 保落盘）+ 版本 q/v24（纯离线） */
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

const sw = read('apps/terminal/sw.js').replace(/\r\n/g, '\n');

await test('PRECACHE 预缓存核心壳：index/manifest/css/bundle.js/bundle-lazy/vendor，且逐项容错', () => {
  for (const k of ["'./'", "'index.html'", "'manifest.webmanifest'", "'css/bundle.css'", "'js/bundle.js'", "'js/bundle-lazy.js'", "'core/vendor/lightweight-charts.standalone.production.js'"]) {
    assert.ok(sw.includes(k), 'PRECACHE 缺 ' + k);
  }
  assert.ok(sw.includes('Promise.allSettled(PRECACHE.map((u) =>'), 'install 应逐项预缓存（单项失败不拖垮整壳）');
  assert.ok(!sw.includes('addAll(PRECACHE'), '旧版 addAll 整批失败路径仍在');
});

await test('静态资源 cache-first + ignoreSearch；缓存写入全部 await（不再 fire-and-forget）', () => {
  assert.ok(sw.includes('caches.match(req, { ignoreSearch: true })'), '静态匹配需 ignoreSearch（无 ?v 预缓存键匹配带版本查询串请求）');
  assert.ok(!sw.includes('const net = fetch(req)'), '旧版 stale-while-revalidate 分支仍在');
  const awaited = (sw.match(/await putIfCacheable\(c, req, copy\)/g) || []).length;
  assert.ok(awaited >= 2, 'data 与 static 两条分支都需 await putIfCacheable（实际 ' + awaited + '）');
  assert.ok(!sw.includes('caches.open(CACHE).then((c) => putIfCacheable(c, req, copy));'), '旧的未等待写入仍在（worker 可能提前退出导致壳资源不落盘）');
});

await test('数据分支保持 Network-First + 离线 503 JSON 兜底；CACHE 代际清理保留', () => {
  assert.ok(sw.includes("return new Response(JSON.stringify({ stale: true, offline: true }), { status: 503, headers: { 'Content-Type': 'application/json' } });"), '缺离线数据兜底响应');
  assert.ok(sw.includes('const hit = await caches.match(req).catch(() => null);'), '数据分支离线应精确匹配缓存');
  assert.ok(sw.includes("keys.filter((k) => k.indexOf(CACHE_PREFIX) === 0 && k !== CACHE)"), 'activate 需清理旧 ofl-* 缓存');
});

await test('发版版本：20261220b / ofl-v29（index/desktop/sw 一致，不再残留 p）', () => {
  for (const f of ['index.html', 'desktop.html']) {
    const h = read('apps/terminal/' + f);
    assert.ok(h.includes('20261220b'), f + ' 未 bump 到 20261220b');
    assert.ok(!h.includes('20261218p'), f + ' 仍有旧版本 p');
  }
  assert.ok(sw.includes("const CACHE = 'ofl-v29';") && sw.includes('20261220b'), 'sw.js 需 bump 到 ofl-v29 并注明 20261220b');
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
