#!/usr/bin/env node
/* _qa/v53-qa.mjs —— v53 品牌圆角方质感 / 日光纸面层级 / 宏观看板7列 / 抽屉对称滑出 无头 Edge QA */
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

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-v53qa-'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-v53qa-prof-'));
const srv = await startServer({ port: 0, dataCacheDir: tmpDir, proxy: null });
const BASE = srv.url;
const PORT = 9760 + Math.floor(Math.random() * 140);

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
  const fp = path.join(QA_DIR, name);
  fs.writeFileSync(fp, Buffer.from(r.data, 'base64'));
  console.log('SHOT', name);
};

async function setViewport(w, h, mobile = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
}

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  // 阻断外部实时行情请求，保证 QA 极速且无波动超时
  await send('Network.setBlockedURLs', {
    urls: ['*gtimg.cn*', '*eastmoney.com*', '*sinajs.cn*', '*binance.vision*', '*binance.com*', '*okx.com*', '*coinpaprika.com*', '*coingecko.com*', '*tradingview.com*'],
  });

  await setViewport(1440, 900);
  await send('Page.navigate', { url: `${BASE}/index.html` });
  await sleep(2200);
  await evalJs(`document.documentElement.dataset.theme = 'daylight'`);
  await sleep(300);

  const homeInfo = await evalJs(`({
    theme: document.documentElement.dataset.theme,
    overflowX: document.documentElement.scrollWidth > window.innerWidth,
    subbarHidden: document.getElementById('subbar')?.hidden,
    homeBarCap: !!document.querySelector('.home-bar-cap'),
    topbarBg: getComputedStyle(document.querySelector('.topbar')).backgroundColor,
    editLabel: document.querySelector('[data-hwedit]')?.textContent?.trim(),
  })`);
  console.log('HOME_LIGHT', JSON.stringify(homeInfo));
  await shot('v53-home-light-1440.png');

  // 深色首页
  await evalJs(`document.getElementById('themeToggle').click()`);
  await sleep(360);
  const darkInfo = await evalJs(`({
    theme: document.documentElement.dataset.theme,
    topbarBg: getComputedStyle(document.querySelector('.topbar')).backgroundColor,
    bg: getComputedStyle(document.body).backgroundColor,
  })`);
  console.log('HOME_DARK', JSON.stringify(darkInfo));
  await shot('v53-home-dark-1440.png');

  // 切回白底 + 打开 AI 抽屉 + 验证对称关闭
  await evalJs(`document.getElementById('themeToggle').click()`);
  await sleep(360);
  await evalJs(`window.AiDrawer && window.AiDrawer.open({})`);
  await sleep(420);
  const aiOpenInfo = await evalJs(`({
    drawerVisible: !document.getElementById('aiDrawer')?.hidden,
    drawerBg: getComputedStyle(document.getElementById('aiDrawer')).backgroundColor,
  })`);
  console.log('AI_OPEN', JSON.stringify(aiOpenInfo));
  await shot('v53-ai-drawer-light-1440.png');

  const aiCloseAnim = await evalJs(`(async () => {
    window.AiDrawer.close();
    await new Promise(r => setTimeout(r, 30));
    const midClosing = document.getElementById('aiDrawer')?.classList.contains('is-closing');
    const midVisible = !document.getElementById('aiDrawer')?.hidden;
    await new Promise(r => setTimeout(r, 260));
    const endHidden = !!document.getElementById('aiDrawer')?.hidden;
    return { midClosing, midVisible, endHidden };
  })()`);
  console.log('AI_CLOSE_ANIM', JSON.stringify(aiCloseAnim));

  const wikiCloseAnim = await evalJs(`(async () => {
    window.WikiDrawer.openContext();
    await new Promise(r => setTimeout(r, 320));
    const opened = !document.getElementById('wikiDrawer')?.hidden;
    window.WikiDrawer.close();
    await new Promise(r => setTimeout(r, 30));
    const midClosing = document.getElementById('wikiDrawer')?.classList.contains('is-closing');
    await new Promise(r => setTimeout(r, 260));
    const endHidden = !!document.getElementById('wikiDrawer')?.hidden;
    return { opened, midClosing, endHidden };
  })()`);
  console.log('WIKI_CLOSE_ANIM', JSON.stringify(wikiCloseAnim));

  // 宏观页：核验 7 项读数单行平衡排列
  await evalJs(`document.getElementById('tab-fxmacro').click()`);
  await sleep(1600);
  const macroInfo = await evalJs(`(() => {
    const grid = document.querySelector('.mac-sig-grid');
    if (!grid) return { ok: false };
    const cards = [...grid.querySelectorAll('.sig-card')];
    const tops = cards.map(c => Math.round(c.getBoundingClientRect().top));
    const uniqTops = [...new Set(tops)];
    return {
      ok: true,
      cardCount: cards.length,
      rowCount: uniqTops.length,
      cols: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    };
  })()`);
  console.log('MACRO_GRID', JSON.stringify(macroInfo));
  await shot('v53-macro-light-1440.png');

  // 产品主页
  await send('Page.navigate', { url: `${BASE}/landing.html` });
  await sleep(1500);
  const landingInfo = await evalJs(`(() => {
    const cta = document.querySelector('.btn-primary');
    return {
      ctaBg: cta ? getComputedStyle(cta).backgroundColor : null,
      ctaColor: cta ? getComputedStyle(cta).color : null,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    };
  })()`);
  console.log('LANDING', JSON.stringify(landingInfo));
  await shot('v53-landing-light-1440.png');

  // 桌面版 Workstation
  await send('Page.navigate', { url: `${BASE}/desktop.html` });
  await sleep(1500);
  const deskInfo = await evalJs(`(() => {
    const b = document.querySelector('.dt-brand');
    return {
      brandFont: b ? getComputedStyle(b).fontSize : null,
      brandWeight: b ? getComputedStyle(b).fontWeight : null,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    };
  })()`);
  console.log('DESKTOP_HTML', JSON.stringify(deskInfo));
  await shot('v53-desktop-light-1440.png');

  // 移动端 390px
  await setViewport(390, 844, true);
  await send('Page.navigate', { url: `${BASE}/index.html` });
  await sleep(1800);
  const mobInfo = await evalJs(`({
    scrollW: document.documentElement.scrollWidth,
    innerW: window.innerWidth,
    overflowX: document.documentElement.scrollWidth > window.innerWidth,
  })`);
  console.log('MOBILE_390', JSON.stringify(mobInfo));
  await shot('v53-mobile-390.png');

  console.log('ERRORS', JSON.stringify(errors));
  if (errors.length) process.exitCode = 1;
} finally {
  ws.close();
  edge.kill();
  await srv.close();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
}
