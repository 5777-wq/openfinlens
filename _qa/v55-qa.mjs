#!/usr/bin/env node
/* _qa/v55-qa.mjs —— v55 另类指标内联趋势线与分段滑块 / ⌘K 高亮+图标+最近查看+ESC修复 / 详情代码复制+星标弹跳 QA */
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

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-v55qa-'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-v55qa-prof-'));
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

  // 1. 宏观页 → 另类与领先风向标（日光模式）
  await evalJs(`document.getElementById('tab-fxmacro').click()`);
  await sleep(2000);
  const altLight = await evalJs(`(async () => {
    const sec = document.getElementById('macAltSec');
    sec?.scrollIntoView({ behavior: 'instant', block: 'start' });
    await new Promise(r => setTimeout(r, 250));
    const tabs = document.getElementById('macAltTabs');
    const thumb = tabs?.querySelector('.mo-seg-thumb');
    const sparkCount = document.querySelectorAll('#macAltGrid .alt-spark').length;
    const x0 = thumb ? getComputedStyle(thumb).getPropertyValue('--mo-seg-x').trim() : '';
    const ready = tabs?.dataset?.moSegReady;
    tabs?.querySelector('[data-altcat="recession"]')?.click();
    await new Promise(r => setTimeout(r, 280));
    const x1 = thumb ? getComputedStyle(thumb).getPropertyValue('--mo-seg-x').trim() : '';
    const recCount = document.querySelectorAll('#macAltGrid .alt-card').length;
    tabs?.querySelector('[data-altcat="all"]')?.click();
    await new Promise(r => setTimeout(r, 280));
    return {
      sparkCount,
      ready,
      x0,
      x1,
      recCount,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    };
  })()`);
  console.log('ALT_LIGHT', JSON.stringify(altLight));
  await shot('v55-macro-alt-light-1440.png');

  // 2. 宏观页 → 另类与领先风向标（深空模式）
  await evalJs(`window.AppNav && window.AppNav.setTheme('nexus')`);
  await sleep(450);
  await shot('v55-macro-alt-dark-1440.png');
  await evalJs(`window.AppNav && window.AppNav.setTheme('daylight')`);
  await sleep(300);

  // 3. ⌘K 搜索高亮 + SVG 图标 + ESC 点击关闭 + 最近查看
  await evalJs(`location.hash = '#symbol=sh600519'`);
  await sleep(1200);
  const cmdCheck = await evalJs(`(async () => {
    window.CommandPalette.open();
    await new Promise(r => setTimeout(r, 220));
    const emptyText = document.getElementById('cmdList')?.textContent || '';
    const hasRecent = emptyText.includes('最近查看');
    const inp = document.getElementById('cmdInput');
    inp.value = '茅台';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 150));
    const hlCount = document.querySelectorAll('#cmdList .cmd-hl').length;
    const icCount = document.querySelectorAll('#cmdList .cmd-item-ic svg').length;
    return { hasRecent, hlCount, icCount };
  })()`);
  console.log('CMD_CHECK', JSON.stringify(cmdCheck));
  await shot('v55-cmd-search-light-1440.png');
  const cmdCloseCheck = await evalJs(`(async () => {
    document.getElementById('cmdClose')?.click();
    await new Promise(r => setTimeout(r, 280));
    return { isOpen: window.CommandPalette.isOpen(), hidden: document.getElementById('cmdPalette')?.hidden };
  })()`);
  console.log('CMD_CLOSE', JSON.stringify(cmdCloseCheck));

  // 4. 详情页：点代码复制 + 收藏星标弹跳
  const detailCheck = await evalJs(`(async () => {
    const codeEl = document.getElementById('detailCode');
    const starEl = document.getElementById('detailStar');
    const codeText = codeEl?.textContent;
    codeEl?.click();
    await new Promise(r => setTimeout(r, 80));
    const copied = codeEl?.classList.contains('is-copied');
    starEl?.click();
    await new Promise(r => setTimeout(r, 60));
    const starOn = starEl?.classList.contains('on');
    const starPop = starEl?.classList.contains('is-popping');
    return { codeText, copied, starOn, starPop, overflowX: document.documentElement.scrollWidth > window.innerWidth };
  })()`);
  console.log('DETAIL_CHECK', JSON.stringify(detailCheck));
  await shot('v55-detail-light-1440.png');

  // 5. 移动端 390px：宏观另类风向标 + 无横向溢出
  await setViewport(390, 844, true);
  await send('Page.navigate', { url: `${BASE}/index.html` });
  await sleep(2000);
  await evalJs(`document.getElementById('tab-fxmacro').click()`);
  await sleep(1600);
  const mobCheck = await evalJs(`(async () => {
    document.getElementById('macAltSec')?.scrollIntoView({ behavior: 'instant', block: 'start' });
    await new Promise(r => setTimeout(r, 250));
    return {
      sparkCount: document.querySelectorAll('#macAltGrid .alt-spark').length,
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    };
  })()`);
  console.log('MOBILE_390', JSON.stringify(mobCheck));
  await shot('v55-mobile-390.png');

  console.log('ERRORS', JSON.stringify(errors));
  if (errors.length) process.exitCode = 1;
} finally {
  ws.close();
  edge.kill();
  await srv.close();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
}
