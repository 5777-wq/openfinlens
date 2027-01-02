/* wiki-drawer.js —— 终端内「白话金融」Wiki 侧边解释抽屉
 * 点击终端里任意带虚线下划线的概念词、[?] 按钮或标的问号，即在右侧滑出完整四段式词条卡片：
 *   一句话 / 换个比喻 / 看组数字 / 容易踩的坑 + 文内 [[id|显示文本]] 交叉跳转 + 同类相关词条 + 词条搜索。
 * 数据来源：首次打开时懒加载一次 academy/data/content/glossary.json（本地静态文件，零第三方依赖）；
 * 离线或加载失败时平滑回退到 window.Explain.CONCEPT_NOTES。
 */
(function () {
  'use strict';

  const CAT_LABEL = {
    data: '盘面与数据',
    fund: '基金与策略',
    asset: '资产与市场',
    option: '期权',
    macro: '宏观与利率',
    basic: '基础概念',
    micro: '行为与微观',
    player: '市场参与者',
    risk: '风险管理',
    tech: '技术指标',
  };

  const STUDY_STORAGE_KEY = 'ofl_study_progress_v1';
  const STARTER_TRACK = ['pe-ratio', 'pb-ratio', 'roe', 'turnover-rate', 'candlestick', 'moving-average', 'rsi', 'max-drawdown', 'yield-curve', 'risk-free-rate', 'market-breadth', 'etf'];
  const STOCK_QUICK_TERMS = ['pe-ratio', 'pb-ratio', 'roe', 'max-drawdown', 'turnover-rate', 'dividend-yield'];
  const CONTEXT_TERMS = {
    detail: ['pe-ratio', 'pb-ratio', 'roe', 'turnover-rate', 'max-drawdown', 'moving-average'],
    macro: ['yield-curve', 'inversion', 'cpi', 'dollar-index', 'risk-free-rate', 'stress-test'],
    compare: ['etf', 'momentum', 'low-vol', 'max-drawdown', 'sharpe-ratio', 'expense-ratio'],
    events: ['prediction-market', 'cpi', 'fomc', 'dollar-index', 'risk-free-rate'],
    ussig: ['rsi', 'moving-average', 'momentum', 'max-drawdown', 'sec-13f'],
    market: ['market-breadth', 'pe-ratio', 'dragon-tiger-list', 'southbound', 'etf', 'yield-curve'],
  };
  const IC_BACK = '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>';
  const IC_BOOK = '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4h7a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2Z"/><path d="M22 4h-7a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h8Z"/></svg>';
  const IC_CLOSE = '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

  let termsCache = null;
  let termsPromise = null;
  let backdrop = null;
  let drawer = null;
  let els = null;
  let stack = [];         // [{ kind:'term'|'note', id, opts }]
  let lastFocus = null;
  let openState = false;
  let closeTimer = 0;

  const esc = (s) => (window.U && window.U.escapeHTML
    ? window.U.escapeHTML(s)
    : String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    )));

  function academyBase() {
    return (window.AcademyGloss && window.AcademyGloss.BASE) ? window.AcademyGloss.BASE : 'academy/';
  }

  function safeAcademyHref(raw) {
    const s = String(raw || '').trim();
    const base = academyBase();
    if (!s) return '';
    if (s.indexOf(base) === 0 && !/^(javascript|data|vbscript):/i.test(s)) return s;
    return '';
  }

  function loadGlossary() {
    if (termsCache) return Promise.resolve(termsCache);
    if (termsPromise) return termsPromise;
    const url = academyBase() + 'data/content/glossary.json';
    termsPromise = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then((j) => {
        termsCache = (j && j.terms && typeof j.terms === 'object') ? j.terms : {};
        return termsCache;
      })
      .catch(() => {
        termsPromise = null;
        return null;
      });
    return termsPromise;
  }

  /* 将 **加粗** 与 [[id|显示文本]] 转为安全 HTML；先整体转义，再做受控标签替换 */
  function renderRichText(raw, terms) {
    const map = terms || termsCache || {};
    let out = esc(raw == null ? '' : raw);
    out = out.replace(/\[\[([a-z0-9-]+)(?:\|([^\]]+))?\]\]/gi, (m, id, label) => {
      const key = String(id).toLowerCase();
      const hit = map[key];
      const text = label || (hit && hit.term) || id;
      if (hit) {
        return `<button type="button" class="wiki-xref" data-wikiterm="${esc(key)}">${text}</button>`;
      }
      return text;
    });
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    return out;
  }

  function relatedIds(id, cat, terms) {
    const map = terms || {};
    const notes = (window.Explain && window.Explain.CONCEPT_NOTES) || {};
    const sameCat = [];
    for (const k of Object.keys(map)) {
      if (k === id) continue;
      if (cat && map[k].cat === cat) sameCat.push(k);
    }
    sameCat.sort((a, b) => {
      const ha = notes[a] ? 1 : 0;
      const hb = notes[b] ? 1 : 0;
      if (ha !== hb) return hb - ha;
      return String(map[a].term || a).localeCompare(String(map[b].term || b), 'zh-CN');
    });
    return sameCat.slice(0, 6);
  }

  function searchTerms(q, terms) {
    const kw = String(q || '').trim().toLowerCase();
    if (!kw || !terms) return [];
    const scored = [];
    for (const [id, t] of Object.entries(terms)) {
      if (!t) continue;
      const term = String(t.term || '').toLowerCase();
      const alias = String(t.alias || '').toLowerCase();
      const kws = Array.isArray(t.kw) ? t.kw.join(' ').toLowerCase() : '';
      let score = 0;
      if (term === kw || id === kw) score = 100;
      else if (term.startsWith(kw) || id.startsWith(kw)) score = 70;
      else if (term.includes(kw)) score = 50;
      else if (alias.includes(kw) || kws.includes(kw)) score = 30;
      else if (String(t.one || '').toLowerCase().includes(kw)) score = 10;
      if (score > 0) scored.push({ id, t, score });
    }
    scored.sort((a, b) => b.score - a.score || String(a.t.term).localeCompare(String(b.t.term), 'zh-CN'));
    return scored.slice(0, 8);
  }

  function getLiveSnap() {
    try {
      return (window.AppNav && typeof window.AppNav.getLiveSnapshot === 'function')
        ? window.AppNav.getLiveSnapshot({ includeUser: false })
        : null;
    } catch (e) {
      return null;
    }
  }

  function buildWikiPrompt(entry, terms) {
    const snap = getLiveSnap();
    const focus = (snap && snap.focus) ? (snap.focus.name || snap.focus.symbol || '') : '';
    if (!entry) return '请用金融小白能听懂的大白话结合当前盘面解释这个概念，并说明常见误区（只讲事实，不给买卖建议）。';
    if (entry.kind === 'term') {
      const t = terms && terms[entry.id];
      const label = (t && t.term) || (entry.opts && entry.opts.title) || entry.id;
      return focus
        ? `请用金融小白能听懂的大白话解释「${label}」，并结合我当前正在看的 ${focus} 盘面举例说明它代表什么、容易踩什么坑（只讲事实，不给买卖建议）。`
        : `请用金融小白能听懂的大白话解释「${label}」，结合当前盘面说说怎么看这个指标以及容易踩什么坑（只讲事实，不给买卖建议）。`;
    }
    const title = (entry.opts && entry.opts.title) || '当前标的';
    return `请用金融小白能听懂的大白话结合当前盘面介绍「${title}」核心该看哪几个指标、有哪些常见误区（只讲事实，不给买卖建议）。`;
  }

  function buildWikiTermObj(entry, terms) {
    if (!entry || entry.kind !== 'term') return null;
    const t = terms && terms[entry.id];
    if (!t) return { id: entry.id, term: (entry.opts && entry.opts.title) || entry.id };
    return {
      id: entry.id,
      term: t.term || entry.id,
      one: t.one || '',
      metaphor: t.metaphor || '',
      pit: t.pit || '',
    };
  }

  function copyWikiText(txt, btnEl) {
    if (!txt) return;
    const done = () => {
      if (!btnEl) return;
      const orig = btnEl.textContent || '免 Key 复制给外部 AI';
      btnEl.textContent = '已复制，去粘贴';
      setTimeout(() => { btnEl.textContent = orig; }, 1600);
    };
    const fallback = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = txt;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
        document.body.removeChild(ta);
        if (ok) done();
      } catch (e) { /* ignore */ }
    };
    if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(txt).then(done).catch(fallback);
    } else {
      fallback();
    }
  }

  function aiBarHtml() {
    return `<div class="wiki-ai-bar">
        <button type="button" class="wiki-ai-btn" data-wikiask="1">结合当前盘面问 AI</button>
        <button type="button" class="wiki-ai-copy" data-wikicopy="1">免 Key 复制给外部 AI</button>
      </div>`;
  }

  function ensureDom() {
    if (drawer) return drawer;
    backdrop = document.createElement('div');
    backdrop.className = 'wiki-backdrop';
    backdrop.hidden = true;

    drawer = document.createElement('aside');
    drawer.className = 'wiki-drawer';
    drawer.id = 'wikiDrawer';
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-modal', 'true');
    drawer.setAttribute('aria-labelledby', 'wikiTitle');
    drawer.hidden = true;
    drawer.innerHTML = `<div class="wiki-hd">
        <div class="wiki-hd-left">
          <button type="button" class="wiki-back" id="wikiBack" hidden>${IC_BACK}<span>上一条</span></button>
          <span class="wiki-eyebrow">${IC_BOOK}<span>白话金融 · WIKI</span></span>
        </div>
        <button type="button" class="wiki-close" id="wikiClose" aria-label="关闭解释">${IC_CLOSE}</button>
      </div>
      <div class="wiki-search-wrap">
        <input class="wiki-search" id="wikiSearch" type="search" autocomplete="off"
               placeholder="搜白话金融词条（如 市盈率 / VWAP / 13F）" aria-label="搜索白话金融词条">
        <div class="wiki-search-res" id="wikiSearchRes" role="listbox" hidden></div>
      </div>
      <div class="wiki-body" id="wikiBody"></div>
      <div class="wiki-foot" id="wikiFoot"></div>`;

    document.body.appendChild(backdrop);
    document.body.appendChild(drawer);

    els = {
      back: drawer.querySelector('#wikiBack'),
      close: drawer.querySelector('#wikiClose'),
      search: drawer.querySelector('#wikiSearch'),
      searchRes: drawer.querySelector('#wikiSearchRes'),
      body: drawer.querySelector('#wikiBody'),
      foot: drawer.querySelector('#wikiFoot'),
    };

    backdrop.addEventListener('click', close);
    els.close.addEventListener('click', close);
    els.back.addEventListener('click', () => {
      if (stack.length <= 1) return;
      stack.pop();
      const prev = stack[stack.length - 1];
      paintEntry(prev, termsCache);
    });

    drawer.addEventListener('click', (e) => {
      const askBtn = e.target && e.target.closest ? e.target.closest('[data-wikiask]') : null;
      if (askBtn) {
        e.preventDefault();
        const cur = stack[stack.length - 1];
        const q = buildWikiPrompt(cur, termsCache);
        close();
        if (window.AiDrawer && typeof window.AiDrawer.askWithContext === 'function') {
          window.AiDrawer.askWithContext(q);
        } else if (window.AiDrawer && typeof window.AiDrawer.open === 'function') {
          window.AiDrawer.open({ prompt: q });
        }
        return;
      }
      const copyBtn = e.target && e.target.closest ? e.target.closest('[data-wikicopy]') : null;
      if (copyBtn) {
        e.preventDefault();
        const cur = stack[stack.length - 1];
        const q = buildWikiPrompt(cur, termsCache);
        const termObj = buildWikiTermObj(cur, termsCache);
        const snap = getLiveSnap();
        const txt = (window.ScreenSnapshot && typeof window.ScreenSnapshot.toPromptText === 'function')
          ? window.ScreenSnapshot.toPromptText(snap, { beginner: true, question: q, term: termObj })
          : q;
        copyWikiText(txt, copyBtn);
        return;
      }
      const btn = e.target && e.target.closest ? e.target.closest('[data-wikiterm]') : null;
      if (!btn) return;
      e.preventDefault();
      const id = btn.getAttribute('data-wikiterm');
      if (!id) return;
      els.searchRes.hidden = true;
      els.search.value = '';
      openTerm(id);
    });

    els.search.addEventListener('input', () => {
      const q = els.search.value;
      if (!q.trim()) {
        els.searchRes.hidden = true;
        els.searchRes.innerHTML = '';
        return;
      }
      const run = (terms) => {
        const hits = searchTerms(q, terms);
        if (!hits.length) {
          els.searchRes.innerHTML = '<div class="wiki-sr-empty">没有找到匹配词条</div>';
          els.searchRes.hidden = false;
          return;
        }
        els.searchRes.innerHTML = hits.map(({ id, t }) => `<button type="button" class="wiki-sr-item" role="option" data-wikiterm="${esc(id)}">
            <span class="wiki-sr-t">${esc(t.term)}</span>
            <span class="wiki-sr-c">${esc(CAT_LABEL[t.cat] || t.cat || '')}</span>
          </button>`).join('');
        els.searchRes.hidden = false;
      };
      if (termsCache) run(termsCache);
      else loadGlossary().then((t) => { if (t && els.search.value === q) run(t); });
    });

    els.search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !els.searchRes.hidden) {
        e.stopPropagation();
        els.searchRes.hidden = true;
        return;
      }
      if (e.key === 'Enter') {
        const first = els.searchRes.querySelector('[data-wikiterm]');
        if (first) {
          e.preventDefault();
          first.click();
        }
      }
    });

    document.addEventListener('keydown', (e) => {
      if (!openState || e.key !== 'Escape') return;
      e.preventDefault();
      close();
    });
    return drawer;
  }

  function showDrawer() {
    ensureDom();
    if (!openState) {
      lastFocus = document.activeElement;
    }
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0; }
    if (backdrop.classList && backdrop.classList.remove) backdrop.classList.remove('is-closing');
    if (drawer.classList && drawer.classList.remove) drawer.classList.remove('is-closing');
    backdrop.hidden = false;
    drawer.hidden = false;
    openState = true;
    // Focus close button so keyboard users land inside dialog immediately
    if (els && els.close && els.close.focus) {
      try { els.close.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
    }
  }

  function renderFooter(href, label) {
    const safe = safeAcademyHref(href);
    const linkHtml = safe
      ? `<a class="wiki-ext" href="${esc(safe)}" target="_blank" rel="noopener">${esc(label || '在白话金融完整站打开 ↗')}</a>`
      : `<a class="wiki-ext" href="${esc(academyBase())}" target="_blank" rel="noopener">打开白话金融词库 ↗</a>`;
    els.foot.innerHTML = `${linkHtml}<span class="wiki-foot-hint">Esc 关闭</span>`;
  }

  function domText(id) {
    try {
      const el = document && document.getElementById ? document.getElementById(id) : null;
      return el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '';
    } catch (e) { return ''; }
  }

  function extractLiveMetric(termId, snap) {
    const parts = [];
    const focus = snap && snap.focus;
    if (focus && (focus.name || focus.symbol)) {
      const label = (domText('detailName') && domText('detailName') !== '—' && snap && snap.view && snap.view.view === 'detail')
        ? domText('detailName')
        : (focus.name || focus.symbol);
      const px = (focus.price !== undefined && focus.price !== null && Number.isFinite(Number(focus.price)))
        ? String(focus.price)
        : ((snap && snap.view && snap.view.view === 'detail' && domText('detailPrice') !== '--') ? domText('detailPrice') : '');
      let rawDomChg = '';
      if (snap && snap.view && snap.view.view === 'detail') {
        try {
          const chgEl = document && document.getElementById ? document.getElementById('detailChg') : null;
          if (chgEl && chgEl.querySelectorAll) {
            const spans = chgEl.querySelectorAll('span');
            rawDomChg = spans.length ? String(spans[spans.length - 1].textContent || '').trim() : String(chgEl.textContent || '').trim();
          } else {
            rawDomChg = domText('detailChg');
          }
        } catch (e) { rawDomChg = domText('detailChg'); }
      }
      const pctMatch = /[+-]?\d+(?:\.\d+)?%$/.exec(rawDomChg === '--' ? '' : rawDomChg)
        || /([+-]?\d{1,3}\.\d{1,2}%)/.exec(rawDomChg === '--' ? '' : rawDomChg);
      const pct = (focus.changePct !== undefined && focus.changePct !== null && Number.isFinite(Number(focus.changePct)))
        ? ((Number(focus.changePct) > 0 ? '+' : '') + Number(focus.changePct).toFixed(2) + '%')
        : (pctMatch ? (pctMatch[1] || pctMatch[0]) : '');
      parts.push(label + (px ? (' · 现价 ' + px + (pct ? ' (' + pct + ')' : '')) : ''));
    }
    const id = String(termId || '').toLowerCase();
    if (id === 'market-breadth') {
      const score = domText('moodScore');
      if (score && score !== '--') parts.push('A股情绪温度 ' + score);
    } else if (id === 'inversion' || id === 'yield-curve') {
      const sp = domText('macSpreadBar');
      if (sp) parts.push(sp.slice(0, 48));
    } else if (/^(pe-ratio|pb-ratio|roe|turnover-rate|market-cap)$/.test(id)) {
      const stats = domText('detailStats') + ' ' + domText('detailInsight');
      const reMap = {
        'pe-ratio': /PE(?:\(TTM\)|动|静)?\s*[:：]?\s*([0-9.-]+)/i,
        'pb-ratio': /PB\s*[:：]?\s*([0-9.-]+)/i,
        roe: /ROE\s*[:：]?\s*([0-9.-]+%?)/i,
        'turnover-rate': /换手(?:率)?\s*[:：]?\s*([0-9.-]+%?)/i,
        'market-cap': /总市值\s*[:：]?\s*([0-9.]+[亿万])/i,
      };
      const m = reMap[id] && reMap[id].exec(stats);
      if (m) parts.push(m[0]);
    }
    return parts.filter(Boolean).join(' · ');
  }

  function liveCtxHtml(termId) {
    const info = extractLiveMetric(termId, getLiveSnap());
    if (!info) return '';
    return `<div class="wiki-live-ctx"><span class="wiki-live-ctx-k">当前盘面</span>${esc(info)}</div>`;
  }

  function contextKeyOf(snap) {
    const v = snap && snap.view;
    if (v && v.view === 'detail') return 'detail';
    const tab = v && v.tab;
    const p = v && v.primary;
    if (tab === 'fxmacro') return 'macro';
    if (p === 'fund' || tab === 'compare') return 'compare';
    if (p === 'events' || tab === 'events') return 'events';
    if (p === 'ussig' || tab === 'ussig') return 'ussig';
    return 'market';
  }

  function isAcademyOff() {
    try {
      return document.documentElement.dataset.academy === 'off' || (document.body && document.body.dataset.academy === 'off');
    } catch (e) { return false; }
  }

  function readStudyMap() {
    try {
      const raw = window.localStorage && window.localStorage.getItem(STUDY_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return (parsed && parsed.read && typeof parsed.read === 'object') ? parsed.read : {};
    } catch (e) { return {}; }
  }

  function recordRead(id) {
    const key = String(id || '').trim().toLowerCase();
    if (!key || !/^[a-z0-9-]+$/.test(key) || isAcademyOff()) return false;
    try {
      if (!window.localStorage) return false;
      const map = readStudyMap();
      if (!map[key]) {
        const keys = Object.keys(map);
        if (keys.length >= 400) return false;
        map[key] = Date.now();
        window.localStorage.setItem(STUDY_STORAGE_KEY, JSON.stringify({ read: map, updatedAt: Date.now() }));
      }
      return true;
    } catch (e) { return false; }
  }

  function getProgress() {
    const readMap = readStudyMap();
    const count = Object.keys(readMap).length;
    const starterDone = STARTER_TRACK.filter((k) => !!readMap[k]).length;
    return { readMap, count, starterDone, starterTotal: STARTER_TRACK.length };
  }

  function nextSuggestion(terms) {
    const readMap = readStudyMap();
    for (let i = 0; i < STARTER_TRACK.length; i++) {
      const k = STARTER_TRACK[i];
      if (!readMap[k]) {
        if (!terms || terms[k]) return k;
      }
    }
    return null;
  }

  function progressBarHtml(terms) {
    if (isAcademyOff()) return '';
    const prog = getProgress();
    const totalTerms = (terms && Object.keys(terms).length) || 306;
    const pct = Math.min(100, Math.round((prog.starterDone / prog.starterTotal) * 100));
    const nextId = nextSuggestion(terms);
    const nextLabel = nextId ? ((terms && terms[nextId] && terms[nextId].term) || nextId) : '';
    const nextHtml = nextId
      ? `<button type="button" class="wiki-prog-next" data-wikiterm="${esc(nextId)}"><span>下一步建议看</span><b>${esc(nextLabel)} →</b></button>`
      : `<div class="wiki-prog-next"><span>入门 12 词已全部点亮</span><b>继续自由探索</b></div>`;
    return `<div class="wiki-progress">
        <div class="wiki-prog-top"><span>已点亮 <b>${prog.count}</b> / ${totalTerms} 个概念</span><span>入门 <b>${prog.starterDone}</b>/${prog.starterTotal}</span></div>
        <div class="wiki-prog-track" aria-hidden="true"><i style="width:${Math.max(prog.starterDone ? 6 : 0, pct)}%"></i></div>
        ${nextHtml}
      </div>`;
  }

  function renderContextEntry(terms) {
    const snap = getLiveSnap();
    const key = contextKeyOf(snap);
    const labelMap = {
      detail: '个股详情',
      macro: '宏观与利率',
      compare: '基金与对比',
      events: '事件与预测',
      ussig: '美股信号',
      market: '市场总览',
    };
    const ids = CONTEXT_TERMS[key] || CONTEXT_TERMS.market;
    const notes = (window.Explain && window.Explain.CONCEPT_NOTES) || {};
    const readMap = readStudyMap();
    const cards = ids.map((rid) => {
      const t = terms && terms[rid];
      const title = (t && t.term) || rid;
      const desc = (t && t.one) || notes[rid] || '点击查看四段式白话解释与常见误区';
      const done = readMap[rid] ? '<i class="wiki-ctx-done">✓ 已读</i>' : '';
      return `<button type="button" class="wiki-ctx-card" data-wikiterm="${esc(rid)}"><span class="wiki-ctx-card-hd"><b>${esc(title)}</b>${done}</span><span>${esc(String(desc).replace(/\[\[([a-z0-9-]+)(?:\|([^\]]+))?\]\]/gi, (_m, _id, lbl) => lbl || _id).replace(/\*\*/g, ''))}</span></button>`;
    }).join('');
    els.body.innerHTML = `${liveCtxHtml('')}
      <div class="wiki-title-row">
        <h2 id="wikiTitle" class="wiki-title">本页核心概念速读</h2>
        <span class="wiki-cat">${esc(labelMap[key] || '市场总览')}</span>
      </div>
      <p class="wiki-alias">结合当前页面精选的高频术语，点击直接展开四段式白话解释；也可在上方搜索 306 个词条。</p>
      ${progressBarHtml(terms)}
      <div class="wiki-ctx-chips">${cards}</div>
      ${aiBarHtml()}`;
    renderFooter(academyBase(), '打开白话金融完整站 ↗');
  }

  function renderTermEntry(id, opts, terms) {
    recordRead(id);
    const t = terms && terms[id];
    const notes = (window.Explain && window.Explain.CONCEPT_NOTES) || {};
    const fallbackOne = notes[id] || '';
    const liveHtml = liveCtxHtml(id);
    const leadHtml = (opts && opts.lead)
      ? `<div class="wiki-lead"><span class="wiki-lead-k">${esc(opts.title || '当前标的')}</span><p>${esc(opts.lead)}</p></div>`
      : '';

    if (!t) {
      els.body.innerHTML = `${liveHtml}${leadHtml}
        <h2 id="wikiTitle" class="wiki-title">${esc((opts && opts.title) || id)}</h2>
        <div class="wiki-sec"><div class="wiki-sec-k">一句话</div><p class="wiki-sec-v">${esc(fallbackOne || '词库暂未加载到完整解释，可点击下方链接打开白话金融完整站查阅。')}</p></div>
        ${aiBarHtml()}`;
      renderFooter((opts && opts.href) || (academyBase() + '#/term/' + encodeURIComponent(id) + '?from=lens'), (opts && opts.label) || '在白话金融完整站打开 ↗');
      return;
    }

    const catName = CAT_LABEL[t.cat] || t.cat || '';
    const rel = relatedIds(id, t.cat, terms);
    const relHtml = rel.length
      ? `<div class="wiki-rel">
          <div class="wiki-sec-k">相关词条</div>
          <div class="wiki-rel-list">${rel.map((rid) => `<button type="button" class="pill wiki-rel-btn" data-wikiterm="${esc(rid)}">${esc((terms[rid] && terms[rid].term) || rid)}</button>`).join('')}</div>
        </div>`
      : '';

    els.body.innerHTML = `${liveHtml}${leadHtml}
      <div class="wiki-title-row">
        <h2 id="wikiTitle" class="wiki-title">${esc(t.term)}</h2>
        ${catName ? `<span class="wiki-cat">${esc(catName)}</span>` : ''}
      </div>
      ${t.alias ? `<p class="wiki-alias">${esc(t.alias)}</p>` : ''}
      <div class="wiki-sec">
        <div class="wiki-sec-k">一句话</div>
        <p class="wiki-sec-v wiki-one">${renderRichText(t.one, terms)}</p>
      </div>
      <div class="wiki-sec">
        <div class="wiki-sec-k">换个比喻</div>
        <p class="wiki-sec-v">${renderRichText(t.metaphor, terms)}</p>
      </div>
      <div class="wiki-sec">
        <div class="wiki-sec-k">看组数字</div>
        <p class="wiki-sec-v">${renderRichText(t.number, terms)}</p>
      </div>
      <div class="wiki-sec wiki-sec-pit">
        <div class="wiki-sec-k">容易踩的坑</div>
        <p class="wiki-sec-v">${renderRichText(t.pit, terms)}</p>
      </div>
      ${t.source ? `<p class="wiki-source">出处：${esc(t.source)}</p>` : ''}
      ${aiBarHtml()}
      ${progressBarHtml(terms)}
      ${relHtml}`;

    const fullHref = (opts && opts.href) || (academyBase() + '#/term/' + encodeURIComponent(id) + '?from=lens');
    const fullLabel = (opts && opts.label) || '在白话金融完整站打开 ↗';
    renderFooter(fullHref, fullLabel);
  }

  function renderNoteEntry(opts, terms) {
    const o = opts || {};
    const quickIds = STOCK_QUICK_TERMS.filter((k) => !terms || !!terms[k]);
    const quickHtml = quickIds.length
      ? `<div class="wiki-rel">
          <div class="wiki-sec-k">读懂这只标的常用指标</div>
          <div class="wiki-rel-list">${quickIds.map((rid) => {
            const label = (terms && terms[rid] && terms[rid].term) || rid;
            return `<button type="button" class="pill wiki-rel-btn" data-wikiterm="${esc(rid)}">${esc(label)}</button>`;
          }).join('')}</div>
        </div>`
      : '';
    els.body.innerHTML = `${liveCtxHtml('')}<div class="wiki-title-row">
        <h2 id="wikiTitle" class="wiki-title">${esc(o.title || '标的说明')}</h2>
        <span class="wiki-cat">白话摘要</span>
      </div>
      <div class="wiki-sec">
        <div class="wiki-sec-k">这是什么</div>
        <p class="wiki-sec-v wiki-one">${esc(o.lead || '暂无补充说明。')}</p>
      </div>
      ${aiBarHtml()}
      ${quickHtml}`;
    renderFooter(o.href || '', o.label || '在白话金融里看这一页 ↗');
  }

  function paintEntry(entry, terms) {
    if (!els || !entry) return;
    els.back.hidden = stack.length <= 1;
    els.body.scrollTop = 0;
    if (entry.kind === 'term') renderTermEntry(entry.id, entry.opts, terms);
    else if (entry.kind === 'context') renderContextEntry(terms);
    else renderNoteEntry(entry.opts, terms);
  }

  function openContext() {
    showDrawer();
    const entry = { kind: 'context', id: '', opts: null };
    stack = [entry];
    els.searchRes.hidden = true;
    paintEntry(entry, termsCache);
    if (!termsCache) {
      loadGlossary().then((terms) => {
        if (!terms || !openState) return;
        updatePlaceholder(terms);
        const cur = stack[stack.length - 1];
        if (cur === entry) paintEntry(cur, terms);
      });
    }
    return true;
  }

  function updatePlaceholder(terms) {
    if (!els || !els.search || !terms) return;
    const n = Object.keys(terms).length;
    if (n > 0) els.search.placeholder = `搜白话金融 ${n} 个金融词条…`;
  }

  function openTerm(id, opts) {
    const key = String(id || '').trim().toLowerCase();
    if (!key) return false;
    showDrawer();
    const top = stack[stack.length - 1];
    const entry = { kind: 'term', id: key, opts: opts || null };
    if (!top || top.kind !== 'term' || top.id !== key) stack.push(entry);
    else stack[stack.length - 1] = entry;
    els.searchRes.hidden = true;
    els.body.innerHTML = '<div class="wiki-loading">加载白话金融词条…</div>';
    if (termsCache) {
      updatePlaceholder(termsCache);
      paintEntry(entry, termsCache);
      return true;
    }
    paintEntry(entry, null);
    loadGlossary().then((terms) => {
      if (!terms || !openState) return;
      updatePlaceholder(terms);
      const cur = stack[stack.length - 1];
      if (cur && cur.kind === 'term' && cur.id === key) paintEntry(cur, terms);
    });
    return true;
  }

  function openNote(opts) {
    showDrawer();
    const entry = { kind: 'note', id: '', opts: opts || {} };
    stack.push(entry);
    els.searchRes.hidden = true;
    paintEntry(entry, termsCache);
    if (!termsCache) {
      loadGlossary().then((terms) => {
        if (!terms || !openState) return;
        updatePlaceholder(terms);
        const cur = stack[stack.length - 1];
        if (cur === entry) paintEntry(cur, terms);
      });
    }
    return true;
  }

  function close() {
    if (!drawer) return;
    openState = false;
    if (els && els.searchRes) els.searchRes.hidden = true;
    if (els && els.search) els.search.value = '';
    stack = [];
    const back = lastFocus;
    lastFocus = null;
    if (back && back.focus && back.isConnected) {
      try { back.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
    }
    const canAnim = !!(typeof window !== 'undefined' && typeof drawer.getAnimations === 'function'
      && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches));
    if (!canAnim) {
      if (drawer.classList && drawer.classList.remove) drawer.classList.remove('is-closing');
      if (backdrop && backdrop.classList && backdrop.classList.remove) backdrop.classList.remove('is-closing');
      drawer.hidden = true;
      if (backdrop) backdrop.hidden = true;
      return;
    }
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0; }
    drawer.classList.add('is-closing');
    if (backdrop && backdrop.classList) backdrop.classList.add('is-closing');
    const finish = () => {
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0; }
      if (openState) return;
      drawer.classList.remove('is-closing');
      if (backdrop && backdrop.classList) backdrop.classList.remove('is-closing');
      drawer.hidden = true;
      if (backdrop) backdrop.hidden = true;
    };
    if (drawer.addEventListener) drawer.addEventListener('animationend', finish, { once: true });
    closeTimer = setTimeout(finish, 190);
  }

  function isOpen() { return openState; }

  window.WikiDrawer = { openTerm, openNote, openContext, close, isOpen, getProgress, recordRead, nextSuggestion, isAcademyOff, _renderRichText: renderRichText, _searchTerms: searchTerms, _extractLiveMetric: extractLiveMetric };
})();
