/* js/ui/command.js —— ⌘K / Ctrl+K 命令面板（UI v2）
 * ---------------------------------------------------------------------------
 * 为什么是"命令面板"而不是再加一个搜索框：v2 把 12 个板块收成 5 个一级，
 * 高频操作（切板块 / 开指标 / 换模式 / 导出快照 / 刷新 / 找标的）需要一个
 * 不占顶栏、全键盘可达的统一入口。TradingView / Linear / Raycast 都是这个解法。
 *
 * 三条设计约束：
 *   ① **执行动作必须走已有入口**：导航/模式/指标/刷新/快照全部经
 *      window.AppNav（app.js 暴露面），本文件不碰 state、不写 DOM 业务结构。
 *      ——命令面板只做"找到并触发"，避免它长成第二个 app.js。
 *   ② 全键盘：⌘K/Ctrl+K 开、↑↓ 选、↵ 执行、Esc 关、Tab 不逃逸
 *      （焦点陷阱复用 js/focus-trap.js，全站一套实现）。
 *   ③ 离线也要能用：本地词典（universe.js + 自选）先出结果；东财远程搜索
 *      是增强项，失败/超时静默退回本地，不弹错、不空转。
 *
 * 数据源：标的（本地词典 + 远程搜索，支持代码 / 中文名 / 拼音首字母）
 *         功能命令（5 个一级 + 12 个子项、指标、模式、快照、刷新、设置）
 *         Academy 术语（data/academy-terms.json 懒拉，293 条白话金融术语，选中开新标签）
 *         Academy 文章（academy/data/content/index.json 懒拉，134 篇复盘/科普文章，选中开新标签；
 *                       academy 的真实路由是 #/<section>/<id>，见 router.js ROUTES，不是 #/article/<id>）
 * 键盘流：⌘K 搜索面板、? 快捷键速查浮层（复用 cmd-* 皮肤，DOM 动态创建）、
 *         T 快速切主题（读 dataset.theme 反色后走 AppNav.setTheme）——
 *         T/? 不与 app.js 已占用的 1-9/0、/、Backspace 冲突（app.js 数字键与 / 同样带输入控件守卫）。
 * ------------------------------------------------------------------------- */

(function (global) {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const ITEM_LIMIT = 28;          // 结果上限：面板高度有边界，多了要滚动反而难定位
  const REMOTE_DEBOUNCE = 220;    // 远程搜索防抖（本地结果先行，不阻塞输入）

  let host = null, panel = null, input = null, list = null, emptyHint = null, trigger = null;
  let trap = null, isOpen = false, sel = -1, remoteTimer = 0, remoteSeq = 0;
  let items = [];                 // 当前渲染的候选（顺序即 ↑↓ 顺序）
  let remoteItems = [];           // 远程搜索结果（与本地结果合并去重）
  let localSymbols = null;        // 本地词典（懒建，只建一次）
  let usSignalsItems = null;      // Meridian 美股标的（异步补装进词典，拉不到就保持原词典）
  let termItems = null;           // Academy 术语条目（懒拉 data/academy-terms.json，拉不到保持 null）
  let termsTried = false;         // 术语只试拉一次：失败静默，不重试轰炸（与 us-signals 同款脾气）
  let articleItems = null;        // Academy 文章条目（懒拉 academy/data/content/index.json，拉不到保持 null）
  let articlesTried = false;      // 文章索引同样只试拉一次：失败静默
  let kbdHost = null, kbdPanel = null, kbdTrap = null, kbdOpen = false; // ? 快捷键速查浮层（首次创建后复用）

  /* ==================== 拼音首字母 ====================
     不为几千个汉字手写映射表：Intl.Collator 的 zh-pinyin 排序里，汉字按拼音
     排在同一顺序上，所以"某字 ≥ 某个声母锚点、< 下一个声母锚点"就等于它的首字母。
     锚点本身是各声母的代表字（阿 八 擦 搭 蛾 发 噶 哈 击 喀 拉 妈 拿 哦 啪 期 然 撒 塌 挖 昔 压 匝）。
     拿不到 Collator（老浏览器/无 ICU）时静默退化为"只匹配名称与代码"。 */
  const ANCHORS = ['阿', '八', '擦', '搭', '蛾', '发', '噶', '哈', '击', '喀', '拉', '妈',
    '拿', '哦', '啪', '期', '然', '撒', '塌', '挖', '昔', '压', '匝'];
  const LETTERS = 'ABCDEFGHJKLMNOPQRSTWXYZ';
  let collator = null;
  let pyCache = new Map();

  function initialsOf(text) {
    if (!text) return '';
    if (collator === null) {
      try { collator = new Intl.Collator('zh-Hans-u-co-pinyin'); }
      catch (e) { collator = false; }
    }
    let out = '';
    for (const ch of String(text)) {
      if (/[\u4e00-\u9fff]/.test(ch)) {
        if (!collator) continue;
        let hit = pyCache.get(ch);
        if (hit === undefined) {
          let idx = -1;
          for (let i = 0; i < ANCHORS.length; i++) {
            if (collator.compare(ANCHORS[i], ch) <= 0) idx = i; else break;
          }
          hit = idx < 0 ? '' : LETTERS[idx];
          pyCache.set(ch, hit);
        }
        out += hit;
      } else if (/[a-z0-9]/i.test(ch)) {
        out += ch.toUpperCase();
      }
    }
    return out;
  }

  /* 模糊匹配打分（0 = 不匹配）。层级：
     精确代码 > 精确 symbol > 代码前缀 > 名称前缀 > 拼音前缀 > 名称包含 >
     拼音包含 > 子序列（gzmt → 贵州茅台）> 提示词包含。 */
  function subsequence(q, s) {
    if (!q) return false;
    let i = 0;
    for (const ch of s) { if (ch === q[i]) i++; if (i >= q.length) return true; }
    return false;
  }

  function score(q, item) {
    if (!q) return 1;
    const Q = q.toLowerCase();
    const name = String(item.label || '').toLowerCase();
    const code = String(item.code || '').toLowerCase();
    const sym = String(item.symbol || '').toLowerCase();
    const py = String(item.py || '').toLowerCase();
    const hint = String(item.hint || '').toLowerCase();
    const kw = String(item.kw || '').toLowerCase();
    if (code && code === Q) return 100;
    if (sym && sym === Q) return 98;
    if (code && code.indexOf(Q) === 0) return 92;
    if (name && name.indexOf(Q) === 0) return 88;
    if (py && py.indexOf(Q) === 0) return 84;
    if (name && name.indexOf(Q) > 0) return 74;
    if (py && py.indexOf(Q) > 0) return 64;
    if (kw && kw.indexOf(Q) >= 0) return 52;   // 关键词包含（文章 tags：次贷/美债/危机…）
    if (subsequence(Q, py)) return 48;
    if (subsequence(Q, name)) return 34;
    if (code && code.indexOf(Q) > 0) return 30;
    if (hint && hint.indexOf(Q) >= 0) return 20;
    return 0;
  }

  /* ==================== 数据源 ==================== */

  function guessCode(symbol, secid) {
    if (secid) { const p = String(secid).split('.'); return p[1] || p[0] || ''; }
    const s = String(symbol || '');
    if (s.indexOf('EM:') === 0) { const p = s.slice(3).split('.'); return p[1] || p[0] || ''; }
    const m = /^[a-z]{2}(.+)$/.exec(s);
    return m ? m[1] : s;
  }

  const MARKET_LABEL = {
    cn: 'A股', hk: '港股', us: '美股', index: '指数', crypto: '加密',
    fx: '外汇', commodity: '大宗', macro: '宏观', other: '其他',
  };

  /* 本地词典：universe.js 的三张表 + 自选。离线可用，零请求。 */
  function buildLocalSymbols() {
    if (localSymbols) return localSymbols;
    const out = [];
    const seen = new Set();
    const push = (x) => {
      const sym = x.symbol || (x.secid ? 'EM:' + x.secid : '');
      if (!sym || seen.has(sym)) return;
      seen.add(sym);
      const label = x.label || x.name || sym;
      out.push({
        kind: 'symbol',
        group: '标的',
        label: label,
        code: x.code || guessCode(sym, x.secid),
        symbol: sym,
        secid: x.secid || (sym.indexOf('EM:') === 0 ? sym.slice(3) : ''),
        market: x.market || x.group || '',
        py: initialsOf(label),
      });
    };
    (global.TENCENT_UNIVERSE || []).forEach(push);
    (global.EM_UNIVERSE || []).forEach(push);
    (global.GLOBAL_INDEX || []).forEach(push);
    (global.CRYPTO_UNIVERSE || []).forEach((sym) => push({ symbol: sym, label: sym.replace(/USDT$/, ''), group: 'crypto' }));
    // Wave 1：美股信号面板的 200+ 标的并入词典（拉到才并入；symbol 已是终端命名空间 usAAPL）
    (usSignalsItems || []).forEach((it) => {
      const us = (global.U && global.U.normUsSymbol) ? (global.U.normUsSymbol(it.symbol) || it.symbol) : ('us' + it.symbol);
      push({ symbol: us, label: it.name || it.symbol, group: 'us' });
    });
    try {
      if (global.Store && global.Store.watchlist) {
        global.Store.watchlist.all().forEach((x) => push({ symbol: x.symbol, name: x.name, market: x.market }));
      }
    } catch (e) { /* 隐私模式拿不到 localStorage：本地词典少掉自选，不影响其余 */ }
    localSymbols = out;
    return out;
  }

  /* 功能命令：导航 + 操作。动作一律经 AppNav（不存在时按钮仍在，但执行是空操作）。 */
  function buildCommands() {
    const nav = global.Navmap;
    const app = global.AppNav;
    const out = [];
    const goTab = (tab, label, primaryLabel) => ({
      kind: 'cmd', group: '导航', label: label,
      hint: '跳转 · ' + primaryLabel, py: initialsOf(label),
      symbol: '', code: '', run() { if (app) app.setTab(tab); },
    });
    const goPrimary = (p, label) => ({
      kind: 'cmd', group: '导航', label: label,
      hint: '一级入口', py: initialsOf(label),
      symbol: '', code: '', run() { if (app) app.navToPrimary(p); },
    });

    if (nav && nav.PRIMARY_DEFS) {
      // 一级入口本身（点它就落到该一级上次停留的子项）
      nav.PRIMARY_DEFS.forEach((p) => out.push(goPrimary(p.key, p.label)));
      // 12 个子项（一级 · 子项），文案与顶栏二级条一致
      nav.PRIMARY_DEFS.forEach((p) => {
        p.children.forEach((k) => {
          const label = (global.TabScope && global.TabScope.labelOf(k)) || k;
          // 一级与子项同名时（事件/事件）不重复写两级，只留一个词
          const text = label === p.label ? label : p.label + ' · ' + label;
          out.push(goTab(k, text, p.label));
        });
      });
    }

    const ops = [
      { label: '指标设置', hint: '打开指标菜单', run() { if (app) app.openIndicator(''); } },
      { label: '成交量副图', hint: '开指标 · 成交量', run() { if (app) app.openIndicator('vol'); } },
      { label: 'RSI 副图', hint: '开指标 · RSI', run() { if (app) app.openIndicator('rsi'); } },
      { label: 'MACD 副图', hint: '开指标 · MACD', run() { if (app) app.openIndicator('macd'); } },
      { label: '切换为日光模式', hint: 'daylight', run() { if (app) app.setTheme('daylight'); } },
      { label: '切换为深空模式', hint: 'nexus', run() { if (app) app.setTheme('nexus'); } },
      { label: '一键切换模式', hint: '深空 ⇄ 日光', run() { if (app) app.toggleTheme(); } },
      { label: '立即刷新行情', hint: '重新抓一轮（等同下个轮询）', run() { if (app) app.refresh(); } },
      { label: '导出快照', hint: '下载 JSON（设置/自选/情绪历史）', run() { if (app) app.exportSnapshot(); } },
      { label: '打开 AI 盘面助手', hint: '结合当前盘面与工具问答（OpenCode Go / Command Code / OpenAI / Anthropic）', run() { if (app && app.openAiDrawer) app.openAiDrawer(); } },
      { label: '本页金融概念速读（白话百科）', hint: '打开当前盘面相关术语抽屉', run() { if (global.WikiDrawer && typeof global.WikiDrawer.openContext === 'function') global.WikiDrawer.openContext(); } },
      { label: '切换白话伴学 / 纯净专业模式', hint: '开/关全站术语虚线、问号与百科入口', run() { if (global.AcademyGate && typeof global.AcademyGate.toggle === 'function') global.AcademyGate.toggle(); } },
      { label: '打开设置', hint: '模式 / 涨跌 / 刷新 / 板块', run() { const b = $('settingsBtn'); if (b) b.click(); } },
    ];
    ops.forEach((o) => {
      out.push({
        kind: 'cmd', group: '操作', label: o.label, hint: o.hint,
        py: initialsOf(o.label), symbol: '', code: '', run: o.run,
      });
    });
    return out;
  }

  function academyEnabled() {
    if (global.AcademyGate && typeof global.AcademyGate.isOn === 'function' && !global.AcademyGate.isOn()) return false;
    try {
      const s = global.Store && global.Store.settings ? global.Store.settings.get() : null;
      if (s && s.academy === false) return false;
    } catch (e) { /* 隔离单测环境默认放行 */ }
    return true;
  }

  const RECENT_KEY = 'oflRecentSymsV1';
  const RECENT_LIMIT = 4;

  const CMD_ICONS = {
    nav: '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>',
    op: '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
    symbol: '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
    term: '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
    article: '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>',
    recent: '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>',
  };

  function iconOf(item) {
    if (item && item.recent) return CMD_ICONS.recent;
    if (item && item.kind === 'symbol') return CMD_ICONS.symbol;
    if (item && item.kind === 'term') return CMD_ICONS.term;
    if (item && item.kind === 'article') return CMD_ICONS.article;
    if (item && item.group === '导航') return CMD_ICONS.nav;
    return CMD_ICONS.op;
  }

  function highlightText(text, query) {
    const raw = String(text == null ? '' : text);
    const q = String(query == null ? '' : query).trim();
    if (!q) return esc(raw);
    const idx = raw.toLowerCase().indexOf(q.toLowerCase());
    if (idx < 0) return esc(raw);
    return esc(raw.slice(0, idx))
      + '<mark class="cmd-hl">' + esc(raw.slice(idx, idx + q.length)) + '</mark>'
      + esc(raw.slice(idx + q.length));
  }

  function readRecent() {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return [];
      const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw.filter((x) => x && typeof x === 'object' && x.symbol).slice(0, RECENT_LIMIT).map((x) => ({
        symbol: String(x.symbol),
        label: String(x.label || x.code || x.symbol),
        code: String(x.code || guessCode(x.symbol, x.secid)),
        market: String(x.market || ''),
        secid: String(x.secid || ''),
      }));
    } catch (e) { return []; }
  }

  function recordRecent(item) {
    if (!item || !item.symbol) return;
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return;
      const entry = {
        symbol: String(item.symbol),
        label: String(item.name || item.label || item.code || item.symbol),
        code: String(item.code || guessCode(item.symbol, item.secid)),
        market: String(item.market || ''),
        secid: String(item.secid || (String(item.symbol).indexOf('EM:') === 0 ? String(item.symbol).slice(3) : '')),
      };
      const next = [entry].concat(readRecent().filter((x) => x.symbol !== entry.symbol)).slice(0, RECENT_LIMIT);
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch (e) { /* 隐私模式静默 */ }
  }

  function buildAll(query) {
    const q = String(query || '').trim();
    const cmds = buildCommands();
    const locals = buildLocalSymbols();
    if (!q) {
      // 空查询：若有最近查看标的则置顶，其余为"导航优先"的默认列表 + 操作
      const recents = readRecent().map((r) => ({
        kind: 'symbol',
        group: '最近查看',
        recent: true,
        symbol: r.symbol,
        label: r.label,
        code: r.code,
        market: r.market,
        secid: r.secid,
      }));
      return recents
        .concat(cmds.filter((c) => c.group === '导航').slice(0, 14))
        .concat(cmds.filter((c) => c.group === '操作'));
    }
    const acadOn = academyEnabled();
    const scored = [];
    cmds.forEach((c) => { const s = score(q, c); if (s) scored.push({ item: c, s }); });
    locals.forEach((c) => { const s = score(q, c); if (s) scored.push({ item: c, s }); });
    if (acadOn) {
      (termItems || []).forEach((c) => { const s = score(q, c); if (s) scored.push({ item: c, s }); });
      (articleItems || []).forEach((c) => { const s = score(q, c); if (s) scored.push({ item: c, s }); });
    }
    remoteItems.forEach((c) => { const s = score(q, c); if (s) scored.push({ item: c, s }); });
    // 功能命令排在标的之前（命令面板的约定：先给"能做的事"，再给"能看的标的"），
    // 组内仍按相关度。否则输入「日光」会被「日光控股」这类标的抢走默认选中项。
    scored.sort((a, b) => {
      const tier = (x) => (x.item.kind === 'cmd' ? 0 : 1);
      return (tier(a) - tier(b)) || (b.s - a.s);
    });
    const seen = new Set();
    const out = [];
    for (const x of scored) {
      // 同一只标的有两份来源（本地词典 / 东财远程）：代码相同即视为同一条，
      // 保留打分更高的那份（本地带 market，标签更有用）。
      // term / article / symbol 是三个 namespace（kind 不同、key 前缀不同），互不干扰。
      const key = x.item.kind === 'symbol'
        ? 'symbol|' + (x.item.code || x.item.symbol || x.item.label)
        : x.item.kind === 'term'
          ? 'term|' + (x.item.id || x.item.label)
          : x.item.kind === 'article'
            ? 'article|' + (x.item.id || x.item.label)
            : 'cmd|' + x.item.label;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(x.item);
      if (out.length >= ITEM_LIMIT) break;
    }
    return out;
  }

  /* ==================== 渲染 ==================== */

  function tagOf(item) {
    if (item.kind === 'symbol') return item.market ? (MARKET_LABEL[item.market] || item.market) : '标的';
    return item.group || '命令';
  }

  function render(query) {
    items = buildAll(query);
    if (!list) return;
    const html = [];
    let lastGroup = '';
    items.forEach((item, i) => {
      const g = item.group || (item.kind === 'symbol' ? '标的' : '命令');
      if (g !== lastGroup) {
        html.push('<div class="cmd-group-label" role="presentation">' + esc(g) + '</div>');
        lastGroup = g;
      }
      const meta = item.kind === 'symbol'
        ? (item.code ? String(item.code) : '')
        : (item.hint || '');
      // 命令的分组已经在组标题里了（导航/操作），行内再挂一枚「导航」只是噪音；
      // 标的的 tag 是市场归属（A股/港股/美股…），扫读时有信息量，保留。
      const tag = item.kind === 'symbol' ? '<span class="cmd-item-tag">' + esc(tagOf(item)) + '</span>' : '';
      const labelHtml = highlightText(item.label, query);
      const metaHtml = item.kind === 'symbol' ? highlightText(meta, query) : esc(meta);
      html.push(
        '<div class="cmd-item" id="cmd-opt-' + i + '" role="option" aria-selected="false" data-idx="' + i + '">'
        + '<span class="cmd-item-ic" aria-hidden="true">' + iconOf(item) + '</span>'
        + tag
        + '<span class="cmd-item-label">' + labelHtml + '</span>'
        + '<span class="cmd-item-meta">' + metaHtml + '</span>'
        + '</div>');
    });
    list.innerHTML = html.join('');
    const scroller = list.parentElement;
    if (scroller && scroller.classList && scroller.classList.contains('cmd-scroll')) scroller.scrollTop = 0;
    sel = items.length ? 0 : -1;
    paint();
    if (emptyHint) emptyHint.hidden = items.length > 0;
    if (input) {
      input.setAttribute('aria-expanded', items.length ? 'true' : 'false');
      if (sel >= 0) input.setAttribute('aria-activedescendant', 'cmd-opt-' + sel);
      else input.removeAttribute('aria-activedescendant');
    }
  }

  function esc(s) {
    // 与 utils.js escapeHTML 同一口径：window.U 在场用真源；兜底补 &#39; 单引号转义
    // （词典/术语标签出自自家数据，但远程搜索结果来自第三方，属性值拼进 HTML 前必须转干净）
    if (global.U && typeof global.U.escapeHTML === 'function') return global.U.escapeHTML(s);
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function paint() {
    if (!list) return;
    const nodes = list.querySelectorAll('.cmd-item');
    for (let i = 0; i < nodes.length; i++) {
      const on = i === sel;
      nodes[i].classList.toggle('sel', on);
      nodes[i].setAttribute('aria-selected', String(on));
    }
    const cur = sel >= 0 ? list.querySelector('[data-idx="' + sel + '"]') : null;
    if (cur && cur.scrollIntoView) {
      try { cur.scrollIntoView({ block: 'nearest' }); } catch (e) { /* 老浏览器忽略 */ }
    }
    if (input) {
      if (cur) input.setAttribute('aria-activedescendant', cur.id);
      else input.removeAttribute('aria-activedescendant');
    }
  }

  function move(delta) {
    if (!items.length) return;
    sel = (sel + delta + items.length) % items.length;
    paint();
  }

  function runItem(i) {
    const item = items[i];
    if (!item) return;
    closePalette();
    if (item.kind === 'symbol') {
      recordRecent(item);
      if (global.AppNav && global.AppNav.openSymbol) global.AppNav.openSymbol(item);
    } else if (item.kind === 'term') {
      // Academy 术语：新标签打开术语页（相对路径，见 openTerm）
      openTerm(item.id);
    } else if (item.kind === 'article') {
      // Academy 文章：新标签打开文章页（路由 #/<section>/<id>，见 openArticle）
      openArticle(item);
    } else if (typeof item.run === 'function') {
      item.run();
    }
  }

  /* ==================== 远程搜索（增强项，失败静默退化） ==================== */
  function scheduleRemote(q) {
    clearTimeout(remoteTimer);
    if (!q || !global.AppNav || !global.AppNav.searchSymbols) return;
    const mySeq = ++remoteSeq;
    remoteTimer = setTimeout(() => {
      Promise.resolve(global.AppNav.searchSymbols(q)).then((rows) => {
        if (mySeq !== remoteSeq || !isOpen) return;
        remoteItems = (rows || []).slice(0, 12).map((x) => {
          const label = x.name || x.code || '';
          const symbol = x.symbol || (x.secid ? 'EM:' + x.secid : '');
          return {
            kind: 'symbol', group: '标的', label: label,
            code: x.code || guessCode(symbol, x.secid), symbol: symbol, secid: x.secid || '',
            market: x.market || '', py: initialsOf(label),
          };
        });
        render(input ? input.value : '');
      }).catch(() => {});
    }, REMOTE_DEBOUNCE);
  }

  /* ==================== 开关与键盘 ==================== */

  function openPalette() {
    if (isOpen) return;
    isOpen = true;
    remoteItems = [];
    clearTimeout(remoteTimer);
    closeKbdSheet();                // ? 浮层若开着，让位给面板（不叠两层模态）
    fetchTermsIntoLocal();          // 术语懒拉：首次打开面板才发请求（零首屏阻塞）
    fetchArticlesIntoLocal();       // 文章索引懒拉：同上，失败静默
    if (!host) return;
    host.hidden = false;
    document.body.classList.add('modal-open');
    // display 从 none 变成 block 不触发 transition：强制一帧 reflow 再加 .is-open
    void host.offsetWidth;
    host.classList.add('is-open');   // 强制过一帧 reflow 后同帧加类，transition 才会跑
    if (input) { input.value = ''; input.setAttribute('aria-expanded', 'false'); }
    render('');
    if (global.FocusTrap) {
      trap = global.FocusTrap.open(panel, { initialFocus: input, onEscape: closePalette });
    }
    if (input) { try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); } }
    if (trigger) trigger.setAttribute('aria-expanded', 'true');
  }

  function closePalette() {
    if (!isOpen) return;
    isOpen = false;
    clearTimeout(remoteTimer);
    if (host) host.classList.remove('is-open');
    if (trap) { trap.close(); trap = null; }
    document.body.classList.remove('modal-open');
    if (input) input.setAttribute('aria-expanded', 'false');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
    // 等收起动效走完再 display:none（motion 层的 --ease-exit 是 .2s）
    setTimeout(() => { if (!isOpen && host) host.hidden = true; }, 220);
  }

  function togglePalette() { if (isOpen) closePalette(); else openPalette(); }

  function onInput() {
    const q = input ? input.value.trim() : '';
    fetchTermsIntoLocal();          // 首次搜索也兜一次（面板常驻场景漏不掉）
    fetchArticlesIntoLocal();       // 文章索引同款兜底
    render(q);
    scheduleRemote(q);
  }

  function onKeydown(e) {
    if (!isOpen) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); return; }
    if (e.key === 'Home') { e.preventDefault(); sel = items.length ? 0 : -1; paint(); return; }
    if (e.key === 'End') { e.preventDefault(); sel = items.length - 1; paint(); return; }
    if (e.key === 'Enter') { e.preventDefault(); if (sel >= 0) runItem(sel); return; }
    if (e.key === 'Escape') { e.preventDefault(); closePalette(); return; }
  }

  function bind() {
    host = $('cmdPalette');
    panel = $('cmdPanel');
    input = $('cmdInput');
    list = $('cmdList');
    emptyHint = $('cmdEmpty');
    trigger = $('cmdOpen');
    if (!host || !panel || !input || !list) return;
    if (trigger && typeof navigator !== 'undefined' && !/Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '')) {
      const k = trigger.querySelector && trigger.querySelector('.cmd-btn-key');
      if (k) k.textContent = 'Ctrl+K';
    }

    input.addEventListener('input', onInput);
    input.addEventListener('keydown', onKeydown);
    // 点击执行（pointerdown 而不是 click：焦点陷阱/关闭时序下 click 更易被吞）
    list.addEventListener('click', (e) => {
      const node = e.target.closest && e.target.closest('.cmd-item');
      if (!node) return;
      runItem(+node.getAttribute('data-idx'));
    });
    list.addEventListener('mousemove', (e) => {
      const node = e.target.closest && e.target.closest('.cmd-item');
      if (!node) return;
      const i = +node.getAttribute('data-idx');
      if (i !== sel) { sel = i; paint(); }
    });
    const scrim = $('cmdScrim');
    if (scrim) scrim.addEventListener('click', closePalette);
    const closeBtn = $('cmdClose');
    if (closeBtn) closeBtn.addEventListener('click', closePalette);
    if (trigger) trigger.addEventListener('click', openPalette);

    // 全局快捷键：⌘K / Ctrl+K 唤起面板；? 速查浮层；T 切主题。
    // ⌘K 输入框里也生效（命令面板要能随时唤起）；T/? 是单键，输入控件内不劫持
    // （守卫与 app.js 数字键同款：input/textarea/select/contentEditable 一律放行）。
    document.addEventListener('keydown', (e) => {
      const k = e.key && e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && k === 'k') {
        e.preventDefault();
        togglePalette();
        return;
      }
      const t = e.target;
      const tag = ((t && t.tagName) || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;   // Ctrl+T（新标签）/Cmd+T 等浏览器组合键不劫持
      if (e.key === '?' || e.key === '？') {            // shift+/ ；'？' 是中文输入态的全角问号
        e.preventDefault();
        toggleKbdSheet();
        return;
      }
      if (e.key === 'Escape' && kbdOpen) {
        e.preventDefault();
        closeKbdSheet();               // 焦点陷阱在时它自己也会收（幂等），这里是陷阱缺席时的兜底
        return;
      }
      if (k === 't') {
        e.preventDefault();
        toggleThemeKey();
      }
    });
    // 触发按钮可被脚本点击；打开状态下点外面由遮罩负责，Esc 由焦点陷阱负责
  }

  /* Wave 1（Gemini 裁定：⌘K 词典扩容）：异步拉 us-signals.json 补装美股词典。
     不阻塞首帧、失败静默；拿到后 localSymbols 置空，下次搜索懒重建自动带上。 */
  function fetchUsSignalsIntoLocal() {
    // 复用 app.js 的共享去重加载口（in-flight 复用 + 10min 缓存）：否则与自选雷达/美股信号 Tab
    // 各自 fetch 一次同一份 446KB 产物
    const p = (typeof window.__oflFetchUsSignals === 'function')
      ? window.__oflFetchUsSignals()
      : fetch('data/us-signals.json', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))));
    p.then((j) => {
        if (!j || j.schemaVersion !== 1 || !Array.isArray(j.items)) return;
        usSignalsItems = j.items;
        localSymbols = null;
      })
      .catch(() => { /* us-signals 未部署时词典保持原样，不重试轰炸 */ });
  }

  /* Wave 3（切片 B）：⌘K 接入 Academy 的 293 条白话金融术语。
     · 仿 fetchUsSignalsIntoLocal 的懒拉模式，但触发点是「首次打开面板 / 首次输入」
       而不是 boot——术语只在用户真的唤起搜索时才有用，零首屏请求；
     · 条目走独立的 kind:'term' 通道（不进 localSymbols 词典，与 symbol 互不干扰）；
     · 选中行为：新标签打开 academy 术语页（相对路径，禁写死域名）；
     · 失败静默：拉不到就只有标的与命令，不重试轰炸。 */
  function buildTermItems(j) {
    if (!j || !Array.isArray(j.ids) || !j.names) return null;
    const out = [];
    for (const id of j.ids) {
      const label = j.names[id];
      if (!id || !label) continue;
      out.push({
        kind: 'term',
        group: '术语',
        id: String(id),
        label: String(label),
        hint: '白话金融术语',
        py: initialsOf(String(label)),
      });
    }
    return out;
  }

  function openTerm(id) {
    if (global.WikiDrawer && typeof global.WikiDrawer.openTerm === 'function') {
      global.WikiDrawer.openTerm(id);
      return;
    }
    // 单源：AcademyGloss.BASE（js/data/academy-gloss.js，相对 'academy/'）；
    // 懒加载包没到位时退回字面量，同一站点布局下解析结果一致
    const base = (global.AcademyGloss && global.AcademyGloss.BASE) || 'academy/';
    const url = base + '#/term/' + encodeURIComponent(id) + '?from=lens';
    try { window.open(url, '_blank', 'noopener'); }
    catch (e) { /* 弹窗被拦时静默：术语搜索不是关键路径 */ }
  }

  function fetchTermsIntoLocal() {
    if (termsTried || termItems) return;
    termsTried = true;
    fetch('data/academy-terms.json', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
      .then((j) => {
        termItems = buildTermItems(j);
        // 面板开着且用户已经输入了查询：让术语这轮补装立即出现在结果里
        // （与远程搜索结果到达时的重渲染同款时序）
        if (termItems && isOpen && input && input.value.trim()) render(input.value);
      })
      .catch(() => { /* academy-terms 未部署时 ⌘K 只给标的与命令，不重试轰炸 */ });
  }

  /* Sprint 3（切片 S3，「Power-User 全站键盘流」）：⌘K 接入 Academy 的 134 篇文章。
     · 与 fetchTermsIntoLocal 同款懒拉：触发点 = 首次打开面板 / 首次输入，失败静默只试一次；
     · 路径注意：终端页在 /openfinlens/ 下，'data/…' 是终端自己的 data/；
       academy 内容在 /openfinlens/academy/data/，相对终端页写作 'academy/data/content/index.json'；
     · 条目走独立 kind:'article' 通道（不进 localSymbols，与 symbol/term 互不干扰）；
     · index.json 结构：{ items: [{ id, section, title, dek, tag, tags, readMinutes,
       dataAsOf, dataAsOfActual, difficulty, updatedAt, file }] }，section ∈
       assets/concepts/crisis/cycles/family/reports，恰好对应 router.js 的六条 :id 路由。 */
  function buildArticleItems(j) {
    if (!j || !Array.isArray(j.items)) return null;
    const out = [];
    for (const a of j.items) {
      if (!a || !a.id || !a.title) continue;
      out.push({
        kind: 'article',
        group: '文章',
        id: String(a.id),
        section: String(a.section || 'assets'),
        label: String(a.title),
        hint: '白话金融 · 复盘/科普文章',
        /* kw：文章 tags 关键词串（如「次贷 美债 危机」）——搜索打分的附加
           匹配面。标题往往不含核心词（《2008 年那场金融危机》搜「次贷」
           全靠 tags），与 py 并列供 scoreOf 消费。 */
        kw: Array.isArray(a.tags) ? a.tags.join(' ') : String(a.tags || ''),
        py: initialsOf(String(a.title)),
      });
    }
    return out;
  }

  function openArticle(item) {
    if (!item || !item.id) return;
    // 单源：AcademyGloss.BASE（js/data/academy-gloss.js，相对 'academy/'）；
    // academy 真实路由是 #/<section>/<id>（router.js ROUTES：assets/concepts/crisis/
    // cycles/family/reports 各挂 :id），不是 #/article/<id>——与 academy-gloss.js
    // 跨站链接（BASE + '#/assets/…'）同一形态；懒加载包缺席时退回同一字面量
    const base = (global.AcademyGloss && global.AcademyGloss.BASE) || 'academy/';
    const section = item.section || 'assets';
    const url = base + '#/' + encodeURIComponent(section) + '/' + encodeURIComponent(item.id) + '?from=lens';
    try { window.open(url, '_blank', 'noopener'); }
    catch (e) { /* 弹窗被拦时静默：文章搜索不是关键路径 */ }
  }

  function fetchArticlesIntoLocal() {
    if (articlesTried || articleItems) return;
    articlesTried = true;
    fetch('academy/data/content/index.json', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
      .then((j) => {
        articleItems = buildArticleItems(j);
        // 面板开着且已经输入了查询：这轮补装立即进入结果（与术语补装同时序）
        if (articleItems && isOpen && input && input.value.trim()) render(input.value);
      })
      .catch(() => { /* 内容索引未部署时 ⌘K 只有标的/命令/术语，不重试轰炸 */ });
  }

  /* ==================== ? 快捷键速查浮层 ==================== */
  // 复用 cmd-host/cmd-scrim/cmd-panel 的既有皮肤语言（01-shell.css，不新增 css）；
  // DOM 首次按下 ? 时动态创建，之后复用。双列清单由静态数组渲染，内联样式只做
  // 栅格分栏与描述行排版，色彩/字号全部走既有 CSS 变量。

  const KBD_ROWS = [
    { keys: '1–6', label: '切一级板块', desc: '市场 / 事件 / 资产 / 基金 / 洞察 / 美股信号' },
    { keys: '⌘K / /', label: '全局搜索', desc: '标的 · 术语 · 文章（⌘K 唤起面板，/ 聚焦顶栏搜索）' },
    { keys: 'T', label: '切换主题', desc: '纸白（日光）⇄ 纯黑（深空），输入框内不生效' },
    { keys: 'Esc', label: '关闭', desc: '命令面板 / 速查浮层 / 详情页' },
  ];

  function ensureKbdSheet() {
    if (kbdHost) return kbdHost;
    const host = document.createElement('div');
    host.className = 'cmd-host';
    host.id = 'kbdSheet';
    host.hidden = true;
    const scrim = document.createElement('div');
    scrim.className = 'cmd-scrim';
    scrim.setAttribute('aria-hidden', 'true');
    const panel = document.createElement('div');
    panel.className = 'cmd-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', '快捷键速查');
    panel.tabIndex = -1;
    const field = document.createElement('div');
    field.className = 'cmd-field';
    field.innerHTML =
      '<span class="cmd-glyph" aria-hidden="true">?</span>'
      + '<span class="cmd-item-label" style="font-size:var(--fs-15);color:var(--text)">键盘速查</span>'
      + '<kbd class="cmd-kbd">ESC</kbd>';
    const grid = document.createElement('div');
    grid.setAttribute('style', 'display:grid;grid-template-columns:1fr 1fr;gap:var(--sp-8) var(--sp-16);align-items:start;padding:var(--sp-8)');
    KBD_ROWS.forEach((r) => {
      const cell = document.createElement('div');
      cell.className = 'cmd-item';
      cell.innerHTML =
        '<kbd class="cmd-kbd">' + esc(r.keys) + '</kbd>'
        + '<span class="cmd-item-label" style="display:flex;flex-direction:column;gap:2px;'
        + 'white-space:normal;overflow:visible;text-overflow:clip">'
        + '<span style="color:var(--text)">' + esc(r.label) + '</span>'
        + '<span style="font-size:var(--fs-12);color:var(--text-faint)">' + esc(r.desc) + '</span>'
        + '</span>';
      grid.appendChild(cell);
    });
    const foot = document.createElement('div');
    foot.className = 'cmd-foot';
    foot.innerHTML =
      '<span class="cmd-hint"><kbd>?</kbd> 开关浮层</span>'
      + '<span class="cmd-hint"><kbd>T</kbd> 切主题</span>'
      + '<span class="cmd-hint cmd-hint-end">⌘K 全局搜索</span>';
    const scroll = document.createElement('div');
    scroll.className = 'cmd-scroll';
    scroll.appendChild(grid);
    panel.appendChild(field);
    panel.appendChild(scroll);
    panel.appendChild(foot);
    host.appendChild(scrim);
    host.appendChild(panel);
    document.body.appendChild(host);
    scrim.addEventListener('click', closeKbdSheet);
    kbdHost = host;
    kbdPanel = panel;
    return kbdHost;
  }

  function openKbdSheet() {
    ensureKbdSheet();
    if (kbdOpen || isOpen) return;   // 命令面板开着时不叠第二层模态
    kbdOpen = true;
    if (!kbdHost) return;
    kbdHost.hidden = false;
    document.body.classList.add('modal-open');   // 与设置弹层/命令面板同一约定
    void kbdHost.offsetWidth;
    kbdHost.classList.add('is-open');
    if (global.FocusTrap) {
      kbdTrap = global.FocusTrap.open(kbdPanel, { initialFocus: kbdPanel, onEscape: closeKbdSheet });
    }
    try { kbdPanel.focus({ preventScroll: true }); } catch (e) { kbdPanel.focus(); }
  }

  function closeKbdSheet() {
    if (!kbdOpen) return;
    kbdOpen = false;
    if (kbdTrap) { kbdTrap.close(); kbdTrap = null; }
    document.body.classList.remove('modal-open');
    if (kbdHost) kbdHost.classList.remove('is-open');
    // 与 closePalette 同款时序：等收起动效（--ease-exit ≈ .2s）走完再 display:none
    setTimeout(() => { if (!kbdOpen && kbdHost) kbdHost.hidden = true; }, 220);
  }

  function toggleKbdSheet() { if (kbdOpen) closeKbdSheet(); else openKbdSheet(); }

  /* ==================== T 键快速切主题 ==================== */

  function nextThemeOf(cur) {
    // daylight→nexus、nexus→daylight；非 daylight 的脏值/未设一律视为深空 → 切回日光
    // （与 app.js toggleTheme 的同款口径：dataset.theme 上没有第三个合法值）
    return String(cur || '') === 'daylight' ? 'nexus' : 'daylight';
  }

  function toggleThemeKey() {
    const app = global.AppNav;
    if (!app || !app.setTheme) return;
    const root = document.documentElement;
    app.setTheme(nextThemeOf(root && root.dataset ? root.dataset.theme : ''));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
  // us-signals.json 约 446KB：延后 2.5s 与 app.js 共享加载口一起拉，避免和首屏行情抢带宽
  setTimeout(fetchUsSignalsIntoLocal, 2500);

  global.CommandPalette = {
    open: openPalette,
    close: closePalette,
    toggle: togglePalette,
    isOpen: () => isOpen,
    noteRecent: recordRecent,
    /* _internals：仅供 _test/*.test.mjs 在 vm 沙箱里直调纯函数/URL 构造，不是公开 API，
       页面代码不得依赖（新增公开行为请走上面入口）。 */
    _internals: {
      buildTermItems,
      fetchTermsIntoLocal,
      buildArticleItems,
      buildAll,
      fetchArticlesIntoLocal,
      openTerm,
      openArticle,
      nextThemeOf,
      toggleThemeKey,
      toggleKbdSheet,
      highlightText,
      readRecent,
      recordRecent,
      KBD_ROWS,
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
