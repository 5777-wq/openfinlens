#!/usr/bin/env node
/* ai-harness-qa.mjs —— OpenCode Harness 六大机制浮窗无头 Edge 视觉/交互核验（零依赖）
 * 覆盖：1440×900 深色 / 1440×900 日光 / 390×844 移动端底栏
 * 检查：0 JS 异常、0 横向溢出、.ai-ctx-opts 单行、.ai-sess-row/.ai-cont-btn 不裁切、Alt+T 双向同步
 * 用法：node _qa/ai-harness-qa.mjs
 */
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
const ALLOW = /(ifzq\.gtimg\.cn|gtimg\.cn|sinajs\.cn|eastmoney\.com|binance\.com|okx\.com|coinpaprika\.com|coingecko\.com|127\.0\.0\.1|localhost|sw\.js)/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-aiqa-'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ofl-aiqa-prof-'));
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
    } catch { /* 等待就绪 */ }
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
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
    const txt = m.params.entry.text + ' ' + (m.params.entry.url || '');
    if (!ALLOW.test(txt)) errors.push('log: ' + txt);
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
async function waitFor(expr, timeoutMs = 12000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const v = await evaluate(expr);
      if (v) return v;
    } catch { /* 页面刷新/未就绪 */ }
    await sleep(200);
  }
  throw new Error('waitFor timeout: ' + expr);
}

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');

const failures = [];
function check(name, cond, detail = '') {
  if (!cond) failures.push(name + (detail ? ' :: ' + detail : ''));
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (detail ? ' — ' + detail : ''));
}

const SESSION_SEED = {
  activeId: 's_qa',
  order: ['s_qa'],
  byId: {
    s_qa: {
      id: 's_qa',
      title: '贵州茅台 · K线走势',
      updatedAt: new Date().toISOString(),
      messages: [
        { role: 'user', content: '帮我看一下贵州茅台最近走势' },
        { role: 'assistant', content: '以下是基于已有盘面事实的简要整理。' },
      ],
      compactedSummary: '',
      lastUsage: { inputTokens: 12345, outputTokens: 300, cachedInputTokens: 5000, cacheCreationTokens: 0, reasoningTokens: 0, totalInputTokens: 12345 },
      lastUsageMsgCount: 1,
      uiMsgs: [
        { role: 'user', text: '帮我看一下贵州茅台最近走势' },
        {
          role: 'compaction', usedLlm: false, droppedCount: 8,
          summary: '## 关注标的\nsh600519\n\n## 已核实事实（含时间）\n- 2026-12-26 收盘 1453\n\n## 用户关切与假设\n- 近期回撤\n\n## 待核实/未完问题\n- 资金流',
        },
        {
          role: 'assistant', text: '以下是基于已有盘面事实的简要整理：\n\n- sh600519 收盘价 1453\n- 关注成交量变化与资金流方向',
          reasoning: '先核对盘面事实。', tools: [{ name: 'get_stock_brief', ms: 128, truncated: true, rawChars: 9800 }],
          streaming: false, error: '输出达到上限而被截断（可调高最大输出或点击「继续生成」）。', truncated: true,
        },
      ],
    },
  },
};
const CFG_SEED = {
  preset: 'openai', protocol: 'openai-chat', baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-qa', model: 'gpt-4.1', includeScreen: false, includeImage: false,
  enableTools: false, thinkingEffort: 'auto', maxTokens: 8192, tokenBudget: 16000,
};

async function loadScenario({ width, height, mobile, theme, name }) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
  if (mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  else await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Page.navigate', { url: srv.url + '/index.html' });
  await sleep(900);
  await evaluate(`(() => {
    localStorage.setItem('gfd_settings', JSON.stringify({ theme: ${JSON.stringify(theme)} }));
    localStorage.setItem('gfd_aiCfgV1', JSON.stringify(${JSON.stringify(CFG_SEED)}));
    localStorage.setItem('gfd_aiSessionsV1', JSON.stringify(${JSON.stringify(SESSION_SEED)}));
    return true;
  })()`);
  await send('Page.reload');
  await sleep(1200);
  await waitFor('typeof window.AiDrawer === "object" && window.AiDrawer && typeof window.AiDrawer.open === "function"');
  await evaluate('document.documentElement.setAttribute("data-theme", ' + JSON.stringify(theme) + '); window.AiDrawer.open({}); true');
  await sleep(500);
  return evaluate(`(() => {
    const drawer = document.querySelector('#aiDrawer');
    if (!drawer) return { missing: true };
    const dr = drawer.getBoundingClientRect();
    const opts = document.querySelector('.ai-ctx-opts');
    const children = Array.from(opts.children).map((el) => el.getBoundingClientRect());
    const tops = children.map((r) => Math.round(r.top));
    const oneRow = tops.length > 0 && (Math.max(...tops) - Math.min(...tops) <= 4);
    const optsRect = opts.getBoundingClientRect();
    const optsOverflow = opts.scrollWidth > opts.clientWidth + 1;
    const sessRow = document.querySelector('.ai-sess-row');
    const sr = sessRow.getBoundingClientRect();
    const sel = document.querySelector('#aiSessSelect');
    const selr = sel.getBoundingClientRect();
    const cont = document.querySelector('.ai-cont-btn');
    const list = document.querySelector('#aiList');
    const lr = list.getBoundingClientRect();
    let contInfo = null;
    if (cont) {
      const cr = cont.getBoundingClientRect();
      contInfo = {
        text: cont.textContent,
        visible: cr.width > 0 && cr.height > 0,
        withinDrawer: cr.left >= dr.left - 1 && cr.right <= dr.right + 1 && cr.top >= dr.top - 1 && cr.bottom <= dr.bottom + 1,
        withinList: cr.top >= lr.top - 1 && cr.bottom <= lr.bottom + 1,
        rect: { l: Math.round(cr.left), t: Math.round(cr.top), r: Math.round(cr.right), b: Math.round(cr.bottom) },
      };
    }
    const overflowX = Math.max(0, document.documentElement.scrollWidth - window.innerWidth, document.body.scrollWidth - window.innerWidth);
    const meter = document.querySelector('#aiTokenMeter');
    return {
      theme: document.documentElement.dataset.theme,
      drawer: { left: Math.round(dr.left), right: Math.round(dr.right), top: Math.round(dr.top), bottom: Math.round(dr.bottom), width: Math.round(dr.width), height: Math.round(dr.height) },
      viewport: { w: window.innerWidth, h: window.innerHeight },
      oneRow, tops, optsOverflow,
      sessRow: { withinDrawer: sr.left >= dr.left - 1 && sr.right <= dr.right + 1, height: Math.round(sr.height) },
      selectWidth: Math.round(selr.width),
      selectVisible: selr.width > 60 && selr.height > 0,
      contInfo,
      overflowX,
      meter: meter ? { text: meter.textContent, title: meter.title } : null,
    };
  })()`);
}

async function capture(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const out = path.join(QA_DIR, name);
  fs.writeFileSync(out, Buffer.from(data, 'base64'));
  console.log('  saved ' + path.relative(ROOT, out) + ' (' + fs.statSync(out).size + ' bytes)');
}

try {
  console.log('◆ ai-harness-qa.mjs（无头 Edge）');
  errors.length = 0;
  console.log('\n[1] 1440×900 深色（nexus）');
  const dark = await loadScenario({ width: 1440, height: 900, mobile: false, theme: 'nexus', name: 'dark' });
  check('drawer 渲染成功', !dark.missing);
  check('.ai-ctx-opts 单行排布', dark.oneRow, 'tops=' + JSON.stringify(dark.tops));
  check('.ai-ctx-opts 无横向溢出', !dark.optsOverflow);
  check('.ai-sess-row 在浮窗内', dark.sessRow.withinDrawer);
  check('#aiSessSelect 可见', dark.selectVisible, 'width=' + dark.selectWidth);
  check('「继续生成」按钮可见且不裁切', !!(dark.contInfo && dark.contInfo.visible && dark.contInfo.withinDrawer && dark.contInfo.withinList), JSON.stringify(dark.contInfo));
  check('overflowX = 0', dark.overflowX === 0, 'overflowX=' + dark.overflowX);
  check('真实 token 仪表（无 ~ 前缀 + title 含实测）', !!(dark.meter && !dark.meter.text.startsWith('~') && dark.meter.title.includes('实测输入')), JSON.stringify(dark.meter));
  const meterTail = await evaluate(`(() => {
    const raw = JSON.parse(localStorage.getItem('gfd_aiSessionsV1') || '{}');
    const rec = raw && raw.byId && raw.byId[raw.activeId];
    const H = window.AiHarness;
    const el = document.querySelector('#aiTokenMeter');
    if (!rec || !rec.lastUsage || !H || !el) return null;
    const tail = H.estimateTokens((rec.messages || []).slice(rec.lastUsageMsgCount), '', []);
    return { expected: ((rec.lastUsage.totalInputTokens + tail) / 1000).toFixed(1) + 'k', text: el.textContent, title: el.title, tail };
  })()`);
  check('token 仪表叠加 lastUsage 尾部估算', !!(meterTail && meterTail.tail > 0 && meterTail.text.startsWith(meterTail.expected) && meterTail.title.includes('含尾部 +')), JSON.stringify(meterTail));

  const before = await evaluate('document.querySelector("#aiThinkQuick").value');
  const beforeFull = await evaluate('document.querySelector("#aiCfgThink").value');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 1, key: 't', code: 'KeyT', windowsVirtualKeyCode: 84, nativeVirtualKeyCode: 84 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 1, key: 't', code: 'KeyT', windowsVirtualKeyCode: 84, nativeVirtualKeyCode: 84 });
  await sleep(150);
  const after1 = await evaluate('(() => { const raw = JSON.parse(localStorage.getItem("gfd_aiCfgV1")||"{}"); return { cfg: raw.thinkingEffort, quick: document.querySelector("#aiThinkQuick").value, full: document.querySelector("#aiCfgThink").value }; })()');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 1, key: 't', code: 'KeyT', windowsVirtualKeyCode: 84, nativeVirtualKeyCode: 84 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 1, key: 't', code: 'KeyT', windowsVirtualKeyCode: 84, nativeVirtualKeyCode: 84 });
  await sleep(150);
  const after2 = await evaluate('(() => { const raw = JSON.parse(localStorage.getItem("gfd_aiCfgV1")||"{}"); return { cfg: raw.thinkingEffort, quick: document.querySelector("#aiThinkQuick").value, full: document.querySelector("#aiCfgThink").value }; })()');
  check('Alt+T 第一次循环 auto → low 且两处同步', before === 'auto' && beforeFull === 'auto' && after1.cfg === 'low' && after1.quick === 'low' && after1.full === 'low', JSON.stringify({ before, beforeFull, after1 }));
  check('Alt+T 第二次循环 low → medium 且两处同步', after2.cfg === 'medium' && after2.quick === 'medium' && after2.full === 'medium', JSON.stringify(after2));
  await capture('ai-harness-dark-1440.png');
  await evaluate('document.querySelector(\'[data-aiaction="clear"]\').click(); true');
  await sleep(200);
  const clearedTitle = await evaluate('(() => { const sel = document.querySelector("#aiSessSelect"); return sel && sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].textContent : ""; })()');
  check('清空会话后下拉标题重置为「新对话」', clearedTitle === '新对话', JSON.stringify(clearedTitle));
  check('深色场景与清空操作 0 JS 异常', errors.length === 0, errors.join(' | '));

  errors.length = 0;
  console.log('\n[2] 1440×900 日光（daylight）');
  const day = await loadScenario({ width: 1440, height: 900, mobile: false, theme: 'daylight', name: 'daylight' });
  check('theme = daylight', day.theme === 'daylight', String(day.theme));
  check('.ai-ctx-opts 单行排布', day.oneRow, 'tops=' + JSON.stringify(day.tops));
  check('.ai-ctx-opts 无横向溢出', !day.optsOverflow);
  check('.ai-sess-row 在浮窗内', day.sessRow.withinDrawer);
  check('「继续生成」按钮不裁切', !!(day.contInfo && day.contInfo.visible && day.contInfo.withinDrawer && day.contInfo.withinList), JSON.stringify(day.contInfo));
  check('overflowX = 0', day.overflowX === 0, 'overflowX=' + day.overflowX);
  check('日光场景 0 JS 异常', errors.length === 0, errors.join(' | '));
  await capture('ai-harness-daylight-1440.png');

  errors.length = 0;
  console.log('\n[3] 390×844 移动端底栏（深色）');
  const mob = await loadScenario({ width: 390, height: 844, mobile: true, theme: 'nexus', name: 'mobile' });
  check('drawer 渲染成功', !mob.missing);
  check('移动端底栏贴底左 0 右 0', mob.drawer.left <= 1 && mob.drawer.right >= 389 && Math.abs(mob.drawer.bottom - 844) <= 1, JSON.stringify(mob.drawer));
  check('.ai-ctx-opts 单行排布', mob.oneRow, 'tops=' + JSON.stringify(mob.tops));
  check('.ai-ctx-opts 无横向溢出', !mob.optsOverflow);
  check('.ai-sess-row 在浮窗内', mob.sessRow.withinDrawer);
  check('「继续生成」按钮不裁切', !!(mob.contInfo && mob.contInfo.visible && mob.contInfo.withinDrawer && mob.contInfo.withinList), JSON.stringify(mob.contInfo));
  check('overflowX = 0', mob.overflowX === 0, 'overflowX=' + mob.overflowX);
  check('移动端场景 0 JS 异常', errors.length === 0, errors.join(' | '));
  await capture('ai-harness-mobile-390.png');

  await send('Emulation.setDeviceMetricsOverride', { width: 350, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(250);
  const narrow = await evaluate(`(() => {
    const opts = document.querySelector('.ai-ctx-opts');
    const dr = document.querySelector('#aiDrawer').getBoundingClientRect();
    const children = Array.from(opts.children).map((el) => el.getBoundingClientRect());
    const tops = Array.from(new Set(children.map((r) => Math.round(r.top))));
    return {
      wrap: getComputedStyle(opts).flexWrap,
      overflow: opts.scrollWidth > opts.clientWidth + 1,
      overflowX: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      allInside: children.every((r) => r.right <= dr.right + 1 && r.left >= dr.left - 1),
      rows: tops.length,
      drawerRight: Math.round(dr.right),
      w: window.innerWidth,
    };
  })()`);
  check('350px 超窄屏 .ai-ctx-opts 折行且无溢出', narrow.wrap === 'wrap' && !narrow.overflow && narrow.overflowX === 0 && narrow.allInside && narrow.rows >= 2, JSON.stringify(narrow));

  console.log('\n' + (failures.length ? '✗ 未通过项：\n  - ' + failures.join('\n  - ') : '✓ 全部核验通过（0 异常 / 0 横向溢出 / 布局与快捷键通过）'));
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
