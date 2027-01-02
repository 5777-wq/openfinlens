#!/usr/bin/env node
/* _qa/v52-qa.mjs —— v52 另类与领先风向标无头 Edge 视觉与布局 QA（零依赖） */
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
const ALLOW = /(ifzq\.gtimg\.cn|gtimg\.cn|sinajs\.cn|eastmoney\.com|binance\.com|okx\.com|coinpaprika\.com|coingecko\.com|127\.0\.0\.1|localhost|sw\.js|favicon|Failed to load resource|ERR_)/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-v52qa-'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-v52qa-prof-'));
const srv = await startServer({ port: 0, dataCacheDir: tmpDir, proxy: null });
const BASE = srv.url;
const PORT = 9750 + Math.floor(Math.random() * 150);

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
  if (m.id && pend.has(m.id)) {
    const p = pend.get(m.id); pend.delete(m.id);
    m.error ? p.rej(new Error(m.error.message)) : p.res(m.result);
    return;
  }
  if (m.method === 'Runtime.exceptionThrown') {
    errors.push('exception: ' + (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '?'));
  }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    const txt = (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    if (!ALLOW.test(txt)) errors.push('console.error: ' + txt);
  }
};
function send(method, params = {}) {
  const mid = ++id;
  ws.send(JSON.stringify({ id: mid, method, params }));
  return new Promise((res, rej) => {
    pend.set(mid, { res, rej });
    setTimeout(() => rej(new Error('timeout ' + method)), 60000);
  });
}
async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error');
  return r.result?.value;
}
async function waitFor(expr, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const v = await evaluate(expr);
      if (v) return v;
    } catch { /* retry */ }
    await sleep(200);
  }
  return false;
}
async function setViewport(w, h, mobile = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
  await sleep(150);
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const fp = path.join(QA_DIR, name);
  fs.writeFileSync(fp, Buffer.from(r.data, 'base64'));
  const ov = await evaluate('({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, theme: document.documentElement.dataset.theme })');
  console.log(`SHOT ${name} | theme=${ov.theme} | sw=${ov.sw} iw=${ov.iw} overflow=${ov.sw > ov.iw}`);
  return ov;
}
async function setTheme(t) {
  await evaluate(`(() => {
    const cur = document.documentElement.dataset.theme;
    if (cur !== ${JSON.stringify(t)}) {
      const btn = document.getElementById('themeToggle');
      if (btn) btn.click();
    }
  })()`);
  await sleep(250);
}

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await setViewport(1440, 900, false);

  await send('Page.navigate', { url: BASE + '/index.html#tab=all' });
  await waitFor('document.getElementById("heatCanvas") && document.querySelector("#homeBoard") && document.readyState === "complete"');
  await sleep(1800);
  const homeOv = await shot('v52-home-light.png');
  const homeCheck = await evaluate('({ hasAltOnHome: !!document.querySelector("#homeBoard .alt-strip, #homeBoard #macAltSec"), theme: document.documentElement.dataset.theme, heatBottom: Math.round(document.getElementById("heatSection")?.getBoundingClientRect().bottom || 0) })');
  console.log('HOME_CHECK:', JSON.stringify(homeCheck));

  // Events light + expanded PizzINT detail
  await waitFor('typeof window.AltIndicesSource === "object"', 12000);
  await evaluate('document.getElementById("pnav-events")?.click()');
  await sleep(600);
  await evaluate('document.querySelector(\'[data-evsub="map"]\')?.click()');
  const stripReady = await waitFor('document.getElementById("evAltStrip") && !document.getElementById("evAltStrip").hidden && !document.getElementById("evAltStrip").innerText.includes("等待快照")', 15000);
  console.log('EVENTS_STRIP_READY:', stripReady);
  await evaluate('document.querySelector(\'[data-evalt="pizza"]\')?.click()');
  await sleep(600);
  await shot('v52-events-light.png');

  // Events dark
  await setTheme('nexus');
  await sleep(400);
  await shot('v52-events-dark.png');

  // Macro light (signals + alt-indices)
  await setTheme('daylight');
  await evaluate('location.hash = "#tab=fxmacro"');
  const macroReady = await waitFor('document.querySelectorAll("#macAltGrid .alt-card").length >= 10 && document.querySelectorAll("#macAltBigMac .alt-bm-row").length >= 6', 15000);
  console.log('MACRO_ALT_READY:', macroReady);
  const sigIds = await evaluate('Array.from(document.querySelectorAll("#macSigGrid .sig-label")).map(e => e.textContent.trim())');
  console.log('MACRO_SIG_LABELS:', JSON.stringify(sigIds));
  await evaluate('document.getElementById("macAltSec")?.scrollIntoView({ behavior: "instant", block: "start" }); window.scrollBy(0, -76);');
  await sleep(450);
  await shot('v52-macro-alt-light.png');

  await evaluate('document.getElementById("macSigSec")?.scrollIntoView({ behavior: "instant", block: "start" }); window.scrollBy(0, -76);');
  await sleep(350);
  await shot('v52-macro-light.png');

  // Macro dark
  await setTheme('nexus');
  await evaluate('document.getElementById("macAltSec")?.scrollIntoView({ behavior: "instant", block: "start" }); window.scrollBy(0, -76);');
  await sleep(400);
  await shot('v52-macro-dark.png');

  // US mood light (CNN Fear & Greed)
  await setTheme('daylight');
  await evaluate('window.scrollTo(0, 0); location.hash = "#tab=us"');
  await sleep(800);
  await evaluate('Array.from(document.querySelectorAll("#zoneBar button")).find(b => b.textContent.trim() === "情绪")?.click()');
  const usAltReady = await waitFor('document.getElementById("usAltMood") && !document.getElementById("usAltMood").hidden', 12000);
  console.log('US_ALT_MOOD_READY:', usAltReady);
  if (usAltReady) {
    await evaluate('document.getElementById("usMoodPanel")?.scrollIntoView({ behavior: "instant", block: "start" }); window.scrollBy(0, -76);');
    await sleep(350);
  }
  await shot('v52-us-mood-light.png');

  // Mobile 390 Events + Macro overflow check
  await setViewport(390, 844, true);
  await evaluate('window.scrollTo(0, 0); location.hash = "#tab=events"');
  await sleep(500);
  await evaluate('document.querySelector(\'[data-evsub="map"]\')?.click()');
  await sleep(700);
  await shot('v52-mobile-390.png');

  await evaluate('window.scrollTo(0, 0); location.hash = "#tab=fxmacro"');
  await sleep(700);
  const mOv = await evaluate('({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })');
  console.log(`MOBILE_MACRO_OVERFLOW: sw=${mOv.sw} iw=${mOv.iw} overflow=${mOv.sw > mOv.iw}`);
  console.log('JS_ERRORS:', JSON.stringify(errors));
} finally {
  try { ws.close(); } catch { /* ignore */ }
  try { edge.kill(); } catch { /* ignore */ }
  await srv.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Windows Edge lock */ }
}
