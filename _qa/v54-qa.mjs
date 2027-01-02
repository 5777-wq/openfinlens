#!/usr/bin/env node
/* _qa/v54-qa.mjs —— v54 旗舰开源质感 / 分段滑块物理动效 / 光学字号 / Raycast 命令面板 / Electron 顶栏 QA */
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
const ALLOW = /(ifzq\.gtimg\.cn|gtimg\.cn|sinajs\.cn|eastmoney\.com|binance\.com|okx\.com|coinpaprika\.com|coingecko\.com|tradingview\.com|127\.0\.0\.1|localhost|sw\.js|favicon|Failed to load resource|ERR_)/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-v54qa-'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-v54qa-prof-'));
const srv = await startServer({ port: 0, dataCacheDir: tmpDir, proxy: null });
const BASE = srv.url;
const PORT = 9780 + Math.floor(Math.random() * 120);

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
  throw new Error('CDP ws not ready');
}

const wsUrl = await getWs();
const ws = new WebSocket(wsUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });

let seq = 0;
const pending = new Map();
const errors = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(String(ev.data));
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p.rej(new Error(m.error.message));
    else p.res(m.result);
  } else if (m.method === 'Runtime.exceptionThrown') {
    const txt = m.params?.exceptionDetails?.text || 'exception';
    if (!ALLOW.test(txt)) errors.push(txt);
  } else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
    const txt = (m.params.args || []).map((a) => a.value || a.description || '').join(' ');
    if (txt && !ALLOW.test(txt)) errors.push(txt);
  }
});

const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
});
const evalJs = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  return r?.result?.value;
};
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(QA_DIR, name), Buffer.from(r.data, 'base64'));
  console.log('SHOT', name);
};

async function setViewport(w, h, mobile = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
}

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setBlockedURLs', {
    urls: ['*gtimg.cn*', '*eastmoney.com*', '*sinajs.cn*', '*binance.vision*', '*binance.com*', '*okx.com*', '*coinpaprika.com*', '*coingecko.com*', '*tradingview.com*'],
  });

  await setViewport(1440, 900);
  await send('Page.navigate', { url: `${BASE}/index.html` });
  await sleep(2200);

  // 1. 验证首页通用分段滑块 + Ctrl K 标签 + 滚动景深
  const homeGlider = await evalJs(`(async () => {
    const host = document.querySelector('.home-bar-left');
    const thumb = host?.querySelector('.mo-seg-thumb');
    const x0 = thumb ? getComputedStyle(thumb).getPropertyValue('--mo-seg-x').trim() : '';
    const ready0 = host?.dataset?.moSegReady;
    const cmdKey = document.querySelector('#cmdOpen .cmd-btn-key')?.textContent;
    document.querySelector('[data-hwpreset="event-flow"]')?.click();
    await new Promise(r => setTimeout(r, 320));
    const host2 = document.querySelector('.home-bar-left');
    const thumb2 = host2?.querySelector('.mo-seg-thumb');
    const x1 = thumb2 ? getComputedStyle(thumb2).getPropertyValue('--mo-seg-x').trim() : '';
    document.querySelector('[data-hwpreset="panorama"]')?.click();
    await new Promise(r => setTimeout(r, 320));
    const host3 = document.querySelector('.home-bar-left');
    const thumb3 = host3?.querySelector('.mo-seg-thumb');
    const x2 = thumb3 ? getComputedStyle(thumb3).getPropertyValue('--mo-seg-x').trim() : '';
    window.scrollTo(0, 120);
    await new Promise(r => setTimeout(r, 120));
    const scrolled = document.body.classList.contains('is-scrolled');
    window.scrollTo(0, 0);
    await new Promise(r => setTimeout(r, 120));
    return { ready0, x0, x1, x2, cmdKey, scrolled, overflowX: document.documentElement.scrollWidth > window.innerWidth };
  })()`);
  console.log('HOME_GLIDER', JSON.stringify(homeGlider));
  await shot('v54-home-light-1440.png');

  // 2. Raycast 风格命令面板
  await evalJs(`window.CommandPalette && window.CommandPalette.open()`);
  await sleep(280);
  await shot('v54-cmd-palette-light-1440.png');
  await evalJs(`window.CommandPalette && window.CommandPalette.close()`);
  await sleep(220);

  // 3. AI 侧栏（快捷提问右箭头 + 干净白纸面板）
  await evalJs(`window.AiDrawer && window.AiDrawer.open({})`);
  await sleep(360);
  const aiCheck = await evalJs(`({
    chips: document.querySelectorAll('.ai-chip .ui-ic').length,
    overflowX: document.documentElement.scrollWidth > window.innerWidth,
  })`);
  console.log('AI_DRAWER', JSON.stringify(aiCheck));
  await shot('v54-ai-drawer-light-1440.png');
  await evalJs(`window.AiDrawer && window.AiDrawer.close()`);
  await sleep(280);

  // 4. 宏观 7 列（无衬线光学数字）
  await evalJs(`document.getElementById('tab-fxmacro').click()`);
  await sleep(1600);
  const macroCheck = await evalJs(`(() => {
    const sig = document.querySelector('.sig-value');
    return {
      sigFont: sig ? getComputedStyle(sig).fontFamily.slice(0, 48) : '',
      rowCount: new Set([...document.querySelectorAll('.mac-sig-grid .sig-card')].map(c => Math.round(c.getBoundingClientRect().top))).size,
      cardCount: document.querySelectorAll('.mac-sig-grid .sig-card').length,
    };
  })()`);
  console.log('MACRO', JSON.stringify(macroCheck));
  await shot('v54-macro-light-1440.png');

  // 5. 详情页（光学数字 + 工具条 + 折叠箭头）
  await evalJs(`location.hash = '#symbol=sh600519'`);
  await sleep(1400);
  const detailCheck = await evalJs(`(() => {
    const dp = document.querySelector('.detail-price');
    return {
      priceFont: dp ? getComputedStyle(dp).fontFamily.slice(0, 48) : '',
      priceWeight: dp ? getComputedStyle(dp).fontWeight : '',
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    };
  })()`);
  console.log('DETAIL', JSON.stringify(detailCheck));
  await shot('v54-detail-light-1440.png');

  // 6. 桌面版 Workstation（滑块 + 模拟 Electron 顶栏留白）
  await send('Page.navigate', { url: `${BASE}/desktop.html` });
  await sleep(1400);
  const deskCheck = await evalJs(`(async () => {
    document.documentElement.classList.add('ofl-electron');
    const seg = document.querySelector('.dt-seg');
    const b0 = seg?.querySelector('.dt-seg-thumb');
    const x0 = b0 ? getComputedStyle(b0).getPropertyValue('--dt-seg-x').trim() : '';
    document.querySelector('.dt-seg-btn[data-period="week"]')?.click();
    await new Promise(r => setTimeout(r, 280));
    const x1 = b0 ? getComputedStyle(b0).getPropertyValue('--dt-seg-x').trim() : '';
    const padR = getComputedStyle(document.querySelector('.dt-top')).paddingRight;
    return { glider: seg?.dataset?.glider, x0, x1, padR, overflowX: document.documentElement.scrollWidth > window.innerWidth };
  })()`);
  console.log('DESKTOP_ELECTRON', JSON.stringify(deskCheck));
  await shot('v54-desktop-electron-1440.png');

  // 7. 移动端 390px
  await setViewport(390, 844, true);
  await send('Page.navigate', { url: `${BASE}/index.html` });
  await sleep(1800);
  const mobCheck = await evalJs(`({
    scrollW: document.documentElement.scrollWidth,
    innerW: window.innerWidth,
    overflowX: document.documentElement.scrollWidth > window.innerWidth,
  })`);
  console.log('MOBILE_390', JSON.stringify(mobCheck));
  await shot('v54-mobile-390.png');

  console.log('ERRORS', JSON.stringify(errors));
  if (errors.length) process.exitCode = 1;
} finally {
  ws.close();
  edge.kill();
  await srv.close();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
}
