#!/usr/bin/env node
/* record-demo.mjs —— 新版主页 Demo 录制器（零第三方依赖，Node 22+ 自带 WebSocket）
 *
 * 产物：docs/demo/openfinlens-demo.mp4 / docs/demo/openfinlens-demo.gif
 * 方式：
 *   · 用 scripts/serve.mjs 的 startServer({ port: 0 }) 起临时本地服务（结束即关，不留子进程）
 *   · 本机 Playwright Chromium（或 CHROME/Edge）无头 1440×900 + CDP；不用 _qa/shot.mjs 的 --disable-gpu，
 *     不开 prefers-reduced-motion（动画由虚拟时钟逐帧推进，截图逼帧，避免「无头不产帧」）
 *   · DOM 事件用真实 CDP 鼠标/键盘；每帧 Page.captureScreenshot 出 PNG，ffmpeg 合成 H.264 + AAC
 *   · 音轨复用旧 MP4（先备份抽取），按 31.4s 无缝续接并 -16 LUFS 归一；GIF 由新 MP4 转出
 *
 * 用法：
 *   node _qa/record-demo.mjs                 # 全流程（录 8 场 → 编码 → GIF）
 *   node _qa/record-demo.mjs --only=s5 --keep-work --skip-encode   # 只录某场调试
 *   node _qa/record-demo.mjs --assemble --keep-work                # 用已有帧合成
 *   node _qa/record-demo.mjs --keep-work     # 保留 _qa/.demo-work 供人工复核
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const QA_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(QA_DIR, '..');
const DEMO_DIR = path.join(ROOT, 'docs', 'demo');
const MP4_OUT = path.join(DEMO_DIR, 'openfinlens-demo.mp4');
const GIF_OUT = path.join(DEMO_DIR, 'openfinlens-demo.gif');

const FPS = 30;
const XFADE = 0.2;                 // 场间叠化（秒），片尾不带尾巴；总长 = 各场 seconds 之和
const SCENES = [
  { key: 's0', seconds: 2.0 },
  { key: 's1', seconds: 5.2 },
  { key: 's2', seconds: 5.0 },
  { key: 's3', seconds: 4.2 },
  { key: 's4', seconds: 4.8 },
  { key: 's5', seconds: 5.4 },
  { key: 's6', seconds: 3.5 },
  { key: 's7', seconds: 1.3 },
];
const TOTAL_SECONDS = SCENES.reduce((a, s) => a + s.seconds, 0); // 31.4

const args = {};
for (const a of process.argv.slice(2)) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (m) args[m[1]] = m[2] === undefined ? true : m[2];
}
const ONLY = args.only ? String(args.only).split(',').map((s) => s.trim()).filter(Boolean) : null;
const KEEP_WORK = !!args['keep-work'] || !!args.work;
const SKIP_ENCODE = !!args['skip-encode'];
const ASSEMBLE_ONLY = !!args.assemble;
const WORK = path.resolve(String(args.work || path.join(QA_DIR, '.demo-work')));
const FRAMES_DIR = path.join(WORK, 'frames');
const CLIPS_DIR = path.join(WORK, 'clips');
const PROFILE_DIR = path.join(WORK, 'profile');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function log(...a) { console.log(...a); }
function ok(msg) { console.log('  ✓ ' + msg); }
function info(msg) { console.log('  · ' + msg); }

/* ============================== 虚拟时钟 / 帧步进注入 ============================== */
const VCLOCK = String.raw`(() => {
  if (window.__V) return;
  const V = { now: 0, raf: [], seq: 1, timers: [], timersOn: false, timerSeq: 9000000, errors: [], realTimers: new Map(), realIntervals: new Map() };
  const realSetTimeout = window.setTimeout.bind(window);
  const realClearTimeout = window.clearTimeout.bind(window);
  const realSetInterval = window.setInterval.bind(window);
  const realClearInterval = window.clearInterval.bind(window);
  window.requestAnimationFrame = (cb) => { const id = V.seq++; V.raf.push({ id, cb }); return id; };
  window.cancelAnimationFrame = (id) => { V.raf = V.raf.filter((x) => x.id !== id); };
  try { Object.defineProperty(performance, 'now', { value: () => V.now, configurable: true }); } catch (e) {}
  function callTimer(fn, args) {
    if (typeof fn === 'function') fn.apply(null, args);
    else if (typeof fn === 'string') (0, eval)(fn);
  }
  window.setTimeout = function (fn, ms) {
    const args = Array.prototype.slice.call(arguments, 2);
    if (!V.timersOn) {
      let nid = 0;
      nid = realSetTimeout(function () { V.realTimers.delete(nid); try { callTimer(fn, args); } catch (e) { V.errors.push('real timer: ' + String(e && e.stack || e)); } }, ms);
      V.realTimers.set(nid, true);
      return nid;
    }
    const id = V.timerSeq++;
    V.timers.push({ id, due: V.now + Math.max(0, Number(ms) || 0), fn, args, interval: null });
    return id;
  };
  window.clearTimeout = function (id) {
    const i = V.timers.findIndex((t) => t.id === id);
    if (i >= 0) { V.timers.splice(i, 1); return; }
    V.realTimers.delete(id);
    return realClearTimeout(id);
  };
  window.setInterval = function (fn, ms) {
    const args = Array.prototype.slice.call(arguments, 2);
    if (!V.timersOn) {
      const nid = realSetInterval(function () { try { callTimer(fn, args); } catch (e) { V.errors.push('real interval: ' + String(e && e.stack || e)); } }, ms);
      V.realIntervals.set(nid, true);
      return nid;
    }
    const id = V.timerSeq++;
    const delay = Math.max(1, Number(ms) || 0);
    V.timers.push({ id, due: V.now + delay, fn, args, interval: delay });
    return id;
  };
  window.clearInterval = function (id) {
    const i = V.timers.findIndex((t) => t.id === id);
    if (i >= 0) { V.timers.splice(i, 1); return; }
    V.realIntervals.delete(id);
    return realClearInterval(id);
  };
  try {
    const st = document.createElement('style');
    st.id = '__V_pause';
    st.textContent = '*,*::before,*::after{animation-play-state:paused !important;}';
    const add = () => {
      const host = document.head || document.documentElement;
      if (host && !document.getElementById('__V_pause')) host.appendChild(st);
    };
    add();
    if (!document.getElementById('__V_pause')) {
      const mo = new MutationObserver(() => { add(); if (document.getElementById('__V_pause')) mo.disconnect(); });
      mo.observe(document, { childList: true, subtree: true });
    }
  } catch (e) {}
  function runAnimations(dt) {
    const list = document.getAnimations ? document.getAnimations() : [];
    for (const a of list) {
      try {
        if (a.playState === 'idle') continue;
        a.pause();
        const timing = a.effect && a.effect.getTiming ? a.effect.getTiming() : null;
        const ct = a.currentTime;
        let next = (ct == null ? 0 : ct) + dt;
        if (timing && isFinite(timing.iterations) && typeof a.effect.getComputedTiming === 'function') {
          const end = a.effect.getComputedTiming().endTime;
          if (typeof end === 'number' && isFinite(end) && next > end) next = end;
        }
        a.currentTime = next;
      } catch (e) {}
    }
  }
  function freeze() {
    const list = document.getAnimations ? document.getAnimations() : [];
    for (const a of list) { try { if (a.playState !== 'idle') a.pause(); } catch (e) {} }
  }
  function step(dt) {
    V.now += dt;
    let guard = 0;
    while (guard++ < 400) {
      const due = V.timers.filter((t) => t.due <= V.now + 0.001).sort((a, b) => a.due - b.due || a.id - b.id);
      if (!due.length) break;
      const t = due[0];
      if (t.interval != null) t.due += t.interval;
      else { const ix = V.timers.indexOf(t); if (ix >= 0) V.timers.splice(ix, 1); }
      try {
        if (typeof t.fn === 'function') t.fn.apply(null, t.args);
        else if (typeof t.fn === 'string') (0, eval)(t.fn);
      } catch (e) { V.errors.push('timer: ' + String(e && e.stack || e)); }
    }
    const q = V.raf; V.raf = [];
    for (const it of q) { try { it.cb(V.now); } catch (e) { V.errors.push(String(e && e.stack || e)); } }
    runAnimations(dt);
  }
  window.__V = {
    get now() { return V.now; },
    get errors() { return V.errors; },
    get timersOn() { return V.timersOn; },
    begin() {
      for (const id of Array.from(V.realTimers.keys())) realClearTimeout(id);
      for (const id of Array.from(V.realIntervals.keys())) realClearInterval(id);
      V.realTimers.clear(); V.realIntervals.clear(); V.timersOn = true; V.timers = [];
    },
    stop() { V.timersOn = false; V.timers = []; V.raf = []; },
    step(dt) { step(dt); },
    freeze() { freeze(); },
    advance(ms, n) { const k = Math.max(1, n || 1); for (let i = 0; i < k; i++) step(ms / k); freeze(); },
  };
})();`;

/* ============================== 叠加层（字幕条 / 水印 / 演示角标 / 指针 / 点击环） ============================== */
const OVERLAY_CSS = [
  '#demoOverlay{position:fixed;inset:0;z-index:2147483000;pointer-events:none;font-family:"Segoe UI","Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif;}',
  'html,html *{scroll-behavior:auto!important;}',
  '#demoCap{position:fixed;left:26px;bottom:22px;max-width:calc(100vw - 372px);min-height:56px;display:flex;align-items:center;gap:14px;padding:11px 22px 11px 18px;background:rgba(13,13,13,.94);border:1px solid rgba(255,255,255,.13);border-left:3px solid #F0A500;border-radius:4px;box-sizing:border-box;}',
  '#demoCap[hidden]{display:none!important;}',
  '#demoCapIdx{flex:none;font:700 14px/1 Consolas,"SFMono-Regular",Menlo,monospace;color:#F0A500;letter-spacing:.08em;padding-top:2px;}',
  '#demoCapTxt{font-size:19px;line-height:1.42;font-weight:600;color:#F2F1EE;letter-spacing:.01em;}',
  '#demoWm{position:fixed;right:26px;bottom:28px;padding:7px 11px;background:rgba(13,13,13,.9);border:1px solid rgba(255,255,255,.11);border-radius:2px;font-size:12px;line-height:1;color:rgba(242,241,238,.66);letter-spacing:.02em;white-space:nowrap;}',
  '#demoWm b{color:#F2F1EE;font-weight:600;}',
  '#demoWm[hidden]{display:none!important;}',
  '#demoBadge{position:fixed;top:107px;right:26px;display:flex;align-items:center;gap:8px;padding:7px 12px;background:#141414;border:1px solid rgba(240,165,0,.62);border-radius:2px;font-size:13px;line-height:1;font-weight:600;color:#F0A500;letter-spacing:.03em;white-space:nowrap;}',
  '#demoBadge[hidden]{display:none!important;}',
  '#demoBadge:before{content:"";width:6px;height:6px;background:#F0A500;display:inline-block;flex:none;}',
  '#demoCursor{position:fixed;left:0;top:0;width:22px;height:26px;z-index:2147483100;pointer-events:none;display:none;will-change:transform;}',
  '#demoCursor svg{display:block;width:22px;height:26px;}',
  '#demoRipple{position:fixed;left:0;top:0;width:34px;height:34px;margin-left:-17px;margin-top:-17px;border:2px solid #F0A500;border-radius:50%;z-index:2147483090;pointer-events:none;opacity:0;will-change:transform,opacity;}',
].join('\n');

const OVERLAY_HTML = [
  '<div id="demoCap" hidden><span id="demoCapIdx"></span><span id="demoCapTxt"></span></div>',
  '<div id="demoWm" hidden><b>OpenFinLens</b> · 5777-wq.github.io/openfinlens/</div>',
  '<div id="demoBadge" hidden></div>',
  '<div id="demoCursor"><svg viewBox="0 0 22 26" aria-hidden="true"><path d="M3 2 L3 20 L7.8 15.8 L10.8 23.2 L14 21.8 L11 14.8 L17.6 14.6 Z" fill="#F2F1EE" stroke="#0D0D0D" stroke-width="1.8" stroke-linejoin="round"/></svg></div>',
  '<div id="demoRipple"></div>',
].join('');

const OVERLAY_RUNTIME = String.raw`(() => {
  if (window.__D) return;
  const S = { captions: [], badge: null, watermark: true, tweens: [], pulses: [], log: [] };
  const $ = (id) => document.getElementById(id);
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const eases = {
    linear: (t) => t,
    outCubic: (t) => 1 - Math.pow(1 - t, 3),
    inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    outQuint: (t) => 1 - Math.pow(1 - t, 5),
  };
  function apply(t) {
    const capEl = $('demoCap'), idxEl = $('demoCapIdx'), txtEl = $('demoCapTxt');
    const wmEl = $('demoWm'), bdEl = $('demoBadge'), rip = $('demoRipple');
    if (!capEl) return;
    let cap = null;
    for (let i = 0; i < S.captions.length; i++) {
      const c = S.captions[i];
      if (c.t0 <= t && t < c.t1) cap = c;
    }
    if (cap) {
      capEl.hidden = false;
      if (idxEl.textContent !== cap.idx) idxEl.textContent = cap.idx;
      if (txtEl.textContent !== cap.text) txtEl.textContent = cap.text;
    } else capEl.hidden = true;
    if (S.badge && t >= S.badge.t0 && t < S.badge.t1) {
      bdEl.hidden = false;
      if (bdEl.textContent !== S.badge.text) bdEl.textContent = S.badge.text;
    } else bdEl.hidden = true;
    if (wmEl) wmEl.hidden = !S.watermark;
    for (let i = 0; i < S.tweens.length; i++) {
      const tw = S.tweens[i];
      if (t < tw.t0) continue;
      let node = null, cur;
      if (tw.kind === 'el') { node = document.querySelector(tw.sel); if (!node) continue; cur = node.scrollTop; }
      else cur = window.scrollY;
      let from = tw.from;
      if (from === null || from === undefined) { if (tw._autoFrom === undefined) tw._autoFrom = cur; from = tw._autoFrom; }
      const p0 = clamp01((t - tw.t0) / Math.max(1, tw.t1 - tw.t0));
      const p = (eases[tw.ease] || eases.inOutCubic)(p0);
      const v = from + (tw.to - from) * p;
      if (tw.kind === 'el') node.scrollTop = v; else window.scrollTo(0, v);
    }
    if (rip) {
      for (let i = S.pulses.length - 1; i >= 0; i--) if ((t - S.pulses[i].t0) / S.pulses[i].dur >= 1) S.pulses.splice(i, 1);
      const lp = S.pulses[S.pulses.length - 1];
      if (lp) {
        const k = Math.max(0, (t - lp.t0) / lp.dur);
        rip.style.left = lp.x + 'px'; rip.style.top = lp.y + 'px';
        rip.style.opacity = ((1 - k) * 0.85).toFixed(3);
        rip.style.transform = 'scale(' + (0.35 + k * 0.95).toFixed(3) + ')';
      } else rip.style.opacity = '0';
    }
  }
  window.__D = {
    state: S,
    set(cfg) {
      S.captions = (cfg.captions || []).slice();
      S.badge = cfg.badge || null;
      S.watermark = cfg.watermark !== false;
      S.tweens = []; S.pulses = [];
      const cur = $('demoCursor'); if (cur) cur.style.display = 'none';
      const rip = $('demoRipple'); if (rip) rip.style.opacity = '0';
      apply(-1);
    },
    clearTweens() { S.tweens = []; },
    scrollWin(from, to, t0, t1, ease) { S.tweens.push({ kind: 'win', from, to, t0, t1, ease: ease || 'inOutCubic' }); },
    scrollEl(sel, from, to, t0, t1, ease) { S.tweens.push({ kind: 'el', sel, from, to, t0, t1, ease: ease || 'inOutCubic' }); },
    cursor(x, y, show) {
      const c = $('demoCursor');
      if (!c) return;
      if (show === false) { c.style.display = 'none'; return; }
      c.style.display = 'block';
      c.style.transform = 'translate3d(' + Number(x).toFixed(2) + 'px,' + Number(y).toFixed(2) + 'px,0)';
    },
    pulse(x, y, t0, dur) { S.pulses.push({ x: x, y: y, t0: t0, dur: dur || 300 }); },
    log(m) { S.log.push(String(m)); },
    apply,
  };
  window.__D.apply(-1);
})();`;

function overlayInstallExpr(cfg) {
  return `(() => {
    if (!document.getElementById('demoOverlayStyle')) {
      const st = document.createElement('style'); st.id = 'demoOverlayStyle';
      st.textContent = ${JSON.stringify(OVERLAY_CSS)};
      (document.head || document.documentElement).appendChild(st);
    }
    if (!document.getElementById('demoOverlay')) {
      const wrap = document.createElement('div'); wrap.id = 'demoOverlay';
      wrap.innerHTML = ${JSON.stringify(OVERLAY_HTML)};
      document.body.appendChild(wrap);
    }
    ${OVERLAY_RUNTIME}
    window.__D.set(${JSON.stringify(cfg || {})});
    return true;
  })()`;
}

/* ============================== 品牌卡（片头/片尾） ============================== */
function buildBrandHtml(mode, logoSvg) {
  if (mode === 'intro') {
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><style>
html,body{margin:0;width:1440px;height:900px;overflow:hidden;background:#0D0D0D;}
body{font-family:"Segoe UI","Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif;color:#F2F1EE;position:relative;}
.glow{position:absolute;left:50%;top:456px;width:1120px;height:1120px;border-radius:50%;background:radial-gradient(circle, rgba(240,165,0,.50) 0%, rgba(240,165,0,.25) 24%, rgba(240,165,0,.085) 45%, rgba(240,165,0,0) 68%);transform:translate(-50%,-50%);opacity:0;will-change:opacity,transform;}
.grid{position:absolute;inset:0;background-image:linear-gradient(rgba(255,255,255,.028) 1px, transparent 1px),linear-gradient(90deg, rgba(255,255,255,.028) 1px, transparent 1px);background-size:72px 72px;-webkit-mask-image:radial-gradient(ellipse 60% 62% at 50% 51%, rgba(0,0,0,.95) 0%, rgba(0,0,0,.35) 55%, transparent 100%);mask-image:radial-gradient(ellipse 60% 62% at 50% 51%, rgba(0,0,0,.95) 0%, rgba(0,0,0,.35) 55%, transparent 100%);}
.vignette{position:absolute;inset:0;background:radial-gradient(ellipse at center, rgba(0,0,0,0) 42%, rgba(0,0,0,.55) 100%);}
.core{position:absolute;left:50%;top:448px;transform:translate(-50%,-50%);display:flex;flex-direction:column;align-items:center;text-align:center;width:1100px;}
.logo{width:172px;height:172px;margin-bottom:30px;opacity:0;transform-origin:center center;will-change:transform,opacity;}
.logo svg{display:block;width:100%;height:100%;}
.title{font-size:76px;font-weight:700;line-height:1;letter-spacing:.005em;opacity:0;will-change:transform,opacity;}
.title .w{color:#F2F1EE;} .title .a{color:#F0A500;}
.rule{width:64px;height:2px;background:#F0A500;margin-top:28px;opacity:0;transform-origin:center center;}
.tag{font-size:29px;line-height:1.3;font-weight:500;color:#F2F1EE;letter-spacing:.075em;margin-top:20px;opacity:0;will-change:transform,opacity;}
.meta{font-size:15px;line-height:1.4;color:#A6A6A6;letter-spacing:.17em;margin-top:17px;opacity:0;will-change:transform,opacity;}
.corner{position:absolute;top:30px;font:600 12px/1 Consolas,"SFMono-Regular",Menlo,monospace;letter-spacing:.14em;color:rgba(242,241,238,.46);}
.corner.tl{left:34px;} .corner.tr{right:34px;color:rgba(240,165,0,.72);}
.wm{position:absolute;right:32px;bottom:26px;font-size:12px;line-height:1;letter-spacing:.03em;color:rgba(242,241,238,.46);}
.wm b{color:rgba(242,241,238,.72);font-weight:600;}
.blackout{position:absolute;inset:0;background:#0D0D0D;opacity:0;pointer-events:none;}
</style></head><body data-mode="intro">
<div class="glow" id="glow"></div>
<div class="grid"></div>
<div class="vignette"></div>
<div class="corner tl">OPENFINLENS / SOURCE-AVAILABLE TERMINAL</div>
<div class="corner tr">GLOBAL MARKET TERMINAL</div>
<div class="core">
  <div class="logo" id="logoWrap">${logoSvg}</div>
  <div class="title" id="l0"><span class="w">Open</span><span class="a">FinLens</span></div>
  <div class="rule" id="rule"></div>
  <div class="tag" id="l1">一块屏幕，读完全球市场</div>
  <div class="meta" id="l2">A股 · 港股 · 美股 · 加密 · 全球事件 · 宏观</div>
</div>
<div class="wm"><b>OpenFinLens</b> · 5777-wq.github.io/openfinlens/</div>
<div class="blackout" id="blackout"></div>
</body></html>`;
  }
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><style>
html,body{margin:0;width:1440px;height:900px;overflow:hidden;background:#0D0D0D;}
body{font-family:"Segoe UI","Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif;color:#F2F1EE;position:relative;}
.glow{position:absolute;left:50%;top:452px;width:1080px;height:1080px;border-radius:50%;background:radial-gradient(circle, rgba(240,165,0,.46) 0%, rgba(240,165,0,.22) 24%, rgba(240,165,0,.075) 46%, rgba(240,165,0,0) 68%);transform:translate(-50%,-50%);opacity:.94;will-change:opacity,transform;}
.grid{position:absolute;inset:0;background-image:linear-gradient(rgba(255,255,255,.028) 1px, transparent 1px),linear-gradient(90deg, rgba(255,255,255,.028) 1px, transparent 1px);background-size:72px 72px;-webkit-mask-image:radial-gradient(ellipse 60% 62% at 50% 51%, rgba(0,0,0,.95) 0%, rgba(0,0,0,.35) 55%, transparent 100%);mask-image:radial-gradient(ellipse 60% 62% at 50% 51%, rgba(0,0,0,.95) 0%, rgba(0,0,0,.35) 55%, transparent 100%);}
.vignette{position:absolute;inset:0;background:radial-gradient(ellipse at center, rgba(0,0,0,0) 42%, rgba(0,0,0,.55) 100%);}
.core{position:absolute;left:50%;top:446px;transform:translate(-50%,-50%);display:flex;flex-direction:column;align-items:center;text-align:center;width:1160px;}
.logo{width:132px;height:132px;margin-bottom:26px;transform-origin:center center;will-change:transform,opacity;}
.logo svg{display:block;width:100%;height:100%;}
.title{font-size:68px;font-weight:700;line-height:1;letter-spacing:.005em;opacity:0;will-change:transform,opacity;}
.title .w{color:#F2F1EE;} .title .a{color:#F0A500;}
.rule{width:56px;height:2px;background:#F0A500;margin-top:24px;opacity:0;transform-origin:center center;}
.url{font:600 23px/1.3 Consolas,"SFMono-Regular",Menlo,"Microsoft YaHei",monospace;color:#F0A500;letter-spacing:.01em;margin-top:20px;opacity:0;will-change:transform,opacity;}
.meta{font-size:20px;line-height:1.4;font-weight:500;color:#F2F1EE;letter-spacing:.08em;margin-top:16px;opacity:0;will-change:transform,opacity;}
.copy{font-size:14px;line-height:1.4;color:#A6A6A6;letter-spacing:.06em;margin-top:18px;opacity:0;will-change:transform,opacity;}
.corner{position:absolute;top:30px;font:600 12px/1 Consolas,"SFMono-Regular",Menlo,monospace;letter-spacing:.14em;color:rgba(242,241,238,.46);}
.corner.tl{left:34px;} .corner.tr{right:34px;color:rgba(240,165,0,.72);}
.blackout{position:absolute;inset:0;background:#0D0D0D;opacity:0;pointer-events:none;}
</style></head><body data-mode="outro">
<div class="glow" id="glow"></div>
<div class="grid"></div>
<div class="vignette"></div>
<div class="corner tl">OPENFINLENS / SOURCE-AVAILABLE TERMINAL</div>
<div class="corner tr">GLOBAL MARKET TERMINAL</div>
<div class="core">
  <div class="logo" id="logoWrap">${logoSvg}</div>
  <div class="title" id="l0"><span class="w">Open</span><span class="a">FinLens</span></div>
  <div class="rule" id="rule"></div>
  <div class="url" id="l1">5777-wq.github.io/openfinlens/</div>
  <div class="meta" id="l2">纯前端 · 0 运行时依赖 · 23 只读 MCP 工具 · 离线壳</div>
  <div class="copy" id="l3">© OpenFinLens · MITNC-1.0 · github.com/5777-wq/openfinlens</div>
</div>
<div class="blackout" id="blackout"></div>
</body></html>`;
}


const BRAND_RUNTIME = String.raw`(() => {
  const $ = (id) => document.getElementById(id);
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const eo = (t) => 1 - Math.pow(1 - clamp01(t), 3);
  const eio = (t) => { t = clamp01(t); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
  const eo5 = (t) => 1 - Math.pow(1 - clamp01(t), 5);
  function line(id, t, t0, t1, dy, fn) {
    const el = $(id); if (!el) return;
    const p = (fn || eo)((t - t0) / (t1 - t0));
    el.style.opacity = p.toFixed(4);
    el.style.transform = 'translate3d(0,' + (dy * (1 - p)).toFixed(2) + 'px,0)';
  }
  function intro(t) {
    const glowIn = eo(t / 500);
    const con = eio((t - 1700) / 300);
    const glow = $('glow');
    glow.style.opacity = (glowIn * (1 - 0.36 * con)).toFixed(4);
    glow.style.transform = 'translate(-50%,-50%) scale(' + (0.70 + 0.30 * glowIn - 0.20 * con).toFixed(4) + ')';
    const logo = $('logoWrap');
    logo.style.opacity = clamp01(t / 320).toFixed(4);
    logo.style.transform = 'scale(' + (1 + 0.06 * eio((t - 300) / 900)).toFixed(4) + ')';
    line('l0', t, 500, 950, 18, eo5);
    const rp = eio((t - 860) / 490);
    const rule = $('rule');
    rule.style.opacity = clamp01((t - 860) / 180).toFixed(4);
    rule.style.transform = 'scaleX(' + rp.toFixed(4) + ')';
    line('l1', t, 900, 1400, 16, eo);
    line('l2', t, 1300, 1700, 14, eo);
    $('blackout').style.opacity = '0';
  }
  function outro(t) {
    const glow = $('glow');
    glow.style.opacity = (0.94 - 0.10 * clamp01(t / 1300)).toFixed(4);
    glow.style.transform = 'translate(-50%,-50%) scale(' + (0.95 + 0.05 * eo(t / 420)).toFixed(4) + ')';
    const logo = $('logoWrap');
    logo.style.transform = 'scale(' + (1.04 - 0.04 * eo(t / 360)).toFixed(4) + ')';
    logo.style.opacity = clamp01(t / 140).toFixed(4);
    line('l0', t, 100, 420, 16, eo5);
    const rp = eio((t - 330) / 400);
    const rule = $('rule');
    rule.style.opacity = clamp01((t - 330) / 150).toFixed(4);
    rule.style.transform = 'scaleX(' + rp.toFixed(4) + ')';
    line('l1', t, 330, 700, 14, eo);
    line('l2', t, 560, 900, 14, eo);
    line('l3', t, 790, 1100, 12, eo);
    $('blackout').style.opacity = eio((t - 1120) / 160).toFixed(4);
  }
  window.__B = { render(t) { if (document.body.dataset.mode === 'intro') intro(t); else outro(t); } };
})();`;

/* ============================== CDP 驱动 ============================== */
const screen = { srv: null, chrome: null, ws: null, paused: false };

function findBrowser() {
  const candidates = [
    process.env.CHROME,
    'C:/Users/WangQ/AppData/Local/ms-playwright/chromium-1223/chrome-win64/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error('未找到可用 Chromium/Edge：' + candidates.join(' / '));
}

async function launch() {
  const { startServer } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'serve.mjs')).href);
  screen.srv = await startServer({ port: 0 });
  const CHROME = findBrowser();
  const PORT = 9800 + Math.floor(Math.random() * 150);
  const chrome = spawn(CHROME, [
    '--headless=new', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--force-color-profile=srgb',
    '--disable-features=Translate,BackForwardCache',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE_DIR}`, '--window-size=1440,900', 'about:blank',
  ], { stdio: 'ignore' });
  screen.chrome = chrome;
  let wsUrl = null;
  for (let i = 0; i < 160; i++) {
    try {
      const j = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = j.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch (e) { /* 等待 CDP 就绪 */ }
    await sleep(150);
  }
  if (!wsUrl) throw new Error('Chromium CDP 未就绪');
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  screen.ws = ws;
  ws.onmessage = onWsMessage;
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: VCLOCK });
  log('◆ 浏览器 ' + CHROME + '（headless 1440×900，CDP 端口 ' + PORT + '）');
  log('◆ 本地服务 ' + screen.srv.url);
}

function shutdown() {
  try { if (screen.ws) screen.ws.close(); } catch (e) { /* 已关闭 */ }
  try {
    if (screen.chrome && screen.chrome.pid) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(screen.chrome.pid), '/T', '/F'], { stdio: 'ignore' });
      else screen.chrome.kill('SIGKILL');
    }
  } catch (e) { /* 进程已退出 */ }
  try { if (screen.srv) screen.srv.close(); } catch (e) { /* 服务已关闭 */ }
}

let msgId = 0;
const pending = new Map();
let sceneErrors = [];
function onWsMessage(ev) {
  let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id); pending.delete(m.id);
    m.error ? p.rej(new Error(m.error.message || JSON.stringify(m.error))) : p.res(m.result);
    return;
  }
  if (m.method === 'Runtime.exceptionThrown') {
    sceneErrors.push('exception: ' + (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '?'));
  } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    const txt = (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    sceneErrors.push('console.error: ' + txt);
  } else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
    const e = m.params.entry;
    sceneErrors.push('log: ' + e.text + (e.url ? ' @ ' + e.url : ''));
  }
}
function send(method, params = {}, timeoutMs = 60000) {
  const id = ++msgId;
  screen.ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('CDP timeout: ' + method)); } }, timeoutMs);
  });
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error');
  return r.result?.value;
}
async function setVtPaused(paused) {
  if (screen.paused === paused) return;
  try { await send('Emulation.setVirtualTimePolicy', { policy: paused ? 'pause' : 'advance' }, 15000); } catch (e) { /* 忽略非致命错误 */ }
  screen.paused = paused;
}
async function waitFor(expr, timeout = 15000, opts = {}) {
  const step = opts.step !== false;
  const poll = opts.poll || 140;
  const label = opts.label || expr;
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      if (step) await ev('window.__V ? (__V.step(60), 1) : 0');
      const v = await ev(`(() => { try { return !!(${expr}); } catch (e) { return false; } })()`);
      if (v) return true;
    } catch (e) { /* 刷新/未就绪时重试 */ }
    await sleep(poll);
  }
  throw new Error('等待超时：' + label);
}
async function waitDom(expr, timeout = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      await ev('window.__V ? (__V.freeze(), 1) : 0');
      const v = await ev(`(() => { try { return !!(${expr}); } catch (e) { return false; } })()`);
      if (v) return true;
    } catch (e) { /* 页面渲染中 */ }
    await sleep(35);
  }
  throw new Error('等待 DOM 超时：' + expr);
}
async function goto(url) {
  await setVtPaused(false);
  await send('Page.navigate', { url });
  await waitFor('document.readyState === "complete"', 15000, { step: false, poll: 100, label: '页面加载 ' + url });
  await waitFor('!!window.__V', 8000, { step: false, poll: 80, label: '虚拟时钟' });
  await sleep(120);
}
async function capturePng() {
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, fromSurface: true });
  return Buffer.from(data, 'base64');
}
async function currentOrigin() {
  try { return await ev('location.origin'); } catch (e) { return ''; }
}
async function rectOf(sel) {
  return await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return null; return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, width: r.width, height: r.height, bottom: r.bottom, right: r.right }; })()`);
}
async function mouseMove(x, y, opts = {}) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  if (opts.cursor !== false) await ev(`__D && __D.cursor && __D.cursor(${Number(x).toFixed(2)}, ${Number(y).toFixed(2)}, true)`).catch(() => {});
  if (opts.freeze !== false) await ev('__V.freeze()').catch(() => {});
}
async function mouseClick(x, y, opts = {}) {
  await mouseMove(x, y, { freeze: false, cursor: opts.cursor });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  if (opts.pulse !== false) await ev(`__D && __D.pulse && __D.pulse(${Number(x).toFixed(2)}, ${Number(y).toFixed(2)}, ${driver.nowT || 0}, 300)`).catch(() => {});
  await ev('__V.freeze()').catch(() => {});
}
async function click(sel, opts = {}) {
  const r = await rectOf(sel);
  if (!r) throw new Error('找不到可点击元素：' + sel);
  await mouseClick(r.x, r.y, opts);
  return r;
}
async function hover(sel, opts = {}) {
  const r = await rectOf(sel);
  if (!r) throw new Error('找不到可悬停元素：' + sel);
  await mouseMove(r.x, r.y, opts);
  return r;
}
async function keyEscape() {
  const base = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await ev('__V.freeze()').catch(() => {});
}
function smooth(p) { return p * p * (3 - 2 * p); }
function addPath(take, t0, t1, x0, y0, x1, y1, steps = 6) {
  for (let k = 1; k <= steps; k++) {
    const tt = t0 + (t1 - t0) * (k / steps);
    const p = smooth(k / steps);
    const x = x0 + (x1 - x0) * p, y = y0 + (y1 - y0) * p;
    take.at(tt, () => mouseMove(x, y), 'pointer move');
  }
}
function addPathTo(take, t0, t1, x0, y0, sel, steps = 6) {
  for (let k = 1; k <= steps; k++) {
    const tt = t0 + (t1 - t0) * (k / steps);
    const p = smooth(k / steps);
    take.at(tt, async () => {
      const r = await rectOf(sel);
      if (!r) return;
      await mouseMove(x0 + (r.x - x0) * p, y0 + (r.y - y0) * p);
    }, 'pointer move → ' + sel);
  }
}

const driver = { nowT: 0 };

/* ============================== 逐帧录制 ============================== */
class Take {
  constructor(name, seconds) {
    this.name = name;
    this.seconds = seconds;
    this.total = Math.round(seconds * FPS);
    this.events = [];
    this.dir = path.join(FRAMES_DIR, name);
  }
  at(t, fn, label = '') {
    if (t < 0 || t >= this.seconds - 0.001) throw new Error('事件越界：' + this.name + ' t=' + t);
    this.events.push({ t, fn, label });
  }
  async run() {
    fs.rmSync(this.dir, { recursive: true, force: true });
    fs.mkdirSync(this.dir, { recursive: true });
    this.events.sort((a, b) => a.t - b.t);
    const t0 = Date.now();
    let ei = 0, lastT = 0;
    await ev('__V.begin()');
    try {
      await capturePng(); // 预热丢一帧：逼出合成器当前 surface，避免首帧拿到切页前的旧帧
      for (let i = 0; i < this.total; i++) {
        const tMs = (i * 1000) / FPS;
        const dt = tMs - lastT;
        if (dt > 0.0001) await ev(`__V.step(${dt})`);
        lastT = tMs;
        driver.nowT = tMs;
        while (ei < this.events.length && this.events[ei].t * 1000 <= tMs + 0.02) {
          const e = this.events[ei++];
          try { await e.fn(); } catch (err) { sceneErrors.push('event@' + e.t + 's ' + (e.label || '') + ': ' + (err && err.message || err)); }
          await ev('__V.freeze()');
        }
        await ev(`window.__B ? __B.render(${tMs}) : __D.apply(${tMs})`);
        const png = await capturePng();
        fs.writeFileSync(path.join(this.dir, 'f-' + String(i).padStart(5, '0') + '.png'), png);
        if (i % 30 === 29) log(`    [${this.name}] ${i + 1}/${this.total} 帧（${((Date.now() - t0) / 1000).toFixed(1)}s）`);
      }
    } finally {
      await ev('__V.stop()').catch(() => {});
    }
    const meta = { name: this.name, seconds: this.seconds, frames: this.total, elapsedSec: +((Date.now() - t0) / 1000).toFixed(1), errors: sceneErrors.slice() };
    fs.writeFileSync(path.join(FRAMES_DIR, this.name + '.json'), JSON.stringify(meta, null, 2));
    log(`    [${this.name}] 完成 ${this.total} 帧 / ${((Date.now() - t0) / 1000).toFixed(1)}s，运行期异常 ${sceneErrors.length}`);
  }
}

function captions(list, idx) {
  // list: [{t0, t1, text}] in seconds → ms
  return list.map((c) => ({ idx, t0: c.t0 * 1000, t1: c.t1 * 1000, text: c.text }));
}
async function installOverlay(cfg) {
  await ev(overlayInstallExpr(cfg));
}

const LOGO_SVG = fs.readFileSync(path.join(ROOT, 'apps', 'terminal', 'assets', 'logo.svg'), 'utf8').trim();
const INDEX_URL = () => screen.srv.url + '/index.html';
const LANDING_URL = () => screen.srv.url + '/landing.html';

/* ============================== 各场准备 / 录制 ============================== */
async function prepareBrand(mode) {
  await setVtPaused(false);
  await send('Page.navigate', { url: 'about:blank' });
  await waitFor('document.readyState === "complete"', 6000, { step: false, poll: 80, label: 'about:blank' });
  const html = buildBrandHtml(mode, LOGO_SVG);
  await ev(`(() => { document.open(); document.write(${JSON.stringify(html)}); document.close(); return true; })()`);
  await sleep(80);
  if (!(await ev('!!window.__V'))) await ev(VCLOCK);
  await ev(BRAND_RUNTIME);
  return true;
}

async function prepareS1() {
  await goto(LANDING_URL());
  // 不等 rAF：数据加载完成后，K 线揭示（900ms）与 .enter 入场都停在 0，等开录再走
  await waitFor(`(() => {
    const oh = document.getElementById('heroOhlc');
    const c = document.getElementById('heroCanvas');
    const r = c && c.getBoundingClientRect();
    return !!(oh && /^20\\d{2}-\\d{2}-\\d{2}/.test(oh.textContent) && document.querySelectorAll('#foldTicker .ft-item').length >= 8 &&
      r && r.width > 0 && document.querySelectorAll('#treemapStage .tm-tile').length >= 10 &&
      /快照时间/.test(document.getElementById('snapMeta').textContent || ''));
  })()`, 12000, { step: false, poll: 120, label: 'landing 首屏数据' });
  // 预先触发下方两屏的 IntersectionObserver 显现（一次即止），再回到顶部；不推进虚拟时钟，K 线揭示仍在 0
  await ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const mk = document.getElementById('markets');
    const ag = document.getElementById('agent');
    window.scrollTo(0, Math.round(mk.getBoundingClientRect().top + window.scrollY - 64));
    await wait(260);
    window.scrollTo(0, Math.round(ag.getBoundingClientRect().top + window.scrollY - 56));
    await wait(260);
    window.scrollTo(0, 0);
    await wait(140);
    return true;
  })()`);
  await capturePng(); // 逼一帧让 IntersectionObserver 落地
  await sleep(140);
  const metrics = await ev(`(() => {
    const mk = document.getElementById('markets'), ag = document.getElementById('agent');
    return {
      scrollY: window.scrollY,
      marketsY: Math.round(mk.getBoundingClientRect().top + window.scrollY - 64),
      agentY: Math.round(ag.getBoundingClientRect().top + window.scrollY - 56),
      ohlc: document.getElementById('heroOhlc').textContent,
      fold: document.querySelectorAll('#foldTicker .ft-item').length,
      snapMeta: document.getElementById('snapMeta').textContent,
      rvIn: document.querySelectorAll('.rv-in').length,
      enterAnims: document.getAnimations().filter((a) => a.animationName === 'fadeUp').length,
    };
  })()`);
  await installOverlay({
    watermark: true,
    captions: captions([
      { t0: 0.30, t1: 3.90, text: '先看产品主页：真实历史 K 线封面；盘面树图是仓库行情快照。' },
      { t0: 3.90, t1: 5.20, text: '同一批数据也给 Agent：23 只读 MCP 工具 + 静态 REST。' },
    ], '01'),
  });
  return metrics;
}

async function recordS1(metrics) {
  const take = new Take('s1', 5.2);
  const marketsY = metrics.marketsY, agentY = metrics.agentY;
  // ① 首屏 K 线揭示（0–0.9s）与 .enter 入场；0.95 指针进入绘图区并横扫
  take.at(0.95, () => mouseMove(680, 372), 'hero pointer in');
  addPath(take, 1.02, 1.80, 680, 372, 1320, 372, 16);
  take.at(1.88, () => mouseMove(590, 372), 'hero pointer out');
  // ② 平滑滚动到盘面树图（1.95–2.50）
  take.at(1.25, () => { ev(`__D.scrollWin(0, ${marketsY}, 1950, 2500, 'inOutCubic')`); }, 'add markets scroll');
  take.at(2.56, async () => {
    await click('#mktTabs [data-mkt="us"]');
    await waitDom(`document.querySelector('#mktTabs [data-mkt="us"]').getAttribute('aria-selected') === 'true' && /只标的/.test(document.getElementById('tmCount').textContent || '')`);
    driver.s1Us = {
      selected: await ev(`document.querySelector('#mktTabs [data-mkt="us"]').getAttribute('aria-selected')`),
      count: await ev(`document.getElementById('tmCount').textContent`),
      tiles: await ev(`document.querySelectorAll('#treemapStage .tm-tile').length`),
      snap: await ev(`document.getElementById('snapMeta').textContent`),
    };
  }, 'click 美股科技');
  take.at(2.80, () => hover('#treemapStage .tm-tile:nth-child(2)', { freeze: true }).catch(() => {}), 'hover tile');
  // ③ 平滑滚动到 AI Agent 区块（3.90–4.55）
  take.at(3.35, () => { ev(`__D.scrollWin(${marketsY}, ${agentY}, 3900, 4550, 'inOutCubic')`); }, 'add agent scroll');
  take.at(4.72, () => hover('.code-frame', { freeze: true }).catch(() => {}), 'hover agent code');
  await take.run();
}

async function prepareS2() {
  await setVtPaused(false);
  if ((await currentOrigin()) !== screen.srv.url) await goto(INDEX_URL());
  await ev(`localStorage.removeItem('homeLayoutV1'); true`);
  await goto(INDEX_URL());
  let ready = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    await ev('__V.step(80), 1');
    const r = await ev(`(() => { try { return {
      bar: document.querySelector('#homeBar [data-hwpreset="event-flow"]').classList.contains('active') && document.querySelectorAll('#homeBoard .hw-card').length >= 4,
      map: !!document.querySelector('#hwMapStage canvas.wmap-canvas') && /个事件点.*覆盖 \\d+ 条事件/.test(document.getElementById('hwMapSub').textContent || ''),
      pm: document.querySelectorAll('#hwPmGrid .hw-pm-card').length >= 4,
      news: document.querySelectorAll('#hwNewsList .hw-news-it').length >= 8 && /\\d+ 源聚合 · \\d+ 条/.test(document.getElementById('hwNewsSub').textContent || ''),
      rates: Array.from(document.querySelectorAll('#hwMacRates .hw-mr-v')).filter((x) => x.textContent.trim() && x.textContent.trim() !== '--').length >= 2,
    }; } catch (e) { return {}; } })()`);
    if (r.bar && r.map && r.pm && r.news && r.rates) { ready = true; break; }
    await sleep(220);
  }
  if (!ready) {
    const st = await ev(`(() => ({ bar: document.querySelector('#homeBar [data-hwpreset="event-flow"]')?.classList.contains('active'), cards: document.querySelectorAll('#homeBoard .hw-card').length, map: !!document.querySelector('#hwMapStage canvas.wmap-canvas'), mapSub: document.getElementById('hwMapSub')?.textContent, pm: document.querySelectorAll('#hwPmGrid .hw-pm-card').length, news: document.querySelectorAll('#hwNewsList .hw-news-it').length, newsSub: document.getElementById('hwNewsSub')?.textContent, rates: Array.from(document.querySelectorAll('#hwMacRates .hw-mr-v')).map((x) => x.textContent) }))()`);
    throw new Error('S2 首页工作台预热条件未成立：' + JSON.stringify(st));
  }
  await capturePng();
  await sleep(160);
  const metrics = await ev(`(() => ({
    scrollY: window.scrollY,
    mapSub: document.getElementById('hwMapSub').textContent,
    newsSub: document.getElementById('hwNewsSub').textContent,
    pmCards: document.querySelectorAll('#hwPmGrid .hw-pm-card').length,
    rates: Array.from(document.querySelectorAll('#hwMacRates .hw-mr-v')).map((x) => x.textContent),
    cards: document.querySelectorAll('#homeBoard .hw-card').length,
    boardW: Math.round(document.getElementById('homeBoard').getBoundingClientRect().width),
    presets: Array.from(document.querySelectorAll('#homeBar [data-hwpreset]')).map((b) => b.dataset.hwpreset + ':' + b.textContent.trim()),
  }))()`);
  await installOverlay({
    watermark: true,
    captions: captions([
      { t0: 0.30, t1: 2.40, text: '首页就是 DIY 工作台：大地图、多源快讯、预测市场、宏观脉搏同屏。' },
      { t0: 2.40, t1: 5.00, text: '10 块小组件 · 4 套预设 · 12 栅格：编辑布局调宽窄，一键换到「宏观全局」。' },
    ], '02'),
  });
  return metrics;
}

async function recordS2(metrics) {
  const take = new Take('s2', 5.0);
  const editR = await rectOf('#homeBar [data-hwedit]');
  if (!editR) throw new Error('S2 找不到编辑布局按钮');
  take.at(0.08, () => mouseMove(editR.x - 420, 420), 'initial pointer');
  take.at(0.55, () => mouseMove(640, 430), 'map hover');
  addPath(take, 0.85, 1.18, 640, 430, editR.x, editR.y, 5);
  take.at(1.22, async () => {
    await click('#homeBar [data-hwedit]');
    await waitDom(`document.querySelectorAll('.hw-edit-bar').length >= 4 && !!document.querySelector('[data-hwcol="12"][data-hwid="worldmap"]')`);
    driver.s2Edit = { editBars: await ev(`document.querySelectorAll('.hw-edit-bar').length`), editText: await ev(`document.querySelector('#homeBar [data-hwedit]').textContent.trim()`) };
  }, 'click 编辑布局');
  take.at(1.55, async () => {
    await click('[data-hwcol="12"][data-hwid="worldmap"]');
    await waitDom(`(() => { const s = document.querySelector('#homeBoard [data-wid="worldmap"][data-wcol="12"]'); if (!s) return false; const bw = document.getElementById('homeBoard').getBoundingClientRect().width; return s.getBoundingClientRect().width >= bw * 0.9; })()`);
    await ev('__V.step(4); __V.freeze();');
    driver.s2Wide = {
      col: await ev(`document.querySelector('#homeBoard [data-wid="worldmap"]').getAttribute('data-wcol')`),
      slotW: await ev(`Math.round(document.querySelector('#homeBoard [data-wid="worldmap"]').getBoundingClientRect().width)`),
      boardW: metrics.boardW,
    };
  }, 'click 世界地图通栏');
  take.at(2.00, async () => {
    await click('#homeBar [data-hwedit]');
    await waitDom(`document.querySelectorAll('.hw-edit-bar').length === 0`);
    driver.s2Edit.afterDone = await ev(`document.querySelector('#homeBar [data-hwedit]').textContent.trim()`);
  }, 'click 完成编辑');
  take.at(2.35, async () => {
    await click('#homeBar [data-hwpreset="macro-fund"]');
    await waitDom(`document.querySelector('#homeBar [data-hwpreset="macro-fund"]').classList.contains('active') && !!document.querySelector('#homeBoard [data-wid="macro-stress"]:not([hidden])') && !document.querySelector('#homeBoard [data-wid="quick-chart"]')`);
    await ev('__V.step(4); __V.freeze();');
    driver.s2Macro = await ev(`(() => ({
      active: document.querySelector('#homeBar [data-hwpreset="macro-fund"]').classList.contains('active'),
      stress: !!document.querySelector('#homeBoard [data-wid="macro-stress"]:not([hidden])'),
      quickChart: !!document.querySelector('#homeBoard [data-wid="quick-chart"]'),
      cards: document.querySelectorAll('#homeBoard .hw-card').length,
      stressLevel: ((document.querySelector('#homeBoard [data-wid="macro-stress"] [data-hwstout]') || {}).innerText || '').replace(/\s+/g, ' ').slice(0, 120),
      stressAssets: document.querySelectorAll('#homeBoard [data-wid="macro-stress"] .hw-st-row').length,
    }))()`);
  }, 'click 宏观全局');
  take.at(3.05, () => { ev(`__D.cursor && __D.cursor(1064, 520, true)`); }, 'cursor to stress output');
  // 4.40–4.75 轻滚 120px 带出第二行大地图
  take.at(3.85, () => { ev(`__D.scrollWin(0, 120, 4400, 4750, 'inOutCubic')`); }, 'add subtle scroll');
  await take.run();
}

async function prepareS3() {
  await goto(INDEX_URL() + '#symbol=sz300750');
  await waitFor(`document.querySelector('#view-detail').classList.contains('active') && /300750/.test(document.getElementById('detailCode').textContent || '') && /宁德时代/.test(document.getElementById('detailName').textContent || '')`, 10000, { label: '详情页框架' });
  await waitFor(`!!document.querySelector('#detailFin [data-fintab="income"]') && !!document.querySelector('#detailFin [data-fintab="kpi"]')`, 12000, { label: '财报摘要页签' });
  // 等静态快照表格载入（利润表 data-ready=1）；不点任何联网按钮
  await ev(`document.querySelector('#detailFin [data-fintab="income"]').click(); true`);
  await waitFor(`(() => { const p = document.querySelector('[data-finpane="income"]'); return !!(p && p.getAttribute('data-ready') === '1' && p.querySelectorAll('table.fin-table tbody tr').length >= 10 && /营业总收入/.test(p.textContent)); })()`, 9000, { label: '利润表静态快照' });
  // 回到「关键指标」作为起始页签（真实可见），录中再切利润表
  await ev(`document.querySelector('#detailFin [data-fintab="kpi"]').click(); true`);
  await ev(`window.scrollTo(0, 0); true`);
  await sleep(140);
  await capturePng();
  const metrics = await ev(`(() => {
    const box = document.getElementById('chartBox');
    const fin = document.getElementById('detailFin');
    const kb = document.getElementById('klineChart');
    const finAbsTop = fin.getBoundingClientRect().top + window.scrollY;
    return {
      klineCanvas: !!kb.querySelector('canvas'), chartOff: box ? box.classList.contains('off') : null,
      klineText: (kb.innerText || '').slice(0, 120),
      price: document.getElementById('detailPrice').textContent, chg: document.getElementById('detailChg').textContent,
      finTitle: (fin.querySelector('.section-title') || {}).textContent || '',
      tabs: Array.from(document.querySelectorAll('#detailFin [data-fintab]')).map((b) => b.textContent.trim()),
      targetY: Math.max(0, Math.round(finAbsTop - 132)),
      maxScroll: Math.round(document.documentElement.scrollHeight - window.innerHeight),
      profileVisible: !document.getElementById('detailProfile').hidden,
      insightText: (document.getElementById('detailInsight').innerText || '').slice(0, 160).replace(/\\s+/g, ' '),
      incomeRows: document.querySelectorAll('[data-finpane="income"] table.fin-table tbody tr').length,
      incomeFirst: (document.querySelector('[data-finpane="income"] table.fin-table tbody tr') || {}).innerText || '',
    };
  })()`);
  metrics.targetY = clamp(metrics.targetY, 0, metrics.maxScroll);
  await installOverlay({
    watermark: true,
    captions: captions([
      { t0: 0.20, t1: 2.00, text: metrics.klineCanvas ? '个股详情 · 宁德时代 300750：K 线、报价、公司简介与财报摘要。' : '个股详情 · 宁德时代 300750：报价、公司简介与财报摘要。' },
      { t0: 2.00, t1: 4.20, text: '财报摘要 5 页签：点开利润表——公开披露静态快照，只陈述事实。' },
    ], '03'),
  });
  return metrics;
}

async function recordS3(metrics) {
  const take = new Take('s3', 4.2);
  if (!metrics.klineCanvas) info('S3 检测：日K 数据源未返回（#klineChart 无 canvas），按分镜备选只录财报静态快照');
  else info('S3 检测：K 线已出图；仍以财报页签为主镜头（真实界面优先）');
  const y0 = metrics.targetY;
  const hasK = !!metrics.klineCanvas;
  take.at(0.02, () => mouseMove(760, 310), 'initial hover header');
  if (hasK) {
    // K 线可用时：在 K 线主图区横扫一小段，停留更久再滚向财报（实拍保留 K 线镜头）
    addPath(take, 0.14, 0.50, 610, 545, 1130, 545, 9);
    take.at(0.58, () => { ev(`__D.scrollWin(0, ${y0}, 560, 1140, 'inOutCubic')`); }, 'scroll to fin');
  } else {
    take.at(0.25, () => { ev(`__D.scrollWin(0, ${y0}, 300, 950, 'inOutCubic')`); }, 'scroll to fin');
  }
  take.at(hasK ? 1.18 : 0.98, async () => {
    await click('#detailFin [data-fintab="income"]');
    await waitDom(`(() => { const p = document.querySelector('[data-finpane="income"]'); return !!(p && p.getAttribute('data-ready') === '1' && p.querySelectorAll('table.fin-table tbody tr').length >= 10 && /营业总收入/.test(p.textContent)); })()`);
    await ev('__V.freeze()');
    driver.s3Income = await ev(`(() => { const p = document.querySelector('[data-finpane="income"]'); const rows = p ? Array.from(p.querySelectorAll('table.fin-table tbody tr')) : []; return { ready: p && p.getAttribute('data-ready'), rows: rows.length, first: rows[0] ? rows[0].innerText.replace(/\\s+/g, ' ') : '', second: rows[1] ? rows[1].innerText.replace(/\\s+/g, ' ') : '', selected: document.querySelector('#detailFin [data-fintab].active') ? document.querySelector('#detailFin [data-fintab].active').textContent.trim() : '' }; })()`);
  }, 'click 利润表');
  take.at(1.80, () => { ev(`__D.scrollWin(${y0}, ${Math.min(y0 + 64, metrics.maxScroll)}, 2050, 2450, 'inOutCubic')`); }, 'light scroll table');
  take.at(2.75, async () => {
    await click('#detailFin [data-fintab="kpi"]');
    await waitDom(`document.querySelector('#detailFin [data-fintab="kpi"]').classList.contains('active') && !!document.querySelector('[data-finpane="kpi"]:not([hidden])')`);
    driver.s3Kpi = await ev(`(() => { const p = document.querySelector('[data-finpane="kpi"]'); return { selected: document.querySelector('#detailFin [data-fintab].active').textContent.trim(), text: (p ? p.innerText : '').slice(0, 220).replace(/\\s+/g, ' ') }; })()`);
  }, 'click 关键指标');
  take.at(2.76, () => { ev(`__D.scrollWin(${Math.min(y0 + 64, metrics.maxScroll)}, ${y0}, 2760, 3060, 'inOutCubic')`); }, 'scroll back heading');
  take.at(3.75, async () => {
    await click('#detailFin [data-fintab="income"]');
    await waitDom(`document.querySelector('#detailFin [data-fintab="income"]').classList.contains('active') && !!document.querySelector('[data-finpane="income"]:not([hidden])')`);
    driver.s3IncomeEnd = await ev(`document.querySelector('#detailFin [data-fintab].active').textContent.trim()`);
  }, 'click 利润表 again');
  await take.run();
}

async function prepareS4() {
  await goto(INDEX_URL() + '#tab=events');
  await waitFor(`document.querySelector('#view-events').classList.contains('active')`, 9000, { label: '事件视图' });
  await waitFor(`!document.getElementById('evPmPane').hidden && document.querySelectorAll('#pmList .pm-card').length >= 17 && !!document.querySelector('#pmOverview svg') && /隐含概率/.test(document.getElementById('pmSub').textContent || '')`, 12000, { label: '市场预测面板' });
  await ev(`window.scrollTo(0, 0); true`);
  await sleep(120);
  await capturePng();
  const metrics = await ev(`(() => ({
    sub: document.getElementById('pmSub').textContent,
    overview: Array.from(document.querySelectorAll('#pmOverview .pm-ov-it')).map((x) => x.innerText.replace(/\\s+/g, ' ')),
    cards: document.querySelectorAll('#pmList .pm-card').length,
    firstTitle: document.querySelector('#pmList .pm-card .pm-card-t').textContent,
    firstBadge: document.querySelector('#pmList .pm-card .pm-badge').textContent,
    firstOuts: Array.from(document.querySelectorAll('#pmList .pm-card:first-of-type .pm-out[data-pmout]')).map((b) => b.getAttribute('data-pmout') + ':' + (b.querySelector('.pm-out-l') || {}).textContent + ':' + (b.querySelector('.pm-out-p') || {}).textContent),
    hasTargetOutcome: !!document.querySelector('#pmList .pm-card [data-pmout="pm:559652"]'),
    hasTrendEl: !!document.querySelector('#pmList .pm-trend'),
  }))()`);
  metrics.trendAvailable = metrics.hasTrendEl;
  await installOverlay({
    watermark: true,
    captions: captions([
      { t0: 0.00, t1: 1.05, text: '事件 · 市场预测：互斥档位环图 + 概率条；本地采集快照，页头标明数据时间。' },
      { t0: 1.05, t1: 4.80, text: '点「互斥档位」滑出白话金融 Wiki：306 条四段式词条，不跳页。' },
    ], '04'),
  });
  return metrics;
}

async function recordS4(metrics) {
  const take = new Take('s4', 4.8);
  const targetRow = await rectOf('#pmList .pm-card [data-pmout="pm:559652"]');
  if (!targetRow) throw new Error('S4 找不到首卡档位行');
  const startX = targetRow.x - 160, startY = targetRow.y - 40;
  take.at(0.06, () => mouseMove(startX, startY), 'initial pointer');
  addPath(take, 0.14, 0.29, startX, startY, targetRow.x, targetRow.y, 4);
  take.at(0.34, async () => {
    await click('#pmList .pm-card [data-pmout="pm:559652"]');
    await waitDom(`!!document.querySelector('#pmList .pm-card [data-pmout="pm:559652"].on') && document.querySelectorAll('#pmList .pm-card').length >= 17`);
    await ev('__V.freeze()');
    driver.s4Outcome = await ev(`(() => { const b = document.querySelector('#pmList .pm-card [data-pmout="pm:559652"].on'); return { on: !!b, label: b ? (b.querySelector('.pm-out-l') || {}).textContent : '', pct: b ? (b.querySelector('.pm-out-p') || {}).textContent : '', trend: !!document.querySelector('#pmList .pm-trend') }; })()`);
  }, 'click outcome row');
  const badgeSel = '#pmList .pm-card .pm-badge[data-gloss="prediction-market"]';
  take.at(0.80, async () => { const r = await rectOf(badgeSel); if (r) await mouseMove(r.x, r.y); }, 'hover badge');
  take.at(0.98, async () => {
    await click(badgeSel);
    await waitDom(`!document.getElementById('wikiDrawer').hidden && /预测市场与隐含概率/.test(document.getElementById('wikiTitle').textContent || '') && document.querySelectorAll('.wiki-sec').length >= 4`);
    await ev('__V.freeze()');
    await ev(`(() => { const w = document.getElementById('demoWm'); if (w) w.style.bottom = '52px'; return true; })()`);
    driver.s4Wiki = await ev(`(() => ({
      open: !document.getElementById('wikiDrawer').hidden,
      title: document.getElementById('wikiTitle').textContent,
      secs: Array.from(document.querySelectorAll('.wiki-sec')).map((s) => (s.querySelector('.wiki-sec-t, h4, .wiki-h') || {}).textContent || s.innerText.split('\\n')[0]).slice(0, 6),
      search: document.getElementById('wikiSearch').placeholder,
      foot: (document.getElementById('wikiFoot').innerText || '').replace(/\\s+/g, ' '),
      width: Math.round(document.getElementById('wikiDrawer').getBoundingClientRect().width),
    }))()`);
  }, 'click 互斥档位 → Wiki');
  take.at(1.55, () => { ev(`__D.cursor && __D.cursor(1200, 460, true)`); }, 'cursor into wiki');
  addPath(take, 1.55, 1.85, 1200, 460, 1210, 690, 5);
  take.at(3.55, async () => {
    await keyEscape();
    await waitDom(`document.getElementById('wikiDrawer').hidden === true`);
    await ev('__V.freeze()');
    await ev(`(() => { const w = document.getElementById('demoWm'); if (w) w.style.bottom = '28px'; return true; })()`);
    driver.s4Wiki.closed = await ev(`document.getElementById('wikiDrawer').hidden === true`);
  }, 'Escape close wiki');
  take.at(3.85, () => mouseMove(420, 545), 'cursor back to card');
  await take.run();
}

const AI_CFG_SEED = {
  preset: 'openai', protocol: 'openai-chat', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-qa',
  model: 'gpt-4.1', includeScreen: false, includeImage: false, enableTools: false,
  thinkingEffort: 'auto', maxTokens: 8192, tokenBudget: 16000,
};
const AI_SESSION_SEED = {
  activeId: 's_qa', order: ['s_qa'],
  byId: {
    s_qa: {
      id: 's_qa', title: '贵州茅台 · K线走势', updatedAt: new Date().toISOString(),
      messages: [
        { role: 'user', content: '帮我看一下贵州茅台最近走势' },
        { role: 'assistant', content: '以下是基于已有盘面事实的简要整理。' },
      ],
      compactedSummary: '',
      lastUsage: { inputTokens: 12345, outputTokens: 300, cachedInputTokens: 5000, cacheCreationTokens: 0, reasoningTokens: 0, totalInputTokens: 12345 },
      lastUsageMsgCount: 1,
      uiMsgs: [
        { role: 'user', text: '帮我看一下贵州茅台最近走势' },
        { role: 'compaction', usedLlm: false, droppedCount: 8, summary: '## 关注标的\nsh600519\n\n## 已核实事实（含时间）\n- 2026-12-31 收盘 1453\n\n## 用户关切与假设\n- 近期回撤\n\n## 待核实/未完问题\n- 资金流' },
        {
          role: 'assistant',
          text: '以下是基于已有盘面事实的简要整理：\n\n- sh600519 收盘价 1453\n- 关注成交量变化与资金流方向',
          reasoning: '先核对盘面事实。',
          tools: [{ name: 'get_stock_brief', ms: 128, truncated: true, rawChars: 9800 }],
          streaming: false,
          error: '输出达到上限而被截断（可调高最大输出或点击「继续生成」）。',
          truncated: true,
        },
      ],
    },
  },
};

async function prepareS5() {
  await setVtPaused(false);
  // 同源上下文写入本地种子：与 _qa/ai-harness-qa.mjs:108-136 / :150-152 一致；apiKey 是假 key，不发起任何模型请求
  if ((await currentOrigin()) !== screen.srv.url) await goto(INDEX_URL());
  await ev(`(() => {
    localStorage.setItem('gfd_aiCfgV1', ${JSON.stringify(JSON.stringify(AI_CFG_SEED))});
    localStorage.setItem('gfd_aiSessionsV1', ${JSON.stringify(JSON.stringify(AI_SESSION_SEED))});
    localStorage.setItem('gfd_settings', JSON.stringify({ theme: 'nexus' }));
    localStorage.removeItem('homeLayoutV1');
    return true;
  })()`);
  await goto(INDEX_URL());
  // 等首页底（事件流指挥台）数据就绪，避免浮窗后面的底页是骨架屏
  let ready = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 26000) {
    await ev('__V.step(80), 1');
    const r = await ev(`(() => { try { return {
      cards: document.querySelectorAll('#homeBoard .hw-card').length >= 4,
      map: !!document.querySelector('#hwMapStage canvas.wmap-canvas'),
      news: document.querySelectorAll('#hwNewsList .hw-news-it').length >= 8,
      pm: document.querySelectorAll('#hwPmGrid .hw-pm-card').length >= 4,
      pmReady: !!document.querySelector('#hwMacRates .hw-mr-v'),
    }; } catch (e) { return {}; } })()`);
    if (r.cards && r.map && r.news && r.pm && r.pmReady) { ready = true; break; }
    await sleep(220);
  }
  if (!ready) info('S5 首页底未全部就绪，继续（以 AI 浮窗为主，底页已载入部分数据）');
  await waitFor(`typeof window.AiDrawer === 'object' && window.AiDrawer && typeof window.AiDrawer.open === 'function' && !!document.getElementById('aiCopilotBtn')`, 12000, { label: 'AiDrawer 模块' });
  await ev(`window.scrollTo(0, 0); true`);
  await sleep(120);
  await capturePng();
  const metrics = await ev(`(() => {
    const r = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2), w: Math.round(b.width), h: Math.round(b.height) }; };
    return { theme: document.documentElement.dataset.theme, aiBtn: r('#aiCopilotBtn'), themeBtn: r('#themeToggle'), mapSub: (document.getElementById('hwMapSub') || {}).textContent || '', newsSub: (document.getElementById('hwNewsSub') || {}).textContent || '' };
  })()`);
  await installOverlay({
    watermark: true,
    badge: { t0: 0, t1: 5400, text: '预置演示会话 · 未发起模型请求' },
    captions: captions([
      { t0: 0.20, t1: 2.35, text: 'AI 盘面助手：预置演示会话，展示压缩分界、工具调用与「继续生成」。' },
      { t0: 2.35, t1: 4.25, text: '一键切到日光：盘面与浮窗同步换肤。' },
      { t0: 4.25, t1: 5.40, text: '13 套服务商预设；API Key 只存本机。' },
    ], '05'),
  });
  return metrics;
}

async function recordS5(metrics) {
  const take = new Take('s5', 5.4);
  const btn = metrics.aiBtn, th = metrics.themeBtn;
  take.at(0.08, () => mouseMove(820, 320), 'initial pointer');
  addPath(take, 0.12, 0.42, 820, 320, btn.x, btn.y, 7);
  take.at(0.50, async () => {
    await click('#aiCopilotBtn');
    await waitDom(`!document.getElementById('aiDrawer').hidden && /12\\.4k \\/ 64k/.test(document.getElementById('aiTokenMeter').textContent || '') && !!document.querySelector('.ai-cmp-divider') && !!document.querySelector('.ai-cont-btn') && /贵州茅台/.test((document.getElementById('aiSessSelect').selectedOptions[0] || {}).textContent || '')`);
    await ev('__V.freeze()');
    driver.s5Open = await ev(`(() => {
      const dr = document.getElementById('aiDrawer').getBoundingClientRect();
      const l = document.getElementById('aiList');
      return { meter: document.getElementById('aiTokenMeter').textContent, meterTitle: document.getElementById('aiTokenMeter').title, sess: document.getElementById('aiSessSelect').selectedOptions[0].textContent,
        cont: (document.querySelector('.ai-cont-btn') || {}).textContent || '', divider: (document.querySelector('.ai-cmp-divider summary') || {}).textContent || '',
        tool: (document.querySelector('.ai-tool-tag') || {}).textContent || '', badge: (document.getElementById('aiModelBadge') || {}).textContent || '',
        rect: [dr.left, dr.top, dr.width, dr.height].map(Math.round), list: { top: Math.round(l.getBoundingClientRect().top), left: Math.round(l.getBoundingClientRect().left), w: l.clientWidth, h: l.clientHeight, scrollTop: l.scrollTop, scrollH: l.scrollHeight } };
    })()`);
  }, 'click AI 解盘');
  // 0.50–1.05 看浮窗底部：截断提示 + 继续生成；指针从顶栏滑到浮窗消息区
  addPath(take, 0.62, 0.98, btn.x, btn.y, 1180, 600, 6);
  // 1.05–1.55 消息列表平滑滚到顶部：压缩分界条 + 工具调用记录
  take.at(0.98, () => {
    ev(`(() => { const l = document.getElementById('aiList'); if (l) __D.scrollEl('#aiList', null, 0, 1050, 1550, 'inOutCubic'); return true; })()`);
  }, 'list scroll top');
  // 1.62 悬停工具调用条
  take.at(1.62, async () => { const r = await rectOf('.ai-tools .ai-tool-tag'); if (r) await mouseMove(r.x, r.y); }, 'hover tool call');
  // 2.28–2.46 指针移向顶栏主题按钮；2.50 点击 #themeToggle
  addPath(take, 2.28, 2.46, 1160, 610, th.x, th.y, 8);
  take.at(2.50, async () => {
    await click('#themeToggle');
    await waitDom(`document.documentElement.dataset.theme === 'daylight' && document.getElementById('themeToggle').title === '切换到深空模式'`);
    driver.s5Theme = await ev(`(() => ({ theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.body).backgroundColor, title: document.getElementById('themeToggle').title, meter: document.getElementById('aiTokenMeter').textContent, drawerOpen: !document.getElementById('aiDrawer').hidden }))()`);
  }, 'click 主题切换（nexus→daylight）');
  // 3.05–3.50 列表滚回底部，露出「继续生成」
  take.at(2.98, () => {
    ev(`(() => { const l = document.getElementById('aiList'); if (l) __D.scrollEl('#aiList', null, 999999, 3050, 3500, 'inOutCubic'); return true; })()`);
  }, 'list scroll bottom');
  // 3.58 / 3.95 仅悬停「继续生成」（不点击）
  take.at(3.58, async () => { const r = await rectOf('.ai-cont-btn'); if (r) await mouseMove(r.x, r.y, { freeze: false }); }, 'hover 继续生成');
  take.at(3.95, async () => { const r = await rectOf('.ai-cont-btn'); if (r) await mouseMove(r.x + 2, r.y + 1, { freeze: false }); }, 'hover 继续生成（微移）');
  // 4.25–4.38 移向设置按钮（浮窗打开后才出现，按当时坐标取目标）；4.42 点击设置
  addPathTo(take, 4.25, 4.38, 1288, 682, '#aiCfgBtn', 5);
  take.at(4.42, async () => {
    await click('#aiCfgBtn');
    await waitDom(`!document.getElementById('aiCfgPanel').hidden && document.querySelectorAll('#aiCfgPreset option').length === 13`);
    await ev('__V.freeze()');
    driver.s5Cfg = await ev(`(() => ({
      open: !document.getElementById('aiCfgPanel').hidden,
      presets: Array.from(document.querySelectorAll('#aiCfgPreset option')).map((o) => o.textContent.trim()),
      proto: Array.from(document.querySelectorAll('#aiCfgProto option')).map((o) => o.textContent.trim()),
      apiKeyLabel: (document.querySelector('#aiCfgPanel .ai-field-full span') || {}).textContent || '',
      panelText: (document.getElementById('aiCfgPanel').innerText || '').replace(/\\s+/g, ' ').slice(0, 240),
      meter: document.getElementById('aiTokenMeter').textContent, theme: document.documentElement.dataset.theme,
    }))()`);
  }, 'click 设置（AI 配置面板）');
  await take.run();
}

async function prepareS6() {
  await setVtPaused(false);
  await goto(INDEX_URL() + '#tab=fxmacro');
  // 继承 S5 的日光；若单独录制/主题不是 daylight，只做一次 pre-roll 切换（不入镜）
  let theme = await ev(`document.documentElement.dataset.theme`);
  if (theme !== 'daylight') {
    await ev(`(() => { let s = {}; try { s = JSON.parse(localStorage.getItem('gfd_settings') || '{}'); } catch (e) {} s.theme = 'daylight'; localStorage.setItem('gfd_settings', JSON.stringify(s)); return true; })()`);
    await send('Page.reload');
    await waitFor('document.readyState === "complete" && !!window.__V', 12000, { step: false, label: 'S6 reload daylight' });
    await goto(INDEX_URL() + '#tab=fxmacro');
    theme = await ev(`document.documentElement.dataset.theme`);
  }
  await waitFor(`document.querySelector('#view-market').classList.contains('active') && document.querySelector('#tab-fxmacro').getAttribute('aria-selected') === 'true' && !document.getElementById('macroBox').hidden && !!document.querySelector('#macStressHost')`, 12000, { label: '宏观视图' });
  await waitFor(`(() => {
    const h = document.getElementById('macStressHost');
    return !!(h && h.querySelectorAll('[data-mac-preset]').length === 5 && h.querySelectorAll('[data-mac-shock]').length === 6 &&
      /强度 67\\/100（高）/.test((h.querySelector('[data-mac-level]') || {}).textContent || '') && h.querySelectorAll('.ml-asset-row').length === 6);
  })()`, 12000, { label: '六因子压力推演面板' });
  // 定位：压力推演面板居中后，上移 120px（页头与免责声明均入镜）
  await ev(`(() => {
    const h = document.getElementById('macStressHost');
    const r = h.getBoundingClientRect();
    const y = Math.max(0, Math.round(window.scrollY + r.top + r.height / 2 - window.innerHeight / 2 + 120));
    window.scrollTo(0, y);
    return y;
  })()`);
  await sleep(160);
  await capturePng();
  const metrics = await ev(`(() => {
    const h = document.getElementById('macStressHost');
    const r = h.getBoundingClientRect();
    const presets = Array.from(h.querySelectorAll('[data-mac-preset]'));
    const oil = presets.find((b) => b.getAttribute('data-mac-preset') === 'oilshock');
    const copper = h.querySelector('[data-mac-shock="copper"]');
    const cb = copper.getBoundingClientRect();
    return {
      theme: document.documentElement.dataset.theme,
      scrollY: Math.round(window.scrollY), hostTop: Math.round(r.top), hostH: Math.round(r.height),
      presets: presets.map((b) => ({ id: b.getAttribute('data-mac-preset'), label: b.textContent.trim(), active: b.classList.contains('active') })),
      values: Array.from(h.querySelectorAll('[data-mac-val]')).map((x) => x.textContent),
      level: (h.querySelector('[data-mac-level]') || {}).textContent || '',
      assets: Array.from(h.querySelectorAll('.ml-asset-row')).map((x) => x.innerText.replace(/\\s+/g, ' ')),
      copper: { x: cb.left, y: cb.top, w: cb.width, h: cb.height, min: Number(copper.min), max: Number(copper.max), step: Number(copper.step), value: Number(copper.value) },
      disclaimer: (h.querySelector('.ml-disclaimer') || {}).textContent || '',
      oil: oil ? { x: oil.getBoundingClientRect().left + oil.getBoundingClientRect().width / 2, y: oil.getBoundingClientRect().top + oil.getBoundingClientRect().height / 2 } : null,
    };
  })()`);
  await installOverlay({
    watermark: true,
    captions: captions([
      { t0: 0.00, t1: 2.15, text: '宏观 · 压力推演：6 因子滑杆 × 5 套情景，点「油价冲击」即时重算。' },
      { t0: 2.15, t1: 3.50, text: '再拨「COMEX铜」：教学推演，非预测。' },
    ], '06'),
  });
  return metrics;
}

async function recordS6(metrics) {
  const take = new Take('s6', 3.5);
  const oil = metrics.oil;
  if (!oil) throw new Error('S6 找不到油价冲击预设');
  const cu = metrics.copper;
  const xFor = (ratio) => cu.x + 8 + ratio * (cu.w - 16);
  const yMid = cu.y + cu.h / 2;
  const xStart = xFor((5 - cu.min) / (cu.max - cu.min));
  const xEnd = xFor((12 - cu.min) / (cu.max - cu.min));
  take.at(0.05, () => mouseMove(oil.x - 360, oil.y + 76), 'initial pointer');
  addPath(take, 0.66, 0.86, oil.x - 240, oil.y + 62, oil.x, oil.y, 5);
  take.at(0.90, async () => {
    await click('[data-mac-preset="oilshock"]');
    await waitDom(`document.querySelector('#macStressHost [data-mac-preset="oilshock"]').classList.contains('active') && /100\\/100/.test((document.querySelector('#macStressHost [data-mac-level]') || {}).textContent || '') && /WTI原油/.test(document.querySelector('#macStressHost [data-mac-assets]').innerText) && /\\+22\\.08%/.test(document.querySelector('#macStressHost [data-mac-assets]').innerText)`);
    await ev('__V.freeze()');
    driver.s6Oil = await ev(`(() => { const h = document.getElementById('macStressHost'); return { active: h.querySelector('[data-mac-preset="oilshock"]').classList.contains('active'), level: h.querySelector('[data-mac-level]').textContent, values: Array.from(h.querySelectorAll('[data-mac-val]')).map((x) => x.textContent), assets: Array.from(h.querySelectorAll('.ml-asset-row')).map((x) => x.innerText.replace(/\\s+/g, ' ')) }; })()`);
  }, 'click 油价冲击');
  // 1.82–2.10 指针移到 COMEX铜 当前 thumb（点击油价冲击后 value=5, ratio=20/30）
  addPath(take, 1.82, 2.10, oil.x, oil.y, xStart, yMid, 6);
  take.at(2.16, async () => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: xStart, y: yMid, button: 'left', buttons: 1, clickCount: 1 });
    await ev('__V.freeze()');
  }, 'range mousePressed');
  const steps = 8;
  for (let k = 1; k <= steps; k++) {
    const tt = 2.16 + 0.30 * (k / steps);
    const xx = xStart + (xEnd - xStart) * (k / steps);
    take.at(tt, async () => {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: xx, y: yMid, button: 'left', buttons: 1 });
      await ev(`__D.cursor && __D.cursor(${xx.toFixed(2)}, ${yMid.toFixed(2)}, true)`);
      await ev('__V.freeze()');
    }, 'range drag step ' + k);
  }
  take.at(2.47, async () => {
    let v = Number(await ev(`document.querySelector('#macStressHost [data-mac-shock="copper"]').value`));
    let endX = xEnd;
    if (v !== 12) {
      endX = xEnd + (12 - v) * ((cu.w - 16) / (cu.max - cu.min));
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: endX, y: yMid, button: 'left', buttons: 1 });
      await ev(`__D.cursor && __D.cursor(${endX.toFixed(2)}, ${yMid.toFixed(2)}, true)`);
      v = Number(await ev(`document.querySelector('#macStressHost [data-mac-shock="copper"]').value`));
    }
    driver.s6CopperDragValue = v;
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: endX, y: yMid, button: 'left', buttons: 0, clickCount: 1 });
    await ev('__V.freeze()');
    await waitDom(`/^\\+12%$/.test((document.querySelector('#macStressHost [data-mac-val="copper"]') || {}).textContent || '')`);
    driver.s6Copper = await ev(`(() => { const h = document.getElementById('macStressHost'); return { copperVal: h.querySelector('[data-mac-val="copper"]').textContent, level: h.querySelector('[data-mac-level]').textContent, assets: Array.from(h.querySelectorAll('.ml-asset-row')).map((x) => x.innerText.replace(/\\s+/g, ' ')), disclaimer: (h.querySelector('.ml-disclaimer') || {}).textContent || '' }; })()`);
  }, 'range mouseReleased + verify');
  // 3.0–3.22 指针轻移到输出列/免责声明附近并停留
  addPath(take, 2.98, 3.22, xEnd, yMid, 980, 480, 5);
  await take.run();
}

/* ============================== 场次调度 ============================== */
async function runCapture() {
  const all = !ONLY;
  const want = (k) => all || ONLY.includes(k);
  const meta = {};
  for (const sc of SCENES) {
    const k = sc.key;
    if (!want(k)) continue;
    sceneErrors = [];
    log('▶ 录制 ' + k + '（' + sc.seconds + 's）');
    try {
      if (k === 's0') {
        await prepareBrand('intro');
        await new Take('s0', 2.0).run();
      } else if (k === 's1') {
        meta.s1 = await prepareS1();
        info('S1 预热：OHLC=' + meta.s1.ohlc + '；折条 ' + meta.s1.fold + ' 项；' + meta.s1.snapMeta + '；.rv-in ' + meta.s1.rvIn + '；入场动画 ' + meta.s1.enterAnims);
        await recordS1(meta.s1);
        meta.s1.usTab = driver.s1Us;
        ok('S1 美股科技页签切换：' + JSON.stringify(driver.s1Us));
      } else if (k === 's2') {
        meta.s2 = await prepareS2();
        info('S2 预热：' + JSON.stringify({ map: meta.s2.mapSub, news: meta.s2.newsSub, pm: meta.s2.pmCards, rates: meta.s2.rates, cards: meta.s2.cards }));
        await recordS2(meta.s2);
        meta.s2.edit = driver.s2Edit; meta.s2.wide = driver.s2Wide; meta.s2.macro = driver.s2Macro;
        ok('S2 编辑布局/通栏/宏观全局：' + JSON.stringify({ edit: driver.s2Edit, wide: driver.s2Wide, macro: driver.s2Macro }));
      } else if (k === 's3') {
        meta.s3 = await prepareS3();
        info('S3 预热：klineCanvas=' + meta.s3.klineCanvas + ' chartOff=' + meta.s3.chartOff + '；' + meta.s3.finTitle + '；页签=' + meta.s3.tabs.join('/') + '；利润表 ' + meta.s3.incomeRows + ' 行');
        await recordS3(meta.s3);
        meta.s3.income = driver.s3Income; meta.s3.kpi = driver.s3Kpi; meta.s3.incomeEnd = driver.s3IncomeEnd;
        ok('S3 利润表/关键指标：' + JSON.stringify({ income: driver.s3Income, kpi: driver.s3Kpi }));
      } else if (k === 's4') {
        meta.s4 = await prepareS4();
        info('S4 预热：' + meta.s4.sub + '；概览=' + meta.s4.overview.join(' | ') + '；卡片=' + meta.s4.cards + '；走势图可用=' + meta.s4.trendAvailable);
        await recordS4(meta.s4);
        meta.s4.outcome = driver.s4Outcome; meta.s4.wiki = driver.s4Wiki;
        ok('S4 档位选中结果：' + JSON.stringify(driver.s4Outcome));
        if (!meta.s4.trendAvailable) info('S4 调整：点档位后的近 7 天走势图未渲染（getHistory 校验拒绝对象型 series），不拍走势/不写走势字幕');
        ok('S4 Wiki 抽屉：' + JSON.stringify({ title: driver.s4Wiki.title, secs: driver.s4Wiki.secs.length, search: driver.s4Wiki.search, width: driver.s4Wiki.width, closed: driver.s4Wiki.closed }));
      } else if (k === 's5') {
        meta.s5 = await prepareS5();
        info('S5 预热：theme=' + meta.s5.theme + '；AI 按钮=' + JSON.stringify(meta.s5.aiBtn) + '；主题按钮=' + JSON.stringify(meta.s5.themeBtn));
        await recordS5(meta.s5);
        meta.s5.open = driver.s5Open; meta.s5.themeRes = driver.s5Theme; meta.s5.cfg = driver.s5Cfg;
        ok('S5 预置会话：' + JSON.stringify({ meter: driver.s5Open.meter, sess: driver.s5Open.sess, divider: driver.s5Open.divider, tool: driver.s5Open.tool, cont: driver.s5Open.cont, rect: driver.s5Open.rect }));
        ok('S5 主题切换：' + JSON.stringify(driver.s5Theme) + '；配置面板 presets=' + driver.s5Cfg.presets.length + ' / 协议=' + driver.s5Cfg.proto.join('|') + ' / 仪表=' + driver.s5Cfg.meter);
      } else if (k === 's6') {
        meta.s6 = await prepareS6();
        info('S6 预热：theme=' + meta.s6.theme + '；scrollY=' + meta.s6.scrollY + '；hostTop=' + meta.s6.hostTop + '；初值=' + meta.s6.values.join(' / ') + '；' + meta.s6.level);
        await recordS6(meta.s6);
        meta.s6.oil = driver.s6Oil; meta.s6.copper = driver.s6Copper; meta.s6.copperDragValue = driver.s6CopperDragValue;
        ok('S6 油价冲击：' + JSON.stringify({ level: driver.s6Oil.level, assets: driver.s6Oil.assets }));
        ok('S6 铜 +12%：' + JSON.stringify({ dragValue: driver.s6CopperDragValue, copper: driver.s6Copper.copperVal, level: driver.s6Copper.level, assets: driver.s6Copper.assets }));
      } else if (k === 's7') {
        await prepareBrand('outro');
        await new Take('s7', 1.3).run();
      }
    } catch (e) {
      console.error('  ✗ ' + k + ' 失败：' + (e && e.stack || e));
      if (sceneErrors.length) console.error('  页面异常：' + JSON.stringify([...new Set(sceneErrors)].slice(0, 6)));
      throw e;
    }
    meta[k] = Object.assign(meta[k] || {}, { errors: sceneErrors.length, errorSamples: [...new Set(sceneErrors)].slice(0, 8) });
    if (sceneErrors.length) {
      const exc = sceneErrors.filter((x) => !x.startsWith('log:'));
      const net = sceneErrors.filter((x) => x.startsWith('log:'));
      info(k + ' 页面记录：JS 异常/console.error ' + exc.length + ' 条（' + [...new Set(exc)].slice(0, 3).join(' | ').slice(0, 240) + '）；浏览器网络失败日志 ' + net.length + ' 条（外部行情源预热期 4xx/5xx 降级，不入正片画面）');
      if (exc.length === 0) ok(k + ' 运行期 0 JS 异常 / 0 console.error（仅外部源网络日志 ' + net.length + ' 条）');
    } else ok(k + ' 运行期 0 JS 异常 / 0 console.error / 0 Log error');
  }
  if (all) fs.writeFileSync(path.join(WORK, 'capture-meta.json'), JSON.stringify(meta, null, 2));
  return meta;
}

/* ============================== 编码 / 合成 ============================== */
function ffmpeg(argv, opts = {}) {
  const r = spawnSync('ffmpeg', argv, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.status !== 0) throw new Error('ffmpeg 失败（' + argv.join(' ') + '）：\n' + (r.stderr || '').slice(-4000));
  return r;
}
function ffprobeJson(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('ffprobe 失败：' + r.stderr);
  return JSON.parse(r.stdout);
}
function frameCount(dir) {
  return fs.readdirSync(dir).filter((f) => /^f-\d{5}\.png$/.test(f)).length;
}

async function encodeClips() {
  fs.mkdirSync(CLIPS_DIR, { recursive: true });
  const clips = [];
  for (let si = 0; si < SCENES.length; si++) {
    const sc = SCENES[si];
    const dir = path.join(FRAMES_DIR, sc.key);
    if (!fs.existsSync(dir)) throw new Error('缺少帧目录：' + dir);
    const n = frameCount(dir);
    const expect = Math.round(sc.seconds * FPS);
    if (n !== expect) throw new Error(sc.key + ' 帧数不符：' + n + ' ≠ ' + expect);
    // 非末场：末尾复制 6 帧（0.2s）作为叠化尾帧；片尾场不复制
    const extra = si < SCENES.length - 1 ? Math.round(XFADE * FPS) : 0;
    const extDir = path.join(CLIPS_DIR, sc.key + '-seq');
    fs.rmSync(extDir, { recursive: true, force: true }); fs.mkdirSync(extDir, { recursive: true });
    for (let i = 0; i < n; i++) {
      fs.copyFileSync(path.join(dir, 'f-' + String(i).padStart(5, '0') + '.png'), path.join(extDir, 'f-' + String(i).padStart(5, '0') + '.png'));
    }
    for (let i = 1; i <= extra; i++) {
      fs.copyFileSync(path.join(dir, 'f-' + String(n - 1).padStart(5, '0') + '.png'), path.join(extDir, 'f-' + String(n - 1 + i).padStart(5, '0') + '.png'));
    }
    const mp4 = path.join(CLIPS_DIR, sc.key + '.mp4');
    ffmpeg(['-y', '-v', 'error', '-framerate', String(FPS), '-i', path.join(extDir, 'f-%05d.png'), '-frames:v', String(n + extra), '-c:v', 'libx264', '-preset', 'fast', '-crf', '15', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-g', '60', '-movflags', '+faststart', mp4]);
    const p = ffprobeJson(mp4);
    const frames = Number(p.streams[0].nb_frames);
    if (frames !== n + extra) throw new Error(sc.key + ' clip 帧数不符：' + frames + ' ≠ ' + (n + extra));
    clips.push({ key: sc.key, mp4, frames, duration: Number(p.format.duration) });
    log('  clip ' + sc.key + '：' + frames + ' 帧 / ' + Number(p.format.duration).toFixed(3) + 's');
  }
  return clips;
}

function buildAudioBed() {
  const backup = path.join(WORK, 'old-demo.mp4');
  if (!fs.existsSync(backup)) {
    if (!fs.existsSync(MP4_OUT)) throw new Error('缺少旧 MP4，无法复用音轨：' + MP4_OUT);
    fs.copyFileSync(MP4_OUT, backup);
  }
  const oldWav = path.join(WORK, 'old-audio.wav');
  ffmpeg(['-y', '-v', 'error', '-i', backup, '-vn', '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', oldWav]);
  const probe = ffprobeJson(oldWav);
  const srcDur = Number(probe.format.duration);
  info('旧片音轨：' + srcDur.toFixed(3) + 's（' + probe.streams[0].codec_name + ' ' + probe.streams[0].sample_rate + 'Hz ' + probe.streams[0].channels + 'ch）');
  // 测量旧音轨积分响度，计算到 -16 LUFS 的静态增益（不改变音色，只做整体电平）
  const meas = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', oldWav, '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const tail = (meas.stderr || '').slice(-4000);
  const mI = /I:\s*(-?[\d.]+)\s*LUFS/.exec(tail);
  const srcI = mI ? Number(mI[1]) : -16;
  const gain = clamp(-16 - srcI, -12, 12);
  info('旧音轨积分响度 I=' + srcI.toFixed(2) + ' LUFS → 目标 -16 LUFS，静态增益 ' + gain.toFixed(2) + ' dB');
  // 无缝续接：A=0..26.6s；B=源 25.6..31.4s（跨过 27.15s 循环边界；stream_loop 1 提供二次循环），acrossfade d=1.0 → 总长 31.4s
  const bedWav = path.join(WORK, 'bed.wav');
  const A = 26.6, Bstart = 25.6, total = TOTAL_SECONDS; // 31.4; B len = total - A + 1.0 = 5.8
  const fc = `[0:a]atrim=0:${A},asetpts=N/SR/TB[a];[0:a]atrim=${Bstart}:${Bstart + (total - A + 1.0)},asetpts=N/SR/TB[b];[a][b]acrossfade=d=1:c1=tri:c2=tri,volume=${gain.toFixed(2)}dB,afade=t=in:st=0:d=0.35,afade=t=out:st=${(total - 0.9).toFixed(2)}:d=0.9[out]`;
  ffmpeg(['-y', '-v', 'error', '-stream_loop', '1', '-i', oldWav, '-filter_complex', fc, '-map', '[out]', '-t', String(total), '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', bedWav]);
  const bp = ffprobeJson(bedWav);
  // 验证成品配乐响度
  const meas2 = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', bedWav, '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const tail2 = (meas2.stderr || '').slice(-4000);
  const mI2 = /I:\s*(-?[\d.]+)\s*LUFS/.exec(tail2);
  const mPeak = /Peak:\s*(-?[\d.]+)\s*dBFS/.exec(tail2.split('True peak:').pop() || '');
  info('配乐床：' + Number(bp.format.duration).toFixed(3) + 's，积分响度 I=' + (mI2 ? mI2[1] : '?') + ' LUFS（含淡入淡出），峰 ' + (mPeak ? mPeak[1] : '?') + ' dBFS');
  return { bedWav, srcDur, srcI, gain, bedI: mI2 ? Number(mI2[1]) : null };
}

function assembleVideo(clips, bedWav) {
  // xfade 链：offset 逐场累加（每场秒数之和），叠化 0.2s 吃掉每场额外尾帧
  const cuts = [];
  let acc = 0;
  for (let i = 0; i < SCENES.length - 1; i++) { acc += SCENES[i].seconds; cuts.push(+acc.toFixed(3)); }
  info('xfade offset：' + cuts.join(', ') + '；目标总长 ' + TOTAL_SECONDS + 's');
  const inputs = [];
  for (const c of clips) inputs.push('-i', c.mp4);
  inputs.push('-i', bedWav);
  const filterParts = [];
  let prev = '[0:v]';
  for (let i = 1; i < clips.length; i++) {
    const out = i === clips.length - 1 ? '[vout]' : '[vx' + i + ']';
    filterParts.push(`${prev}[${i}:v]xfade=transition=fade:duration=${XFADE}:offset=${cuts[i - 1]}${out}`);
    prev = out;
  }
  const filter = filterParts.join(';');
  const tmpOut = path.join(WORK, 'final.mp4');
  const totalFrames = Math.round(TOTAL_SECONDS * FPS);
  ffmpeg([
    '-y', '-v', 'error', ...inputs,
    '-filter_complex', filter,
    '-map', '[vout]', '-map', `${clips.length}:a:0`,
    '-frames:v', String(totalFrames), '-r', String(FPS),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-pix_fmt', 'yuv420p', '-g', '60', '-profile:v', 'high', '-level', '4.0',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-t', String(TOTAL_SECONDS), '-movflags', '+faststart', tmpOut,
  ]);
  fs.mkdirSync(DEMO_DIR, { recursive: true });
  fs.copyFileSync(tmpOut, MP4_OUT);
  return tmpOut;
}

function encodeGif(mp4) {
  const gifTmp = path.join(WORK, 'demo.gif');
  const pal = path.join(WORK, 'palette.png');
  // 840×525 · 10–11fps：256 色 bayer 抖动在 840×525 下约 8.8MB，超过 6MB 目标；
  // 改为 area 抗锯齿缩放 + Atkinson 误差扩散抖动 + 160 色（约 5.9MB），按序退让并保留 10MB 硬上限。
  const attempts = [
    { fps: 11, colors: 160, dither: 'atkinson', scale: 'area' },
    { fps: 10, colors: 160, dither: 'atkinson', scale: 'area' },
    { fps: 10, colors: 128, dither: 'atkinson', scale: 'area' },
    { fps: 10, colors: 128, dither: 'bayer:bayer_scale=5', scale: 'area' },
    { fps: 10, colors: 96, dither: 'none', scale: 'area' },
  ];
  let lastSize = 0;
  for (const a of attempts) {
    const base = 'fps=' + a.fps + ',scale=840:525:flags=' + a.scale;
    ffmpeg(['-y', '-v', 'error', '-i', mp4, '-an', '-vf', base + ',palettegen=max_colors=' + a.colors + ':stats_mode=diff:reserve_transparent=0', '-frames:v', '1', pal]);
    const use = 'paletteuse=dither=' + a.dither + ':diff_mode=rectangle';
    ffmpeg(['-y', '-v', 'error', '-i', mp4, '-i', pal, '-an', '-filter_complex', `[0:v]${base}[x];[x][1:v]${use}`, '-loop', '0', gifTmp]);
    lastSize = fs.statSync(gifTmp).size;
    info('GIF 尝试 fps=' + a.fps + ' colors=' + a.colors + ' dither=' + a.dither + ' scale=' + a.scale + ' → ' + lastSize + ' B');
    if (lastSize <= 6 * 1024 * 1024) break;
  }
  fs.copyFileSync(gifTmp, GIF_OUT);
  return { size: lastSize };
}

async function post() {
  log('\n▶ 编码片段');
  const clips = await encodeClips();
  log('\n▶ 生成配乐床（复用旧 MP4 音轨）');
  const audio = buildAudioBed();
  log('\n▶ 合成 MP4（xfade 叠化 0.2s + AAC）');
  assembleVideo(clips, audio.bedWav);
  const mp = ffprobeJson(MP4_OUT);
  const v = mp.streams.find((s) => s.codec_type === 'video');
  const a = mp.streams.find((s) => s.codec_type === 'audio');
  log('  MP4：' + v.codec_name + ' ' + v.width + 'x' + v.height + ' / ' + v.pix_fmt + ' / ' + v.r_frame_rate + ' / ' + Number(mp.format.duration).toFixed(3) + 's / ' + fs.statSync(MP4_OUT).size + ' B / audio=' + (a ? a.codec_name + ' ' + a.sample_rate + 'Hz ' + a.channels + 'ch' : '无'));
  log('\n▶ 生成 GIF（840×525 · 10–11fps · 调色板优化）');
  const gi = encodeGif(MP4_OUT);
  const gp = ffprobeJson(GIF_OUT);
  const gv = gp.streams.find((s) => s.codec_type === 'video');
  log('  GIF：' + gv.width + 'x' + gv.height + ' / ' + Number(gp.format.duration).toFixed(3) + 's / ' + fs.statSync(GIF_OUT).size + ' B');
  if (fs.statSync(GIF_OUT).size > 6 * 1024 * 1024) console.warn('  ⚠ GIF 超过 6MB 目标：' + fs.statSync(GIF_OUT).size + ' B');
  if (fs.statSync(GIF_OUT).size > 10 * 1024 * 1024) throw new Error('GIF 超过 10MB 硬上限');
  return { audio, gif: gi };
}

/* ============================== 主入口 ============================== */
let exitCode = 0;
try {
  fs.mkdirSync(WORK, { recursive: true });
  if (ASSEMBLE_ONLY) {
    await post();
  } else {
    fs.rmSync(PROFILE_DIR, { recursive: true, force: true });
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
    await launch();
    await runCapture();
    if (!SKIP_ENCODE && (!ONLY || ONLY.length === SCENES.length)) {
      await post();
    } else if (!SKIP_ENCODE) {
      info('仅录了部分场次（--only），跳过编码。合成请跑全流程或 --assemble。');
    }
  }
} catch (e) {
  exitCode = 1;
  console.error('✗ 失败：' + (e && e.stack || e));
} finally {
  shutdown();
  await sleep(250);
  if (!KEEP_WORK && !ASSEMBLE_ONLY && exitCode === 0) {
    try { fs.rmSync(WORK, { recursive: true, force: true }); } catch (e) { /* 清理失败不阻塞 */ }
  }
  process.exit(exitCode);
}
