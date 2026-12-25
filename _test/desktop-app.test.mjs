/* desktop-app.test.mjs —— Electron 桌面版与全链路刷新修复专项测试（纯离线） */
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SITE = path.join(ROOT, 'apps', 'terminal');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + (e && e.message || e)); }
}

function makeSandbox(extra = {}) {
  const ctx = {
    console, setTimeout, clearTimeout, URL, URLSearchParams, Map, Set, Date, Math, JSON, Number, String, Array, Object, RegExp, Error, Promise,
    localStorage: { _d: {}, getItem(k) { return this._d[k] ?? null; }, setItem(k, v) { this._d[k] = String(v); }, removeItem(k) { delete this._d[k]; } },
    TextDecoder,
    ...extra,
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('apps/terminal/js/utils.js'), ctx);
  vm.runInContext(read('apps/terminal/js/proxy.js'), ctx);
  return ctx;
}

await test('serve.mjs：代理白名单拦截非白名单主机(403)与坏参数(400)，/_desktop/status 返回正常', async () => {
  const { startServer } = await import('../scripts/serve.mjs');
  const h = await startServer({ port: 0, host: '127.0.0.1', proxy: null });
  try {
    const rMissing = await fetch(h.url + '/proxy');
    assert.equal(rMissing.status, 400, 'missing url 应为 400');

    const rBad = await fetch(h.url + '/proxy?url=' + encodeURIComponent('file:///etc/passwd'));
    assert.equal(rBad.status, 400, '非 http(s) scheme 应为 400');

    const rDeny = await fetch(h.url + '/proxy?url=' + encodeURIComponent('https://evil.example.com/a'));
    assert.equal(rDeny.status, 403, '非白名单主机应为 403');

    const rSt = await fetch(h.url + '/_desktop/status');
    assert.equal(rSt.status, 200);
    const j = await rSt.json();
    assert.equal(j.ok, true);
    assert.equal(j.desktop, true);
    assert.equal(typeof j.proxyCacheSize, 'number');
    assert.equal(typeof j.emCircuit.open, 'boolean');

    const rClr = await fetch(h.url + '/_desktop/clear-cache', { method: 'POST' });
    assert.equal(rClr.status, 200);
  } finally {
    await h.close();
  }
});

await test('proxy.js：本地 http://127.0.0.1 自动启用 /proxy，静态 https 与 vm 环境保持为空', () => {
  const c1 = makeSandbox();
  assert.equal(c1.window.PROXY, '', 'vm 无 location 时应为空');

  const c2 = makeSandbox({ location: { protocol: 'https:', hostname: '5777-wq.github.io' } });
  assert.equal(c2.window.PROXY, '', '线上 https 应为空');

  const c3 = makeSandbox({ location: { protocol: 'http:', hostname: '127.0.0.1' } });
  assert.equal(c3.window.PROXY, '/proxy', '本地 127.0.0.1 应自动启用 /proxy');
});

await test('sina.js：外汇 fx_s* 字段修正 + DINIW + int_* + znb_* + 概念板块解析', () => {
  const ctx = makeSandbox();
  vm.runInContext(read('apps/terminal/js/sources/sina.js'), ctx);
  const sample = [
    'var hq_str_fx_seurusd="17:56:26,1.069600,1.070100,1.070300,15,1.070300,1.070800,1.069300,1.069600,欧元兑美元即期汇率,-0.070000,-0.000700,0.001401,,1.207800,1.066400,,2026-12-25";',
    'var hq_str_DINIW="19:41:24,106.1194,106.1194,106.1171,1045,106.1335,106.1946,106.0901,106.1194,美元指数,2026-12-25";',
    'var hq_str_int_nikkei="日经指数,44946.64,-408.35,-0.90";',
    'var hq_str_znb_DAX="德国DAX30,26305.6191,365.69,1.41,9/26/2025,1758859200,2026-12-24,01:00:02,26165.7500,25939.9297,26419.6895,26116.0098,0";',
  ].join('\n');
  const rows = ctx.window.SinaSource.parse(sample);
  assert.equal(rows.length, 4);
  const eur = rows.find(x => x.symbol === 'fx_seurusd');
  assert.equal(eur.price, 1.0696);
  assert.equal(eur.prevClose, 1.0703);
  assert.equal(eur.changePct, -0.07);
  assert.equal(eur.change, -0.0007);
  const udi = rows.find(x => x.symbol === 'DINIW');
  assert.equal(udi.code, 'UDI');
  assert.equal(udi.market, 'fx');
  const nk = rows.find(x => x.symbol === 'int_nikkei');
  assert.equal(nk.price, 44946.64);
  assert.equal(nk.changePct, -0.9);
  const dax = rows.find(x => x.symbol === 'znb_DAX');
  assert.equal(dax.price, 26305.6191);
  assert.equal(dax.prevClose, 25939.9297);

  const boardRaw = 'var S_Finance_bankuai_class = {"gn_hwqc":"gn_hwqc,华为汽车,97,19.66,-0.81,-3.97,100,200,sz002101,10.01,10.66,0.97,广东鸿图","gn_bad":"gn_bad,昨日连板,10,1,0.1,5.0,1,1,sz000001,10,10,1,平安银行","gn_ai":"gn_ai,AI应用,50,12,0.5,2.35,1,1,sh600000,8.1,10,0.8,浦发银行"};';
  const br = ctx.window.SinaSource.parseBoardRank(boardRaw, 10);
  assert.equal(br.length, 2, '黑名单概念应被过滤');
  assert.equal(br[0].bk, 'gn_ai', '按涨跌幅降序');
  assert.equal(br[0].leadName, '浦发银行');
});

await test('eastmoney.js：parseTreasuryYields 独立回退中美错位日期，且暴露 resetCircuit', () => {
  const ctx = makeSandbox();
  vm.runInContext(read('apps/terminal/js/auniverse.js'), ctx);
  vm.runInContext(read('apps/terminal/js/sources/eastmoney.js'), ctx);
  assert.equal(typeof ctx.window.EastmoneySource.resetCircuit, 'function');
  const rows = [
    { SOLAR_DATE: '2026-12-25 00:00:00', EMM00588704: 1.121, EMM00166462: 1.2819, EMM00166466: 1.5497, EMM00166469: 1.9613, EMG00001306: null, EMG00001308: null, EMG00001310: null, EMG00001312: null },
    { SOLAR_DATE: '2026-12-24 00:00:00', EMM00588704: 1.1195, EMM00166462: 1.2752, EMM00166466: 1.5367, EMM00166469: 1.948, EMG00001306: 4.85, EMG00001308: 4.86, EMG00001310: 5.04, EMG00001312: 5.43 },
    { SOLAR_DATE: '2026-12-23 00:00:00', EMM00588704: 1.1054, EMM00166462: 1.2756, EMM00166466: 1.5211, EMM00166469: 1.94, EMG00001306: 4.86, EMG00001308: 4.87, EMG00001310: 5.03, EMG00001312: 5.42 },
  ];
  const parsed = ctx.window.EastmoneySource.parseTreasuryYields(rows);
  assert.equal(parsed.length, 8, '应解析满 4 个中债 + 4 个美债');
  const us10 = parsed.find(x => x.symbol === 'EM:171.US10Y');
  assert.equal(us10.price, 5.04);
  assert.equal(us10.quoteDate, '2026-12-24');
  assert.ok(Math.abs(us10.change - 0.01) < 1e-6);
});

await test('app.js 与 desktop.js 静态契约：无 setInterval、默认 nexus、安全早退与 sw 豁免', () => {
  const app = read('apps/terminal/js/app.js');
  assert.ok(/if \(!document\.getElementById\('cardWall'\) \|\| !document\.getElementById\('tabs'\)\) return;/.test(app), 'app.js init 需对 desktop.html 早退');
  assert.ok(/if \(state\.tab === 'all' \|\| state\.tab === 'fxmacro'\)/.test(app), 'fxmacro 下应隐藏 cardWall 避免残留加载中');
  assert.ok(app.includes('manualRefreshAll'), 'app.js 缺一键手动刷新');

  const dt = read('apps/terminal/js/desktop.js');
  assert.ok(!/\bsetInterval\s*\(/.test(dt), 'desktop.js 严禁使用 setInterval');
  assert.ok(!/\.dt-grid/.test(dt), 'desktop.js 不得残留错误选择器 .dt-grid');
  assert.ok(dt.includes("document.querySelector('.dt-main')"), 'desktop.js 兜底应挂载 .dt-main');
  assert.ok(dt.includes("|| 'nexus'"), 'desktop.js 默认主题应为 nexus');

  const sw = read('apps/terminal/sw.js');
  assert.ok(sw.includes("url.pathname.indexOf('/proxy') === 0"), 'sw.js 需豁免 /proxy');
  assert.ok(sw.includes("url.pathname.indexOf('/_desktop/') === 0"), 'sw.js 需豁免 /_desktop/');
});

await test('desktop/ 跨平台客户端：文件齐备、语法合法且安全配置正确', () => {
  for (const rel of ['desktop/package.json', 'desktop/main.mjs', 'desktop/preload.cjs', 'desktop/build-icons.mjs', 'desktop/icons/icon.png', 'desktop/icons/icon.ico', 'desktop/launch.cmd']) {
    assert.ok(existsSync(path.join(ROOT, rel)), '缺少文件 ' + rel);
  }
  const mainJs = read('desktop/main.mjs');
  assert.ok(mainJs.includes('contextIsolation: true') && mainJs.includes('nodeIntegration: false') && mainJs.includes('sandbox: true'), 'main.mjs 需启用严格安全隔离');
  const chkMain = spawnSync(process.execPath, ['--check', path.join(ROOT, 'desktop/main.mjs')], { encoding: 'utf8' });
  assert.equal(chkMain.status, 0, chkMain.stderr);
  const chkPre = spawnSync(process.execPath, ['--check', path.join(ROOT, 'desktop/preload.cjs')], { encoding: 'utf8' });
  assert.equal(chkPre.status, 0, chkPre.stderr);
});

setTimeout(() => {
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}, 0);
