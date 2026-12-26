/* academy-gate.js —— 科普入口（白话金融）的总开关
   设置里可以整个关掉：关掉后
     · 悬停浮出的「这是什么」不再出现
     · 顶栏的「白话金融 ↗」链接消失
     · 详情页顶栏的「在白话金融里看解释」消失
     · 概念标记不再显示可悬停的光标
   单独放一个模块，是为了这段逻辑能被 node 直接单测（效果全在 DOM 上，断言也全在 DOM 上）。 */
(function () {
  'use strict';

  /* 相对子路径（Wave 3 收口）：academy 挂在本站 /academy/ 下，与 js/data/academy-gloss.js
     的 BASE 同款相对写法——Pages /openfinlens/ 前缀与本地根路径双部署都解析正确，
     不再写死 github.io 域名（QR 这类必须绝对 URL 的场景在 pmshare/qr 里自己拼）。 */
  const BASE = 'academy/';

  /** 当前是否开着（默认开；老用户没存过这项也算开） */
  function isOn() {
    try {
      const s = window.Store && window.Store.settings ? window.Store.settings.get() : null;
      return s ? s.academy !== false : true;
    } catch (e) { return true; }
  }

  /** 把开关状态同步到所有相关 DOM 上；返回最终状态 */
  function apply(on) {
    const v = !!on;
    if (document.body) document.body.dataset.academy = v ? 'on' : 'off';
    if (document.documentElement && document.documentElement.dataset) {
      document.documentElement.dataset.academy = v ? 'on' : 'off';
    }

    const link = document.getElementById('academyLink');
    if (link) link.hidden = !v;

    const gl = document.getElementById('detailGloss');
    if (gl) gl.hidden = !v;

    if (document.querySelectorAll) {
      document.querySelectorAll('.detail-asset-link').forEach((a) => { a.hidden = !v; });
    }

    // ETF 面板里那条「看不懂这些基金」的科普入口，跟顶栏链接一起开关
    const eg = document.getElementById('etfGloss');
    if (eg) eg.hidden = !v;

    const sw = document.getElementById('swAcademy');
    if (sw) {
      sw.classList.toggle('on', v);
      sw.setAttribute('aria-checked', String(v));
    }

    if (window.GlossTip) window.GlossTip.apply(v);
    if (!v && window.WikiDrawer && typeof window.WikiDrawer.close === 'function') window.WikiDrawer.close();
    return v;
  }

  /** 切换并落盘 */
  function toggle() {
    const next = !isOn();
    if (window.Store && window.Store.settings) window.Store.settings.set({ academy: next });
    return apply(next);
  }

  window.AcademyGate = { isOn, apply, toggle, BASE };
})();
