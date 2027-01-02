/* js/home-widgets.js —— 首页 12 栅格 DIY 小组件工作台
 * 支持：
 *   · 4 套交易风格预设：事件流指挥台（默认）/ 价格行为盘面 / 宏观全局 / 经典总览
 *   · 10 个独立小组件：worldmap / news / predictions / macro-pulse / macro-stress /
 *     quick-chart / movers / watchlist / heatmap / indices
 *   · 首页顶部快捷预设条 +「编辑布局」行内定制 + 设置弹窗内完整 DIY（开关/宽窄/拖拽/上下移/导入导出）
 *   · 既有 DOM 节点（#globalOverview / #watchSection / #heatSection）进首页时挪入 .hw-slot，
 *     切离首页时原样放回原锚点，保持 ID 唯一且不破坏任何市场 tab。
 */
(function (global) {
  'use strict';

  const esc = (s) => (global.U && global.U.escapeHTML
    ? global.U.escapeHTML(s)
    : String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    )));

  const fmtPct = (v) => {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return '--';
    const n = Number(v);
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  };
  const pctCls = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) || Number(v) === 0) ? 'flat' : (Number(v) > 0 ? 'up' : 'down');
  const fmtPrice = (v) => {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return '--';
    const n = Number(v);
    if (global.U && typeof global.U.priceDigits === 'function') return n.toFixed(global.U.priceDigits(n));
    return n >= 1000 ? n.toFixed(2) : n >= 10 ? n.toFixed(2) : n.toFixed(3);
  };
  const fmtVol = (v) => (global.U && typeof global.U.fmtVol === 'function' ? global.U.fmtVol(v) : (v == null ? '--' : String(Math.round(v))));
  const fmtHm = (ts) => {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  };

  /* 全球 7 大金融中心坐标（ox/oy 避让像素偏移，防止欧美/亚洲拥挤重叠） */
  const HUB_DEFS = [
    { symbol: 'usINX', code: '.INX', tencent: 'usINX', secid: '100.SPX', label: '纽约', marketName: '美股市场', indexName: '标普500', lat: 40.7, lng: -74.0, ox: 0, oy: -4, core: true },
    { symbol: 'EM:100.FTSE', code: 'FTSE', secid: '100.FTSE', label: '伦敦', marketName: '英国市场', indexName: '富时100', lat: 51.5, lng: -0.1, ox: -22, oy: -12, core: true },
    { symbol: 'EM:100.GDAXI', code: 'GDAXI', secid: '100.GDAXI', label: '法兰克福', marketName: '德国市场', indexName: '德国DAX', lat: 50.1, lng: 8.7, ox: 34, oy: 18 },
    { symbol: 'EM:100.SENSEX', code: 'SENSEX', secid: '100.SENSEX', label: '孟买', marketName: '印度市场', indexName: 'SENSEX', lat: 19.1, lng: 72.9, ox: 0, oy: 24 },
    { symbol: 'sh000001', code: '000001', tencent: 'sh000001', secid: '1.000001', label: '上海', marketName: 'A股市场', indexName: '上证指数', lat: 31.2, lng: 121.5, ox: -20, oy: -14, core: true },
    { symbol: 'hkHSI', code: 'HSI', tencent: 'hkHSI', secid: '100.HSI', label: '香港', marketName: '港股市场', indexName: '恒生指数', lat: 22.3, lng: 114.2, ox: -10, oy: 26 },
    { symbol: 'EM:100.N225', code: 'N225', secid: '100.N225', label: '东京', marketName: '日本市场', indexName: '日经225', lat: 35.7, lng: 139.7, ox: 30, oy: -6 },
  ];

  const DEFAULT_CHART_SYMS = [
    { symbol: 'sh000001', name: '上证指数', market: 'index', code: '000001' },
    { symbol: 'hkHSI', name: '恒生指数', market: 'index', code: 'HSI' },
    { symbol: 'usINX', name: '标普500', market: 'index', code: '.INX' },
    { symbol: 'usIXIC', name: '纳斯达克', market: 'index', code: '.IXIC' },
    { symbol: 'sh600519', name: '贵州茅台', market: 'cn', code: '600519' },
    { symbol: 'usNVDA', name: '英伟达', market: 'us', code: 'NVDA' },
    { symbol: 'EM:101.GC00Y', name: '黄金', market: 'commodity', code: 'GC00Y' },
    { symbol: 'BTCUSDT', name: 'BTC', market: 'crypto', code: 'BTC' },
  ];

  const EV_CATS = [
    { key: 'all', label: '全部' },
    { key: 'geopolitics', label: '地缘' },
    { key: 'economy', label: '宏观' },
    { key: 'policy', label: '政策' },
    { key: 'energy', label: '能源' },
    { key: 'tech', label: '科技' },
  ];

  let deps = {};
  let els = {};
  let mounted = false;
  let active = false;
  let editMode = false;
  let dragId = null;

  // 既有 DOM 节点的原始位置锚点
  const adoptedIds = { indices: 'globalOverview', watchlist: 'watchSection', heatmap: 'heatSection' };
  const anchors = {};
  let watchEmptyEl = null;

  // 各小组件本地状态
  let mapInst = null;
  let mapInitPromise = null;
  let mapCat = 'all';
  let mapSelectedEv = null;
  let newsMkt = 'all';
  let newsSrc = 'all';
  let newsTag = 'all';
  let newsCfgOpen = false;
  let moverMkt = 'cn';
  let moverSort = 'up';
  let macroLive = null;
  let macroLiveLoading = false;
  let stressShocks = null;
  let qcTarget = DEFAULT_CHART_SYMS[0];
  let qcPeriod = 'day';
  let qcChart = null;
  let qcCandle = null;
  let qcVol = null;
  let qcMa5 = null;
  let qcMa20 = null;
  let qcSeq = 0;
  let qcResizeObs = null;
  let diyImportOpen = false;
  let diyMsg = '';

  // 小组件内部节点引用（避免全量 innerHTML 重绘时重建 canvas）
  let cards = {};

  function HL() { return global.HomeLayout; }

  const IC_GRIP = '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/></svg>';
  const IC_UP = '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>';
  const IC_DOWN = '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  const IC_EDIT = '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>';
  const IC_SLIDERS = '<svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3"/><circle cx="12" cy="4" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="14" cy="20" r="2"/></svg>';

  function getCfg() {
    const raw = (deps.getLayout && deps.getLayout()) || null;
    if (raw && raw.preset === 'event-flow' && (!raw.v || raw.v < 3)) {
      return HL().presetConfig('panorama');
    }
    if (raw && raw.preset === 'classic') {
      return HL().presetConfig('panorama');
    }
    return HL().normalize(raw);
  }

  function saveCfg(next) {
    const norm = HL().normalize(next);
    norm.v = 3;
    if (deps.saveLayout) deps.saveLayout(norm);
    renderBar();
    renderDiyPanel();
    if (active) {
      layoutBoard();
      ensureEnabledData();
      resizeAllWidgets();
    }
  }

  function ensureAnchors() {
    Object.keys(adoptedIds).forEach((wid) => {
      if (anchors[wid]) return;
      const node = document.getElementById(adoptedIds[wid]);
      if (!node || !node.parentNode) return;
      const marker = document.createComment('home-anchor:' + wid);
      node.parentNode.insertBefore(marker, node);
      anchors[wid] = { node, marker };
    });
  }

  function restoreAdopted() {
    Object.keys(anchors).forEach((wid) => {
      const a = anchors[wid];
      if (!a || !a.marker || !a.marker.parentNode) return;
      if (a.node.parentNode !== a.marker.parentNode) {
        a.marker.parentNode.insertBefore(a.node, a.marker.nextSibling);
      }
      a.node.classList.remove('hw-adopted');
    });
    if (watchEmptyEl && watchEmptyEl.parentNode) watchEmptyEl.remove();
  }

  /* ---- 顶栏预设快捷条 ---- */
  function renderBar() {
    if (!els.bar) return;
    const cfg = getCfg();
    const presetsHtml = HL().PRESETS.map((p) => {
      const on = cfg.preset === p.key;
      return `<button type="button" class="pill hw-preset${on ? ' active' : ''}" data-hwpreset="${esc(p.key)}" aria-pressed="${on}" title="${esc(p.desc)}">${esc(p.label)}</button>`;
    }).join('');
    const customTag = cfg.preset === 'custom' ? '<span class="hw-custom-tag">自定义 DIY</span>' : '';
    els.bar.innerHTML = `
      <div class="home-bar-left" role="group" aria-label="首页布局预设">
        <span class="home-bar-cap">布局</span>
        ${presetsHtml}
        ${customTag}
      </div>
      <div class="home-bar-right">
        <button type="button" class="pill${editMode ? ' active' : ''}" data-hwedit aria-pressed="${editMode}">${IC_EDIT}<span>${editMode ? '完成' : '布局'}</span></button>
        <button type="button" class="pill" data-hwdiy>${IC_SLIDERS}<span>DIY</span></button>
      </div>`;
  }

  /* ---- 小组件卡片外壳与编辑条 ---- */
  function editBarHtml(it, idx, total) {
    const def = HL().defOf(it.id);
    if (!def) return '';
    const colBtns = HL().COL_CHOICES.map((c) => {
      const dis = c < def.minCol ? ' disabled' : '';
      const on = it.col === c ? ' active' : '';
      return `<button type="button" class="hw-eb-btn${on}" data-hwcol="${c}" data-hwid="${esc(it.id)}"${dis} title="宽度 ${c}/12">${esc(HL().COL_LABELS[c])}</button>`;
    }).join('');
    return `<div class="hw-edit-bar">
      <span class="hw-drag-handle" title="拖拽调整顺序">${IC_GRIP}<span>${esc(def.label)}</span></span>
      <span class="hw-eb-cols">${colBtns}</span>
      <span class="hw-eb-acts">
        <button type="button" class="hw-eb-btn" data-hwmove="-1" data-hwid="${esc(it.id)}"${idx === 0 ? ' disabled' : ''} aria-label="前移">${IC_UP}</button>
        <button type="button" class="hw-eb-btn" data-hwmove="1" data-hwid="${esc(it.id)}"${idx === total - 1 ? ' disabled' : ''} aria-label="后移">${IC_DOWN}</button>
        <button type="button" class="hw-eb-btn hw-eb-hide" data-hwhide="${esc(it.id)}" aria-label="隐藏">隐藏</button>
      </span>
    </div>`;
  }

  /* ---- 构建 7 个原生小组件 DOM（只建一次，切换布局时复用节点保画布） ---- */
  function getOrBuildCard(id) {
    if (cards[id]) return cards[id];
    const el = document.createElement('section');
    el.className = 'hw-card';
    el.setAttribute('data-wid', id);

    if (id === 'worldmap') {
      el.innerHTML = `<div class="hw-head">
          <div class="hw-title-wrap">
            <h2 class="hw-title">全球局势与金融大地图</h2>
            <span class="hw-sub" id="hwMapSub">实时金融中心 · 热点事件脉冲</span>
          </div>
          <div class="hw-actions">
            <div class="hw-chips" id="hwMapCats" role="group" aria-label="事件分类">
              ${EV_CATS.map((c) => `<button type="button" class="chip${c.key === mapCat ? ' active' : ''}" data-hwmapcat="${c.key}">${esc(c.label)}</button>`).join('')}
            </div>
            <button type="button" class="hw-more" data-hwgoto="events">事件全景 →</button>
          </div>
        </div>
        <div class="hw-map-stage" id="hwMapStage"><div class="sk heat-sk"></div></div>
        <div class="hw-map-detail" id="hwMapDetail" hidden></div>`;
    } else if (id === 'news') {
      el.innerHTML = `<div class="hw-head">
          <div class="hw-title-wrap">
            <h2 class="hw-title">7×24 实时快讯</h2>
            <span class="hw-sub" id="hwNewsSub">多源极速聚合</span>
          </div>
          <div class="hw-actions">
            <div class="hw-chips" role="group" aria-label="快讯模式">
              <button type="button" class="chip active" data-hwnewsmode="all">全部</button>
              <button type="button" class="chip" data-hwnewsmode="my">我的流</button>
              <button type="button" class="chip" data-hwnewsmkt="imp">重要</button>
              <button type="button" class="chip" data-hwnewscfg aria-expanded="false">定制标签</button>
            </div>
            <button type="button" class="hw-more hw-ic-btn" data-hwnewsrefresh title="立即拉取最新快讯" aria-label="刷新快讯"><svg class="ui-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg></button>
            <button type="button" class="hw-more" data-hwgotonews>全部 →</button>
          </div>
        </div>
        <div class="hw-news-cfg" id="hwNewsCfg" hidden></div>
        <div class="hw-news-tagbar" id="hwNewsTagBar" role="group" aria-label="新闻标签筛选"></div>
        <div class="hw-news-srcbar" id="hwNewsSrcBar" role="group" aria-label="新闻来源"></div>
        <div class="hw-news-list" id="hwNewsList"><div class="sk sk-row"></div><div class="sk sk-row"></div><div class="sk sk-row"></div></div>`;
    } else if (id === 'predictions') {
      el.innerHTML = `<div class="hw-head">
          <div class="hw-title-wrap">
            <h2 class="hw-title"><span data-gloss="prediction-market" tabindex="0">预测市场 · 隐含概率</span></h2>
            <span class="hw-sub" id="hwPmSub">Polymarket 热门事件</span>
          </div>
          <div class="hw-actions">
            <button type="button" class="hw-more" data-hwgotopm>全部预测 →</button>
          </div>
        </div>
        <div class="hw-pm-grid" id="hwPmGrid"><div class="sk sk-row"></div><div class="sk sk-row"></div></div>`;
    } else if (id === 'macro-pulse') {
      el.innerHTML = `<div class="hw-head">
          <div class="hw-title-wrap">
            <h2 class="hw-title"><span data-gloss="yield-curve" tabindex="0">宏观脉搏与日历</span></h2>
            <span class="hw-sub" id="hwMacSub">利率 · 中美月度指标 · 日程</span>
          </div>
          <div class="hw-actions">
            <button type="button" class="hw-more" data-hwgoto="fxmacro">完整宏观页 →</button>
          </div>
        </div>
        <div class="hw-mac-rates" id="hwMacRates"></div>
        <div class="hw-mac-live" id="hwMacLive"><div class="sk sk-row"></div></div>
        <div class="hw-mac-cal" id="hwMacCal"></div>`;
    } else if (id === 'macro-stress') {
      el.innerHTML = `<div class="hw-head">
          <div class="hw-title-wrap">
            <h2 class="hw-title"><span data-gloss="stress-test" tabindex="0">宏观压力推演</span></h2>
            <span class="hw-sub">6 因子冲击滑杆 · 非预测</span>
          </div>
          <div class="hw-actions">
            <button type="button" class="hw-more" data-hwstreset>重置</button>
            <button type="button" class="hw-more" data-hwgoto="fxmacro">宏观页 →</button>
          </div>
        </div>
        <div class="hw-stress-body" id="hwStressBody"></div>`;
    } else if (id === 'quick-chart') {
      el.innerHTML = `<div class="hw-head">
          <div class="hw-title-wrap">
            <h2 class="hw-title"><span data-gloss="moving-average" tabindex="0">快速 K 线看盘</span></h2>
            <span class="hw-sub" id="hwQcQuote">—</span>
          </div>
          <div class="hw-actions">
            <div class="hw-chips" role="group" aria-label="周期">
              <button type="button" class="chip" data-hwqcp="m5">5分</button>
              <button type="button" class="chip active" data-hwqcp="day">日K</button>
              <button type="button" class="chip" data-hwqcp="week">周K</button>
            </div>
            <button type="button" class="hw-more" data-hwqcfull>全屏画线与指标 ↗</button>
          </div>
        </div>
        <div class="hw-qc-syms" id="hwQcSyms" role="group" aria-label="快速切换标的"></div>
        <div class="hw-qc-wrap" id="hwQcWrap"><div class="sk heat-sk"></div></div>`;
    } else if (id === 'movers') {
      el.innerHTML = `<div class="hw-head">
          <div class="hw-title-wrap">
            <h2 class="hw-title">异动焦点榜</h2>
            <span class="hw-sub" id="hwMvSub">点行切换 K 线或查看详情</span>
          </div>
          <div class="hw-actions">
            <div class="hw-chips" role="group" aria-label="市场">
              <button type="button" class="chip active" data-hwmvmkt="cn">A股</button>
              <button type="button" class="chip" data-hwmvmkt="hk">港股</button>
              <button type="button" class="chip" data-hwmvmkt="us">美股</button>
            </div>
            <div class="hw-chips" role="group" aria-label="排序">
              <button type="button" class="chip active" data-hwmvsort="up">涨幅</button>
              <button type="button" class="chip" data-hwmvsort="down">跌幅</button>
              <button type="button" class="chip" data-hwmvsort="amt">成交</button>
            </div>
          </div>
        </div>
        <div class="hw-mv-list" id="hwMvList"><div class="sk sk-row"></div><div class="sk sk-row"></div></div>`;
    }

    cards[id] = el;
    return el;
  }

  /* ---- 布置 12 栅格 ---- */
  function layoutBoard() {
    if (!els.board) return;
    ensureAnchors();
    const cfg = getCfg();
    const enabled = cfg.items.filter((x) => x.on);
    const enabledSet = new Set(enabled.map((x) => x.id));

    // 先把已接管但被关闭的 built-in 节点隐藏（留在原锚点外以免影响其他 tab）
    Object.keys(adoptedIds).forEach((wid) => {
      const a = anchors[wid];
      if (!a) return;
      if (!enabledSet.has(wid)) {
        a.node.hidden = true;
        if (a.marker && a.marker.parentNode && a.node.parentNode !== a.marker.parentNode) {
          a.marker.parentNode.insertBefore(a.node, a.marker.nextSibling);
        }
      }
    });

    // 清空现有编辑条 & slot 壳，但保留 native card 对象引用避免重建 canvas
    const existingSlots = Array.prototype.slice.call(els.board.querySelectorAll('.hw-slot'));
    existingSlots.forEach((s) => s.remove());
    Array.prototype.slice.call(els.board.querySelectorAll('.hw-edit-bar')).forEach((b) => b.remove());
    if (watchEmptyEl && watchEmptyEl.parentNode) watchEmptyEl.remove();

    const frag = document.createDocumentFragment();
    enabled.forEach((it, idx) => {
      let host;
      if (adoptedIds[it.id]) {
        const a = anchors[it.id];
        if (!a) return;
        host = document.createElement('div');
        host.className = 'hw-slot hw-slot-adopted';
        host.setAttribute('data-wid', it.id);
        host.setAttribute('data-wcol', String(it.col));
        a.node.hidden = false;
        a.node.classList.add('hw-adopted');
        host.appendChild(a.node);
        // 自选为空时显示一行轻量引导
        if (it.id === 'watchlist') {
          const wl = deps.getWatchlist ? deps.getWatchlist() : [];
          if (!wl || !wl.length) {
            if (!watchEmptyEl) {
              watchEmptyEl = document.createElement('div');
              watchEmptyEl.className = 'hw-watch-empty';
              watchEmptyEl.innerHTML = '<span>还没有收藏标的 · 点任意标的旁的 ☆ 加入自选</span><button type="button" class="hw-more" data-hwgoto="watch">管理自选 →</button>';
            }
            host.appendChild(watchEmptyEl);
          }
        }
      } else {
        host = getOrBuildCard(it.id);
        host.setAttribute('data-wcol', String(it.col));
      }

      if (editMode) {
        host.classList.add('is-editing');
        host.setAttribute('draggable', 'true');
        const tmp = document.createElement('div');
        tmp.innerHTML = editBarHtml(it, idx, enabled.length);
        host.insertBefore(tmp.firstElementChild, host.firstChild);
      } else {
        host.classList.remove('is-editing');
        host.removeAttribute('draggable');
      }
      frag.appendChild(host);
    });

    // 把不再启用的原生 card 从 board 摘掉（保留在 cards 缓存中）
    Object.keys(cards).forEach((wid) => {
      if (!enabledSet.has(wid) && cards[wid].parentNode === els.board) {
        cards[wid].remove();
      }
    });

    els.board.innerHTML = '';
    els.board.appendChild(frag);
    els.board.hidden = false;
    if (els.bar) els.bar.hidden = false;

    // 渲染各启用模块内容
    patchAll();
    requestAnimationFrame(resizeAllWidgets);
  }

  function resizeAllWidgets() {
    if (!active) return;
    if (mapInst && mapInst.isReady()) mapInst.resize();
    if (qcChart && cards['quick-chart']) {
      const wrap = cards['quick-chart'].querySelector('#hwQcWrap');
      if (wrap && wrap.clientWidth > 0) {
        try { qcChart.applyOptions({ width: wrap.clientWidth }); } catch { /* ignore */ }
      }
    }
    const cfg = getCfg();
    if (cfg.items.some((x) => x.id === 'heatmap' && x.on) && deps.drawHeat) {
      requestAnimationFrame(() => deps.drawHeat());
    }
    if (cfg.items.some((x) => x.id === 'indices' && x.on) && deps.ensureSparks) {
      deps.ensureSparks();
    }
  }

  /* ---- 触发各启用小组件的数据加载 ---- */
  function ensureEnabledData() {
    const cfg = getCfg();
    const on = (id) => cfg.items.some((x) => x.id === id && x.on);
    if (on('worldmap')) {
      if (deps.loadEvents) deps.loadEvents();
      void ensureMapInstance();
    }
    if (on('news') && deps.loadNews) deps.loadNews();
    if (on('predictions') && deps.loadPm) deps.loadPm();
    if (on('macro-pulse')) void ensureMacroLive();
    if (on('macro-stress')) mountStressBody();
    if (on('quick-chart')) void loadQuickChart();
    if (on('movers') && deps.loadMarketItems) deps.loadMarketItems(moverMkt);
    if (on('heatmap') && deps.loadMarketItems) deps.loadMarketItems('cn');
  }

  /* ---- 1. 全球局势大地图 ---- */
  function filterEventsByCat(list) {
    if (!Array.isArray(list)) return [];
    if (mapCat === 'all') return list;
    return list.filter((e) => {
      const t = String((e && (e.type || e.category)) || '').toLowerCase();
      if (mapCat === 'geopolitics') return /geo|conflict|war|military|diplomacy|地缘/.test(t);
      if (mapCat === 'economy') return /econ|macro|cpi|gdp|fed|宏观|通胀/.test(t);
      if (mapCat === 'policy') return /policy|rate|central|bank|央行|政策|利率/.test(t);
      if (mapCat === 'energy') return /energy|oil|gas|commodity|能源|商品/.test(t);
      if (mapCat === 'tech') return /tech|ai|semi|chip|科技/.test(t);
      return true;
    });
  }

  function hubData() {
    return HUB_DEFS.map((h) => {
      const q = (deps.getQuote && deps.getQuote(h.symbol)) || (deps.getGlobeQuote && deps.getGlobeQuote(h.symbol)) || null;
      const pct = q && typeof q.changePct === 'number' && Number.isFinite(q.changePct) ? q.changePct : null;
      return {
        symbol: h.symbol,
        code: h.code || h.symbol,
        secid: h.secid || '',
        tencent: h.tencent || '',
        label: h.label,
        marketName: h.marketName,
        indexName: h.indexName,
        lat: h.lat,
        lng: h.lng,
        ox: h.ox,
        oy: h.oy,
        core: !!h.core,
        priceText: q ? fmtPrice(q.price) : '',
        pctText: pct === null ? '--' : fmtPct(pct),
        dir: pct === null || pct === 0 ? 'flat' : (pct > 0 ? 'up' : 'down'),
      };
    });
  }

  function renderMapDetail(html) {
    const box = cards.worldmap && cards.worldmap.querySelector('#hwMapDetail');
    if (!box) return;
    if (!html) { box.hidden = true; box.innerHTML = ''; return; }
    box.innerHTML = html;
    box.hidden = false;
  }

  async function ensureMapInstance() {
    const card = cards.worldmap;
    if (!card || !card.isConnected) return;
    if (mapInst) {
      if (mapInst.isReady()) {
        mapInst.setEvents(filterEventsByCat(deps.getEvents ? deps.getEvents() : []));
        mapInst.setHubs(hubData());
        mapInst.resize();
      }
      return;
    }
    if (mapInitPromise) return mapInitPromise;
    const stage = card.querySelector('#hwMapStage');
    if (!stage || !global.WorldMapView || typeof global.WorldMapView.createInstance !== 'function') return;

    mapInitPromise = (async () => {
      if (deps.loadMapVendors) await deps.loadMapVendors();
      const inst = global.WorldMapView.createInstance();
      const ok = await inst.create(stage, {
        onHubPick: (h) => {
          if (deps.openDetail) {
            deps.openDetail({
              symbol: h.symbol,
              name: h.indexName,
              market: 'index',
              code: h.code || h.symbol,
              secid: h.secid || undefined,
              tencent: h.tencent || undefined,
            });
          }
        },
        onSelect: (ev) => {
          mapSelectedEv = ev;
          renderMapDetail(`<div class="hw-md-top">
              <span class="hw-md-tag">${esc(ev.country || '全球')}</span>
              <span class="hw-md-title">${esc(ev.title || '')}</span>
              <button type="button" class="hw-more" data-hwgoto="events">详情 →</button>
            </div>`);
          inst.select(ev);
        },
        onCluster: (c) => {
          const ev = c.evs && c.evs[0];
          if (ev) {
            renderMapDetail(`<div class="hw-md-top">
                <span class="hw-md-tag">${c.count} 条事件</span>
                <span class="hw-md-title">${esc(ev.title || '')}</span>
                <button type="button" class="hw-more" data-hwgoto="events">去事件页 →</button>
              </div>`);
            inst.focus(c.lat, c.lng);
          }
        },
        onCountryPick: (pt) => {
          if (!pt || !pt.land || !pt.land.name) { renderMapDetail(''); return; }
          renderMapDetail(`<div class="hw-md-top">
              <span class="hw-md-tag">${esc(pt.land.name)}</span>
              <span class="hw-md-title">点击「事件全景」查看该地区关联动态</span>
              <button type="button" class="hw-more" data-hwgoto="events">事件全景 →</button>
            </div>`);
        },
        onStatus: (txt) => {
          const sub = card.querySelector('#hwMapSub');
          if (sub) sub.textContent = txt || '实时金融中心 · 热点事件脉冲';
        },
      });
      if (ok) {
        mapInst = inst;
        mapInst.setEvents(filterEventsByCat(deps.getEvents ? deps.getEvents() : []));
        mapInst.setHubs(hubData());
      } else {
        stage.innerHTML = '<div class="empty">地图底图加载失败 · 可点击右上角进入事件页重试</div>';
      }
      mapInitPromise = null;
    })().catch(() => { mapInitPromise = null; });
    return mapInitPromise;
  }

  function patchMap() {
    if (!mapInst || !mapInst.isReady()) return;
    mapInst.setHubs(hubData());
    const evs = filterEventsByCat(deps.getEvents ? deps.getEvents() : []);
    mapInst.setEvents(evs);
  }

  /* ---- 2. 7×24 实时快讯（多源聚合 + Tag 标签 + 个人新闻流定制） ---- */
  const SRC_GROUP_ORDER = ['jin10', 'cls', 'wscn', 'gelonghui', 'em', 'sina'];
  const SRC_GROUP_LABEL = { all: '全源', jin10: '金十', cls: '财联社', wscn: '见闻', gelonghui: '格隆汇', em: '东财', sina: '新浪' };
  function newsSrcGroup(n) {
    if (global.NewsSource && typeof global.NewsSource.sourceGroupOf === 'function') {
      return global.NewsSource.sourceGroupOf(n);
    }
    const f = n && n.feed;
    if (f === 'em724' || f === 'eastmoney') return 'em';
    if (f === 'sina724' || f === 'sina') return 'sina';
    return f || 'other';
  }
  function getNewsPrefs() {
    const raw = deps.getNewsPrefs ? deps.getNewsPrefs() : null;
    return (global.NewsSource && typeof global.NewsSource.normalizePrefs === 'function')
      ? global.NewsSource.normalizePrefs(raw)
      : { mode: 'all', tags: [], customTags: [], sources: [], mutes: [], onlyImportant: false };
  }
  function saveNewsPrefs(next) {
    const norm = (global.NewsSource && typeof global.NewsSource.normalizePrefs === 'function')
      ? global.NewsSource.normalizePrefs(next)
      : next;
    if (deps.saveNewsPrefs) deps.saveNewsPrefs(norm);
    patchNews();
  }
  function isCryptoOn() {
    return deps.cryptoOn ? !!deps.cryptoOn() : true;
  }

  function renderNewsCfg(box, prefs) {
    if (!box) return;
    if (!newsCfgOpen || !global.NewsSource) {
      box.hidden = true;
      return;
    }
    const NS = global.NewsSource;
    const cryptoOn = isCryptoOn();
    const presetsHtml = (NS.PREFS_PRESETS || []).map((p) =>
      `<button type="button" class="chip" data-ncpreset="${esc(p.id)}">${esc(p.label)}</button>`
    ).join('');
    const builtinTags = (NS.TAG_DEFS || []).filter((t) => !(t.cryptoOnly && !cryptoOn)).map((t) => {
      const on = prefs.tags.includes(t.id);
      return `<button type="button" class="chip${on ? ' active' : ''}" data-nctag="${esc(t.id)}">${esc(t.label)}</button>`;
    }).join('');
    const customTagsHtml = prefs.customTags.map((kw) =>
      `<span class="chip active nc-rem"><span>${esc(kw)}</span><button type="button" class="nc-del" data-ncdeltag="${esc(kw)}" aria-label="删除自定义标签 ${esc(kw)}">×</button></span>`
    ).join('');
    const srcHtml = (NS.SRC_GROUPS || SRC_GROUP_ORDER).map((g) => {
      const on = prefs.sources.includes(g);
      return `<button type="button" class="chip${on ? ' active' : ''}" data-ncsrc="${esc(g)}">${esc((NS.SRC_LABELS && NS.SRC_LABELS[g]) || SRC_GROUP_LABEL[g] || g)}</button>`;
    }).join('');
    const muteHtml = prefs.mutes.map((kw) =>
      `<span class="chip nc-rem"><span>${esc(kw)}</span><button type="button" class="nc-del" data-ncdelmute="${esc(kw)}" aria-label="移除屏蔽词 ${esc(kw)}">×</button></span>`
    ).join('');
    box.innerHTML = `
      <div class="nc-sec nc-top">
        <span class="nc-label">一键模板</span>
        <div class="nc-chips">${presetsHtml}</div>
        <div class="nc-top-acts">
          <button type="button" class="hw-more" data-ncreset>重置</button>
          <button type="button" class="hw-more" data-ncclose>收起</button>
        </div>
      </div>
      <div class="nc-sec">
        <span class="nc-label">关注标签（多选）</span>
        <div class="nc-chips">${builtinTags}${customTagsHtml}</div>
        <form class="nc-form" data-ncaddtag-form>
          <input class="nc-inp" type="text" maxlength="20" placeholder="添加自定义标签，如 英伟达 / 降息 / 黄金" aria-label="自定义新闻标签">
          <button type="submit" class="chip">+ 添加</button>
        </form>
      </div>
      <div class="nc-sec">
        <span class="nc-label">订阅新闻源（不选=全源）</span>
        <div class="nc-chips">${srcHtml}</div>
      </div>
      <div class="nc-sec">
        <span class="nc-label">降噪过滤</span>
        <div class="nc-chips">
          <button type="button" class="chip${prefs.onlyImportant ? ' active' : ''}" data-ncimp>仅看重要快讯</button>
          ${muteHtml}
        </div>
        <form class="nc-form" data-ncaddmute-form>
          <input class="nc-inp" type="text" maxlength="20" placeholder="屏蔽噪音词，如 票房 / 天气 / 寒潮" aria-label="屏蔽词">
          <button type="submit" class="chip">屏蔽</button>
        </form>
      </div>`;
    box.hidden = false;
  }

  function patchNews() {
    const card = cards.news;
    if (!card || !card.isConnected) return;
    const listEl = card.querySelector('#hwNewsList');
    const subEl = card.querySelector('#hwNewsSub');
    const tagBar = card.querySelector('#hwNewsTagBar');
    const srcBar = card.querySelector('#hwNewsSrcBar');
    const cfgBox = card.querySelector('#hwNewsCfg');
    if (!listEl) return;

    const NS = global.NewsSource;
    const prefs = getNewsPrefs();
    const watchlist = (deps.getWatchlist && deps.getWatchlist()) || [];
    const cryptoOn = isCryptoOn();
    const raw = (deps.getNews && deps.getNews()) || [];

    const hasRules = NS && typeof NS.hasActiveMyRules === 'function' ? NS.hasActiveMyRules(prefs) : false;
    const ruleCnt = prefs.tags.length + prefs.customTags.length +
      ((prefs.sources.length > 0 && prefs.sources.length < SRC_GROUP_ORDER.length) ? 1 : 0) +
      prefs.mutes.length + (prefs.onlyImportant ? 1 : 0);

    // 顶栏按钮状态
    card.querySelectorAll('[data-hwnewsmode]').forEach((b) => {
      const m = b.dataset.hwnewsmode;
      b.classList.toggle('active', prefs.mode === m);
      if (m === 'my') b.innerHTML = ruleCnt > 0 ? `我的流<b class="num">${ruleCnt}</b>` : '我的流';
    });
    const impBtn = card.querySelector('[data-hwnewsmkt="imp"]');
    if (impBtn) impBtn.classList.toggle('active', newsMkt === 'imp');
    const cfgBtn = card.querySelector('[data-hwnewscfg]');
    if (cfgBtn) {
      cfgBtn.classList.toggle('active', newsCfgOpen);
      cfgBtn.setAttribute('aria-expanded', String(newsCfgOpen));
    }
    renderNewsCfg(cfgBox, prefs);

    // 统计标签分布
    const tagCounts = Object.create(null);
    const tagLabels = Object.create(null);
    const tagById = new Map();
    if (NS && typeof NS.tagsOf === 'function') {
      raw.forEach((n) => {
        const ts = NS.tagsOf(n, { watchlist, customTags: prefs.customTags, cryptoOn });
        tagById.set(n.id, ts);
        ts.forEach((t) => {
          tagCounts[t.id] = (tagCounts[t.id] || 0) + 1;
          if (!tagLabels[t.id]) tagLabels[t.id] = t.watch ? '自选相关' : t.label;
        });
      });
    }
    if (newsTag !== 'all' && !tagCounts[newsTag]) newsTag = 'all';

    // 渲染 Tag 快捷条（订阅标签置前 + 高频标签）
    if (tagBar) {
      if (raw.length && NS) {
        const ordered = [];
        const used = new Set();
        const push = (id) => {
          if (used.has(id) || !tagCounts[id]) return;
          used.add(id);
          ordered.push(id);
        };
        if (tagCounts.watch) push('watch');
        prefs.customTags.forEach((kw) => push('custom:' + kw));
        prefs.tags.forEach((id) => push(id));
        Object.keys(tagCounts).sort((a, b) => tagCounts[b] - tagCounts[a]).forEach(push);
        const subSet = new Set(prefs.tags.concat(prefs.customTags.map((k) => 'custom:' + k)));
        const shownTags = ordered.slice(0, 12);
        tagBar.innerHTML = `<button type="button" class="chip${newsTag === 'all' ? ' active' : ''}" data-hwnewstag="all">全部标签</button>` +
          shownTags.map((id) => {
            const on = newsTag === id;
            const sub = subSet.has(id) ? ' is-sub' : '';
            return `<button type="button" class="chip${on ? ' active' : ''}${sub}" data-hwnewstag="${esc(id)}">${esc(tagLabels[id] || id)}<b class="num">${tagCounts[id]}</b></button>`;
          }).join('') +
          `<button type="button" class="chip" data-hwnewscfg>+ 定制</button>`;
        tagBar.hidden = false;
      } else {
        tagBar.innerHTML = '';
        tagBar.hidden = true;
      }
    }

    // 统计来源分布
    const counts = Object.create(null);
    raw.forEach((n) => {
      const g = newsSrcGroup(n);
      counts[g] = (counts[g] || 0) + 1;
    });
    const activeGroups = SRC_GROUP_ORDER.filter((g) => counts[g] > 0);
    if (newsSrc !== 'all' && !counts[newsSrc]) newsSrc = 'all';
    if (srcBar) {
      if ((newsCfgOpen || newsSrc !== 'all') && activeGroups.length >= 2) {
        srcBar.innerHTML = ['all'].concat(activeGroups).map((g) => {
          const on = newsSrc === g;
          const cnt = g === 'all' ? raw.length : counts[g];
          return `<button type="button" class="chip${on ? ' active' : ''}" data-hwnewssrc="${esc(g)}">${esc(SRC_GROUP_LABEL[g] || g)}<b class="num">${cnt}</b></button>`;
        }).join('');
        srcBar.hidden = false;
      } else {
        srcBar.innerHTML = '';
        srcBar.hidden = true;
      }
    }

    // 个人流尚未配置任何规则 → 展示一键模板引导
    if (prefs.mode === 'my' && !hasRules) {
      if (subEl) subEl.textContent = '尚未订阅标签 · 选个模板秒配';
      const pBtns = ((NS && NS.PREFS_PRESETS) || []).map((p) =>
        `<button type="button" class="chip" data-ncpreset="${esc(p.id)}">${esc(p.label)}</button>`
      ).join('');
      listEl.innerHTML = `<div class="hw-news-onboard">
        <div class="hw-no-title">打造你的专属新闻流</div>
        <div class="hw-no-sub">选择一个模板，或点「定制标签」自由组合关注主题、自选股、新闻源与屏蔽词。</div>
        <div class="nc-chips">${pBtns}<button type="button" class="chip active" data-hwnewscfg>打开定制</button></div>
      </div>`;
      return;
    }

    const filtered = (NS && typeof NS.filterList === 'function'
      ? NS.filterList(raw, prefs, { watchlist, cryptoOn, activeTag: newsTag, market: newsMkt, source: newsSrc })
      : raw
    ).slice(0, 40);

    if (subEl) {
      if (!raw.length) subEl.textContent = '等待抓取';
      else if (prefs.mode === 'my') subEl.textContent = `我的流 · 命中 ${filtered.length}/${raw.length} 条 · 30s 刷新`;
      else subEl.textContent = `${activeGroups.length || 1} 源聚合 · ${filtered.length} 条 · 30s 刷新`;
    }
    if (!filtered.length) {
      listEl.innerHTML = '<div class="empty">当前标签或筛选条件下暂无匹配快讯 · 可点「定制标签」放宽规则</div>';
      return;
    }
    listEl.innerHTML = filtered.map((n) => {
      const t = fmtHm(n.time || n.ts || n.publishedAt);
      const title = esc(n.title || n.text || n.content || '');
      const tag = esc(n.feedLabel || n.source || '快讯');
      const impCls = n.important ? ' is-imp' : '';
      const href = (n.url && /^https?:\/\//i.test(n.url)) ? n.url : '';
      const linkHtml = href
        ? `<a class="hw-ni-txt hw-ni-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${title}</a>`
        : `<span class="hw-ni-txt">${title}</span>`;
      const rowTags = (tagById.get(n.id) || []).slice(0, 2);
      const pillsHtml = rowTags.length
        ? `<div class="hw-ni-tags">${rowTags.map((tg) => {
          const cls = tg.watch ? ' is-watch' : (tg.custom ? ' is-custom' : '');
          return `<button type="button" class="hw-ni-pill${cls}" data-hwpicktag="${esc(tg.id)}">#${esc(tg.label)}</button>`;
        }).join('')}</div>`
        : '';
      return `<div class="hw-news-it${impCls}"><span class="hw-ni-t num">${esc(t || '--:--')}</span><span class="hw-ni-tag${impCls}">${tag}</span><div class="hw-ni-body">${linkHtml}${pillsHtml}</div></div>`;
    }).join('');
  }

  /* ---- 3. 预测市场概率 ---- */
  function patchPredictions() {
    const card = cards.predictions;
    if (!card || !card.isConnected) return;
    const grid = card.querySelector('#hwPmGrid');
    const sub = card.querySelector('#hwPmSub');
    if (!grid) return;
    const list = ((deps.getPm && deps.getPm()) || []).slice(0, 6);
    if (sub) sub.textContent = list.length ? `热门 ${list.length} 项隐含定价` : '等待数据';
    if (!list.length) {
      grid.innerHTML = '<div class="empty">预测市场快照载入中或暂不可用</div>';
      return;
    }
    grid.innerHTML = list.map((e) => {
      const outs = (e.outcomes || []).slice(0, 3);
      const title = e.titleZh || e.stemZh || e.title || '';
      const badge = e.partition
        ? '<span class="pm-badge" data-gloss="prediction-market" tabindex="0">互斥档位</span>'
        : '<span class="pm-badge pm-badge-ind" data-gloss="prediction-market" tabindex="0">独立问句</span>';
      return `<article class="hw-pm-card">
        <div class="hw-pm-top">
          <div class="hw-pm-t" title="${esc(e.title || '')}">${esc(title)}</div>
          ${badge}
        </div>
        <div class="hw-pm-outs">
          ${outs.map((o) => {
            const p = Math.max(0, Math.min(100, (o.probability || 0) * 100));
            return `<div class="hw-pm-row">
              <span class="hw-pm-ol">${esc(o.labelZh || o.label || '')}</span>
              <span class="hw-pm-bar"><i style="width:${Math.max(2, p).toFixed(1)}%"></i></span>
              <span class="hw-pm-pct num">${p.toFixed(p >= 10 ? 0 : 1)}%</span>
            </div>`;
          }).join('')}
        </div>
      </article>`;
    }).join('');
  }

  /* ---- 4. 宏观脉搏与日历 ---- */
  function ensureMacroLive() {
    if (macroLive || macroLiveLoading || !global.MacroLiveSource) return;
    macroLiveLoading = true;
    global.MacroLiveSource.getAll().then((data) => {
      macroLive = data;
      macroLiveLoading = false;
      patchMacroPulse();
    }).catch(() => { macroLiveLoading = false; });
  }

  function patchMacroPulse() {
    const card = cards['macro-pulse'];
    if (!card || !card.isConnected) return;
    const ratesEl = card.querySelector('#hwMacRates');
    const liveEl = card.querySelector('#hwMacLive');
    const calEl = card.querySelector('#hwMacCal');
    const subEl = card.querySelector('#hwMacSub');

    if (ratesEl) {
      const q = (sym) => (deps.getQuote && deps.getQuote(sym)) || null;
      const us10 = q('EM:171.US10Y'), us2 = q('EM:171.US2Y'), cn10 = q('EM:171.CN10Y');
      const udi = q('EM:100.UDI'), gold = q('EM:101.GC00Y'), oil = q('EM:102.CL00Y');
      const sp = (us10 && us2 && Number.isFinite(us10.price) && Number.isFinite(us2.price)) ? (us10.price - us2.price) * 100 : null;
      const cu = (cn10 && us10 && Number.isFinite(cn10.price) && Number.isFinite(us10.price)) ? (cn10.price - us10.price) * 100 : null;
      const go = (gold && oil && oil.price > 0) ? gold.price / oil.price : null;
      const cells = [
        ['美债10Y', 'risk-free-rate', us10 ? us10.price.toFixed(3) + '%' : '--', ''],
        ['10Y−2Y利差', 'inversion', sp === null ? '--' : (sp > 0 ? '+' : '') + sp.toFixed(0) + 'bp', sp !== null && sp < 0 ? 'down' : ''],
        ['中债10Y', 'risk-free-rate', cn10 ? cn10.price.toFixed(3) + '%' : '--', ''],
        ['中美利差', 'basis-point', cu === null ? '--' : (cu > 0 ? '+' : '') + cu.toFixed(0) + 'bp', ''],
        ['美元指数', 'dollar-index', udi ? udi.price.toFixed(2) : '--', udi ? pctCls(udi.changePct) : ''],
        ['金油比', 'commodity', go === null ? '--' : go.toFixed(1), ''],
      ];
      ratesEl.innerHTML = cells.map(([k, g, v, c]) => `<div class="hw-mr">
        <span class="hw-mr-k" data-gloss="${g}" tabindex="0">${k}</span>
        <span class="hw-mr-v num ${c}">${v}</span>
      </div>`).join('');
    }

    if (liveEl) {
      if (!macroLive) {
        liveEl.innerHTML = '<div class="hw-hint">正在拉取中美月度宏观指标…</div>';
      } else {
        const cn = (macroLive.cn || []).slice(0, 6);
        const us = (macroLive.us || []).slice(0, 6);
        const mini = (it) => `<div class="hw-ml-it">
          <span class="hw-ml-k" data-gloss="${esc(it.gloss)}" tabindex="0">${esc(it.label.replace(/^中国\s*|^美国\s*/, ''))}</span>
          <span class="hw-ml-v num">${esc(it.text)}</span>
          <span class="hw-ml-d num">${esc(it.period || '')}</span>
        </div>`;
        liveEl.innerHTML = `<div class="hw-ml-cols">
          <div class="hw-ml-col"><div class="hw-ml-hd">中国月度/季</div>${cn.map(mini).join('')}</div>
          <div class="hw-ml-col"><div class="hw-ml-hd">美国月度</div>${us.map(mini).join('')}</div>
        </div>`;
        if (subEl) subEl.textContent = macroLive.via === 'cache' ? '缓存快照 · 中美高频' : '东方财富实时 · 中美高频';
      }
    }

    if (calEl) {
      const cal = macroLive && Array.isArray(macroLive.calendar) ? macroLive.calendar.slice(0, 3) : [];
      calEl.innerHTML = cal.length
        ? `<div class="hw-cal-hd">近期公布日程</div>` + cal.map((c) => `<div class="hw-cal-row">
            <span class="num hw-cal-dt">${esc(c.publishDate)}</span>
            <span class="hw-cal-nm">${esc(c.label)}</span>
            <span class="num hw-cal-pr">${c.prev !== null ? '前值 ' + c.prev + (c.unit === '千人' ? '千' : (c.unit || '')) : ''}</span>
          </div>`).join('')
        : '';
    }
  }

  /* ---- 5. 宏观压力推演 ---- */
  function mountStressBody() {
    const card = cards['macro-stress'];
    const ML = global.MacroLab;
    if (!card || !ML) return;
    const body = card.querySelector('#hwStressBody');
    if (!body || body.getAttribute('data-ready') === '1') return;
    body.setAttribute('data-ready', '1');
    const defPreset = ML.STRESS_PRESETS[1] || ML.STRESS_PRESETS[0];
    if (!stressShocks) stressShocks = Object.assign({}, (defPreset && defPreset.shocks) || {});
    const fmtShock = (v, f) => f.unit === 'bp' ? ((v > 0 ? '+' : '') + Math.round(v) + ' bp') : ((v > 0 ? '+' : '') + Number(Number(v).toFixed(2)) + '%');
    body.innerHTML = `<div class="hw-st-presets" role="group" aria-label="压力情景预设">
        ${ML.STRESS_PRESETS.map((p) => `<button type="button" class="chip${defPreset && p.id === defPreset.id ? ' active' : ''}" data-hwstp="${esc(p.id)}">${esc(p.label)}</button>`).join('')}
      </div>
      <div class="hw-st-grid">
        <div class="hw-st-ctrls">
          ${ML.STRESS_FACTORS.map((f) => `<label class="hw-st-ctrl">
            <span class="hw-st-top"><span>${esc(f.label)}</span><span class="num" data-hwstv="${esc(f.id)}">${fmtShock(stressShocks[f.id] || 0, f)}</span></span>
            <input class="ml-range" type="range" data-hwst="${esc(f.id)}" min="${f.min}" max="${f.max}" step="${f.step}" value="${stressShocks[f.id] || 0}" aria-label="${esc(f.label)}冲击">
          </label>`).join('')}
        </div>
        <div class="hw-st-out" data-hwstout></div>
      </div>`;
    paintStress();
  }

  function paintStress() {
    const card = cards['macro-stress'];
    const ML = global.MacroLab;
    if (!card || !ML || !stressShocks) return;
    const outEl = card.querySelector('[data-hwstout]');
    if (!outEl) return;
    const fmtShock = (v, f) => f.unit === 'bp' ? ((v > 0 ? '+' : '') + Math.round(v) + ' bp') : ((v > 0 ? '+' : '') + Number(Number(v).toFixed(2)) + '%');
    const out = ML.runStress(stressShocks);
    ML.STRESS_FACTORS.forEach((f) => {
      const elv = card.querySelector(`[data-hwstv="${f.id}"]`);
      if (elv) elv.textContent = fmtShock(out.shocks[f.id], f);
    });
    outEl.innerHTML = out.assets.map((a) => {
      const dir = a.direction === 'up' ? 'up' : a.direction === 'down' ? 'down' : 'flat';
      const w = Math.min(100, Math.abs(a.estPct) / 12 * 100).toFixed(1);
      return `<div class="hw-st-row">
        <span class="hw-st-an">${esc(a.label)}</span>
        <span class="hw-st-bar ${dir}"><i style="width:${w}%"></i></span>
        <span class="num hw-st-pct ${dir}">${fmtPct(a.estPct)}</span>
      </div>`;
    }).join('');
  }

  /* ---- 6. 快速 K 线看盘（价格行为核心） ---- */
  function quickChartSyms() {
    const wl = (deps.getWatchlist && deps.getWatchlist()) || [];
    const seen = new Set();
    const out = [];
    wl.slice(0, 6).forEach((w) => {
      if (w && w.symbol && !seen.has(w.symbol)) {
        seen.add(w.symbol);
        out.push({ symbol: w.symbol, name: w.name || w.code || w.symbol, market: w.market || '', code: w.code || '' });
      }
    });
    DEFAULT_CHART_SYMS.forEach((d) => {
      if (!seen.has(d.symbol) && out.length < 10) { seen.add(d.symbol); out.push(d); }
    });
    return out;
  }

  function renderQuickChartSyms() {
    const card = cards['quick-chart'];
    if (!card) return;
    const box = card.querySelector('#hwQcSyms');
    if (!box) return;
    const list = quickChartSyms();
    box.innerHTML = list.map((s) => {
      const on = qcTarget && qcTarget.symbol === s.symbol ? ' active' : '';
      return `<button type="button" class="pill hw-qc-sym${on}" data-hwqcsym="${esc(s.symbol)}" data-hwqcname="${esc(s.name)}" data-hwqcmkt="${esc(s.market || '')}">${esc(s.name)}</button>`;
    }).join('');
  }

  function patchQuickChartQuote() {
    const card = cards['quick-chart'];
    if (!card || !qcTarget) return;
    const qEl = card.querySelector('#hwQcQuote');
    if (!qEl) return;
    const q = (deps.getQuote && deps.getQuote(qcTarget.symbol)) || (deps.getGlobeQuote && deps.getGlobeQuote(qcTarget.symbol)) || null;
    if (!q) { qEl.innerHTML = esc(qcTarget.name || qcTarget.symbol); return; }
    qEl.innerHTML = `<strong>${esc(qcTarget.name || q.name || qcTarget.symbol)}</strong> <span class="num">${esc(fmtPrice(q.price))}</span> <span class="num ${pctCls(q.changePct)}">${esc(fmtPct(q.changePct))}</span>`;
  }

  function sma(bars, n) {
    const out = [];
    let sum = 0;
    for (let i = 0; i < bars.length; i++) {
      sum += bars[i].close;
      if (i >= n) sum -= bars[i - n].close;
      if (i >= n - 1) out.push({ time: bars[i].time, value: +(sum / n).toFixed(4) });
    }
    return out;
  }

  function chartColors() {
    const cs = getComputedStyle(document.documentElement);
    const updown = document.body.dataset.updown === 'green';
    const up = cs.getPropertyValue(updown ? '--down' : '--up').trim() || (updown ? '#18965E' : '#C92A37');
    const down = cs.getPropertyValue(updown ? '--up' : '--down').trim() || (updown ? '#C92A37' : '#18965E');
    return {
      bg: cs.getPropertyValue('--bg-card').trim() || '#131313',
      text: cs.getPropertyValue('--text-tertiary').trim() || '#9A9A9A',
      grid: cs.getPropertyValue('--grid-line').trim() || 'rgba(255,255,255,0.04)',
      border: cs.getPropertyValue('--border').trim() || 'rgba(255,255,255,0.14)',
      up, down,
      ma5: cs.getPropertyValue('--ma-0').trim() || '#1563C0',
      ma20: cs.getPropertyValue('--ma-1').trim() || '#38BDF8',
    };
  }

  async function loadQuickChart() {
    const card = cards['quick-chart'];
    if (!card || !card.isConnected) return;
    renderQuickChartSyms();
    patchQuickChartQuote();
    card.querySelectorAll('[data-hwqcp]').forEach((b) => b.classList.toggle('active', b.dataset.hwqcp === qcPeriod));
    const wrap = card.querySelector('#hwQcWrap');
    if (!wrap) return;
    const seq = ++qcSeq;

    try {
      if (!global.LightweightCharts && global.Charts && typeof global.Charts.ensureVendor === 'function') {
        await global.Charts.ensureVendor();
      }
    } catch { /* handled below */ }
    if (seq !== qcSeq || !card.isConnected) return;
    if (!global.LightweightCharts) {
      wrap.innerHTML = '<div class="empty">图表库加载失败 · 可点右上角进入完整详情页</div>';
      return;
    }

    const bars = deps.klineFor ? await deps.klineFor(qcTarget, qcPeriod).catch(() => []) : [];
    if (seq !== qcSeq || !card.isConnected) return;
    if (!Array.isArray(bars) || !bars.length) {
      wrap.innerHTML = '<div class="empty">该周期暂无 K 线数据 · 试试切换标的或周期</div>';
      destroyQuickChart();
      return;
    }

    if (!qcChart || !wrap.querySelector('canvas')) {
      wrap.innerHTML = '';
      const c = chartColors();
      qcChart = global.LightweightCharts.createChart(wrap, {
        width: wrap.clientWidth || 640,
        height: 310,
        layout: { background: { color: c.bg }, textColor: c.text },
        grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
        rightPriceScale: { borderColor: c.border, scaleMargins: { top: 0.08, bottom: 0.24 } },
        timeScale: { borderColor: c.border, timeVisible: qcPeriod === 'm5' },
        crosshair: { mode: 0 },
      });
      qcCandle = qcChart.addCandlestickSeries({ upColor: c.up, downColor: c.down, borderVisible: false, wickUpColor: c.up, wickDownColor: c.down });
      qcVol = qcChart.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: '', scaleMargins: { top: 0.80, bottom: 0 } });
      qcMa5 = qcChart.addLineSeries({ color: c.ma5, lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      qcMa20 = qcChart.addLineSeries({ color: c.ma20, lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      if (typeof ResizeObserver === 'function' && !qcResizeObs) {
        qcResizeObs = new ResizeObserver(() => {
          if (qcChart && wrap.clientWidth > 0) qcChart.applyOptions({ width: wrap.clientWidth });
        });
        qcResizeObs.observe(wrap);
      }
    }

    const c = chartColors();
    qcCandle.applyOptions({ upColor: c.up, downColor: c.down, wickUpColor: c.up, wickDownColor: c.down });
    qcChart.applyOptions({ timeScale: { timeVisible: qcPeriod === 'm5' } });

    const normBars = bars
      .filter((b) => b && b.time != null && Number.isFinite(Number(b.close)))
      .map((b) => ({
        time: b.time,
        open: Number(b.open != null ? b.open : b.close),
        high: Number(b.high != null ? b.high : b.close),
        low: Number(b.low != null ? b.low : b.close),
        close: Number(b.close),
        volume: Number(b.volume || 0),
      }));
    qcCandle.setData(normBars);
    qcVol.setData(normBars.map((b) => ({ time: b.time, value: b.volume, color: b.close >= b.open ? c.up + '55' : c.down + '55' })));
    qcMa5.setData(qcPeriod === 'm5' ? [] : sma(normBars, 5));
    qcMa20.setData(qcPeriod === 'm5' ? [] : sma(normBars, 20));
    qcChart.timeScale().fitContent();
  }

  function destroyQuickChart() {
    if (qcResizeObs) { try { qcResizeObs.disconnect(); } catch { /* ignore */ } qcResizeObs = null; }
    if (qcChart) { try { qcChart.remove(); } catch { /* ignore */ } qcChart = null; }
    qcCandle = null; qcVol = null; qcMa5 = null; qcMa20 = null;
  }

  /* ---- 7. 异动焦点榜 ---- */
  function patchMovers() {
    const card = cards.movers;
    if (!card || !card.isConnected) return;
    const listEl = card.querySelector('#hwMvList');
    if (!listEl) return;
    card.querySelectorAll('[data-hwmvmkt]').forEach((b) => b.classList.toggle('active', b.dataset.hwmvmkt === moverMkt));
    card.querySelectorAll('[data-hwmvsort]').forEach((b) => b.classList.toggle('active', b.dataset.hwmvsort === moverSort));
    const raw = (deps.getMarketItems && deps.getMarketItems(moverMkt)) || [];
    if (!raw.length) {
      listEl.innerHTML = '<div class="empty">行情列表加载中…</div>';
      return;
    }
    const items = raw.filter((x) => x && Number.isFinite(Number(x.price)));
    const pctVal = (x, fb) => {
      if (!x || x.changePct === null || x.changePct === undefined || x.changePct === '') return fb;
      const n = Number(x.changePct);
      return Number.isFinite(n) ? n : fb;
    };
    if (moverSort === 'up') items.sort((a, b) => pctVal(b, -999) - pctVal(a, -999));
    else if (moverSort === 'down') items.sort((a, b) => pctVal(a, 999) - pctVal(b, 999));
    else items.sort((a, b) => (Number.isFinite(Number(b.amount)) ? Number(b.amount) : 0) - (Number.isFinite(Number(a.amount)) ? Number(a.amount) : 0));
    const top = items.slice(0, 8);
    listEl.innerHTML = `<div class="hw-mv-tr hw-mv-th"><span>标的</span><span>现价</span><span>涨跌%</span><span>成交额</span></div>` +
      top.map((it) => {
        const sym = it.symbol || (it.secid ? 'EM:' + it.secid : '');
        return `<button type="button" class="hw-mv-tr hw-mv-btn" data-hwmvsym="${esc(sym)}" data-hwmvname="${esc(it.name || it.code || sym)}" data-hwmvcode="${esc(it.code || '')}" data-hwmvsecid="${esc(it.secid || '')}">
          <span class="hw-mv-nm">${esc(it.name || it.code || sym)}<em class="num">${esc(it.code || '')}</em></span>
          <span class="num">${esc(fmtPrice(it.price))}</span>
          <span class="num ${pctCls(it.changePct)}">${esc(fmtPct(it.changePct))}</span>
          <span class="num hw-mv-amt">${esc(fmtVol(it.amount))}</span>
        </button>`;
      }).join('');
  }

  /* ---- DIY 设置面板（#homeDiyCfg） ---- */
  function renderDiyPanel() {
    if (!els.diy) return;
    const cfg = getCfg();
    const onCount = cfg.items.filter((x) => x.on).length;
    const presetsHtml = HL().PRESETS.map((p) => {
      const on = cfg.preset === p.key;
      return `<button type="button" class="pill${on ? ' active' : ''}" data-diypreset="${esc(p.key)}" aria-pressed="${on}" title="${esc(p.desc)}">${esc(p.label)}</button>`;
    }).join('');
    const rowsHtml = cfg.items.map((it, idx) => {
      const def = HL().defOf(it.id);
      if (!def) return '';
      const lastOne = it.on && onCount <= 1;
      const colBtns = HL().COL_CHOICES.map((c) => {
        const dis = c < def.minCol ? ' disabled' : '';
        return `<button type="button" class="hdiy-col${it.col === c ? ' active' : ''}" data-diycol="${c}" data-diyid="${esc(it.id)}"${dis}>${c}</button>`;
      }).join('');
      return `<div class="hdiy-row${it.on ? ' on' : ''}" draggable="true" data-diyrow="${esc(it.id)}">
        <span class="hdiy-drag" title="拖拽排序">${IC_GRIP}</span>
        <label class="hdiy-chk"><input type="checkbox" data-diytoggle="${esc(it.id)}"${it.on ? ' checked' : ''}${lastOne ? ' disabled' : ''}><span>${esc(def.label)}</span></label>
        <span class="hdiy-cat">${esc(def.cat)}</span>
        <span class="hdiy-cols" title="12 栅格列宽">${colBtns}</span>
        <span class="hdiy-acts">
          <button type="button" class="hdiy-mv" data-diymove="-1" data-diyid="${esc(it.id)}"${idx === 0 ? ' disabled' : ''} aria-label="上移">${IC_UP}</button>
          <button type="button" class="hdiy-mv" data-diymove="1" data-diyid="${esc(it.id)}"${idx === cfg.items.length - 1 ? ' disabled' : ''} aria-label="下移">${IC_DOWN}</button>
        </span>
      </div>`;
    }).join('');

    els.diy.innerHTML = `
      <div class="hdiy-presets">${presetsHtml}</div>
      <div class="hdiy-list">${rowsHtml}</div>
      <div class="hdiy-foot">
        <button type="button" class="pill" data-diyreset>恢复默认预设</button>
        <button type="button" class="pill" data-diyexport>导出 JSON</button>
        <button type="button" class="pill" data-diyimport-toggle>${diyImportOpen ? '收起导入' : '导入 JSON'}</button>
        ${diyMsg ? `<span class="hdiy-msg">${esc(diyMsg)}</span>` : ''}
      </div>
      ${diyImportOpen ? `<div class="hdiy-io"><textarea class="hdiy-ta" id="hdiyTa" rows="4" placeholder="粘贴导出的布局 JSON"></textarea><button type="button" class="pill active" data-diyimport-apply>应用布局</button></div>` : ''}`;
  }

  /* ---- 事件委托 ---- */
  function bindEvents() {
    if (els.bar) {
      els.bar.addEventListener('click', (e) => {
        const pb = e.target.closest('[data-hwpreset]');
        if (pb) {
          saveCfg(HL().presetConfig(pb.dataset.hwpreset));
          return;
        }
        if (e.target.closest('[data-hwedit]')) {
          editMode = !editMode;
          renderBar();
          if (active) layoutBoard();
          return;
        }
        if (e.target.closest('[data-hwdiy]') && deps.openSettingsDiy) {
          deps.openSettingsDiy();
        }
      });
    }

    if (els.board) {
      els.board.addEventListener('click', (e) => {
        const colBtn = e.target.closest('[data-hwcol]');
        if (colBtn) { saveCfg(HL().setCol(getCfg(), colBtn.dataset.hwid, Number(colBtn.dataset.hwcol))); return; }
        const mvBtn = e.target.closest('[data-hwmove]');
        if (mvBtn) { saveCfg(HL().move(getCfg(), mvBtn.dataset.hwid, Number(mvBtn.dataset.hwmove), { visibleOnly: true })); return; }
        const hideBtn = e.target.closest('[data-hwhide]');
        if (hideBtn) { saveCfg(HL().toggle(getCfg(), hideBtn.dataset.hwhide)); return; }

        const go = e.target.closest('[data-hwgoto]');
        if (go && deps.setTab) { deps.setTab(go.dataset.hwgoto); return; }
        if (e.target.closest('[data-hwgotonews]') && deps.openEventsSub) { deps.openEventsSub('news'); return; }
        if (e.target.closest('[data-hwgotopm]') && deps.openEventsSub) { deps.openEventsSub('pm'); return; }

        const mc = e.target.closest('[data-hwmapcat]');
        if (mc) {
          mapCat = mc.dataset.hwmapcat;
          cards.worldmap.querySelectorAll('[data-hwmapcat]').forEach((b) => b.classList.toggle('active', b === mc));
          patchMap();
          return;
        }
        const nmode = e.target.closest('[data-hwnewsmode]');
        if (nmode) {
          const p = getNewsPrefs();
          p.mode = nmode.dataset.hwnewsmode === 'my' ? 'my' : 'all';
          if (p.mode === 'all') newsTag = 'all';
          saveNewsPrefs(p);
          return;
        }
        if (e.target.closest('[data-hwnewscfg]')) {
          newsCfgOpen = !newsCfgOpen;
          patchNews();
          return;
        }
        const ntag = e.target.closest('[data-hwnewstag]');
        if (ntag) {
          newsTag = ntag.dataset.hwnewstag;
          patchNews();
          return;
        }
        const npick = e.target.closest('[data-hwpicktag]');
        if (npick) {
          const id = npick.dataset.hwpicktag;
          newsTag = (newsTag === id) ? 'all' : id;
          patchNews();
          return;
        }
        const ncPreset = e.target.closest('[data-ncpreset]');
        if (ncPreset && global.NewsSource) {
          const found = (global.NewsSource.PREFS_PRESETS || []).find((x) => x.id === ncPreset.dataset.ncpreset);
          if (found) saveNewsPrefs(found.prefs);
          return;
        }
        if (e.target.closest('[data-ncreset]')) {
          saveNewsPrefs({ mode: 'all', tags: [], customTags: [], sources: [], mutes: [], onlyImportant: false });
          newsTag = 'all';
          return;
        }
        if (e.target.closest('[data-ncclose]')) {
          newsCfgOpen = false;
          patchNews();
          return;
        }
        const ncTag = e.target.closest('[data-nctag]');
        if (ncTag) {
          const id = ncTag.dataset.nctag;
          const p = getNewsPrefs();
          const idx = p.tags.indexOf(id);
          if (idx >= 0) p.tags.splice(idx, 1); else p.tags.push(id);
          p.mode = 'my';
          saveNewsPrefs(p);
          return;
        }
        const ncDelTag = e.target.closest('[data-ncdeltag]');
        if (ncDelTag) {
          const kw = ncDelTag.dataset.ncdeltag;
          const p = getNewsPrefs();
          p.customTags = p.customTags.filter((x) => x !== kw);
          if (newsTag === 'custom:' + kw) newsTag = 'all';
          saveNewsPrefs(p);
          return;
        }
        const ncSrc = e.target.closest('[data-ncsrc]');
        if (ncSrc) {
          const g = ncSrc.dataset.ncsrc;
          const p = getNewsPrefs();
          const idx = p.sources.indexOf(g);
          if (idx >= 0) p.sources.splice(idx, 1); else p.sources.push(g);
          p.mode = 'my';
          saveNewsPrefs(p);
          return;
        }
        if (e.target.closest('[data-ncimp]')) {
          const p = getNewsPrefs();
          p.onlyImportant = !p.onlyImportant;
          p.mode = 'my';
          saveNewsPrefs(p);
          return;
        }
        const ncDelMute = e.target.closest('[data-ncdelmute]');
        if (ncDelMute) {
          const kw = ncDelMute.dataset.ncdelmute;
          const p = getNewsPrefs();
          p.mutes = p.mutes.filter((x) => x !== kw);
          saveNewsPrefs(p);
          return;
        }
        const nm = e.target.closest('[data-hwnewsmkt]');
        if (nm) {
          newsMkt = (newsMkt === 'imp' && nm.dataset.hwnewsmkt === 'imp') ? 'all' : nm.dataset.hwnewsmkt;
          patchNews();
          return;
        }
        const ns = e.target.closest('[data-hwnewssrc]');
        if (ns) {
          newsSrc = ns.dataset.hwnewssrc;
          patchNews();
          return;
        }
        if (e.target.closest('[data-hwnewsrefresh]')) {
          if (deps.loadNews) deps.loadNews();
          return;
        }
        const stp = e.target.closest('[data-hwstp]');
        if (stp && global.MacroLab) {
          const p = global.MacroLab.STRESS_PRESETS.find((x) => x.id === stp.dataset.hwstp);
          if (p) {
            stressShocks = {};
            global.MacroLab.STRESS_FACTORS.forEach((f) => {
              stressShocks[f.id] = (p.shocks && typeof p.shocks[f.id] === 'number') ? p.shocks[f.id] : 0;
              const inp = cards['macro-stress'].querySelector(`[data-hwst="${f.id}"]`);
              if (inp) inp.value = String(stressShocks[f.id]);
            });
            cards['macro-stress'].querySelectorAll('[data-hwstp]').forEach((b) => b.classList.toggle('active', b === stp));
            paintStress();
          }
          return;
        }
        if (e.target.closest('[data-hwstreset]') && global.MacroLab) {
          stressShocks = {};
          global.MacroLab.STRESS_FACTORS.forEach((f) => {
            stressShocks[f.id] = 0;
            const inp = cards['macro-stress'] && cards['macro-stress'].querySelector(`[data-hwst="${f.id}"]`);
            if (inp) inp.value = '0';
          });
          cards['macro-stress'].querySelectorAll('[data-hwstp]').forEach((b) => b.classList.remove('active'));
          paintStress();
          return;
        }
        const qcp = e.target.closest('[data-hwqcp]');
        if (qcp) { qcPeriod = qcp.dataset.hwqcp; void loadQuickChart(); return; }
        const qcs = e.target.closest('[data-hwqcsym]');
        if (qcs) {
          qcTarget = { symbol: qcs.dataset.hwqcsym, name: qcs.dataset.hwqcname, market: qcs.dataset.hwqcmkt };
          void loadQuickChart();
          return;
        }
        if (e.target.closest('[data-hwqcfull]') && deps.openDetail && qcTarget) {
          deps.openDetail(qcTarget);
          return;
        }
        const mm = e.target.closest('[data-hwmvmkt]');
        if (mm) {
          moverMkt = mm.dataset.hwmvmkt;
          if (deps.loadMarketItems) deps.loadMarketItems(moverMkt);
          patchMovers();
          return;
        }
        const ms = e.target.closest('[data-hwmvsort]');
        if (ms) { moverSort = ms.dataset.hwmvsort; patchMovers(); return; }
        const mvr = e.target.closest('[data-hwmvsym]');
        if (mvr) {
          const t = { symbol: mvr.dataset.hwmvsym, name: mvr.dataset.hwmvname, code: mvr.dataset.hwmvcode, secid: mvr.dataset.hwmvsecid, market: moverMkt };
          const hasQc = getCfg().items.some((x) => x.id === 'quick-chart' && x.on);
          if (hasQc && cards['quick-chart']) {
            qcTarget = t;
            void loadQuickChart();
          } else if (deps.openDetail) {
            deps.openDetail(t);
          }
        }
      });

      els.board.addEventListener('submit', (e) => {
        const tagForm = e.target.closest('[data-ncaddtag-form]');
        if (tagForm) {
          e.preventDefault();
          const inp = tagForm.querySelector('.nc-inp');
          const kw = inp ? inp.value.trim().slice(0, 20) : '';
          if (!kw) return;
          const p = getNewsPrefs();
          if (!p.customTags.some((x) => x.toLowerCase() === kw.toLowerCase())) p.customTags.push(kw);
          p.mode = 'my';
          saveNewsPrefs(p);
          return;
        }
        const muteForm = e.target.closest('[data-ncaddmute-form]');
        if (muteForm) {
          e.preventDefault();
          const inp = muteForm.querySelector('.nc-inp');
          const kw = inp ? inp.value.trim().slice(0, 20) : '';
          if (!kw) return;
          const p = getNewsPrefs();
          if (!p.mutes.some((x) => x.toLowerCase() === kw.toLowerCase())) p.mutes.push(kw);
          p.mode = 'my';
          saveNewsPrefs(p);
        }
      });

      els.board.addEventListener('input', (e) => {
        const r = e.target.closest('[data-hwst]');
        if (!r || !stressShocks) return;
        stressShocks[r.dataset.hwst] = Number(r.value) || 0;
        if (cards['macro-stress']) cards['macro-stress'].querySelectorAll('[data-hwstp]').forEach((b) => b.classList.remove('active'));
        paintStress();
      });

      // 首页卡片拖拽排序（编辑模式）
      els.board.addEventListener('dragstart', (e) => {
        if (!editMode) return;
        const slot = e.target.closest('[data-wid]');
        if (!slot) return;
        dragId = slot.dataset.wid;
        slot.classList.add('is-dragging');
        if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); }
      });
      els.board.addEventListener('dragover', (e) => {
        if (!editMode || !dragId) return;
        e.preventDefault();
      });
      els.board.addEventListener('drop', (e) => {
        if (!editMode || !dragId) return;
        e.preventDefault();
        const target = e.target.closest('[data-wid]');
        if (target && target.dataset.wid !== dragId) {
          saveCfg(HL().reorder(getCfg(), dragId, target.dataset.wid));
        }
        dragId = null;
      });
      els.board.addEventListener('dragend', () => {
        dragId = null;
        els.board.querySelectorAll('.is-dragging').forEach((n) => n.classList.remove('is-dragging'));
      });
    }

    if (els.diy) {
      els.diy.addEventListener('change', (e) => {
        const cb = e.target.closest('[data-diytoggle]');
        if (!cb) return;
        diyMsg = '';
        saveCfg(HL().toggle(getCfg(), cb.dataset.diytoggle));
      });
      els.diy.addEventListener('click', (e) => {
        const pb = e.target.closest('[data-diypreset]');
        if (pb) { diyMsg = ''; saveCfg(HL().presetConfig(pb.dataset.diypreset)); return; }
        const cb = e.target.closest('[data-diycol]');
        if (cb) { diyMsg = ''; saveCfg(HL().setCol(getCfg(), cb.dataset.diyid, Number(cb.dataset.diycol))); return; }
        const mv = e.target.closest('[data-diymove]');
        if (mv) { diyMsg = ''; saveCfg(HL().move(getCfg(), mv.dataset.diyid, Number(mv.dataset.diymove))); return; }
        if (e.target.closest('[data-diyreset]')) { diyMsg = '已恢复默认预设'; saveCfg(HL().presetConfig(HL().DEFAULT_PRESET)); return; }
        if (e.target.closest('[data-diyexport]')) {
          const json = HL().exportJson(getCfg());
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(json).then(() => { diyMsg = '已复制 JSON 到剪贴板'; renderDiyPanel(); }).catch(() => {
              diyImportOpen = true; diyMsg = '请手动复制下方 JSON'; renderDiyPanel();
              const ta = els.diy.querySelector('#hdiyTa'); if (ta) ta.value = json;
            });
          } else {
            diyImportOpen = true; diyMsg = '请手动复制下方 JSON'; renderDiyPanel();
            const ta = els.diy.querySelector('#hdiyTa'); if (ta) ta.value = json;
          }
          return;
        }
        if (e.target.closest('[data-diyimport-toggle]')) {
          diyImportOpen = !diyImportOpen; diyMsg = ''; renderDiyPanel(); return;
        }
        if (e.target.closest('[data-diyimport-apply]')) {
          const ta = els.diy.querySelector('#hdiyTa');
          const parsed = HL().parseImport(ta ? ta.value : '');
          if (!parsed) { diyMsg = 'JSON 格式无效，请检查'; renderDiyPanel(); return; }
          diyImportOpen = false;
          diyMsg = '已导入并应用';
          saveCfg(parsed);
        }
      });
      els.diy.addEventListener('dragstart', (e) => {
        const row = e.target.closest('[data-diyrow]');
        if (!row) return;
        dragId = row.dataset.diyrow;
        if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); }
      });
      els.diy.addEventListener('dragover', (e) => { if (dragId) e.preventDefault(); });
      els.diy.addEventListener('drop', (e) => {
        if (!dragId) return;
        e.preventDefault();
        const row = e.target.closest('[data-diyrow]');
        if (row && row.dataset.diyrow !== dragId) {
          saveCfg(HL().reorder(getCfg(), dragId, row.dataset.diyrow));
        }
        dragId = null;
      });
      els.diy.addEventListener('dragend', () => { dragId = null; });
    }
  }

  /* ---- 对外生命周期 ---- */
  function mount(dom, d) {
    if (mounted) return;
    mounted = true;
    els = dom || {};
    deps = d || {};
    ensureAnchors();
    bindEvents();
    if (global.Bus && typeof global.Bus.on === 'function') {
      global.Bus.on('newsPrefs', () => { if (active) patchNews(); });
      global.Bus.on('watchlist', () => { if (active) patchNews(); });
    }
    renderBar();
    renderDiyPanel();
  }

  function enterHome() {
    if (!mounted) return;
    active = true;
    renderBar();
    layoutBoard();
    ensureEnabledData();
  }

  function leaveHome() {
    if (!mounted || !active) return;
    active = false;
    editMode = false;
    if (els.bar) els.bar.hidden = true;
    if (els.board) els.board.hidden = true;
    restoreAdopted();
  }

  function patchAll() {
    if (!active) return;
    const cfg = getCfg();
    const on = (id) => cfg.items.some((x) => x.id === id && x.on);
    if (on('worldmap')) patchMap();
    if (on('news')) patchNews();
    if (on('predictions')) patchPredictions();
    if (on('macro-pulse')) patchMacroPulse();
    if (on('macro-stress')) mountStressBody();
    if (on('quick-chart')) { renderQuickChartSyms(); patchQuickChartQuote(); }
    if (on('movers')) patchMovers();
  }

  function retheme() {
    if (mapInst && mapInst.isReady()) mapInst.retheme();
    if (qcChart) {
      const c = chartColors();
      try {
        qcChart.applyOptions({
          layout: { background: { color: c.bg }, textColor: c.text },
          grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
          rightPriceScale: { borderColor: c.border },
          timeScale: { borderColor: c.border },
        });
        if (qcCandle) qcCandle.applyOptions({ upColor: c.up, downColor: c.down, wickUpColor: c.up, wickDownColor: c.down });
        if (qcMa5) qcMa5.applyOptions({ color: c.ma5 });
        if (qcMa20) qcMa20.applyOptions({ color: c.ma20 });
      } catch { /* ignore */ }
    }
  }

  function refreshConfig() {
    renderBar();
    renderDiyPanel();
    if (active) {
      layoutBoard();
      ensureEnabledData();
      resizeAllWidgets();
    }
  }

  function isWidgetOn(id) {
    return getCfg().items.some((x) => x.id === id && x.on);
  }

  global.HomeWidgets = {
    mount,
    enterHome,
    leaveHome,
    patch: patchAll,
    retheme,
    resize: resizeAllWidgets,
    refreshConfig,
    isWidgetOn,
    HUB_DEFS,
  };
})(typeof window !== 'undefined' ? window : globalThis);
