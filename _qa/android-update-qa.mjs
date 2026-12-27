#!/usr/bin/env node
/* android-update-qa.mjs —— 安卓 APK 更新提示的无头 Edge 核验（零依赖）
 * 1) 桌面 1440：设置行隐藏、APK 链接指向滚动 apk-latest、0 异常/0 横向溢出
 * 2) 安卓壳 UA（旧 versionCode=107）：缓存最新版 108 → 设置页显示「立即更新」、提示含新版本、链接高亮 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const QA_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(QA_DIR, '..');
const { startServer } = await import(pathToFileURL(path.join(ROOT, 'scripts/serve.mjs')).href);
const EDGE = fs.existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
  ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
  : (process.env.CHROME || 'C:/Program Files/Microsoft/Edge/Application/msedge.exe');
const ALLOW = /(ifzq\.gtimg\.cn|gtimg\.cn|sinajs\.cn|eastmoney\.com|binance\.com|okx\.com|coinpaprika\.com|coingecko\.com|127\.0\.0\.1|localhost|sw\.js|api\.github\.com)/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-apkqa-'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-apkqa-prof-'));
const srv = await startServer({ port: 0, dataCacheDir: tmpDir, proxy: null });
const PORT = 9700 + Math.floor(Math.random() * 200);
const edge = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
  '--no-default-browser-check', '--disable-extensions', '--mute-audio',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--force-color-profile=srgb', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1440,900', 'about:blank',
], { stdio: 'ignore' });

async function getWs() {
  for (let i = 0; i < 120; i++) {
    try {
      const j = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = j.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* wait */ }
    await sleep(150);
  }
  throw new Error('Edge 未就绪');
}
let id = 0;
const pend = new Map();
const ws = new WebSocket(await getWs());
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
const errors = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; }
  if (m.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '?'));
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    const txt = (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    if (!ALLOW.test(txt)) errors.push('console.error: ' + txt);
  }
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
    const txt = m.params.entry.text + ' ' + (m.params.entry.url || '');
    if (!ALLOW.test(txt)) errors.push('log: ' + txt);
  }
};
function send(method, params = {}) {
  const mid = ++id;
  ws.send(JSON.stringify({ id: mid, method, params }));
  return new Promise((res, rej) => { pend.set(mid, { res, rej }); setTimeout(() => rej(new Error('timeout ' + method)), 60000); });
}
async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error');
  return r.result?.value;
}
async function waitFor(expr, timeoutMs = 12000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const v = await evaluate(expr); if (v) return v; } catch { /* retry */ }
    await sleep(200);
  }
  throw new Error('waitFor timeout: ' + expr);
}
const failures = [];
function check(name, cond, detail = '') {
  if (!cond) failures.push(name + (detail ? ' :: ' + detail : ''));
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (detail ? ' — ' + detail : ''));
}
let mobileMode = false;
async function load(mobile) {
  mobileMode = mobile;
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: mobile ? 390 : 1440, height: mobile ? 844 : 900, deviceScaleFactor: mobile ? 2 : 1, mobile });
  if (mobile) {
    await send('Emulation.setUserAgentOverride', {
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 OpenFinLensApp/107/2.0.0-20261226h',
      platform: 'Linux armv8l',
    });
  } else {
    await send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36', platform: 'Win32' });
  }
  await send('Page.navigate', { url: srv.url + '/index.html' });
  await sleep(900);
  await evaluate(`(() => {
    localStorage.setItem('gfd_cache_apkReleaseV1', JSON.stringify({
      at: Date.now(),
      meta: { versionCode: 108, versionName: '2.0.0-20261226i', sourceVersion: '20261226i', sha256: 'abc', apkUrl: 'https://github.com/5777-wq/openfinlens/releases/download/apk-latest/OpenFinLens.apk' }
    }));
    return true;
  })()`);
  await send('Page.reload');
  await sleep(1100);
  await waitFor('typeof window.AndroidUpdate === "object" && window.AndroidUpdate');
  await sleep(350);
}

try {
  console.log('◆ android-update-qa.mjs（无头 Edge）');
  errors.length = 0;
  console.log('\n[1] 桌面 1440（非安卓）');
  await load(false);
  const desktop = await evaluate(`(() => {
    document.getElementById('settingsBtn').click();
    const row = document.getElementById('androidUpdateRow');
    const link = document.querySelector('.foot-links [data-apk-link]');
    return {
      rowHidden: row.hidden,
      rowDisplay: getComputedStyle(row).display,
      linkHref: link ? link.getAttribute('href') : '',
      linkText: link ? link.textContent : '',
      overflowX: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    };
  })()`);
  check('桌面设置行隐藏（hidden + display none）', desktop.rowHidden === true && desktop.rowDisplay === 'none', JSON.stringify(desktop));
  check('桌面页脚 APK 链接指向 apk-latest', desktop.linkHref.includes('/releases/download/apk-latest/OpenFinLens.apk') && desktop.linkText.includes('Android 应用'), desktop.linkHref);
  check('桌面 overflowX = 0', desktop.overflowX === 0, 'overflowX=' + desktop.overflowX);
  check('桌面 0 JS 异常', errors.length === 0, errors.join(' | '));

  errors.length = 0;
  console.log('\n[2] 安卓壳 UA（versionCode 107 < 最新 108）');
  await load(true);
  const mobile = await evaluate(`(async () => {
    document.getElementById('settingsBtn').click();
    // 等弹层 240ms 淡入过渡完成，再把更新行滚进视口，避免截到半透明/视口外
    await new Promise((r) => setTimeout(r, 360));
    const row = document.getElementById('androidUpdateRow');
    row.scrollIntoView({ block: 'center' });
    await new Promise((r) => setTimeout(r, 180));
    const btn = document.getElementById('androidUpdateBtn');
    const hint = document.getElementById('androidUpdateHint');
    const foot = document.querySelector('.foot-links [data-apk-link]');
    const about = document.querySelector('.about-links [data-apk-link]');
    const rect = row.getBoundingClientRect();
    return {
      rowHidden: row.hidden,
      rowDisplay: getComputedStyle(row).display,
      rowOpacity: getComputedStyle(row).opacity,
      rowInViewport: rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight,
      btnText: btn.textContent,
      btnHref: btn.getAttribute('href'),
      hint: hint.textContent,
      footText: foot.textContent,
      footClass: foot.className,
      aboutText: about ? about.textContent : '',
      aboutInViewport: about ? (() => { const r = about.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth; })() : false,
      overflowX: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      settingsActive: document.getElementById('settingsModal').classList.contains('active'),
    };
  })()`);
  check('设置行在安卓壳内显示', mobile.rowHidden === false && mobile.rowDisplay !== 'none', JSON.stringify({ hidden: mobile.rowHidden, display: mobile.rowDisplay }));
  check('更新设置行完整滚入视口且淡入完成', mobile.rowInViewport === true && mobile.rowOpacity === '1', JSON.stringify({ inViewport: mobile.rowInViewport, opacity: mobile.rowOpacity }));
  check('按钮文案为「立即更新」且指向滚动 APK', mobile.btnText === '立即更新' && mobile.btnHref.includes('/releases/download/apk-latest/OpenFinLens.apk'), JSON.stringify({ text: mobile.btnText, href: mobile.btnHref }));
  check('提示包含新版本与当前版本', mobile.hint.includes('发现新版本 v2.0.0-20261226i') && mobile.hint.includes('v2.0.0-20261226h') && mobile.hint.includes('build 107'), mobile.hint);
  check('页脚链接更新态高亮文案', mobile.footText.includes('点击更新') && mobile.footClass.includes('apk-update-ready'), JSON.stringify({ text: mobile.footText, cls: mobile.footClass }));
  check('关于栏短链接更新态简写为「更新 APK」且单行完整可见', mobile.aboutText === '更新 APK' && mobile.aboutInViewport === true, JSON.stringify({ text: mobile.aboutText, inViewport: mobile.aboutInViewport }));
  check('移动端 overflowX = 0', mobile.overflowX === 0, 'overflowX=' + mobile.overflowX);
  check('移动端 0 JS 异常', errors.length === 0, errors.join(' | '));
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const out = path.join(QA_DIR, 'android-update-mobile-390.png');
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log('  saved ' + path.relative(ROOT, out));

  console.log('\n' + (failures.length ? '✗ 未通过项：\n  - ' + failures.join('\n  - ') : '✓ 全部核验通过'));
  process.exitCode = failures.length ? 1 : 0;
} catch (e) {
  console.error('QA 执行失败：', e && e.stack ? e.stack : e);
  process.exitCode = 1;
} finally {
  try { ws.close(); } catch { /* ignore */ }
  try { edge.kill(); } catch { /* ignore */ }
  await sleep(300);
  try { edge.kill('SIGKILL'); } catch { /* ignore */ }
  try { await srv.close(); } catch { /* ignore */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(process.exitCode || 0);
}
