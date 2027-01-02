/* app.js —— 入口：调度器 / 视图路由 / 渲染 / 降级链
   降级链（按实测可用性适配后的实际链路）：
     A股·港股·美股·全球指数 : tencent → eastmoney(secid) → 缓存
     A股全市场（热力图）      : eastmoney clist → tencent(精选兜底) → 缓存
     加密                    : binance(data-api.binance.vision) → okx → 缓存
     外汇 / 商品 / 宏观利率   : eastmoney secid → sina(需代理) → 缓存
     新闻                    : sina roll(JSONP) → eastmoney news → 缓存(60s)
   轮询一律用 setTimeout 链 + visibilitychange 暂停，动画一律 rAF。
*/

(function () {
  'use strict';

  const U = window.U;
  const { fmt, fmtPct, fmtChg, fmtPrice, fmtVol, fmtTime, fmtAgo, escapeHTML, num, Cache, debounce } = U;

  /* 品牌强调色的 RGB 分量（= css 的 --accent-rgb，供需要 alpha 合成的内联样式用）。
     不要在业务代码里再写字面量 rgba(…)：改色时它一定会漂。 */
  const ACCENT_RGB = (getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb') || '').trim() || '232,163,61';

  /* 默认指标配置：主图 3 条（MA5 / MA20 / EMA26）+ 副图清单（缺省只有成交量）。
     主图条数不固定（可增删，上限 8）；副图 ≤3 个实例（可增删 / 上下重排 / 分隔条拖高，
     条目 {key,params} 的 h 缺省由 panes.sanitizePaneList 补 110）。
     存量配置（只有 lines、没有 panes）也会被补上默认副图。
     ⚠ 必须定义在 state 之前：state.detailMACfg 拿它当初值。
     之前这个常量写在 init() 里、赋值在 await fetchAllQuotes() 之后，
     于是「首屏还在加载时按后退 / 点搜索建议」这条路径上 detailMACfg 仍是 null，
     详情页 K 线会在 setData 之前抛 TypeError——图表空白、事件标记与提醒线都不画，
     而且异常被 Promise.allSettled 吞掉，页面上一点提示都没有。 */
  const MA_CFG_DEFAULT = {
    lines: [
      { type: 'ma', n: 5, on: true },
      { type: 'ma', n: 20, on: true },
      { type: 'ema', n: 26, on: true },
    ],
    panes: [{ key: 'vol', params: {} }],
  };

  const state = {
    tab: 'all',
    view: 'market',
    prevView: 'market',
    zone: 'overview',      // 一级 tab 下的第二层分区（概览/焦点/热力图/情绪/披露）
    quotes: new Map(),        // symbol → quote
    degraded: new Map(),      // symbol → 'backup' | 'cache' | 'stale'（本轮没取到新数据，显示的是上一轮的值）
    heatMode: 'cn',
    heatSize: 'cap',
    heatBandsOff: {},       // 图例关掉的涨跌幅区间（key → true），关掉的块不进渲染
    heatTopMode: 'top',    // A股热力图范围：top=市值 Top500（默认）| all=全市场
    heatUsIndex: 'all',    // 美股热力图成分筛选：all=市值Top500 | sp500 | dj30 | ndx100（js/data/us-indexes.js）
    heatUsQuotedAt: 0,     // 美股轻量报价最近一跳时间（loadHeatUS 写；美东闭市时段不刷）
    heatTable: false,      // 热力图的表格视图（canvas 的可读替代，给读屏/纯键盘用户）
    // 每个市场的全量行：hk/us 同时供"热力图"与"市场宽度"共用（us 原本就为宽度而抓）
    heatItems: { cn: [], hk: [], us: [], crypto: [] },
    // 按视图分开记录来源状态：单槽位会被后加载的源覆盖，导致来源标注张冠李戴
    heatVia: { cn: null, hk: null, us: null, crypto: null },
    heatCachedAt: { cn: null, hk: null, us: null, crypto: null },
    heat: null,
    heatFetchedAt: 0,         // A股全市场最近一次成功抓取时间（情绪页保活判断用，只由 loadHeatCN 写）
    heatCryptoFetchedAt: 0,   // 加密全市场最近一次成功抓取时间（与 A股分开记，别让加密刷新顶掉 A股保活判断）
    news: [],
    newsMkt: 'all',
    newsSrc: 'all',
    newsTag: 'all',
    newsCat: 'all',            // 新闻产业链板块过滤（链 id / macro / all）
    newsCfgOpen: false,
    newsFeeds: [],
    watchSort: 'default',      // 自选排序：default | pctDesc | pctAsc
    newsVia: null,
    newsCachedAt: null,
    newsLoadedAt: 0,
    chainQuotes: new Map(),
    watchQuotes: new Map(),   // 自选里"轮询全集之外"的标的行情（自选孤岛修复）
    openLinks: new Set(),
    openChains: new Set(),   // 热度表中展开的板块
    breadth: null,
    breadthAt: null,
    breadthStamp: 0,            // 上次算宽度时的 heatFetchedAt —— 数据没变就不重算（30s 数据 vs 10s 调度）
    breadthHist: [],          // 情绪逐日快照（localStorage 持久化，来源 Store.breadthHist）
    pushed: 0,                // 本会话 pushState 次数（详情返回按钮判断能否 history.back）
    hashLock: false,          // 编程式改 hash 时抑制一次 hashchange（pushState 不可用的回退路径）
    detail: null,             // { symbol, name, code, market, secid, tencent, binance }
    chartGen: 0,              // 图表请求代号（防慢响应覆盖新图）
    searchGen: 0,             // 搜索请求代号（同理，防旧关键词结果覆盖新输入）
    detailPeriod: 'day',       // 用户要求：默认打开日K
    detailBars: [],            // 当前详情页 K 线序列（供 ScreenSnapshot / AI 解盘复用）
    detailMACfg: MA_CFG_DEFAULT,  // 均线配置 {lines, panes}；init 时再用 localStorage 里的覆盖
    chart: null,
    chartKind: null,
    searchSel: -1,
    searchItems: [],
    searchKw: null,           // 与 searchItems 对应的关键词（Enter 防旧词选错）
    newsFilterKey: null,      // 上次新闻渲染的过滤键（增量插入判断用）
    boardItems: [], boardLoadedAt: 0, boardVia: null,
    boardOpenBk: null, boardStocks: [], boardGen: 0,
    voices: null, voicesAt: 0, voicesGen: 0, globeQuotes: null,
    events: null, eventsVia: null, eventsLoadedAt: 0,
    eventsGeneratedAt: null,  // 事件产物 generatedAt（ms；loadEvents 从 EventsSource 补存，健康度浮层读）
    usSigGeneratedAt: null,   // us-signals.json 的 generatedAt（ms；ensureUsSigMap 拉取时补存，健康度浮层读）
    // 事件页子视图：map（平面地图）| news（实时快讯）| pm（市场预测）
    // 存量 'globe' 由 setEventsSub 归一。
    // 键名带 v2：默认页从「平面地图」改成「市场预测」（用户 2026-10-20 要求），
    // 换键而不是改默认值——旧键里存的是"用户上次选的视图"，
    // 直接改默认值对它无效（它已经存了值），换键让所有人第一次进来都是市场预测。
    eventsSub: Store.get('evModeV2', 'pm'),
    eventsType: 'all',         // 事件类型过滤（all / macro / central_bank / …）
    // 市场预测（Polymarket 隐含概率，只读展示）；pmExpand 记录各分类是否展开全部
    // pmEvents 是"事件"数组（每个事件带若干档位），pmSel 记录每张卡片当前选中的档位（走势图跟谁）
    pmEvents: [], pmExpand: {}, pmSel: {}, pmHistory: null,
    pmVia: null, pmGenAt: null, pmLoadedAt: 0, pmStale: false,
    eventsSource: '',          // 数据源名（状态行合成用）
    mapStatusPts: null,        // 平面地图点数状态（onStatus 回调），与数据源状态行合并显示
    selEvent: null,            // 当前选中的全球事件
    mapReady: false,           // 平面地图实例化完成标记
    mapFailed: false,          // 地图数据/Canvas 不可用：不再反复初始化
    countryFocus: null,        // { iso2, name }——平面地图点空白命中的国家（右侧国家详情）
    lhb: null, lhbAt: 0,       // A股龙虎榜（东财直连，日频披露）
    actors: null, actorsAt: 0, actorsDate: null,   // 席位目录（当日 LHB 明细聚合）
    actor: null, actorGen: 0,  // 当前打开的席位档案
    pendingActivity: null,     // 从席位档案点进个股时携带的活动（K线上画席位标记）
    stockNames: (function () { try { return window.Store.get('stockNames', {}) || {}; } catch { return {}; } })(),
    brk: null, brkAt: 0,       // 多家机构 13F 持仓（SEC 采集静态 JSON，季度）
    brkIdx: 0,                 // 13F 当前选中的机构下标（面板上的机构按钮）
    // 港股通（南向）持有个股：日频，浏览器直连（datacenter 带 CORS，无需采集层）
    southbound: null, southboundDate: null, southboundAt: 0,
    // A股 基金持仓变动（东财采集静态 JSON，季度）：fundDir = add | trim
    // fundHoldsVia/etfVia：走缓存兜底时必须标出来（读者分不出实时还是旧数据）
    fundHolds: null, fundHoldsAt: 0, fundHoldsVia: null, fundHoldsCachedAt: 0, fundDir: 'add',
    // 美股 因子 ETF 持仓（Invesco 采集静态 JSON，日更）：etfSub = spmo | splv | both
    etf: null, etfAt: 0, etfVia: null, etfCachedAt: 0, etfSub: 'spmo',
    pendingEtfScroll: false,      // 深链 #etf= 进来：数据到位后滚到因子 ETF 持仓块
    chartEventsOn: true,       // 详情页 K 线事件标记开关
    drawTool: null,            // 画线模式：Charts.DRAW_TOOLS 之一或 null（详情工具条切换，Esc 退出）
    // 「隐藏全部画线」：只藏不删（画线保留在 drawV1），持久化记忆（Store.get 自带 try/catch）
    drawHidden: !!Store.get('drawHideV1', false),
    // 价格标尺 normal|log|pct（chartScaleV1 持久化；charts.js defer 且在前，顺序有保证）
    chartScale: window.Charts.sanitizeScale(Store.get('chartScaleV1', 'normal')),
    // 图表类型 candle|bar|line|area|ha（chartTypeV1 持久化；sanitizeChartType 同上顺序保证）
    chartType: window.Charts.sanitizeChartType(Store.get('chartTypeV1', 'candle')),
    // 对比叠加：cmpTarget = 对比标的（会话级不落盘）；cmpSeq = 会话代号（同 chartGen 惯例）
    cmpTarget: null,
    cmpSeq: 0,
    detailHistLoading: false,
    detailHistExhausted: false,
    // 多图布局（P1 工作台）：layout/sync/cells 三键持久化（charts.js defer 且在前，
    // 顺序有保证）；charts=[主格,...副格] 句柄注册表（会话态不落盘）；gen 同 chartGen 惯例
    multiLayout: window.Charts.sanitizeMultiLayout(Store.get('multiLayoutV1', '1x1')),
    multiSync: !!Store.get('multiSyncV1', true),
    multiCells: window.Charts.sanitizeCellSymbols(Store.get('multiCellsV1', [])),
    multiCharts: [],
    multiGen: 0,
    multiPeriod: null,
    // Movers 三榜的行载荷（data-symbol → 全市场行）：行不在 universe 轮询全集里，
    // 点击进详情需要 secid/market 映射，渲染时顺手登记
    moversRows: new Map(),
    lastUpdate: null,
    // 期权 T 型报价（受 OPTIONS_ON 合规开关管辖）：optGen=请求代号（同 chartGen/searchGen 惯例，
    // 慢响应不得覆盖新选择）；optSig=整表渲染签名（增量守卫）；optMonths 只对中金所有值（monthsOf 纯函数）
    optKind: 'IO', optMonth: null, optMonths: [], optChain: null, optChainAt: 0,
    optGen: 0, optSig: '', optFail: false,
    timers: {},
    scheduleGen: {},          // 每条轮询链的代号：schedule 重入后旧链醒来自动停转（防双链并行轮询）
    stopped: false,
  };

  const $ = (id) => document.getElementById(id);
  const el = {};
  const DOM_IDS = ['tabs', 'cardWall', 'watchWall', 'marketSub', 'selftestOut',
    // 吸顶跑马条 + Movers 三榜（2026-09-17）
    'tape', 'moversSection', 'moversGrid', 'moversTitle', 'moversSub',
    // 首屏下方的「我的自选」块与全球涨跌概览条
    'watchSection', 'watchGrid', 'watchSub', 'watchMore',
    'heatCanvas', 'heatTip', 'heatWrap', 'heatSection', 'heatSub', 'heatSizeToggle', 'heatTopToggle',
    'heatReset', 'heatZoom', 'heatHint', 'heatLegend', 'heatMktSwitch', 'heatMktTag',
    'heatTable', 'heatTableToggle', 'heatCursorLive', 'heatIdxSwitch', 'heatFull',
    'newsList', 'newsSub', 'chainList',
    'boardStrip', 'boardVia', 'boardDrawer',
    'moodSub', 'moodScore', 'moodBand', 'moodFill', 'breadthGrid', 'distWrap', 'distSub', 'moodSpark', 'macroLab', 'heroStrip', 'moodCrypto', 'moodUS',
    'searchInput', 'searchResults', 'settingsBtn', 'settingsModal', 'settingsClose',
    'segUpdown', 'segRefresh', 'segTheme', 'swDegraded', 'swAcademy', 'academyLink', 'sourceStatus', 'updatedLine', 'tabCfg',
    // UI v2 外壳：一级栏 + 滑动指示器 + 二级条宿主 + 顶栏实时状态 + 命令面板入口 + 主题直切 + 一键还原
    'primaryNav', 'navInk', 'subbar', 'liveLabel', 'manualRefresh', 'syncSnapshotsBtn', 'syncSnapshotsStatus', 'cmdOpen', 'themeToggle', 'settingsReset',
    'detailName', 'detailCode', 'detailLogo', 'detailPrice', 'detailChg', 'detailStar', 'detailStats', 'detailGloss',
    'detailBack', 'klineChart', 'chartBox', 'detailProfile', 'detailInsight', 'maToggle', 'intradaySeg',
    'maMenu', 'maLinesBox', 'maPaneBox', 'maAdd', 'maReset', 'drawHide',
    // 价格标尺 + 对比叠加（详情工具条，与 maToggle 同一弹层语言）
    'scaleToggle', 'scaleMenu', 'kcmpToggle', 'kcmpMenu', 'kcmpInput', 'kcmpResults', 'kcmpClear', 'kcmpStatus',
    'ktypeToggle', 'ktypeMenu',
    // 多图布局 + 联动开关（详情工具条，与标尺/类型同一弹层语言）
    'layoutToggle', 'layoutMenu', 'syncToggle',
    'globeBar', 'macroBox', 'voicesList', 'voicesSub', 'newsTagBar', 'newsSrcBar', 'newsCatBar', 'newsCfgPanel', 'newsCfgBtn', 'newsMyBtn', 'newsAllBtn',
    'liveStat', 'globeStatus', 'mapLegend', 'mapStatusPts',
    'evGlobePane', 'evNewsPane', 'evPmPane', 'evAltStrip', 'evAltDetail', 'evTypeBar', 'eventList', 'eventDetail', 'mapStage',
    'pmSub', 'pmList', 'pmOverview',
    'mapLayers', 'countryDetail',
    'lhbBox', 'lhbVia', 'evtToggle', 'chartEventCard', 'chartEventTip',
    'seatDir', 'seatDirVia',
    'brkBox', 'brkVia', 'marketTitle', 'globalOverview', 'moodPanel',
    // 二级分区导航（一级 tab 下的第二层）
    'zoneBar',
    'aFundsPanel', 'usFundsPanel', 'hkFundsPanel', 'sbBox', 'sbVia',
    'cryptoMoodPanel', 'usMoodPanel', 'fundBox', 'fundVia', 'etfBox', 'etfVia',
    'actorBack', 'actorName', 'actorMeta', 'actorStats', 'actorStatsSub', 'actorTimeline',
    // 基金对比：视图模块自己持有这些节点的引用（app.js 只负责在 init 时把节点交出去）
    'cmpBar', 'cmpInput', 'cmpResults', 'cmpAdd', 'cmpStatus', 'cmpRetry', 'cmpPresets',
    'cmpChips', 'cmpChipsSub', 'cmpSub', 'cmpStart', 'cmpEnd', 'cmpQuick', 'cmpLog', 'cmpNormHint',
    'cmpModeBar',
    'cmpChartBox', 'cmpChart', 'cmpLegend', 'cmpMetrics', 'cmpMetricsSub', 'cmpYearly', 'cmpCorr', 'cmpNote',
    // 基金页子视图（对比/画像）
    'cmpComparePane', 'fundProfilePane', 'fundQuizPane',
    // 宏观策略面板 + 持仓跟踪页（新板块，视图模块自持 DOM，这里只交根节点）
    'macroStrategy', 'portRoot', 'homeBar', 'homeBoard', 'homeDiyCfg',
    // 到价提醒（AlertCenter 视图模块，alerts.js）
    'alertBell', 'alertPanel', 'alertBadge', 'alertPerm', 'alertList', 'alertHint',
    'alertModal', 'alertModalTarget', 'alertDir', 'alertPrice', 'alertNote',
    'alertCancel', 'alertSave', 'alertDetailBtn',
    // 期权 T 型报价（view-option 内；受 OPTIONS_ON 合规开关管辖）
    'optKindBar', 'optMonthBar', 'optUnder', 'optVia', 'optTable', 'optPcr'];

  const pctClass = (p) => (p === null || p === undefined || isNaN(p)) ? 'flat' : (p > 0 ? 'up' : p < 0 ? 'down' : 'flat');

  /* 增量更新用的小工具：值没变就不碰 DOM。
     读屏用户对"同一块内容被整段重写"特别敏感（live 区域会整段重播），
     所以频繁刷新的地方一律走"比对后再改"。 */
  const setText = (node, txt) => { if (node && node.textContent !== txt) node.textContent = txt; };
  const setAttr = (node, name, val) => { if (node && node.getAttribute(name) !== val) node.setAttribute(name, val); };
  const setStyle = (node, prop, val) => { if (node && node.style[prop] !== val) node.style[prop] = val; };
  // 只换涨跌方向类，保留元素自己的语义类（lead 之类）
  const setDirClass = (node, cls) => {
    if (!node || !cls) return;
    if (node.classList.contains(cls)) return;
    node.classList.remove('up', 'down', 'flat');
    node.classList.add(cls);
  };
  // 缓存 matchMedia 结果：渲染期每张卡片查 2 次，整墙渲染就是上百次 matchMedia 调用
  const _rmMQ = window.matchMedia('(prefers-reduced-motion: reduce)');
  let _rmVal = _rmMQ.matches;
  if (_rmMQ.addEventListener) _rmMQ.addEventListener('change', (e) => { _rmVal = e.matches; });
  const reduceMotion = () => _rmVal;
  /* 把非关键渲染推到「这一帧画完之后」：先给用户新内容，再补重活。
     双 rAF：第二帧的回调一定在首帧绘制之后；不支持时退 setTimeout。 */
  function afterPaint(fn) {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(function () { requestAnimationFrame(fn); });
    } else { setTimeout(fn, 16); }
  }

  /* 首屏后懒加载包（js/bundle-lazy.js）：
     只被「点开详情 / 基金 / 持仓 / 事件 / 科普」才用到的模块被切了出去
     （清单见 _scripts/js-bundle.manifest.json 的 lazy）。
     首屏启动即与行情并行下载，真正 await 它的位置在首屏渲染之后。
     稳定性（2026-12 修复）：脚本下载带超时 + 3 次退避重试；只有真正成功才置 _lazyDone=true。
     旧实现失败时也把 _lazyDone 置 true，一次随机网络抖动就会让全部懒加载面板永久缺失且不重试。 */
  let _lazyReady = null;
  let _lazyDone = false;   // 只有真正加载成功才置 true
  let _lazyMounted = false;
  let _onLazyReady = null;

  function loadScriptOnce(src, timeoutMs) {
    return new Promise(function (res, rej) {
      const s = document.createElement('script');
      let timer = 0;
      const finish = function (ok, err) {
        clearTimeout(timer);
        s.onload = s.onerror = null;
        if (ok) { res(); return; }
        if (s.parentNode) s.parentNode.removeChild(s);
        rej(err || new Error('脚本加载失败：' + src));
      };
      s.src = src; s.async = true;
      s.onload = function () { finish(true); };
      s.onerror = function () { finish(false); };
      timer = setTimeout(function () { finish(false, new Error('脚本加载超时：' + src)); }, timeoutMs || 12000);
      document.head.appendChild(s);
    });
  }
  function loadScriptRetry(src, tries) {
    const total = tries || 3;
    let k = 0;
    const step = function () {
      k++;
      return loadScriptOnce(src).catch(function (e) {
        if (k >= total) throw e;
        return new Promise(function (r) { setTimeout(r, 350 * k); }).then(step);
      });
    };
    return step();
  }
  let _chartVendorReady = null;
  function loadChartVendor() {
    if (window.LightweightCharts) return Promise.resolve();
    if (_chartVendorReady) return _chartVendorReady;
    _chartVendorReady = loadScriptRetry('core/vendor/lightweight-charts.standalone.production.js?v=4.2.3')
      .catch(function (e) { _chartVendorReady = null; throw e; });
    return _chartVendorReady;
  }
  // 懒加载模块（基金对比）也要按需拉图表库：冷启动直达对比页时此前只有进过详情才有 LWC
  if (window.Charts) window.Charts.ensureVendor = loadChartVendor;
  /* 平面地图 vendor（topojson + d3-geo）：不再放进 index.html 首屏 <script>——
     只有进「事件 · 地图」才用得到，按需加载后首屏少 3 个请求（约 21KB gzip）。 */
  let _mapVendorsReady = null;
  function loadMapVendors() {
    if (window.topojson && window.d3) return Promise.resolve();
    if (_mapVendorsReady) return _mapVendorsReady;
    const p = Promise.all([
      loadScriptRetry('core/vendor/topojson-client.min.js?v=3.1.0'),
      loadScriptRetry('core/vendor/d3-array.min.js?v=3.2.4').then(function () {
        return loadScriptRetry('core/vendor/d3-geo.min.js?v=3.1.1');
      }),
    ]).catch(function (e) { _mapVendorsReady = null; throw e; });
    _mapVendorsReady = p;
    return p;
  }
  function loadLazyBundle() {
    if (_lazyDone) return Promise.resolve();
    if (_lazyReady) return _lazyReady;
    /* 版本号取首屏包自己的 ?v=，这样 index.html 里升一次版本，两个包一起换缓存 */
    let v = String(Date.now());
    try {
      const s = document.querySelector('script[src*="js/bundle.js"]');
      const m = s && /[?&]v=([^&]+)/.exec(s.src);
      if (m) v = m[1];
    } catch (e) { /* 取不到就用时间戳，最坏情况是多下一份 */ }
    /* 只下载懒加载包本身：图表库（160KB raw / 50KB gzip）只有点开 K 线详情才用得到，
       交给 openDetail 调 loadChartVendor() 按需加载（同样带 3 次重试），首屏不再加载它。
       bundle-lazy 失败时清空句柄，下次交互 / 后台重试会重新拉（不再钉死 _lazyDone=true）。 */
    _lazyReady = loadScriptRetry('js/bundle-lazy.js?v=' + v).then(function () {
      _lazyDone = true;
      if (window.AiDrawer && window.AiDrawer.mountOrb) {
        try { window.AiDrawer.mountOrb(); } catch (e) { /* 静默 */ }
      }
      if (typeof _onLazyReady === 'function') {
        try { _onLazyReady(); } catch (e) { console.warn('[OpenFinLens] 懒加载面板装配失败', e); }
      }
    }, function (e) {
      _lazyReady = null;   // 允许下一次调用/重试重新加载
      throw e;
    });
    return _lazyReady;
  }

  /* 懒加载包还没到就点了某个入口：把这次操作挂起，包到齐后原样重放一次；
     若加载失败，重试由 loadLazyBundle 内部完成，全部失败才放行（各模块的 window.X 守卫兜底），
     且句柄已清空，下一次交互仍会重新尝试加载。 */
  function whenLazy(fn) {
    if (_lazyDone) { fn(); return; }
    loadLazyBundle().then(fn, function () { fn(); });
  }

  /* ---- 加密内容内部开关（界面上没有任何入口；为微信小程序合规预留）----
     默认开。联调/合规场景：URL 带 ?crypto=off 关闭（写入本机记住），?crypto=on 重新打开，
     或直接 localStorage['ofl:crypto']='off'。关闭后加密 tab/卡片/热力图/宽度/新闻/详情
     全部隐藏，其余功能不受影响；界面上不出现任何开关入口。 */
  const CRYPTO_ON = (() => {
    try {
      const q = location.search || '';
      if (/[?&]crypto=off/.test(q)) localStorage.setItem('ofl:crypto', 'off');
      if (/[?&]crypto=on/.test(q)) localStorage.removeItem('ofl:crypto');
      return localStorage.getItem('ofl:crypto') !== 'off';
    } catch { return true; }
  })();
  if (!CRYPTO_ON) document.body.classList.add('no-crypto');

  /* ---- 期权内容内部开关（照抄上面 CRYPTO_ON 的模式）----
     默认开。联调/合规场景：URL 带 ?options=off 关闭（写入本机记住），?options=on 重新打开，
     或直接 localStorage['ofl:options']='off'。关闭后期权 tab/设置项/T型报价零入口，
     其余板块不受影响；界面上不出现任何开关入口。加密期权另受 CRYPTO_ON 双重管辖。 */
  const OPTIONS_ON = (() => {
    try {
      const q = location.search || '';
      if (/[?&]options=off/.test(q)) localStorage.setItem('ofl:options', 'off');
      if (/[?&]options=on/.test(q)) localStorage.removeItem('ofl:options');
      return localStorage.getItem('ofl:options') !== 'off';
    } catch { return true; }
  })();
  if (!OPTIONS_ON) document.body.classList.add('no-options');

  // 自选 symbol 集合：渲染一批卡片前取一次，避免每卡 has() → JSON.parse(localStorage)
  let watchSet = new Set();
  function refreshWatchSet() {
    watchSet = new Set(window.Store.watchlist.all().map(x => x.symbol));
  }

  /* ---- LOGO：加密=本地化加密货币图标集(真实图标 CC0-1.0 + 缺失币项目自绘文字占位)；美股=本地化 favicon(抓取自域名 favicon 源，零运行时外部请求)；
       A股无稳定免费源，不造假 ----
     美股 logo 原先走 https://www.google.com/s2/favicons：**国内不可达**，而且每个可见行
     都会触发一次跨域请求（失败后 onerror 移除，界面一直缺 logo）。改为一次性抓取到
     assets/icons/us/<symbol>.png（29 个共 19.7 KB），运行时只读本地。 */
  const US_DOMAINS = {
    'usAAPL': 'apple.com', 'usNVDA': 'nvidia.com', 'usMSFT': 'microsoft.com', 'usTSLA': 'tesla.com',
    'usAMZN': 'amazon.com', 'usGOOG': 'google.com', 'usMETA': 'meta.com', 'usAVGO': 'broadcom.com',
    'usAMD': 'amd.com', 'usQCOM': 'qualcomm.com', 'usINTC': 'intel.com', 'usTSM': 'tsmc.com',
    'usASML': 'asml.com', 'usAMAT': 'appliedmaterials.com', 'usPLTR': 'palantir.com',
    'usENPH': 'enphase.com', 'usFSLR': 'firstsolar.com', 'usSEDG': 'solaredge.com', 'usFLNC': 'fluenceenergy.com',
    'usPFE': 'pfizer.com', 'usMRK': 'msd.com', 'usJNJ': 'jnj.com', 'usLMT': 'lockheedmartin.com',
    'usRTX': 'rtx.com', 'usNOC': 'northropgrumman.com', 'usCHPT': 'chargepoint.com',
    'usNIO': 'nio.com', 'usXPEV': 'xiaopeng.com', 'usLI': 'lixiang.com',
  };
  const LOGO_MAP = { cn: Object.create(null), hk: Object.create(null), us: Object.create(null) };
  function setLogoMap(data) {
    if (!data || typeof data !== 'object') return;
    for (const m of ['cn', 'hk', 'us']) {
      const src = data[m];
      if (!src || typeof src !== 'object') continue;
      const dst = LOGO_MAP[m];
      for (const k of Object.keys(src)) {
        const slug = String(src[k] || '').trim();
        if (/^[a-z0-9][a-z0-9-]{0,96}$/.test(slug)) dst[k] = slug;
      }
    }
  }
  function tvLogoUrl(slug) {
    const raw = 'https://s3-symbol-logo.tradingview.com/' + encodeURIComponent(slug) + '--big.svg';
    return window.PROXY ? (window.PROXY + '?url=' + encodeURIComponent(raw)) : raw;
  }
  function stockLogoTicker(q) {
    if (!q) return null;
    const grp = String(q.group || '').toLowerCase();
    const mktRaw = String(q.market || '').toLowerCase();
    if (/^(index|fx|commodity|bond|macro)$/.test(grp) || /^(index|fx|commodity|bond|macro)$/.test(mktRaw)) return null;
    if (window.AUniverse && window.AUniverse.isIndexRow && window.AUniverse.isIndexRow(q)) return null;
    const sym = String(q.symbol || '').trim();
    if (/^(sh000001|sh000300|sh000688|sh000905|sz399\d{3}|hkHSI|hkHSTECH|usDJI|usIXIC|usINX|usNDX|usSPX)$/i.test(sym)) return null;
    const secid = String(q.secid || '').trim();
    const mkt = mktRaw
      || (secid ? marketFromSecid(secid) : '')
      || (/^us/i.test(sym) ? 'us' : /^hk/i.test(sym) ? 'hk' : /^(sh|sz|bj)/i.test(sym) ? 'cn' : '');
    if (mkt === 'us') {
      const raw = q.code || sym.replace(/^us/i, '') || (secid ? secid.split('.')[1] : '');
      const t = String(raw || '').trim().toUpperCase().replace(/_/g, '-');
      return /^[A-Z][A-Z0-9.-]{0,9}$/.test(t) ? { market: 'us', ticker: t } : null;
    }
    if (mkt === 'hk') {
      const raw = String(q.code || sym.replace(/^hk/i, '') || (secid ? secid.split('.')[1] : '')).replace(/^hk/i, '').trim();
      if (!/^\d{1,5}$/.test(raw)) return null;
      const d = raw.replace(/^0+/, '') || '0';
      const hk = d.length <= 4 ? d.padStart(4, '0') : d;
      return { market: 'hk', code5: raw.padStart(5, '0'), ticker: hk + '.HK' };
    }
    if (mkt === 'cn') {
      const code = String(q.code || sym.replace(/^(sh|sz|bj)/i, '') || (secid ? secid.split('.')[1] : '')).replace(/^(sh|sz|bj)/i, '').trim();
      if (!/^\d{6}$/.test(code)) return null;
      if (/^bj/i.test(sym) || /^[489]/.test(code)) return null;
      const ex = (secid.startsWith('1.') || /^sh/i.test(sym) || code[0] === '6') ? 'SS' : 'SZ';
      if ((ex === 'SS' && /^000/.test(code)) || (ex === 'SZ' && /^399/.test(code))) return null;
      return { market: 'cn', code, ticker: code + '.' + ex };
    }
    return null;
  }
  function logoURL(q) {
    if (!q) return null;
    if (q.market === 'crypto') {
      const base = String(q.code || q.symbol || '').toUpperCase()
        .replace(/(USDT|USDC|FDUSD|TUSD|BUSD|USD)$/i, '')
        .replace(/^1000000/, '')
        .replace(/^1000/, '')
        .toLowerCase();
      return /^[a-z0-9]{1,12}$/.test(base) ? ('assets/icons/crypto/' + base + '.svg') : null;
    }
    const info = stockLogoTicker(q);
    if (!info) return null;
    if (info.market === 'cn') {
      const slug = LOGO_MAP.cn[info.code];
      return slug ? tvLogoUrl(slug) : null;
    }
    if (info.market === 'hk') {
      const slug = LOGO_MAP.hk[info.code5];
      return slug ? tvLogoUrl(slug) : null;
    }
    if (info.market === 'us') {
      const slug = LOGO_MAP.us[info.ticker]
        || LOGO_MAP.us[info.ticker.replace(/-/g, '.')]
        || LOGO_MAP.us[info.ticker.replace(/\./g, '-')];
      if (slug) return tvLogoUrl(slug);
      if (US_DOMAINS['us' + info.ticker]) return 'assets/icons/us/us' + info.ticker + '.png';
      const raw = 'https://financialmodelingprep.com/image-stock/' + encodeURIComponent(info.ticker) + '.png';
      return window.PROXY ? (window.PROXY + '?url=' + encodeURIComponent(raw)) : raw;
    }
    return null;
  }
  function logoImg(q, cls) {
    const url = logoURL(q);
    if (!url) return '';
    const isCrypto = q && q.market === 'crypto';
    const isRound = isCrypto || /--big\.svg/i.test(url);
    const extra = (isCrypto ? ' is-crypto' : '') + (isRound ? ' is-round' : '');
    return `<img class="${cls}${extra}" src="${escapeHTML(url)}" alt="" loading="lazy"
      onerror="this.remove()">`;
  }

  /* ==================== 行情抓取（含降级链） ==================== */

  const TENCENT_SYMS = window.TENCENT_UNIVERSE.map(x => x.symbol);
  const EM_SECIDS = window.EM_UNIVERSE.map(x => x.secid);
  const LABELS = new Map();
  window.TENCENT_UNIVERSE.forEach(x => LABELS.set(x.symbol, x));
  window.EM_UNIVERSE.forEach(x => LABELS.set(x.symbol, x));

  // 腾讯 symbol → 东财 secid（备源）
  function toSecid(sym) {
    if (/^sh/.test(sym)) return '1.' + sym.slice(2);
    if (/^(sz|bj)/.test(sym)) return '0.' + sym.slice(2);
    if (/^hk/.test(sym)) return '116.' + sym.slice(2);
    if (/^us/.test(sym)) return '105.' + sym.slice(2);
    return null;
  }

  function mergeQuotes(list, { via }) {
    let n = 0;
    list.forEach(q => {
      const meta = LABELS.get(q.symbol);
      if (meta && meta.group) q.group = meta.group;
      else q.group = q.group || q.market;
      if (meta && meta.label) q.name = meta.label;
      state.quotes.set(q.symbol, q);
      Cache.set('q:' + q.symbol, q);
      if (via === 'primary') state.degraded.delete(q.symbol);
      else state.degraded.set(q.symbol, via);
      n++;
    });
    // 本次合并进去的条数。缓存兜底不算——它不是新鲜数据，
    // 「最后更新」只能按真正取到的条数来推。
    return n;
  }

  // 缓存兜底：把还没有数据的 symbol 用缓存补上，并打 cache 角标
  function fillFromCache(symbols) {
    symbols.forEach(sym => {
      if (state.quotes.has(sym)) return;
      const c = Cache.raw('q:' + sym);
      if (!c) return;
      const q = Object.assign({}, c.val, { cachedAt: c.at });
      state.quotes.set(sym, q);
      state.degraded.set(sym, 'cache');
    });
  }

  async function fetchStocks() {
    let fresh = 0;
    let list = await window.TencentSource.getQuotes(TENCENT_SYMS);
    if (list.length) {
      fresh += mergeQuotes(list, { via: 'primary' });
      const missing = TENCENT_SYMS.filter(s => !list.some(q => q.symbol === s));
      if (missing.length) fresh += await fetchStocksBackup(missing);
    } else {
      fresh += await fetchStocksBackup(TENCENT_SYMS);
    }
    fillFromCache(TENCENT_SYMS);
    return fresh;
  }

  async function fetchStocksBackup(symbols) {
    const map = new Map();
    symbols.forEach(s => { const id = toSecid(s); if (id) map.set(id, s); });
    if (!map.size) return 0;
    const backup = await window.EastmoneySource.getQuotes(Array.from(map.keys()));
    if (!backup.length) return 0;
    // 把东财结果映射回统一 symbol
    const remapped = backup.map(q => Object.assign({}, q, { symbol: map.get(q.secid) || q.symbol }));
    return mergeQuotes(remapped, { via: 'backup' });
  }

  async function fetchEmGroups() {
    let fresh = 0;
    const list = await window.EastmoneySource.getQuotes(EM_SECIDS);
    const have = new Set();
    if (list.length) {
      fresh += mergeQuotes(list, { via: 'primary' });
      list.forEach(q => { if (q && q.symbol) have.add(q.symbol); });
    }
    const needSina = [
      ['fx_susdcnh', 'EM:133.USDCNH'], ['fx_seurusd', 'EM:119.EURUSD'], ['fx_sgbpusd', 'EM:119.GBPUSD'],
      ['fx_susdjpy', 'EM:119.USDJPY'], ['fx_susdhkd', 'EM:119.USDHKD'], ['DINIW', 'EM:100.UDI'],
      ['hf_GC', 'EM:101.GC00Y'], ['hf_SI', 'EM:101.SI00Y'], ['hf_HG', 'EM:101.HG00Y'],
      ['hf_CL', 'EM:102.CL00Y'], ['hf_NG', 'EM:102.NG00Y'], ['hf_C', 'EM:103.ZC00Y'],
    ].filter(([, emSym]) => !have.has(emSym));
    const macroWant = window.EM_UNIVERSE.filter(x => x.group === 'macro' && !have.has(x.symbol));
    const jobs = [];
    if (needSina.length && window.SinaSource) {
      const sinaMap = Object.fromEntries(needSina);
      jobs.push(window.SinaSource.getQuotes(needSina.map(p => p[0])).then(sina => {
        const remapped = sina
          .map(q => sinaMap[q.symbol] ? Object.assign({}, q, { symbol: sinaMap[q.symbol], secid: sinaMap[q.symbol].slice(3) }) : null)
          .filter(Boolean);
        return remapped.length ? mergeQuotes(remapped, { via: 'backup' }) : 0;
      }).catch(() => 0));
    }
    if (macroWant.length && window.EastmoneySource && window.EastmoneySource.getTreasuryYields) {
      jobs.push(window.EastmoneySource.getTreasuryYields().then(rows => {
        const need = rows.filter(q => q && !have.has(q.symbol));
        return need.length ? mergeQuotes(need, { via: 'backup' }) : 0;
      }).catch(() => 0));
    }
    if (jobs.length) {
      const extras = await Promise.all(jobs);
      fresh += extras.reduce((a, b) => a + (b || 0), 0);
    }
    fillFromCache(window.EM_UNIVERSE.map(x => x.symbol));
    return fresh;
  }

  async function fetchCrypto() {
    if (!CRYPTO_ON) return 0;   // 合规开关关闭：不轮询币安/OKX
    const want = window.CRYPTO_FEATURED;
    let list = await window.BinanceSource.getQuotes(want);
    let via = 'primary';
    if (!list.length) {
      list = await window.OkxSource.getQuotes(want);
      via = 'backup';
    }
    let fresh = 0;
    if (list.length) fresh += mergeQuotes(list, { via });
    fillFromCache(want);
    return fresh;
  }

  // 自选与持仓里不在轮询全集（TENCENT_SYMS / EM_SECIDS / CRYPTO_FEATURED）内的标的：
  // 从搜索加入自选的冷门股、从加密热力图加自选的非精选币、持仓页记的冷门票，
  // 否则自选/持仓页永远显示 --（"自选孤岛"）
  async function fetchWatchQuotes() {
    const polled = new Set([...TENCENT_SYMS, ...EM_SECIDS, ...window.CRYPTO_FEATURED]);
    const extras = [...new Set([
      ...window.Store.watchlist.all().map(w => w.symbol),
      ...window.Store.portfolio.symbols(),
    ])].filter(s => s && !polled.has(s));
    if (!extras.length) { state.watchQuotes.clear(); return; }
    const emIds = extras.filter(s => s.startsWith('EM:')).map(s => s.slice(3));
    const tencentSyms = extras.filter(s => /^(sh|sz|bj|hk|us)/.test(s));
    const cryptoSyms = CRYPTO_ON ? extras.filter(s => /USDT$/i.test(s)) : [];
    const [em, tc, cc] = await Promise.all([
      emIds.length ? window.EastmoneySource.getQuotes(emIds).catch(() => []) : [],
      tencentSyms.length ? window.TencentSource.getQuotes(tencentSyms).catch(() => []) : [],
      cryptoSyms.length ? window.BinanceSource.getQuotes(cryptoSyms).catch(() => []) : [],
    ]);
    const m = new Map();
    [...em, ...tc, ...cc].forEach(q => {
      if (!q) return;
      m.set(q.symbol, q);
      Cache.set('q:' + q.symbol, q);   // 顺手进缓存，下次打开自选页有兜底
      // 拿到实时的就别再挂着「缓存」角标——角标说缓存、价格却是实时的，
      // 这种自相矛盾比没角标更让人不信任。
      state.degraded.delete(q.symbol);
    });
    state.watchQuotes = m;
    return m.size;
  }

  // in-flight 去重：调度器 tick 与 visibilitychange 回前台可能重叠触发，合并为一轮
  let _faq = null;
  function fetchAllQuotes() {
    if (_faq) return _faq;
    _faq = (async () => {
      const counts = await Promise.all([fetchStocks(), fetchEmGroups(), fetchCrypto(), fetchWatchQuotes()]);
      const fresh = counts.reduce((a, b) => a + (b || 0), 0);
      if (fresh > 0) {
        state.lastUpdate = Date.now();
      } else {
        // 一条新鲜数据都没拿到：墙上还挂着上一轮的价格。
        // 不打降级角标的话，用户看到的是一个和实价无异的旧价——串旧数据比空更糟。
        // 标成 stale，让行内角标和状态栏都说实话。
        state.quotes.forEach((_q, sym) => {
          if (!state.degraded.has(sym)) state.degraded.set(sym, 'stale');
        });
      }
    })().finally(() => { _faq = null; });
    return _faq;
  }

  // 时段徽章保活：跨过开收盘/午休/零点边界后原地重算，不等整墙重建
  function refreshSesChips() {
    document.querySelectorAll('.ses-chip[data-ses]').forEach(ch => {
      const s = window.Sessions.now(ch.dataset.ses);
      ch.className = 'ses-chip ' + window.Sessions.codeClass(s.code);
      ch.textContent = s.label;
    });
  }

  // 行情轮询单次 tick（startScheduler 与"设置-刷新间隔"两处共用，改间隔不丢行为）
  async function quotesTick() {
    await fetchAllQuotes();
    patchHero();
    patchTape();
    // 到价提醒判定（读缓存行情，不发请求）
    if (window.AlertCenter) window.AlertCenter.check();
    if (state.view === 'market') { patchCards(el.cardWall); refreshSesChips(); }
    if (state.view === 'watch') patchCards(el.watchWall);
    if (state.view === 'portfolio' && window.PortfolioView) window.PortfolioView.patch();
    if (state.tab === 'fxmacro' && window.MacroView) window.MacroView.patch();
    if (state.view === 'market' && state.tab === 'cn' && window.MacroLabView) window.MacroLabView.refresh();
    if (state.view === 'market' && state.tab === 'all' && window.HomeWidgets) window.HomeWidgets.patch();
    if (state.view === 'detail') {
      refreshDetailQuote();
      // 停在分时页时分钟线跟着刷新（chartGen 守卫保证不与手动切换打架）
      if (state.detailPeriod === 'min') loadDetailChart();
    }
    renderStatus();
  }

  /* ==================== 卡片渲染 ==================== */

  function groupsForTab(tab) {
    const map = {
      // "全部"只做总览：指数 + 热力图 + 情绪。各市场的 4~6 行残桩在"全部"页没有操作价值
      // （用户反馈"这些其实在全部没必要显示"），每个市场都有自己的 tab 给全量列表。
      all: ['index'],
      cn: ['index', 'cn'],
      hk: ['index', 'hk'],
      us: ['index', 'us'],
      crypto: CRYPTO_ON ? ['crypto'] : [],
      fxmacro: ['fx', 'commodity', 'macro'],
    };
    return map[tab] || map.all;
  }

  /* index 组的行本来就是按市场归的（universe.js 里的注释即"A股指数"/"美股指数"），
     只有"全部" tab 才配得上"全球指数"这个标题。分市场 tab 上沿用全球指数既名不副实，
     又让人以为混进了别市场的数据（用户反馈）。 */
  function groupLabel(g, tab) {
    if (g.key === 'index') {
      if (tab === 'cn') return 'A股指数';
      if (tab === 'hk') return '港股指数';
      if (tab === 'us') return '美股指数';
    }
    return g.label;
  }

  /* ==================== 行情行上的「?」 ====================
     解释只在鼠标停在「?」上时浮出——整行悬停会挡住内容，也会跟行的点击打架。 */
  function askBtn(symbol, name) {
    return `<button class="ask" data-ask="${escapeHTML(symbol)}" aria-label="这是什么：${escapeHTML(name || symbol)}">?</button>`;
  }

  /* ==================== 行情卡片的可访问名 ====================
     role="button" 的可访问名由 aria-label 决定，所以卡片上只写"名称 详情"的话，
     读屏用户走完卡片墙一个数字都听不到（价格、涨跌幅全被抹掉了）。
     统一做法：aria-label 用真实字段拼全——名称 + 现价 + 涨跌 + 涨跌幅 + 详情。
     · 方向不靠颜色单独承担：涨跌幅文案自带 +/- 号（fmtPct），颜色只是第二重提示；
     · 取不到价就把那一项整个省掉，不写 NaN/undefined，也不写"现价 --"这种噪音；
     · 增量刷新（patchCards / patchHero）要同步改 aria-label，
       否则读屏用户听到的还是上一轮的旧价。 */
  function quoteAriaLabel(name, q, digits) {
    const parts = [name];
    if (q) {
      if (!U.isMissing(q.price)) parts.push('现价 ' + fmt(q.price, digits));
      if (!U.isMissing(q.change)) parts.push('涨跌 ' + fmtChg(q.change, digits));
      if (!U.isMissing(q.changePct)) parts.push('涨跌幅 ' + fmtPct(q.changePct));
    }
    parts.push('详情');
    return parts.join('，');
  }

  // 行式行情表（去 AI 卡片墙的核心动作）：hairline 行 + 右对齐 mono 数字
  function rowHTML(q, animate = true, idx = 0) {
    const starred = watchSet.has(q.symbol);
    // Wave 1 信号雷达：命中 Meridian 信号的美股挂轻量数据属性（样式 Wave 2 美化）
    const usSig = usSigMap ? usSigMap.get(q.symbol) : null;
    const ussigAttr = usSig && (usSig.st || usSig.ev)
      ? ` data-ussig="${escapeHTML(usSig.st)}"` +
        (usSig.ev ? ` data-ussig-ev="${escapeHTML(usSig.ev)}"` : '') +
        (usSig.revert ? ' data-ussig-revert="1"' : '')
      : '';
    const deg = state.degraded.get(q.symbol);
    const showDeg = window.Store.settings.get().showDegraded && deg;
    const cls = pctClass(q.changePct);
    const isFxMacro = q.market === 'macro' || q.market === 'fx';
    const digits = isFxMacro ? 4 : U.priceDigits(q.price);
    const price = fmt(q.price, digits);
    const chgTxt = fmtChg(q.change, digits);
    const pctTxt = fmtPct(q.changePct);
    const degTitle = deg === 'cache'
      ? '数据来自缓存 · ' + fmtTime(q.cachedAt || q.updatedAt)
      : deg === 'stale'
        ? '本轮没取到新数据，显示的是上一轮的值'
        : '数据来自备用源';
    const degText = deg === 'cache' ? '缓存' : deg === 'stale' ? '旧值' : '备源';
    const amt = q.amount ? fmtVol(q.amount) : '--';   // 成交额缺失显示 --，不用成交量顶替（量纲不同）
    /* v3.2：原来是 60ms×12 档 = 最后一行要等 720ms 才出来，整张表像"慢慢爬"，
       与被骂的"不够丝滑"直接相关。改成 22ms×8 档（最长 176ms），配合 220ms 动画，
       整表在 400ms 内到位；错峰的"层次感"还在，但不再让人等。 */
    const delay = (!animate || reduceMotion()) ? 0 : Math.min(idx, 8) * 22;
    return `<div class="qrow${animate && !reduceMotion() ? ' stagger-in' : ''}" data-symbol="${escapeHTML(q.symbol)}"${ussigAttr}
        tabindex="0" role="button" aria-label="${escapeHTML(quoteAriaLabel(q.name, q, digits))}"
        style="animation-delay:${delay}ms">
        <div class="qr-name-wrap" style="min-width:0">
          <div class="qr-name"><span class="qr-nm">${logoImg(q, 'qlogo')}${showDeg ? '<span class="qc-flag" title="' + escapeHTML(degTitle) + '">' + degText + '</span>' : ''}${escapeHTML(q.name)}</span>${askBtn(q.symbol, q.name)}</div>
          <div class="qr-code">${escapeHTML(q.code || q.symbol)}</div>
        </div>
        <span class="qr-price num" data-price="${escapeHTML(q.symbol)}">${price}</span>
        <span class="qr-chg num ${cls}">${chgTxt}</span>
        <span class="qr-pct num ${cls}">${pctTxt}</span>
        <span class="qr-amt num">${amt}</span>
        <button class="star${starred ? ' on' : ''}" data-star="${escapeHTML(q.symbol)}"
          title="${starred ? '取消自选' : '加入自选'}" aria-label="${starred ? '取消自选' : '加入自选'}"
          aria-pressed="${starred}">${starred ? '★' : '☆'}</button>
      </div>`;
  }

  const QROW_HEAD = '<div class="qrow-head" aria-hidden="true">' +
    '<span class="qh-name">名称 / 代码</span><span>现价</span><span>涨跌</span><span>涨跌幅</span><span>成交额</span><span></span></div>';

  function renderCardWall(animate = true) {
    /* v3 逻辑改动：「全部」页不再渲染这张全球指数表。
       上证/纳指/标普/恒指已经在 hero 大卡里，其余 6 个市场在下面的裸排条里，
       再来一张 9 行的表就是把同一批数字讲第三遍（用户原话「该删的删」）。
       分市场 tab（A股/港股/美股/宏观/加密）的表照旧，那里它是唯一的列表。 */
    if (state.tab === 'all' || state.tab === 'fxmacro') {
      el.cardWall.innerHTML = '';
      el.cardWall.hidden = true;
      // data-zone 必须同步摘掉：分区判定只看 [data-zone] 节点的 hidden。
      // 留一个空的 data-zone 容器会让「概览」分区仍然可选，点过去就是一片空白（v3 实测）。
      el.cardWall.removeAttribute('data-zone');
      if (typeof syncZones === 'function') syncZones();
      return;
    }
    el.cardWall.hidden = false;
    el.cardWall.setAttribute('data-zone', 'overview');
    const tab = state.tab;
    refreshWatchSet();
    const groups = groupsForTab(tab);
    const tabFilter = { cn: 'cn', hk: 'hk', us: 'us', crypto: 'crypto', fxmacro: 'fxmacro' }[tab];
    let html = '';
    let secNo = 0;

    window.GROUP_META.forEach(g => {
      if (!groups.includes(g.key)) return;
      let items = Array.from(state.quotes.values()).filter(q => (q.group || q.market) === g.key);
      if (tabFilter) {
        // 严格归属过滤：A股 tab 只见 universe 里 tab:'cn' 的行（修复"全球指数粘在每个板块"）；
        // 加密组本身全是币安标的（无 universe 元数据），整组天然纯净，直接放行
        items = items.filter(q => {
          if (g.key === 'crypto') return true;
          const meta = LABELS.get(q.symbol);
          return !!meta && meta.tab === tabFilter;
        });
      }
      if (!items.length) return;
      items.sort((a, b) => orderOf(a) - orderOf(b));
      // 开闭市徽章（session clock）——解释"为什么这个市场不刷新"
      // index 组混着沪/港/美指数，单一徽章必然张冠李戴 → 不显示
      const sesMkt = { cn: 'cn', hk: 'hk', us: 'us', crypto: 'crypto' }[g.key];
      const ses = sesMkt ? window.Sessions.now(sesMkt) : null;
      const sesHtml = ses
        ? `<span class="ses-chip ${window.Sessions.codeClass(ses.code)}" data-ses="${sesMkt}" title="按交易所常规时段计算，不含节假日休市">${ses.label}</span>`
        : '';
      secNo += 1;
      html += `<div class="section"><div class="section-head">
          <span class="sec-no">0${secNo}</span>
          <h2 class="section-title">${groupLabel(g, tab)}</h2>
          <span class="sec-line"></span>
          ${sesHtml}
          <span class="section-sub">${items.length}</span>
        </div><div class="card-grid">${QROW_HEAD}${items.map((q, i) => rowHTML(q, animate, i)).join('')}</div></div>`;
    });

    if (!html) html = '<div class="empty">数据加载中，或该分类数据源维护中…</div>';
    el.cardWall.innerHTML = html;
    // 两栏只在板块够多时才划算：本波起"全部"tab 只剩指数块，A股/港股/美股/宏观 各 2~3 块，
    // 兜两栏会让矮的那块独占一栏、另一侧整片留白（实测 A股 tab）。≥4 块才开两栏。
    el.cardWall.dataset.cols = secNo >= 4 ? '2' : '1';
    if (animate) clearStagger(el.cardWall);
  }

  /* ---- hero：一屏唯一的大数字 = **全球核心指数**（上证 / 纳斯达克 / 标普500 / 恒生）。
     历史：2026-09-15 曾按"归属操盘手"把 hero 让给自选（用户反馈①第二小波）；
     2026-09-16 用户改主意——"全球 tag 下应该先显示上证、纳斯达克等全球指数，在下面再显示我的自选，
     怎么有自选就不显示全球指数了"。于是自选移到下面的独立板块（#watchSection），hero 固定为指数。
     BTC 不进 hero：加密有自己的 tab，且合规开关关闭时首屏不该残留加密内容。 */
  const HERO_KEYS = ['sh000001', 'usIXIC', 'usINX', 'hkHSI'];
  const HERO_SLOTS = 4;
  const HERO_FLAG = { 'sh000001': 'cn', 'usIXIC': 'us', 'usINX': 'us', 'hkHSI': 'hk' };
  // 等待数据时也显示中文名：裸 symbol（SH000001）是数据源内部代号，不该抛给用户
  const HERO_LABEL = { 'sh000001': '上证指数', 'usIXIC': '纳斯达克', 'usINX': '标普500', 'hkHSI': '恒生指数' };

  /* symbol/market → 旗标代码。Flags.flag 对未知代码返回空串，所以不必穷举市场。 */
  function heroFlagCode(sym, market) {
    if (market === 'cn' || market === 'hk' || market === 'us') return market;
    if (/^(sh|sz)/i.test(sym)) return 'cn';
    if (/^hk/i.test(sym)) return 'hk';
    if (/^us/i.test(sym)) return 'us';
    return '';
  }

  function heroKeys() {
    return HERO_KEYS.slice(0, HERO_SLOTS);
  }

  /* 区间条标记点用当日方向色（涨红跌绿），不用主题强调色。
     固定红点压在灰轨上，在 Swiss 这类红色强调的皮肤里看着像报错标记
     （2026-10-20 用户反馈"很突兀"）。 */
  const dirColor = (q) => (q && typeof q.changePct === 'number' && q.changePct < 0) ? 'var(--down)' : 'var(--up)';

  function heroCellHTML(sym) {
    const q = findQuote(sym);
    const flag = window.Flags ? window.Flags.flag(heroFlagCode(sym, q && q.market)) : '';
    const label = (q && q.name) || HERO_LABEL[sym] || sym;
    if (!q) {
      return `<div class="hero-cell" data-symbol="${escapeHTML(sym)}"><div class="hero-label"><span class="hl-row"><span class="hl-nm">${flag}${escapeHTML(label)}</span>${askBtn(sym, label)}</span></div>
        <div class="hero-value">——</div><div class="hero-chg">等待数据</div></div>`;
    }
    const digits = U.priceDigits(q.price);
    const cls = pctClass(q.changePct);
    const code = sym.startsWith('EM:') ? '' : escapeHTML(q.code || sym);
    const pos = window.Spark ? window.Spark.rangePos(q.price, q.low, q.high) : null;
    return `<div class="hero-cell" data-symbol="${escapeHTML(sym)}" tabindex="0" role="button" aria-label="${escapeHTML(quoteAriaLabel(q.name, q, digits))}">
      <div class="hero-label"><span class="hl-row"><span class="hl-nm">${flag}${logoImg(q, 'hero-logo-img')}${escapeHTML(q.name)}</span>${askBtn(sym, q.name)}</span><span>${code}</span></div>
      <div class="hero-value" data-price="${escapeHTML(sym)}">${fmt(q.price, digits)}</div>
      <div class="hero-chg ${cls}"><span data-hero-chg>${fmtChg(q.change, digits)}  ${fmtPct(q.changePct)}</span></div>
      ${window.Spark ? window.Spark.sparkBoxHTML(sym) : ''}
      <span data-hero-range>${window.Spark ? window.Spark.rangeBarHTML(pos, { low: q.low, high: q.high, digits, color: dirColor(q) }) : ''}</span>
    </div>`;
  }

  function renderHero() {
    const box = el.heroStrip;
    if (!box) return;
    const keys = heroKeys();
    // v3：这段说明性长句已删除（"四条线同一时间轴/纵轴为相对首日涨跌幅"讲的是实现，
    // 不是用户此刻需要的）。曲线口径改为 hover 时在图例上体现，不在首屏占一行。
    box.innerHTML = keys.map(heroCellHTML).join('');
    hydrateSparks(box);
  }

  function patchHero() {
    if (!el.heroStrip) return;
    el.heroStrip.querySelectorAll('.hero-cell[data-symbol]').forEach(cell => {
      const sym = cell.getAttribute('data-symbol');
      const q = findQuote(sym);
      if (!q || q.price === null) return;
      const digits = U.priceDigits(q.price);
      const v = cell.querySelector('.hero-value');
      const txt = fmt(q.price, digits);
      if (v && v.textContent !== txt) v.textContent = txt;
      // 可访问名跟着数字走（hero 卡是增量更新的）
      const aria = quoteAriaLabel(q.name || sym, q, digits);
      if (cell.getAttribute('aria-label') !== aria) cell.setAttribute('aria-label', aria);
      const c = cell.querySelector('[data-hero-chg]');
      const cls = pctClass(q.changePct);
      const cTxt = `${fmtChg(q.change, digits)}  ${fmtPct(q.changePct)}`;
      if (c) {
        if (c.textContent !== cTxt) c.textContent = cTxt;
        c.className = cls;
      }
      // 当日振幅条的指示点跟着现价走（否则它停在开盘那一刻的位置）
      const r = cell.querySelector('[data-hero-range]');
      if (r && window.Spark) r.innerHTML = window.Spark.rangeBarHTML(window.Spark.rangePos(q.price, q.low, q.high), { low: q.low, high: q.high, digits, color: dirColor(q) });
    });
  }

  /* ==================== 我的自选（首屏下方独立板块） ====================
     用户 2026-09-16："全球 tag 下应该先显示上证、纳斯达克等全球指数，在下面再显示我的自选"。
     所以首屏 hero 归指数，自选在这里成块出现——卡片式（走势线 + 当日振幅条），
     而不是只留一行小字。空自选时给引导，不整块消失（避免"这一块没了"的错觉）。

     走势线要 60 根日线：A股/港股/美股走腾讯（一个 ~4KB 的小请求），加密走币安；
     宏观/外汇（EM: 前缀）没有免费日线源 → 不画线（画不出来就不画，不占位不报错）。
     结果进内存缓存 10 分钟，并发限 3（腾讯对突发请求会回 501 挑战页）。 */
  const SPARK_TTL = 10 * 60 * 1000;
  const SPARK_BARS = 60;

  /* 取一条日线序列。**必须连日期一起取**（rows: [{time, close}]）：
     全球指数是并排显示的，光有收盘价无法知道每根线对应哪一天——
     各市场的交易日集合并不相同（实测上证/标普只重合 54/60 天，末点还差一天），
     按序号对齐会把不同的日子画到同一个 x 上，看着像同一条时间轴（用户反馈"不对齐"）。
     缓存 key 带 v2：格式从「纯 close 数组」变成「带日期的 rows」，
     不换 key 的话同一次会话里会命中旧结构的缓存，代码按新格式读就拿到 undefined。 */
  const SPARK_KEY = 'spark2:';
  async function sparkCloses(sym, market) {
    const key = SPARK_KEY + sym;
    const hit = Cache.get(key, SPARK_TTL);
    if (hit) return hit.val;
    let rows = null;
    try {
      if (market === 'crypto') {
        const r = await window.BinanceSource.getKline(sym, '1d', SPARK_BARS);
        rows = (r || []).map(k => k && ({ time: dayKey(k.time), close: k.close }));
      } else if (!/^EM:/.test(sym)) {
        const r = await window.TencentSource.getKline(sym, 'day', SPARK_BARS);
        rows = (r || []).map(k => k && ({ time: dayKey(k.time), close: k.close }));
      }
    } catch { rows = null; }
    rows = (rows || []).filter(r => r && typeof r.time === 'string' && r.time
      && typeof r.close === 'number' && isFinite(r.close));
    const ok = rows.length >= 2;
    if (ok) { Cache.set(key, rows); return rows; }
    return null;
  }

  /* 日线时间戳 → 'YYYY-MM-DD'。腾讯给的是 'YYYY-MM-DD' 字符串，
     币安给的是毫秒时间戳，两种都要归到同一个键格式上才能按日期对齐。 */
  function dayKey(t) {
    if (typeof t === 'string') return t.slice(0, 10);
    if (typeof t === 'number' && isFinite(t)) {
      const d = new Date(t);
      if (isNaN(d.getTime())) return '';
      return d.toISOString().slice(0, 10);
    }
    return '';
  }

  async function loadSparks(items, max = 3) {
    const todo = items.filter(it => it && it.sym && !Cache.get(SPARK_KEY + it.sym, SPARK_TTL));
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const it = todo[next++];
        await sparkCloses(it.sym, it.market);
      }
    };
    await Promise.all(Array.from({ length: Math.min(max, todo.length) }, worker));
  }

  /* 把已经在缓存里的走势线画到容器内的 canvas 上（先插 DOM 再画：canvas 得有尺寸）
   *
   * hero 的四个全球指数走**对齐模式**：共享日期轴 + 共享涨跌幅标尺。
   * 原因见 js/spark.js 的对齐模式说明——各按自己的 min-max 缩放时，
   * 既看不出幅度差别，x 轴上的"第 N 根"又根本不是同一天（用户反馈"不对齐"）。
   * 自选卡是单序列，单独看没有"跟谁比"的问题，继续用原样即可。 */
  /* 走势线要用的 CSS 颜色：按 (主题, 涨跌方向) 缓存，避免每次渲染触发强制样式重算。 */
  let _sparkCols = null, _sparkColsKey = '';
  function sparkColor(name) {
    const key = (document.documentElement.dataset.theme || '') + '|' + (document.body.dataset.updown || '');
    if (!_sparkCols || _sparkColsKey !== key) {
      const cs = getComputedStyle(document.body);
      _sparkCols = {
        up: cs.getPropertyValue('--up').trim() || '#ff5c5c',
        down: cs.getPropertyValue('--down').trim() || '#2ebd85',
        border: cs.getPropertyValue('--border').trim(),
      };
      _sparkColsKey = key;
    }
    return _sparkCols[name];
  }

  function hydrateSparks(root) {
    if (!root || !window.Spark) return;
    /* v3.2：颜色按「主题 + 涨跌色」缓存。
       getComputedStyle 会强制一次同步样式重算——这个页面 DOM 上万节点，一次就是几十毫秒；
       原来每条走势线都读一遍（profile 里占 7%，正好是切 tab 那次长任务的主体）。
       现在只在主题/涨跌色变化后的第一次渲染读一次。 */
    const up = sparkColor('up');
    const down = sparkColor('down');
    const borderCol = sparkColor('border');
    const heroSyms = new Set(HERO_KEYS);
    // 先把 hero 的几条序列凑齐，算出共享日期轴与共享标尺
    const heroSeries = heroKeys().map(sym => ({
      key: sym,
      // Cache.get 返回 { val, at } 包装，取 .val 才是数据本身
      rows: (Cache.get(SPARK_KEY + sym, SPARK_TTL) || {}).val || null,
    })).filter(s => s.rows);
    const aligned = heroSeries.length >= 2 ? window.Spark.alignSeries(heroSeries) : null;
    const scale = aligned ? window.Spark.alignedScale(aligned) : null;
    // 对齐模式下画布宽度必须四格一致（首格曾有 padding 特例，已在 CSS 去掉）。
    // 若此刻宽度还没量出来（DOM 刚插入、尚未布局），延后一帧再画——
    // 否则会静默退回单序列模式，出现"有时对齐有时不对齐"。
    /* v3.2：先算「画出来的东西会不会变」的签名，没变就直接返回。
       之前每次切回「全部」都会重画全部走势线 + 逐张 canvas 读 clientWidth
       （读宽度 = 强制布局，profile 里这段占 ~7%，就是切 tab 那一下的卡顿主体）。 */
    const _firstCv = root.querySelector('canvas[data-spark]');
    const _w0 = _firstCv ? (_firstCv.clientWidth || 0) : 0;
    if (!_w0) {
      requestAnimationFrame(() => hydrateSparks(root));
      return;
    }
    const _sig = [
      document.documentElement.dataset.theme || '',
      document.body.dataset.updown || '',
      _w0,
      heroSeries.map(s2 => {
        const last = s2.rows[s2.rows.length - 1] || {};
        return s2.key + ':' + s2.rows.length + ':' + (last.time || '') + ':' + (last.close || '');
      }).join(','),
    ].join('|');
    if (root.dataset.sparkSig === _sig) return;
    root.dataset.sparkSig = _sig;
    const widths = [_w0];

    root.querySelectorAll('canvas[data-spark]').forEach(cv => {
      const sym = cv.getAttribute('data-spark');
      const hit = Cache.get(SPARK_KEY + sym, SPARK_TTL);
      // 没有日线源（宏观/外汇）或数据不够：整块收起，不留一个 34px 的空白槽
      if (!hit) { cv.hidden = true; return; }
      const q = findQuote(sym);
      const rows = Array.isArray(hit.val) ? hit.val : [];
      const closes = rows.map(r => r && r.close).filter(v => typeof v === 'number' && isFinite(v));
      const rising = (q && typeof q.changePct === 'number') ? q.changePct >= 0
        : (closes.length ? closes[closes.length - 1] >= closes[0] : true);
      const color = rising ? up : down;
      // 不画面积填充：迷你走势线并排时会连成一片色块墙（2026-10-20 用户反馈很突兀）
      let ok = false;
      if (heroSyms.has(sym) && aligned && scale) {
        const w = cv.clientWidth || 0, h = cv.clientHeight || 0;
        const pts = window.Spark.alignedPoints(rows, aligned.axis, scale, w, h);
        ok = pts ? window.Spark.drawAligned(cv, pts, {
          color, width: 1.8, axisLen: aligned.axis.length,
          zeroY: window.Spark.zeroLineY(scale, h),
          zeroColor: borderCol,
          endMark: true,   // 末点标出累计涨跌的高度：曲线全程要覆盖波动，末值高低才是主要比较量
        }) : false;
      }
      if (!ok) ok = window.Spark.draw(cv, closes, { color, fill: '', width: 1.8 });
      cv.hidden = !ok;
      if (ok) cv.removeAttribute('hidden');
    });
  }

  function homeWatchItems() {
    return window.Store.watchlist.all()
      .filter(it => CRYPTO_ON || !/USDT$/i.test(it.symbol))
      .map(it => {
        let q = state.quotes.get(it.symbol) || state.watchQuotes.get(it.symbol) || state.chainQuotes.get(it.symbol);
        if (!q) {
          const c = Cache.raw('q:' + it.symbol);
          if (c) q = Object.assign({}, c.val, { cachedAt: c.at });
        }
        return { item: it, q };
      });
  }

  function renderHomeWatch() {
    const box = el.watchGrid;
    if (!box) return;
    const list = homeWatchItems();
    // v3 逻辑改动：没有自选就整块隐藏。旧版留一张空态卡占掉一整行首屏高度，
    // 而「去市场总览」本身就在一级导航里，不需要一块永远为空的区域来提醒。
    if (el.watchSection) el.watchSection.hidden = !list.length;
    if (!list.length) { box.innerHTML = ''; return; }
    const items = list.filter(x => x.q && x.q.price !== null);
    const valid = items.filter(x => typeof x.q.changePct === 'number' && !isNaN(x.q.changePct));
    if (el.watchSub) {
      if (!list.length) el.watchSub.textContent = '还没有自选';
      else if (!valid.length) el.watchSub.textContent = list.length + ' 只 · 等待行情';
      else {
        const avg = valid.reduce((s, x) => s + x.q.changePct, 0) / valid.length;
        const up = valid.filter(x => x.q.changePct > 0).length;
        const down = valid.filter(x => x.q.changePct < 0).length;
        el.watchSub.innerHTML = `<span class="num ${pctClass(avg)}">${fmtPct(avg)}</span> 等权平均 · <span class="up num">${up}</span> 涨 / <span class="down num">${down}</span> 跌 · ${items.length}/${list.length} 只有行情`;
      }
    }
    box.innerHTML = list.map(({ item, q }) => wcardHTML(item, q)).join('');
    hydrateSparks(box);
  }

  function wcardHTML(item, q) {
    const sym = item.symbol;
    const name = (q && q.name) || item.name || sym;
    const mkt = (q && q.market) || item.market || '';
    const flag = window.Flags ? window.Flags.flag(heroFlagCode(sym, mkt)) : '';
    const code = escapeHTML((q && q.code) || (sym.startsWith('EM:') ? sym.slice(3).split('.')[1] : sym.replace(/^(sh|sz|bj|hk|us)/i, '')));
    if (!q || q.price === null) {
      return `<div class="wcard" data-symbol="${escapeHTML(sym)}" tabindex="0" role="button" aria-label="${escapeHTML(quoteAriaLabel(name, null, 2))}">
        <div class="hero-label"><span class="hl-row"><span class="hl-nm">${flag}${escapeHTML(name)}</span>${askBtn(sym, name)}</span><span>${code}</span></div>
        <div class="hero-value">——</div><div class="hero-chg">等待数据</div>
        ${window.Spark ? window.Spark.sparkBoxHTML(sym) : ''}</div>`;
    }
    const digits = U.priceDigits(q.price);
    const cls = pctClass(q.changePct);
    const pos = window.Spark ? window.Spark.rangePos(q.price, q.low, q.high) : null;
    return `<div class="wcard" data-symbol="${escapeHTML(sym)}" tabindex="0" role="button" aria-label="${escapeHTML(quoteAriaLabel(name, q, digits))}">
      <div class="hero-label"><span class="hl-row"><span class="hl-nm">${flag}${escapeHTML(name)}</span>${askBtn(sym, name)}</span><span>${code}</span></div>
      <div class="hero-value">${fmt(q.price, digits)}</div>
      <div class="hero-chg ${cls}"><span>${fmtChg(q.change, digits)}  ${fmtPct(q.changePct)}</span></div>
      ${window.Spark ? window.Spark.sparkBoxHTML(sym) : ''}
      ${window.Spark ? window.Spark.rangeBarHTML(pos, { low: q.low, high: q.high, digits, color: dirColor(q) }) : ''}
    </div>`;
  }

  /* 拉一遍首屏 + 自选的走势线（进「全部」tab 时懒加载，失败静默） */
  async function ensureSparks() {
    const items = HERO_KEYS.map(sym => {
      const q = findQuote(sym);
      return { sym, market: (q && q.market) || '' };
    }).concat(homeWatchItems().map(x => ({ sym: x.item.symbol, market: (x.q && x.q.market) || x.item.market })));
    if (!items.length) return;
    await loadSparks(items).catch(() => { /* 画不出就不画 */ });
    hydrateSparks(el.heroStrip);
    hydrateSparks(el.watchGrid);
  }

  /* v3：renderMarketBrief 已删除（市场简报带整块下线）。
     它的两条长条与下方指数卡重复，属于「结论层」的过度设计；
     市场宽度与情绪分仍由「市场 → 情绪」分区完整提供。 */

  /* ==================== 吸顶指数跑马条（2026-09-17） ====================
     TradingView ticker tape 的终端版：常驻顶栏下方，一屏扫全球。数据零额外请求——
     全部来自已轮询 universe（指数/汇率/黄金/原油/BTC）；点击任一格进该标的详情。 */
  const TAPE_KEYS = ['sh000001', 'sz399001', 'sz399006', 'sh000688', 'hkHSI', 'hkHSTECH',
    'usDJI', 'usIXIC', 'usINX', 'EM:100.UDI', 'EM:133.USDCNH', 'EM:101.GC00Y', 'EM:102.CL00Y']
    .concat(CRYPTO_ON ? ['BTCUSDT'] : []);

  function tapeLabel(sym) {
    const u = [...window.TENCENT_UNIVERSE, ...window.EM_UNIVERSE].find(x => x.symbol === sym);
    return u ? u.label : sym;
  }

  function renderTape() {
    if (!el.tape) return;
    el.tape.innerHTML = TAPE_KEYS.map(sym =>
      `<button class="tape-cell" data-symbol="${escapeHTML(sym)}" aria-label="${escapeHTML(tapeLabel(sym))}">
        <span class="tp-name">${escapeHTML(tapeLabel(sym))}</span>
        <span class="tp-price num" data-tape-price="${escapeHTML(sym)}">--</span>
        <span class="tp-pct num flat" data-tape-pct="${escapeHTML(sym)}">--</span>
      </button>`).join('');
    patchTape();
  }

  function patchTape() {
    if (!el.tape) return;
    TAPE_KEYS.forEach(sym => {
      const q = findQuote(sym);
      if (!q) return;
      const isFxMacro = q.market === 'macro' || q.market === 'fx';
      const digits = isFxMacro ? 4 : U.priceDigits(q.price);
      const price = fmt(q.price, digits);
      const pct = fmtPct(q.changePct);
      const cls = pctClass(q.changePct);
      const p = el.tape.querySelector('[data-tape-price="' + sym + '"]');
      const pc = el.tape.querySelector('[data-tape-pct="' + sym + '"]');
      if (p && p.textContent !== price) {
        const oldNum = parseFloat(p.textContent.replace(/,/g, ''));
        // 首次填充（占位 "--" → 数字）不算涨跌，不闪
        if (!isNaN(oldNum)) flashPrice(p, q.price >= oldNum ? 'up' : 'down');
        p.textContent = price;
      }
      if (pc && (pc.textContent !== pct || !pc.classList.contains(cls))) {
        pc.textContent = pct;
        pc.classList.remove('up', 'down', 'flat');
        pc.classList.add(cls);
      }
      // 可访问名跟着数字走（跑马条是 button，aria-label 会盖掉内容里的数字）
      const cell = el.tape.querySelector('[data-symbol="' + sym + '"]');
      if (cell) {
        const aria = quoteAriaLabel(tapeLabel(sym), q, digits);
        if (cell.getAttribute('aria-label') !== aria) cell.setAttribute('aria-label', aria);
      }
    });
  }

  /* 价格闪烁（TradingView 的"数字会呼吸"）：涨/跌时给格子一次背景色淡出。
     用 Web Animations API 而不是类名开关——不需要 void offsetWidth 强制重排，
     动画结束即自动释放，重复触发天然重启。

     --up-rgb / --down-rgb 是主题常量，行情 tick 期间不会变，所以缓存起来：
     原来每 tick 对每个变动的格子调一次 getComputedStyle(document.body)
     （卡片墙 37 行 + 跑马灯 13 格 → 最多 50 次/tick），而这次读取还发生在
     同循环里写完 textContent 之后，样式脏时会额外触发一次同步样式刷新。
     换肤时由 invalidateFlashColors() 失效。 */
  let flashRgb = { up: '', down: '' };
  function invalidateFlashColors() { flashRgb = { up: '', down: '' }; }
  function flashRgbOf(dir) {
    const key = dir === 'up' ? 'up' : 'down';
    if (!flashRgb[key]) {
      const v = (getComputedStyle(document.body).getPropertyValue(key === 'up' ? '--up-rgb' : '--down-rgb') || '').trim();
      if (!v) return '';
      flashRgb[key] = v;
    }
    return flashRgb[key];
  }

  function flashPrice(node, dir) {
    if (!node || reduceMotion() || typeof node.animate !== 'function') return;
    const rgb = flashRgbOf(dir);
    if (!rgb) return;
    // Wave 2 微动效打磨（Gemini 裁定）：900ms/20% 的"闪一下"改 ~280ms 极低透明度
    // 方向微闪——行情刷新是 10s 级高频事件，长时长高饱和会持续抢注意力
    node.animate(
      [{ backgroundColor: 'rgba(' + rgb + ', 0.12)' }, { backgroundColor: 'rgba(0,0,0,0)' }],
      { duration: 280, easing: 'ease-out' }
    );
  }

  /* ==================== Movers 三榜（2026-09-17） ====================
     涨幅榜/跌幅榜/成交额榜：TradingView 式"零配置预设"。数据复用热力图的全市场行
     （state.heatItems，A股权重由情绪调度器保活、港/美为会话级缓存），零额外网络请求；
     只在 A股/港股/美股 tab 显示。 */
  const MOVERS_DEFS = {
    cn: { title: 'A股焦点', loader: () => loadHeatCN(), rows: () => state.heatItems.cn },
    hk: { title: '港股焦点', loader: () => ensureHKRows(), rows: () => state.heatItems.hk },
    us: { title: '美股焦点', loader: () => ensureUSRows(), rows: () => state.heatItems.us },
  };

  function validMoverRows(rows) {
    return (rows || []).filter(r => r && r.name && typeof r.changePct === 'number' &&
      !isNaN(r.changePct) && r.price !== null && r.price !== undefined && isFinite(r.price));
  }

  function moversBoardHTML(list, label, metric) {
    const rows = list.map((r, i) => {
      // 键必须唯一：腾讯备源行没有 secid，不能都落到 'EM:' 上互相覆盖
      const sym = r.secid ? ('EM:' + r.secid)
        : (/^(us|hk)/i.test(String(r.symbol || '')) ? String(r.symbol).toLowerCase()
          : (r.market === 'us' ? 'us' + String(r.code || '').toUpperCase().replace(/^US/, '')
            : r.market === 'hk' && /^\d{1,5}$/.test(String(r.code || '')) ? 'hk' + String(r.code).padStart(5, '0')
              : 'EM:' + (r.code || r.name || i)));
      state.moversRows.set(sym, r);
      const cls = pctClass(r.changePct);
      const digits = U.priceDigits(r.price);
      const metricTxt = metric === 'amount' ? fmtVol(r.amount || 0) : fmtPct(r.changePct);
      /* 外层原来用 <button>，里面又塞了一个「?」按钮——嵌套 button 会被 HTML 解析器
         提前闭合，结果整行只剩"序号 + 名称"，价格/涨跌幅全丢，读屏也听不到。
         改成和站内其它行情行一样的 div[role=button]：名字用真实字段拼全，
         键盘激活走 app.js 那条 [role=button] 委托（与鼠标同一条路径）。 */
      const aria = [
        r.name,
        U.isMissing(r.price) ? null : '现价 ' + fmt(r.price, digits),
        metric === 'amount'
          ? (r.amount ? '成交额 ' + fmtVol(r.amount) : null)
          : (U.isMissing(r.changePct) ? null : '涨跌幅 ' + fmtPct(r.changePct)),
        '详情',
      ].filter(Boolean).join('，');
      return `<div class="mv-row" data-mv="${escapeHTML(sym)}" role="button" tabindex="0"
        aria-label="${escapeHTML(aria)}" title="${escapeHTML(r.name)}（${escapeHTML(r.code)}）">
        <span class="mv-rank num">${i + 1}</span>
        <span class="mv-name"><span class="mv-nm-row"><span class="mv-nm">${escapeHTML(r.name)}</span>${askBtn(sym, r.name)}</span><span class="mv-code num">${escapeHTML(r.code)}</span></span>
        <span class="mv-price num">${fmt(r.price, digits)}</span>
        <span class="mv-metric num ${cls}">${metricTxt}</span>
      </div>`;
    }).join('');
    return `<div class="mv-col"><div class="mv-col-head"><b>${label}</b></div>${rows}</div>`;
  }

  function renderMovers() {
    if (!el.moversSection || !el.moversGrid) return;
    const def = MOVERS_DEFS[state.tab];
    if (!def) { el.moversSection.hidden = true; return; }
    el.moversSection.hidden = false;
    el.moversTitle.textContent = def.title;
    const rows = validMoverRows(def.rows());
    if (rows.length < 5) {
      el.moversGrid.innerHTML = '<div class="sk sk-row"></div>';
      el.moversSub.textContent = '等待全市场行情…';
      return;
    }
    const byPct = rows.slice().sort((a, b) => b.changePct - a.changePct);
    // 成交额榜按活跃度排（指标本身就是成交额），主列给成交额、涨跌幅保留颜色扫读
    const active = rows.slice().sort((a, b) => (b.amount || 0) - (a.amount || 0)).slice(0, 10);
    el.moversSub.innerHTML = `全市场 ${rows.length} 只 · 今日涨跌幅 / 成交额 · 60s 重排`;
    el.moversGrid.innerHTML =
      moversBoardHTML(byPct.slice(0, 10), '涨幅榜', 'pct') +
      moversBoardHTML(byPct.slice(-10).reverse(), '跌幅榜', 'pct') +
      moversBoardHTML(active, '成交额榜', 'amount');
  }

  /* 只补空缓存，不做周期抓取（A股权重由情绪调度器保活、港/美会话级缓存）——
     Movers 的刷新是纯重排（schedule('movers')），不放大对上游的请求量 */
  async function loadMovers() {
    const def = MOVERS_DEFS[state.tab];
    if (!def) return;
    if (validMoverRows(def.rows()).length >= 5) { renderMovers(); return; }
    try { await def.loader(); } catch { /* 降级：下面用已缓存行渲染 */ }
    if (state.view === 'market' && MOVERS_DEFS[state.tab]) renderMovers();
  }

  // 入场动画结束后摘掉 stagger 类与 delay：
  // 否则元素长期带 animation-delay，浏览器/辅助工具会一直认为它"未稳定"，点击与命中测试受影响。
  function clearStagger(root) {
    if (!root) return;
    const nodes = root.querySelectorAll('.stagger-in');
    if (!nodes.length) return;
    nodes.forEach(n => {
      const done = () => {
        n.classList.remove('stagger-in');
        n.style.animationDelay = '';
      };
      n.addEventListener('animationend', done, { once: true });
    });
    // 兜底：动画被跳过（后台标签页 / reduce-motion）时也要清理
    setTimeout(() => nodes.forEach(n => {
      n.classList.remove('stagger-in');
      n.style.animationDelay = '';
    }), 1600);
  }

  const ORDER = new Map();
  [...window.TENCENT_UNIVERSE, ...window.EM_UNIVERSE].forEach((x, i) => ORDER.set(x.symbol, i));
  window.CRYPTO_FEATURED.forEach((s, i) => ORDER.set(s, 1000 + i));
  const orderOf = (q) => ORDER.has(q.symbol) ? ORDER.get(q.symbol) : 9999;

  // 增量更新：只改数字与颜色，避免整墙重排（刷新无跳动）
  function patchCards(root) {
    (root || document).querySelectorAll('.qrow[data-symbol]').forEach(row => {
      const sym = row.getAttribute('data-symbol');
      const q = findQuote(sym);
      if (!q) return;
      const isFxMacro = q.market === 'macro' || q.market === 'fx';
      const digits = isFxMacro ? 4 : U.priceDigits(q.price);
      // 可访问名跟着数字走：卡片是增量更新的，不同步改 aria-label 的话，
      // 读屏用户听到的还是上一轮的旧价。
      const aria = quoteAriaLabel(q.name || sym, q, digits);
      if (row.getAttribute('aria-label') !== aria) row.setAttribute('aria-label', aria);
      const priceNode = row.querySelector('.qr-price');
      const txt = fmt(q.price, digits);
      if (priceNode && priceNode.textContent !== txt) {
        const oldNum = parseFloat(priceNode.textContent.replace(/,/g, ''));
        // 取不到价时（txt === '--'）不要闪涨跌色：null >= oldNum 为假，
        // 会被判成「跌了」闪红，可实际上只是这一轮没取到数据。
        if (!isNaN(oldNum) && typeof q.price === 'number') {
          flashPrice(priceNode, q.price >= oldNum ? 'up' : 'down');
        }
        priceNode.textContent = txt;
      }
      const cls = pctClass(q.changePct);
      const chgNode = row.querySelector('.qr-chg');
      if (chgNode) {
        const chgTxt = fmtChg(q.change, digits);
        if (chgNode.textContent !== chgTxt) chgNode.textContent = chgTxt;
        if (!chgNode.classList.contains(cls)) {
          chgNode.classList.remove('up', 'down', 'flat');
          chgNode.classList.add(cls);
        }
      }
      const pctNode = row.querySelector('.qr-pct');
      if (pctNode) {
        const pctTxt = fmtPct(q.changePct);
        if (pctNode.textContent !== pctTxt) pctNode.textContent = pctTxt;
        if (!pctNode.classList.contains(cls)) {
          pctNode.classList.remove('up', 'down', 'flat');
          pctNode.classList.add(cls);
        }
      }
      const amtNode = row.querySelector('.qr-amt');
      if (amtNode) {
        const amt = q.amount ? fmtVol(q.amount) : '--';   // 成交额缺失显示 --，不用成交量顶替（量纲不同）
        if (amtNode.textContent !== amt) amtNode.textContent = amt;
      }
    });
  }

  /* ---- 自选栏信号雷达（Wave 1）----
     us-signals.json 按需懒拉 + 10 分钟缓存；命中信号的美股（usAAPL 键）在行上挂
     data-ussig=<状态> 与 data-ussig-ev=<vegas 穿线事件>——数据属性先行，样式 Wave 2。 */
  let usSigMap = null;
  let usSigAt = 0;
  let _usSigRaw = null;
  let _usSigRawAt = 0;
  let _usSigRawPromise = null;
  /* us-signals.json 约 446KB，自选雷达 / ⌘K 美股词典 / 美股信号 Tab 三处都消费同一份产物。
     这里做唯一的去重加载口：in-flight 复用 + 10 分钟缓存；懒加载模块通过
     window.__oflFetchUsSignals() 复用同一份，避免一次开屏重复下载 2~3 次（本地瀑布实测 2 次）。 */
  function fetchUsSignalsRaw(force) {
    const now = Date.now();
    if (!force && _usSigRaw && now - _usSigRawAt < 10 * 60 * 1000) return Promise.resolve(_usSigRaw);
    if (_usSigRawPromise) return _usSigRawPromise;
    const p = fetch('data/us-signals.json', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (j) {
        if (!j || j.schemaVersion !== 1 || !Array.isArray(j.items)) throw new Error('协议不符');
        _usSigRaw = j;
        _usSigRawAt = Date.now();
        _usSigRawPromise = null;
        return j;
      }, function (e) {
        _usSigRawPromise = null;
        throw e;
      });
    _usSigRawPromise = p;
    return p;
  }
  window.__oflFetchUsSignals = fetchUsSignalsRaw;
  function ensureUsSigMap() {
    return fetchUsSignalsRaw().then(function (j) {
      const now = Date.now();
      if (usSigMap && now - usSigAt < 10 * 60 * 1000) return usSigMap;
      const map = new Map();
      const norm = window.U && window.U.normUsSymbol;
      j.items.forEach(it => {
        const key = norm ? (norm(it.symbol) || it.symbol) : ('us' + it.symbol);
        const r6 = it.daily && it.daily.rsi6;
        const ev = (it.daily && it.daily.vegas || []).map(v => v && v.event).filter(Boolean).join(',');
        map.set(key, { st: (r6 && r6.state) || '', cross: (r6 && r6.cross) || '', ev, revert: !!(it.daily && it.daily.revert) });
      });
      usSigMap = map;
      usSigAt = now;
      // S2：产物新鲜度给健康度浮层用（us-schema.mjs 校验过 generatedAt 是合法时间）
      state.usSigGeneratedAt = j.generatedAt
        ? (window.Events && typeof window.Events.toMs === 'function'
          ? window.Events.toMs(j.generatedAt)
          : (typeof j.generatedAt === 'number' ? j.generatedAt : (Date.parse(j.generatedAt) || null)))
        : null;
      return map;
    });
  }

  function renderWatchlist(noAnim) {
    // 合规开关关闭：加密标的从列表隐藏（自选数据本身保留，开关打开即恢复）
    const items = window.Store.watchlist.all().filter(it => CRYPTO_ON || !/USDT$/i.test(it.symbol));
    if (!items.length) {
      el.watchWall.innerHTML = '<div class="empty-hint">还没有自选标的'
        + '<a class="empty-cta" href="#tab=all">去市场总览挑几只 →</a></div>';
      return;
    }
    refreshWatchSet();
    const quotes = items.map(it => {
      let q = state.quotes.get(it.symbol) || state.watchQuotes.get(it.symbol) ||
        state.chainQuotes.get(it.symbol);
      if (!q) {
        const c = Cache.raw('q:' + it.symbol);
        // 缓存兜底必须带时间戳与降级标记，否则陈旧价会冒充实价
        if (c) {
          q = Object.assign({}, c.val, { cachedAt: c.at });
          state.degraded.set(it.symbol, 'cache');
        }
      }
      return q || { symbol: it.symbol, name: it.name, code: it.symbol, market: it.market, price: null, change: null, changePct: null };
    });
    // 排序（TradingView 自选表习惯：涨跌幅榜最常用）；默认保持收藏顺序
    if (state.watchSort === 'pctDesc') quotes.sort((a, b) => (b.changePct ?? -999) - (a.changePct ?? -999));
    if (state.watchSort === 'pctAsc') quotes.sort((a, b) => (a.changePct ?? 999) - (b.changePct ?? 999));
    // 组合概览：等权平均涨跌 + 内部涨跌家数（有数据的才算，防止 null 拉低均值）
    const valid = quotes.filter(q => q.changePct !== null && q.changePct !== undefined && !isNaN(q.changePct));
    let summary = '';
    if (valid.length) {
      const avg = valid.reduce((s, q) => s + q.changePct, 0) / valid.length;
      const up = valid.filter(q => q.changePct > 0).length;
      const down = valid.filter(q => q.changePct < 0).length;
      summary = `<div class="watch-summary">
        <span class="ws-label">组合概览</span>
        <span class="num ${pctClass(avg)}">${fmtPct(avg)}</span>
        <span class="num"><span class="up">${up}</span> 涨 / <span class="down">${down}</span> 跌</span>
        <span class="ws-dim">等权平均 · ${valid.length}/${quotes.length} 只有行情</span>
      </div>`;
    }
    const sorts = [['default', '收藏顺序'], ['pctDesc', '涨幅↓'], ['pctAsc', '涨幅↑']];
    const sortBar = `<div class="watch-sortbar">${sorts.map(([k, label]) =>
      `<button class="pill${state.watchSort === k ? ' active' : ''}" data-wsort="${k}">${label}</button>`).join('')}</div>`;
    el.watchWall.innerHTML = sortBar + summary +
      `<div class="card-grid">${quotes.map((q, i) => rowHTML(q, !noAnim, i)).join('')}</div>`;
    if (!noAnim) clearStagger(el.watchWall);
  }

  /* ==================== 热力图 ==================== */

  /* 面积维度：市值 / 成交额 / 等面积。换着看的是三个不同的问题——
     · 市值    谁大（市场结构）
     · 成交额  今天谁在被交易（资金注意力）。跨市场量纲不同（A 元 / 港元 / 美元），
                取对数正好抹平量纲差异，只留相对关系
     · 等面积  每只一样大，纯粹看涨跌分布，小盘股才看得见
     原先的「涨跌幅作面积」被等面积取代：它把颜色信息又编码进面积一遍，
     而等面积正是 TradingView 的 Mono size。 */
  const HEAT_SIZES = [
    { key: 'cap', label: '市值' },
    { key: 'amount', label: '成交额' },
    { key: 'equal', label: '等面积' },
  ];

  function heatValue(row) {
    if (state.heatSize === 'cap' && row.marketCap) return row.marketCap;
    if (state.heatSize === 'amount' && row.amount) return Math.log10(row.amount + 1);
    if (state.heatSize === 'equal') return 1;
    return Math.abs(row.changePct || 0) + 0.1;   // 保底面积，避免 0 面积块
  }

  /* 图例区间筛选：被关掉的区间不进渲染。放在 Top 500 切片之前——
     这样"只看涨超 2% 的"给出的是剩下标的里市值最大的那些，
     而不是把 500 个位置空出来。 */
  function applyBandFilter(rows) {
    const off = state.heatBandsOff;
    let any = false;
    for (const k in off) { if (off[k]) { any = true; break; } }
    if (!any) return rows;
    const B = window.Treemap.PCT_BANDS;
    return rows.filter(r => {
      const i = window.Treemap.bandOf(r.changePct);
      if (i === null) return true;      // 没有涨跌幅的不参与筛选（停牌/缺数据），保留
      return !off[B[i].key];
    });
  }

  /* 美股指数成分筛选（标普500/道指30/纳指100，清单见 js/data/us-indexes.js）。
     只影响"画出来的块"——宽度/情绪统计与 Movers 三榜仍用全量行，口径互不串。
     选定指数后不再做 Top 500 切片：三只指数成分本身 ≤503，块块有字。 */
  function usIndexActive() {
    return state.heatMode === 'us' && state.heatUsIndex !== 'all';
  }
  function applyHeatUsIndex(rows) {
    if (!usIndexActive() || !window.US_INDEXES) return rows;
    return window.US_INDEXES.filter(rows, state.heatUsIndex);
  }

  /* 图例：8 个离散区间，既是色阶说明也是筛选器。
     点一下关掉该区间（块消失），再点恢复。区间是固定的（不随数据变），
     否则点图例时边界会跳，用户点不准想要的那一段。 */
  function renderHeatLegend() {
    const box = el.heatLegend;
    if (!box) return;
    const B = window.Treemap.PCT_BANDS;
    const off = state.heatBandsOff;
    box.innerHTML = B.map(b => {
      const hidden = !!off[b.key];
      return `<button type="button" class="heat-band${hidden ? ' off' : ''}" data-band="${b.key}"
        style="background:${window.Treemap.colorAt(b.rep)}"
        title="${b.label}${hidden ? '（已隐藏，点击恢复）' : '（点击隐藏该区间）'}"
        aria-pressed="${!hidden}" aria-label="${b.label}"></button>`;
    }).join('') + '<span class="heat-legend-marks"><b>-3%</b><b>0</b><b>+3%</b></span>';
  }

  let heatCNPending = null;   // 在飞去重：schedule('heat') 与 scheduleMood 都会触发，56 页全市场抓取不该并发双跑
  // A 股全市场是 56 页、5300 多行，一次全量抓取不是小事。
  // 之前每 30 秒就重跑一遍 —— 折合每小时 6,720 个请求，是这个站最贵的一笔开销。
  // 港股那边早就有 5 分钟的 TTL（ensureHKRows），这里照抄同一套口径：
  // 5 分钟内复用上一轮的全市场数据，超时才重新抓。
  const HEAT_CN_TTL = 300000;
  function loadHeatCN() {
    if (heatCNPending) return heatCNPending;
    // 5 分钟内已经抓过：直接复用，并标明这是「几分钟前的数据」而不是「主源直连」
    if (state.heatItems.cn && state.heatItems.cn.length &&
        Date.now() - (state.heatFetchedAt || 0) < HEAT_CN_TTL) {
      state.heatVia.cn = 'recent';
      return Promise.resolve(state.heatItems.cn);
    }
    heatCNPending = doLoadHeatCN().finally(() => { heatCNPending = null; });
    return heatCNPending;
  }
  async function doLoadHeatCN() {
    let rows = await window.EastmoneySource.getFullMarket();
    let via = 'primary';
    if (!rows.length) {
      // 兜底：腾讯精选（universe 里的 A 股 + 产业链成分股）
      const syms = Array.from(new Set([
        ...window.TENCENT_UNIVERSE.filter(x => x.group === 'cn' || x.group === 'index').map(x => x.symbol),
        ...chainSymbols(),
      ]));
      const qs = await window.TencentSource.getQuotes(syms);
      rows = qs.map(q => ({
        code: q.code || q.symbol, name: q.name, secid: toSecid(q.symbol),
        price: q.price, changePct: q.changePct, change: q.change, marketCap: q.marketCap,
      }));
      via = rows.length ? 'backup' : 'none';
    }
    if (rows.length) {
      // 防御性：上游接口在某些时段会兜底返回 sp500 成分股等非 A 股数据
      // （2026-10-11 用户反馈：A股全市场热力图里出现了苹果/英伟达/Meta）。
      // secid 形如 0.xxxxxx（深圳）/1.xxxxxx（上海）/5.xxxxxx（基金）/1.5e6 段；
      // 任何缺失 secid 或前缀不在白名单的行直接剔除，绝不进入热力图。
      const before = rows.length;
      rows = rows.filter(r => /^([015]\.|5\.)/.test(String(r.secid || '')));
      // 指数剔除（口径见 js/auniverse.js）：指数是成分股的加权聚合，不是成分股。
      // 必须在**消费端**也做一次——上面那条 secid 白名单只管"是不是 A 股"，
      // 挡不住 1.000001(上证指数)/0.399001(深证成指) 这类"确实是 A 股的指数"。
      // 东财兜底路径的行没有 market 字段，AUniverse 会从 secid 前缀反推市场。
      const beforeIdx = rows.length;
      rows = rows.filter(r => !window.AUniverse.isIndexRow(r));
      if (rows.length !== before) {
        const dropped = before - rows.length;
        const droppedIdx = beforeIdx - rows.length;
        via = via + (droppedIdx ? `·已剔除指数 ${droppedIdx}` : '') + (dropped - droppedIdx ? `·已剔除非A股权重 ${dropped - droppedIdx}` : '');
      }
      Cache.set('heat:cn', rows);
      state.heatItems.cn = rows;
      state.heatVia.cn = via;
      state.heatFetchedAt = Date.now();
    } else {
      const c = Cache.raw('heat:cn');
      if (c) { state.heatItems.cn = c.val; state.heatVia.cn = 'cache'; state.heatCachedAt.cn = c.at; }
    }
  }

  async function loadHeatCrypto() {
    if (!CRYPTO_ON) return;   // 合规开关关闭：不抓加密全市场
    let rows = await window.BinanceSource.getTop(80);
    let via = 'primary';
    if (!rows.length) { rows = await window.OkxSource.getTop(80); via = 'backup'; }
    if (rows.length) {
      const mapped = rows.map(q => ({
        code: q.symbol, name: q.name, price: q.price, changePct: q.changePct,
        change: q.change, marketCap: q.amount, binance: q.symbol, market: 'crypto',
      }));
      // 真实流通市值富化（paprika/coingecko，见 sources/paprika.js）：按基础币 symbol 匹配。
      // 币安的 code 是全对名（BTCUSDT），匹配键用 name（BTC）；覆盖 ≥80% 才整体切换
      // 口径（行标 capReal），否则维持成交额代理——不混标。
      try {
        const caps = await window.PaprikaSource.getCaps();
        if (caps.size) {
          const baseOf = (r) => {
            const n = String(r.name || '').toUpperCase() ||
              String(r.code || '').toUpperCase().replace(/(USDT|USDC|FDUSD|TUSD|BUSD|USD)$/, '');
            // 币安对小币用 1000X/1000000X 计价单位，paprika 用原始 symbol（1000PEPE → PEPE）
            return n.replace(/^1000000/, '').replace(/^1000/, '') || n;
          };
          const hit = mapped.filter(r => caps.has(baseOf(r))).length;
          if (hit / mapped.length >= 0.8) {
            mapped.forEach(r => {
              const cap = caps.get(baseOf(r));   // Map 值就是市值数字（见 paprika.js getCaps）
              if (cap) { r.marketCap = cap; r.capReal = true; }
            });
          }
        }
      } catch { /* 富化失败 → 成交额代理，标签口径不变 */ }
      Cache.set('heat:crypto', mapped);
      state.heatItems.crypto = mapped;
      state.heatVia.crypto = via;
      state.heatCryptoFetchedAt = Date.now();   // 不能写 heatFetchedAt：那是 A股情绪保活的 freshness，串味会跳过 A股重拉
    } else {
      const c = Cache.raw('heat:crypto');
      if (c) { state.heatItems.crypto = c.val; state.heatVia.crypto = 'cache'; state.heatCachedAt.crypto = c.at; }
    }
  }

  /* 只有 A股 提供"全市场"探索（5500 行尚可承受）；港股 2900、美股 13800 一律取市值 Top 500
     ——1.38 万块塞进一屏平均每块不到 3×3px，物理上放不下任何文字。
     加密只有 80 个币，不切片。切片只影响"画出来的块"，宽度/情绪统计始终用全量数据。 */
  const HEAT_RANGE_MODES = { cn: true };
  // 各市场的取数入口（函数声明已提升，这里只是把它们收成一张表，避免 switchHeat 里堆三元）
  const HEAT_LOADERS = { cn: loadHeatCN, crypto: loadHeatCrypto, hk: ensureHKRows, us: loadHeatUS };

  /* 画出来的块数：调度器每 30 秒只为"数量有没有变"问一次。
     原来走 heatItemsForRender()，里头把 5500 行按市值排序一遍再 slice——
     为了拿一个数字付出 ~65k 次比较 + 5500 元素拷贝 + 500 次对象分配。
     数量规则和 heatItemsForRender 完全一致，只是不用排序。 */
  function heatRenderCount() {
    let rows = applyBandFilter(state.heatItems[state.heatMode] || []);
    rows = applyHeatUsIndex(rows);
    const sliceTop = state.heatMode !== 'crypto' && !usIndexActive() &&
      (HEAT_RANGE_MODES[state.heatMode] ? state.heatTopMode !== 'all' : true);
    return (sliceTop && rows.length > 500) ? 500 : rows.length;
  }

  function heatItemsForRender() {
    let rows = applyBandFilter(state.heatItems[state.heatMode] || []);
    rows = applyHeatUsIndex(rows);
    const sliceTop = state.heatMode !== 'crypto' && !usIndexActive() &&
      (HEAT_RANGE_MODES[state.heatMode] ? state.heatTopMode !== 'all' : true);
    if (sliceTop && rows.length > 500) {
      rows = rows.slice().sort((a, b) => (b.marketCap || 0) - (a.marketCap || 0)).slice(0, 500);
    }
    return rows.map(r => ({
      name: r.name, code: r.code, pct: r.changePct, price: r.price,
      value: heatValue(r), payload: r,
      // 美股板块分组：行业来自东财 f100（中文），缺失归「其他」；其余市场无 group=平铺
      group: state.heatMode === 'us' ? (r.industry || '其他') : undefined,
    }));
  }

  /* 热力图/榜单行 → 详情目标：东财主源行有 secid；腾讯备源行（港/美）没有 secid，
     必须按 market + code 拼出规范终端 symbol（hk00700 / usAAPL），否则会跳错市场或空详情。 */
  function heatTargetOf(p) {
    if (!p) return null;
    if (p.market === 'crypto') return { symbol: p.code, name: p.name, code: p.code, market: 'crypto', binance: p.binance || p.code };
    if (p.secid) {
      return {
        symbol: p.symbol || ('EM:' + p.secid), name: p.name, code: p.code,
        market: marketFromSecid(p.secid) || 'cn',
        secid: p.secid, tencent: tencentOfSecid(p.secid),
      };
    }
    const raw = String(p.symbol || p.code || '').trim();
    if (!raw) return null;
    let sym = '';
    if (/^(us|hk)/i.test(raw)) sym = raw.toLowerCase().replace(/^us/, 'us').replace(/^hk/, 'hk');
    else if (p.market === 'us') sym = 'us' + raw.replace(/^us/i, '').toUpperCase();
    else if (p.market === 'hk' && /^\d{1,5}$/.test(raw)) sym = 'hk' + raw.padStart(5, '0');
    if (!sym) return null;
    const mkt = /^us/i.test(sym) ? 'us' : 'hk';
    return { symbol: sym, name: p.name, code: p.code, market: mkt, tencent: sym };
  }
  function ensureHeat() {
    if (state.heat) return state.heat;
    state.heat = window.Treemap.create(el.heatCanvas, {
      onClick: (item) => {
        const p = item.payload;
        const t = heatTargetOf(p);
        if (t) openDetail(t);
      },
      // 全市场热力图 tile 印公司/资产 LOGO（加密/美股部分走本地集，其余走 FMP 经本地代理落盘缓存）
      iconFor: (item) => {
        const p = item && item.payload;
        if (!p) return null;
        return logoURL(p.market ? p : Object.assign({ market: state.heatMode }, p));
      },
      // 缩放/平移时同步"复位 ×N"按钮，首次交互后淡出提示
      onViewportChange: (v) => {
        el.heatReset.hidden = v.zoom <= 1.001;
        el.heatZoom.textContent = v.zoom.toFixed(1);
        el.heatHint.classList.add('faded');
      },
      // 键盘游标播报：只念当前格（名称 + 方向 + 涨跌幅）。
      // 方向写进文字（上涨/下跌），不靠颜色单独承担。
      onCursorChange: (item) => {
        if (!el.heatCursorLive) return;
        if (!item) { el.heatCursorLive.textContent = ''; return; }
        const pct = item.pct;
        const known = typeof pct === 'number' && !isNaN(pct);
        const dir = !known ? '涨跌幅未知' : pct > 0 ? '上涨' : pct < 0 ? '下跌' : '持平';
        el.heatCursorLive.textContent = `${item.name}，${dir} ${known ? fmtPct(pct) : '--'}`;
      },
    });
    bindHeatHover();
    return state.heat;
  }

  function drawHeat() {
    // 板块不可见时布局/绘制无意义（treemap 内部也会跳过），避免留下 1×1 空图与错位布局
    const rect = el.heatCanvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const heat = ensureHeat();
    heat.resize();
    heat.setData(heatItemsForRender());
    el.heatTip.classList.remove('active');   // 重排后旧浮层会钉在错误的块上
    const sk = document.getElementById('heatSk');
    if (sk) sk.remove();                     // 首次出图后摘掉骨架
    renderHeatSub();
    renderHeatPulse();
    if (state.heatTable) renderHeatTable();  // 表格视图跟着重画（同一批行）
  }

  function renderHeatPulse() {
    const box = document.getElementById('heatPulse');
    if (!box) return;
    const rows = state.heatItems[state.heatMode] || [];
    let up = 0, down = 0, flat = 0;
    for (let i = 0; i < rows.length; i++) {
      const p = rows[i] && rows[i].changePct;
      if (typeof p !== 'number' || !Number.isFinite(p)) continue;
      if (p > 0) up++;
      else if (p < 0) down++;
      else flat++;
    }
    const tot = up + down + flat;
    if (!tot) { box.hidden = true; box.innerHTML = ''; return; }
    const uPct = (up / tot * 100).toFixed(1);
    const fPct = (flat / tot * 100).toFixed(1);
    const dPct = (down / tot * 100).toFixed(1);
    box.innerHTML = `<span class="heat-pulse-bar" aria-hidden="true">` +
      `<i class="up" style="width:${uPct}%"></i>` +
      (flat ? `<i class="flat" style="width:${fPct}%"></i>` : '') +
      `<i class="down" style="width:${dPct}%"></i></span>` +
      `<span class="up num">涨 ${up}</span>` +
      `<span class="down num">跌 ${down}</span>` +
      (flat ? `<span class="flat num">平 ${flat}</span>` : '');
    box.hidden = false;
  }

  /* ==================== 热力图的表格视图 ====================
     canvas 对读屏和纯键盘用户等于不存在，而全市场涨跌分布是本站核心视图。
     这份表格和热力图同源（同一批 state.heatItems 行），零新增网络请求。
     名字是可点的按钮：点进去就是那个标的的 K 线详情（不做假入口）。 */
  function heatTableLists() {
    const rows = (state.heatItems[state.heatMode] || []).filter(r =>
      r && r.name && typeof r.changePct === 'number' && !isNaN(r.changePct));
    const byPct = rows.slice().sort((a, b) => b.changePct - a.changePct);
    return { up: byPct.slice(0, 20), down: byPct.slice(-20).reverse(), total: rows.length };
  }

  function heatTableHTML(list, caption) {
    if (!list.length) return '<p class="empty-hint">等待全市场行情…</p>';
    return `<table class="heat-grid">
      <caption>${escapeHTML(caption)}</caption>
      <thead><tr><th scope="col">名称</th><th scope="col">代码</th><th scope="col">现价</th><th scope="col">涨跌幅</th></tr></thead>
      <tbody>${list.map(r => `<tr>
        <th scope="row"><button type="button" class="ht-link" data-ht-sym="${escapeHTML(r.secid ? 'EM:' + r.secid : (r.code || ''))}"
          data-ht-name="${escapeHTML(r.name)}" data-ht-code="${escapeHTML(r.code || '')}"
          data-ht-sec="${escapeHTML(r.secid || '')}">${escapeHTML(r.name)}</button></th>
        <td class="num">${escapeHTML(r.code || '')}</td>
        <td class="num">${fmt(r.price, U.priceDigits(r.price))}</td>
        <td class="num ${pctClass(r.changePct)}">${fmtPct(r.changePct)}</td>
      </tr>`).join('')}</tbody>
    </table>`;
  }

  function renderHeatTable() {
    if (!el.heatTable) return;
    const { up, down, total } = heatTableLists();
    const title = window.MarketScope ? window.MarketScope.marketTitle(state.heatMode) : state.heatMode;
    el.heatTable.innerHTML = `<div class="heat-table-head">${escapeHTML(title)} · 全市场 ${total} 只 ·
      下面是最涨与最跌各 20 只（与图形同源，零新增请求）</div>`
      + `<div class="heat-table-cols">${heatTableHTML(up, '涨幅 Top 20')}${heatTableHTML(down, '跌幅 Top 20')}</div>`;
  }

  function applyHeatTableView() {
    const on = !!state.heatTable;
    if (el.heatTableToggle) {
      el.heatTableToggle.setAttribute('aria-pressed', String(on));
      const lbl = el.heatTableToggle.querySelector('.ht-lbl');
      if (lbl) lbl.textContent = on ? '图形视图' : '表格视图';
      else el.heatTableToggle.textContent = on ? '图形视图' : '表格视图';
    }
    if (el.heatWrap) el.heatWrap.hidden = on;
    if (el.heatTable) {
      el.heatTable.hidden = !on;
      if (on) renderHeatTable();
    }
    if (!on && el.heatCanvas) {
      // 画布刚从 hidden 里出来，尺寸是 0：补一次重画，否则回到图形视图是一片空白
      requestAnimationFrame(() => { if (state.heat) drawHeat(); });
    }
  }

  function renderHeatSub() {
    const rows = state.heatItems[state.heatMode] || [];
    const n = rows.length;
    const via = state.heatVia[state.heatMode];
    const viaTxt = via === 'cache'
      ? '缓存 · ' + fmtTime(state.heatCachedAt[state.heatMode])
      : via === 'backup' ? '备用源'
      : via === 'tencent' ? '腾讯备源（东财全市场暂不可达）'
      : via === 'recent' ? '主源 · ' + fmtAgo(state.heatFetchedAt)   // 5 分钟内复用，不假装是刚刚抓的
      : via ? '主源直连' : '等待数据';
    const rangeTxt = state.heatMode === 'cn'
      // "全市场"指全市场个股：指数是成分股的加权聚合，不是成分股（口径见 js/auniverse.js）
      ? (state.heatTopMode === 'top' ? ' · 市值 Top 500（宽度统计仍用全量个股）' : ' · 全市场个股（不含指数）')
      : state.heatMode === 'us'
        ? (usIndexActive()
            ? ' · ' + (window.US_INDEXES ? window.US_INDEXES.LABELS[state.heatUsIndex] : '') +
              '成分 ' + applyHeatUsIndex(rows).length + ' 只（全市场共 ' + n + ' 只）'
            : ' · 市值 Top 500（全市场共 ' + n + ' 只）')
        : (state.heatMode === 'hk' ? ' · 市值 Top 500（全市场共 ' + n + ' 只）' : '');
    // 加密热力图面积口径跟着实际数据走：真实市值富化覆盖 ≥80% 才标「市值」，否则如实写「24h成交额」
    const cryptoCapReal = state.heatMode === 'crypto'
      && (state.heatItems.crypto || []).filter(r => r.capReal).length / Math.max(1, (state.heatItems.crypto || []).length) >= 0.8;
    const sizeTxt = state.heatSize === 'cap'
      ? (state.heatMode === 'crypto' ? (cryptoCapReal ? '市值' : '24h成交额') : '市值')
      : state.heatSize === 'amount' ? '成交额' : '等面积';
    // 按钮文案跟着实际口径走（加密的"市值"可能其实是 24h 成交额代理）
    if (el.heatSizeToggle) {
      el.heatSizeToggle.textContent = '面积：' + sizeTxt;
      el.heatSizeToggle.dataset.size = state.heatSize;
    }
    const offCount = Object.keys(state.heatBandsOff).filter(k => state.heatBandsOff[k]).length;
    const filterTxt = offCount ? ` · 已隐藏 ${offCount} 个涨跌幅区间` : '';
    el.heatSub.textContent = `${n} 个标的 · 面积=${sizeTxt}${rangeTxt}${filterTxt} · ${viaTxt}` +
      // 剩余矩形 <0.5px 时 squarify 会丢弃排序尾部的标的：静默丢数据不行，至少说一声
      (state.heat && state.heat.droppedCount ? `（另有 ${state.heat.droppedCount} 只低于显示阈值）` : '');
    // 空态：全源失败时给明确文案，而不是黑画布 + "0 个标的 · 等待数据"
    let empty = document.getElementById('heatEmpty');
    if (!n) {
      if (!empty) {
        empty = document.createElement('div');
        empty.id = 'heatEmpty';
        empty.className = 'heat-empty';
        empty.textContent = '数据源暂不可用，将自动重试';
        el.heatWrap.appendChild(empty);
      }
    } else if (empty) empty.remove();
  }

  function bindHeatHover() {
    const canvas = el.heatCanvas;
    const tip = el.heatTip;
    /* 提示框尺寸缓存：内容是固定 4 行（名称/代码/价/涨跌幅），宽高只随
       "名称+代码"变，价与涨跌幅每次 hover 都在变但不影响尺寸。
       原来每帧"写 innerHTML → 读 offsetWidth"= 写完立刻读布局，浏览器被迫
       同步重排（节流到 60fps 也照样每帧一次 reflow）。现在按内容 key 缓存，
       只有换格子才量一次尺寸。 */
    let tipSize = { key: '', w: 0, h: 0 };
    const move = (clientX, clientY) => {
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left, y = clientY - rect.top;
      const i = state.heat.hitTest(x, y);
      state.heat.setHover(i);
      if (i < 0) { tip.classList.remove('active'); return; }
      const it = state.heat.cellAt(i).item;
      // 顺序要紧：先把要读的布局读完，再写 innerHTML —— 反过来就是强制同步重排
      const wrapRect = el.heatWrap.getBoundingClientRect();
      const sizeKey = it.name + '|' + it.code;
      const sizeChanged = sizeKey !== tipSize.key;
      if (sizeChanged) { tipSize.key = sizeKey; tipSize.w = 0; tipSize.h = 0; }
      const hp = it.payload ? (it.payload.market ? it.payload : Object.assign({ market: state.heatMode }, it.payload)) : it;
      tip.innerHTML = `<div class="ht-inner">
        <div class="ht-name">${logoImg(hp, 'ht-logo')}<span>${escapeHTML(it.name)}</span></div>
        <div class="ht-row num">${escapeHTML(it.code)}</div>
        <div class="ht-row num">价 ${fmtPrice(it.price)}</div>
        <div class="ht-row num ${pctClass(it.pct)}">${fmtPct(it.pct)}</div>
      </div>`;
      tip.classList.add('active');
      let tw = tipSize.w, th = tipSize.h;
      if (!tw || !th) { tw = tipSize.w = tip.offsetWidth; th = tipSize.h = tip.offsetHeight; }
      let left = clientX - wrapRect.left + 14;
      let top = clientY - wrapRect.top + 14;
      if (left + tw > wrapRect.width) left = clientX - wrapRect.left - tw - 14;
      if (top + th > wrapRect.height) top = clientY - wrapRect.top - th - 14;
      // 只写位置变量，transform 由 CSS 统一处理（不覆盖入场动效）
      tip.style.setProperty('--tip-x', Math.max(0, left) + 'px');
      tip.style.setProperty('--tip-y', Math.max(0, top) + 'px');
    };
    const onMove = U.throttle((e) => move(e.clientX, e.clientY), 16);
    canvas.addEventListener('mousemove', onMove);
    canvas.addEventListener('mouseleave', () => {
      state.heat.setHover(-1);
      el.heatTip.classList.remove('active');
    });
    // 触屏长按出浮层（手指开始拖动平移/捏合时必须取消，否则拖到一半浮层弹出且指向起始点）
    let lp = null;
    canvas.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      lp = setTimeout(() => move(t.clientX, t.clientY), 350);
    }, { passive: true });
    canvas.addEventListener('touchmove', () => clearTimeout(lp), { passive: true });
    canvas.addEventListener('touchend', () => {
      clearTimeout(lp);
      setTimeout(() => el.heatTip.classList.remove('active'), 1600);
    });
  }

  function tencentOfSecid(secid) {
    if (!secid) return null;
    const [m, code] = String(secid).split('.');
    if (m === '1') return 'sh' + code;
    // 东财 m:0 涵盖深市与北交所：920 段（及 4/8 开头）属北交所，腾讯前缀是 bj 不是 sz
    if (m === '0') return (/^(92|8|4)/.test(code) ? 'bj' : 'sz') + code;
    if (m === '116') return 'hk' + code;
    if (m === '105' || m === '106' || m === '107') return 'us' + code;
    return null;
  }

  /* ---- 加密宽度：与 A 股同一套口径（上涨占比 = 上涨对 ÷ (上涨+下跌对)）---- */
  async function ensureCryptoRows() {
    if (state.heatItems.crypto && state.heatItems.crypto.length) return state.heatItems.crypto;
    await loadHeatCrypto();
    return state.heatItems.crypto || [];
  }

  function renderMoodCrypto(rows) {
    const box = el.moodCrypto;
    if (!box) return;
    if (!CRYPTO_ON) { box.innerHTML = ''; return; }   // 合规开关关闭：加密宽度整块不出
    const valid = (rows || []).filter(r => r.changePct !== null && r.changePct !== undefined && !isNaN(r.changePct));
    if (!valid.length) {
      box.innerHTML = '';
      return;
    }
    const up = valid.filter(r => r.changePct > 0).length;
    const down = valid.filter(r => r.changePct < 0).length;
    const decisive = up + down;
    const score = decisive ? (up / decisive) * 100 : null;
    const avg = valid.reduce((s2, r) => s2 + r.changePct, 0) / valid.length;
    const amount = valid.reduce((s2, r) => s2 + (r.amount || 0), 0);
    const band = window.Breadth.scoreBand(score);
    const cls = pctClass(avg);
    const maxAbs = Math.max(...valid.map(r => Math.abs(r.changePct)), 0.0001);
    const movers = valid.slice().sort((a, b) => b.changePct - a.changePct);
    const heat = (v) => Math.min(1, Math.abs(v) / maxAbs).toFixed(3);
    box.innerHTML = `<div class="section-head">
        <h2 class="section-title">加密宽度</h2>
        <span class="sec-line"></span>
        <span class="section-sub">${valid.length} 个 USDT 交易对 · 币安 · 每 ${window.Store.settings.get().refresh}s 刷新</span>
      </div>
      <div class="mood-top">
        <div class="thermo-card">
          <div class="thermo-label">加密情绪指数</div>
          <div class="thermo-score num" id="cryptoScore">${score === null ? '--' : Math.round(score)}</div>
          <div class="thermo-band ${band.cls}">${band.label} · 上涨占比 ${score === null ? '--' : score.toFixed(1) + '%'}</div>
          <div class="thermo-track" aria-hidden="true"><span class="thermo-fill" style="transform:scaleX(${(score / 100).toFixed(4)})"></span></div>
          <div class="thermo-scale" aria-hidden="true"><span>0 恐慌</span><span>50</span><span>100 亢奋</span></div>
          <div class="thermo-note">上涨对 ÷ (上涨 + 下跌对) × 100，剔除平盘对</div>
        </div>
        <div class="breadth-grid">
          <div class="bd-cell"><div class="bd-label">上涨 / 下跌对</div>
            <div class="bd-value num"><span class="up">${up}</span> / <span class="down">${down}</span></div>
            <div class="bd-sub num">平盘 ${valid.length - up - down}</div></div>
          <div class="bd-cell"><div class="bd-label">24h 涨跌王</div>
            <div class="bd-value num ${pctClass(movers[0].changePct)}">${escapeHTML(movers[0].name)}</div>
            <div class="bd-sub num">${fmtPct(movers[0].changePct)} · 热度 ${heat(movers[0].changePct)}</div></div>
          <div class="bd-cell"><div class="bd-label">24h 跌幅王</div>
            <div class="bd-value num ${pctClass(movers[movers.length - 1].changePct)}">${escapeHTML(movers[movers.length - 1].name)}</div>
            <div class="bd-sub num">${fmtPct(movers[movers.length - 1].changePct)} · 热度 ${heat(movers[movers.length - 1].changePct)}</div></div>
          <div class="bd-cell"><div class="bd-label">平均涨跌 / 24h 额</div>
            <div class="bd-value num ${cls}">${fmtPct(avg)}</div>
            <div class="bd-sub num">成交额 ${amount ? fmtVol(amount) : '--'}</div></div>
        </div>
      </div>`;
    mountCryptoAltMood();
  }

  function mountCryptoAltMood() {
    if (!CRYPTO_ON) return;
    const host = document.getElementById('cryptoAltMood');
    if (!host || !window.AltIndicesSource || typeof window.AltIndicesSource.getAll !== 'function') return;
    window.AltIndicesSource.getAll().then((d) => {
      if (!host.isConnected || !d || !d.sentiment) return;
      const cf = d.sentiment.cryptoFng;
      const dv = d.sentiment.volatility && d.sentiment.volatility.btcDvol;
      if (!cf && !dv) return;
      const AS = window.AltIndicesSource;
      const blocks = [];
      if (cf) {
        const b = AS.scoreBand(cf.score);
        const hist = Array.isArray(cf.history) ? cf.history.slice(-7).map((h) => Number(h.value)).join(' → ') : '';
        blocks.push(`<div class="alt-card">
          <div class="alt-card-head"><span class="alt-card-k"><span title="综合动量、宽度、波动率、期权与信用利差衡量市场情绪温度（0–100）" tabindex="0">加密恐慌与贪婪</span></span><span class="alt-badge is-${b.tone}">${escapeHTML(b.label)}</span></div>
          <div class="alt-card-v num">${escapeHTML(String(cf.score))}<small>/100</small></div>
          ${AS.renderGaugeBar(cf.score, b.tone)}
          <div class="alt-card-note">${hist ? '近7日：' + escapeHTML(hist) : 'Alternative.me 综合加密情绪温度'}</div>
          <div class="alt-card-meta num">${escapeHTML((cf.asof || '').slice(0, 10))} · Alternative.me</div>
        </div>`);
      }
      if (dv) {
        const tone = dv.value >= 70 ? 'warn' : 'accent';
        blocks.push(`<div class="alt-card">
          <div class="alt-card-head"><span class="alt-card-k"><span data-gloss="implied-vol" tabindex="0">BTC 波动率 DVOL</span></span><span class="alt-badge is-${tone}">${dv.value >= 70 ? '高波' : '常态'}</span></div>
          <div class="alt-card-v num">${Number(dv.value).toFixed(1)}<small>年化</small></div>
          ${AS.renderGaugeBar(AS.meterPct(dv.value, 30, 100), tone)}
          <div class="alt-card-note">Deribit 30 日隐含波动率（加密版 VIX）</div>
          <div class="alt-card-meta num">${escapeHTML((dv.asof || '').slice(0, 10))}${dv.delta24h != null ? ' · 24h ' + (dv.delta24h > 0 ? '+' : '') + dv.delta24h : ''}</div>
        </div>`);
      }
      host.innerHTML = `<div class="alt-grid alt-grid-2">${blocks.join('')}</div>`;
      host.hidden = false;
    }).catch(() => {});
  }

  /* ==================== 市场宽度 / 情绪 ==================== */

  // 复用 G3 热力图的全市场 diff；热力图还没初始化时才自己拉一次（30s 内不重复）
  async function ensureBreadthRows() {
    const rows = state.heatItems.cn;
    if (rows && rows.length) return rows;
    const c = Cache.raw('heat:cn');
    if (c && Date.now() - c.at < 30000) return c.val;
    await loadHeatCN();
    return state.heatItems.cn || [];
  }

  async function loadMood() {
    const rows = await ensureBreadthRows();
    /* 全市场行 30 秒才换一次（heatFetchedAt），而 mood 每 10 秒被调度一次。
       没必要每轮重算 5500 行的宽度指标（filter + 排序求中位数 + 每行 3 个正则），
       也没必要每轮重写一遍 localStorage 的情绪历史。数据没变就复用上次的。 */
    const stamp = state.heatFetchedAt || 0;
    if (!state.breadth || state.breadthStamp !== stamp) {
      state.breadth = window.Breadth.compute(rows);
      state.breadthStamp = stamp;
      // 情绪历史（方法论：market-breadth 的宽度时间序列）：逐日快照存本机，
      // 全市场样本不足 3000 只不入库（腾讯兜底样本会算出假情绪）
      state.breadthHist = window.Breadth.recordHistory(
        window.Store.get('breadthHist', []), state.breadth.score, state.breadth.total);
      window.Store.set('breadthHist', state.breadthHist);
    }
    state.breadthAt = Date.now();
    renderMood();
    // 加密宽度与美股宽度**不在这里拉**：它们与 A股 无关，挂在 A股 tab 的"情绪与市场宽度"里
    // 既文不对题，又让 A股 tab 白跑一次美股全市场（139 页）。各自归位到 加密/美股 tab，
    // 由那边的 setTab 触发（见 renderMoodCrypto/renderMoodUS 的调用点）。
  }

  /* ---- 港股全市场（东财 主板+GEM ≈ 2900 只）----
     与美股同一套影子：一次全量抓取，同时供"港股热力图"（未来也可供港股宽度）使用，缓存 5 分钟。
     市场过滤常量在 sources/eastmoney.js（FS_HK）——裸 m:116 会混进 1.7 万条权证。 */
  /* 港股蓝筹池（S2 备源扩容，2026-11 人工维护）：恒生指数 + 恒生科技指数核心成分 63 只，
     供东财港股全市场拒连时的腾讯报价备源——原 universe 港股精选只有 ~15 只，热力图兜底
     覆盖面太窄。symbol 与 TENCENT_UNIVERSE 同构（hk + 5 位数字）；TencentSource.getQuotes
     内部 60/批分块 → 63 只两次请求内完成。名单为常识级权威成分（大金融/能源/电讯/科技/
     消费/医药/地产龙头），非逐日核对指数编制变动——成分调整后需人工更新。 */
  const HK_BLUE_CHIPS = [
    { symbol: 'hk00700', name: '腾讯控股' },
    { symbol: 'hk09988', name: '阿里巴巴-W' },
    { symbol: 'hk03690', name: '美团-W' },
    { symbol: 'hk01810', name: '小米集团-W' },
    { symbol: 'hk09618', name: '京东集团-SW' },
    { symbol: 'hk09999', name: '网易-S' },
    { symbol: 'hk09888', name: '百度集团-SW' },
    { symbol: 'hk01024', name: '快手-W' },
    { symbol: 'hk06618', name: '京东健康' },
    { symbol: 'hk00981', name: '中芯国际' },
    { symbol: 'hk00992', name: '联想集团' },
    { symbol: 'hk01347', name: '华虹半导体' },
    { symbol: 'hk00522', name: 'ASMPT' },
    { symbol: 'hk00285', name: '比亚迪电子' },
    { symbol: 'hk02018', name: '瑞声科技' },
    { symbol: 'hk02382', name: '舜宇光学科技' },
    { symbol: 'hk06690', name: '海尔智家' },
    { symbol: 'hk00780', name: '同程旅行' },
    { symbol: 'hk02015', name: '理想汽车-W' },
    { symbol: 'hk09868', name: '小鹏汽车-W' },
    { symbol: 'hk09866', name: '蔚来-SW' },
    { symbol: 'hk01211', name: '比亚迪股份' },
    { symbol: 'hk00175', name: '吉利汽车' },
    { symbol: 'hk00005', name: '汇丰控股' },
    { symbol: 'hk01398', name: '工商银行' },
    { symbol: 'hk00939', name: '建设银行' },
    { symbol: 'hk03988', name: '中国银行' },
    { symbol: 'hk01299', name: '友邦保险' },
    { symbol: 'hk02318', name: '中国平安' },
    { symbol: 'hk02628', name: '中国人寿' },
    { symbol: 'hk02388', name: '中银香港' },
    { symbol: 'hk00388', name: '香港交易所' },
    { symbol: 'hk00941', name: '中国移动' },
    { symbol: 'hk00728', name: '中国电信' },
    { symbol: 'hk00762', name: '中国联通' },
    { symbol: 'hk00883', name: '中国海洋石油' },
    { symbol: 'hk00857', name: '中国石油股份' },
    { symbol: 'hk00386', name: '中国石油化工股份' },
    { symbol: 'hk00002', name: '中电控股' },
    { symbol: 'hk00003', name: '香港中华煤气' },
    { symbol: 'hk00006', name: '电能实业' },
    { symbol: 'hk09633', name: '农夫山泉' },
    { symbol: 'hk02020', name: '安踏体育' },
    { symbol: 'hk01876', name: '百威亚太' },
    { symbol: 'hk00291', name: '华润啤酒' },
    { symbol: 'hk02269', name: '药明生物' },
    { symbol: 'hk01093', name: '石药集团' },
    { symbol: 'hk01177', name: '中国生物制药' },
    { symbol: 'hk02359', name: '药明康德' },
    { symbol: 'hk00016', name: '新鸿基地产' },
    { symbol: 'hk00012', name: '恒基兆业地产' },
    { symbol: 'hk01113', name: '长实集团' },
    { symbol: 'hk00017', name: '新世界发展' },
    { symbol: 'hk00823', name: '领展房产基金' },
    { symbol: 'hk00688', name: '中国海外发展' },
    { symbol: 'hk01109', name: '华润置地' },
    { symbol: 'hk00960', name: '龙湖集团' },
    { symbol: 'hk01972', name: '太古地产' },
    { symbol: 'hk01997', name: '九龙仓置业' },
    { symbol: 'hk00027', name: '银河娱乐' },
    { symbol: 'hk01928', name: '金沙中国' },
    { symbol: 'hk00669', name: '创科实业' },
    { symbol: 'hk06060', name: '众安在线' },
  ];

  async function ensureHKRows() {
    if (state.heatItems.hk && state.heatItems.hk.length) return state.heatItems.hk;
    const c = Cache.raw('heat:hk');
    if (c && Date.now() - c.at < 300000) {
      state.heatItems.hk = c.val; state.heatVia.hk = 'cache'; state.heatCachedAt.hk = c.at;
      return c.val;
    }
    const rows = await window.EastmoneySource.getFullMarket({
      fs: window.EastmoneySource.FS_HK, maxCount: 3000, concurrency: 12,
    });
    if (rows.length) {
      state.heatItems.hk = rows; state.heatVia.hk = 'primary';
      Cache.set('heat:hk', rows);
    } else {
      /* 东财 clist 拒连时的备源（与美股 usRowsFromTencent 同构，2026-11-21）：
         S2 扩容——恒指+恒科核心成分池 HK_BLUE_CHIPS（63 只）走腾讯报价
         （getQuotes 内部 60/批分块，两次请求内完成），热力图兜底不再只是
         universe 精选的 ~15 只；兜底也失败才回落旧缓存。 */
      const hk = (HK_BLUE_CHIPS && HK_BLUE_CHIPS.length)
        ? HK_BLUE_CHIPS
        : (window.TENCENT_UNIVERSE || []).filter(u => /^hk/i.test(u.symbol));
      const quotes = await window.TencentSource.getQuotes(hk.map(u => u.symbol)).catch(() => []);
      const rows2 = (quotes || []).filter(q => q && q.marketCap).map(q => ({
        code: String(q.code || q.symbol || '').replace(/^hk/i, ''),
        symbol: /^hk/i.test(String(q.symbol || '')) ? String(q.symbol).toLowerCase() : ('hk' + String(q.code || '').replace(/^hk/i, '').padStart(5, '0')),
        name: q.name || q.symbol,
        secid: '', market: 'hk',
        price: q.price, changePct: q.changePct, change: q.change,
        volume: q.volume, amount: q.amount,
        marketCap: q.marketCap,
        industry: '港股蓝筹',
      }));
      if (rows2.length) {
        state.heatItems.hk = rows2; state.heatVia.hk = 'tencent';
        Cache.set('heat:hk', rows2);
        return rows2;
      }
      const cc = Cache.raw('heat:hk');
      if (cc) { state.heatItems.hk = cc.val; state.heatVia.hk = 'cache'; state.heatCachedAt.hk = cc.at; }
    }
    return state.heatItems.hk;
  }

  /* ---- 美股宽度（东财美股全市场 m:105,106,107 ≈ 1.38 万只，全量抓避免排序偏差）----
     与加密宽度同构的独立卡片；无涨跌停概念，不展示 limit 口径。缓存 5 分钟。
     同一份行数据也供"美股热力图"使用（按市值取 Top 500 后画）。 */
  /* 东财 clist 全市场接口被拒时的备源（2026-11-21 实测：clist 被东财 IP+接口级
     限流拒连，ulist/主站正常——A 股热力图有腾讯精选兜底，美股此前没有备源导致
     热力图长期空态）。标普500+纳指100+道指30 成分（US_INDEXES，去重 ≈ 580 只）
     走腾讯批量报价（getQuotes 内部 60/批分块），市值字段可用 → 面积=市值照常；
     industry 给指数归属（分组比「其他」有意义）。与全市场 Top 500 高度重合。 */
  async function usRowsFromTencent() {
    const idx = window.US_INDEXES;
    if (!idx || !idx.LISTS) return [];
    const seen = new Set();
    const tickers = [];
    const groupOf = new Map();
    const add = (list, label) => {
      (idx.LISTS[list] || []).forEach(t => {
        const us = 'us' + String(t).trim().toUpperCase();
        if (seen.has(us)) return;
        seen.add(us);
        tickers.push(us);
        groupOf.set(us, label);
      });
    };
    add('sp500', '标普500');
    add('ndx100', '纳指100');
    add('dj30', '道指30');
    if (!tickers.length) return [];
    const quotes = await window.TencentSource.getQuotes(tickers).catch(() => []);
    const norm = window.U && window.U.normUsSymbol;
    return (quotes || []).filter(q => q && q.marketCap).map(q => {
      const t = (norm ? norm(String(q.symbol || '').replace(/^us/i, '')) : q.symbol) || '';
      return {
        code: t.replace(/^us/i, ''),
        symbol: t,                       // 腾讯备源行的规范终端 symbol（usAAPL），点详情不再依赖 secid
        name: q.name || q.symbol,
        secid: '',                       // 腾讯行无东财 secid：实时换色跳过（首拉价已是最新）
        market: 'us',
        price: q.price, changePct: q.changePct, change: q.change,
        volume: q.volume, amount: q.amount,
        marketCap: q.marketCap,
        industry: groupOf.get(String(q.symbol).toUpperCase()) || '美股',
      };
    }).filter(x => x.code && x.changePct !== null);
  }

  async function ensureUSRows() {
    if (state.heatItems.us && state.heatItems.us.length) return state.heatItems.us;
    const c = Cache.raw('heat:us');
    if (c && Date.now() - c.at < 300000) {
      state.heatItems.us = c.val; state.heatVia.us = 'cache'; state.heatCachedAt.us = c.at;
      return c.val;
    }
    let rows = [];
    let via = '';
    try {
      rows = await window.EastmoneySource.getFullMarket({
        fs: window.EastmoneySource.FS_US, maxCount: 13800, concurrency: 16,
      });
      if (rows.length) via = 'primary';
    } catch (e) { /* 东财拒连走备源 */ }
    if (!rows.length) {
      rows = await usRowsFromTencent();
      if (rows.length) via = 'tencent';
    }
    if (rows.length) {
      state.heatItems.us = rows; state.heatVia.us = via;
      if (via === 'primary') {
        state.heatUsQuotedAt = Date.now();   // 全市场刚抓完就是最新的：本轮跳过轻量报价，省 ~9 个批量请求
      }
      Cache.set('heat:us', rows);
    } else {
      const cc = Cache.raw('heat:us');
      if (cc) { state.heatItems.us = cc.val; state.heatVia.us = 'cache'; state.heatCachedAt.us = cc.at; }
    }
    return state.heatItems.us;
  }

  /* ---- 美股热力图的"实时换色"（2026-10-29）----
     全市场 139 页只在首拉/缓存过期时做（ensureUSRows，5 分钟会话缓存）；
     之后每跳调度（30s）只对"当前画出来的块"批量拉报价（ulist 一次 60 个 secid），
     把涨跌幅刷进同一批行——调度器随后的 updatePct 只换色不重排，与 A股 同一语义。
     美东 04:00~20:00（盘前→盘后）之外闭市，刷了数字也不动，直接省掉这几十个请求。 */
  const _etFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  });
  function usQuoteWindowOpen(now) {
    try {
      const p = {};
      for (const part of _etFmt.formatToParts(now || new Date())) p[part.type] = part.value;
      if (p.weekday === 'Sat' || p.weekday === 'Sun') return false;
      const h = +p.hour;
      return h >= 4 && h < 20;   // 盘前 04:00 → 盘后 20:00（美东，含夏令时自动换算）
    } catch { return true; }     // 时区库异常：宁可多刷，不能不刷
  }

  async function refreshUSHeatQuotes() {
    const rows = state.heatItems.us || [];
    if (!rows.length || !window.EastmoneySource) return;
    if (Date.now() - (state.heatUsQuotedAt || 0) < 45000) return;   // 调度 30s 一跳，45s 节流防重入
    state.heatUsQuotedAt = Date.now();   // 先落时间戳再请求：失败也节流，别让 30s 一跳把限流打实
    if (!usQuoteWindowOpen()) return;
    let sub = applyBandFilter(rows);
    sub = applyHeatUsIndex(sub);
    if (!usIndexActive()) {
      sub = sub.slice().sort((a, b) => (b.marketCap || 0) - (a.marketCap || 0)).slice(0, 500);
    }
    const secids = sub.map(r => r.secid).filter(Boolean);
    const bySecid = {};
    rows.forEach(r => { if (r.secid) bySecid[r.secid] = r; });
    for (let i = 0; i < secids.length; i += 60) {
      const quotes = await window.EastmoneySource.getQuotes(secids.slice(i, i + 60));
      quotes.forEach(q => {
        const row = bySecid[q.secid];
        if (!row || q.price === null || q.price === undefined) return;
        if (q.changePct !== null && q.changePct !== undefined) row.changePct = q.changePct;
        row.price = q.price;
        if (q.change !== null && q.change !== undefined) row.change = q.change;
        if (q.prevClose !== null && q.prevClose !== undefined) row.prevClose = q.prevClose;
      });
    }
  }

  async function loadHeatUS() {
    await ensureUSRows();
    await refreshUSHeatQuotes();
  }

  function renderMoodUS(rows) {
    const box = el.moodUS;
    if (!box) return;
    const valid = (rows || []).filter(r => r.changePct !== null && r.changePct !== undefined && !isNaN(r.changePct));
    if (!valid.length) {
      box.innerHTML = '';
      return;
    }
    const up = valid.filter(r => r.changePct > 0).length;
    const down = valid.filter(r => r.changePct < 0).length;
    const decisive = up + down;
    const score = decisive ? (up / decisive) * 100 : null;
    const avg = valid.reduce((s2, r) => s2 + r.changePct, 0) / valid.length;
    const band = window.Breadth.scoreBand(score);
    const cls = pctClass(avg);
    const maxAbs = Math.max(...valid.map(r => Math.abs(r.changePct)), 0.0001);
    const movers = valid.slice().sort((a, b) => b.changePct - a.changePct);
    const heat = (v) => Math.min(1, Math.abs(v) / maxAbs).toFixed(3);
    box.innerHTML = `<div class="section-head">
        <h2 class="section-title">美股宽度</h2>
        <span class="sec-line"></span>
        <span class="section-sub">${valid.length} 只 · NYSE/NASDAQ/AMEX 全市场 · 东财 · 缓存 5 分钟</span>
      </div>
      <div class="mood-top">
        <div class="thermo-card">
          <div class="thermo-label">美股情绪指数</div>
          <div class="thermo-score num">${score === null ? '--' : Math.round(score)}</div>
          <div class="thermo-band ${band.cls}">${band.label} · 上涨占比 ${score === null ? '--' : score.toFixed(1) + '%'}</div>
          <div class="thermo-track" aria-hidden="true"><span class="thermo-fill" style="transform:scaleX(${(score / 100).toFixed(4)})"></span></div>
          <div class="thermo-scale" aria-hidden="true"><span>0 恐慌</span><span>50</span><span>100 亢奋</span></div>
          <div class="thermo-note">上涨家数 ÷ (上涨 + 下跌) × 100，剔除平盘；无涨跌停概念</div>
        </div>
        <div class="breadth-grid">
          <div class="bd-cell"><div class="bd-label">上涨 / 下跌</div>
            <div class="bd-value num"><span class="up">${up}</span> / <span class="down">${down}</span></div>
            <div class="bd-sub num">平盘 ${valid.length - up - down}</div></div>
          <div class="bd-cell"><div class="bd-label">涨幅王</div>
            <div class="bd-value num ${pctClass(movers[0].changePct)}">${escapeHTML(movers[0].name)}</div>
            <div class="bd-sub num">${fmtPct(movers[0].changePct)} · 热度 ${heat(movers[0].changePct)}</div></div>
          <div class="bd-cell"><div class="bd-label">跌幅王</div>
            <div class="bd-value num ${pctClass(movers[movers.length - 1].changePct)}">${escapeHTML(movers[movers.length - 1].name)}</div>
            <div class="bd-sub num">${fmtPct(movers[movers.length - 1].changePct)} · 热度 ${heat(movers[movers.length - 1].changePct)}</div></div>
          <div class="bd-cell"><div class="bd-label">平均涨跌</div>
            <div class="bd-value num ${cls}">${fmtPct(avg)}</div>
            <div class="bd-sub num">全市场口径</div></div>
        </div>
      </div>`;
    mountUsAltMood();
  }

  function mountUsAltMood() {
    const host = document.getElementById('usAltMood');
    if (!host || !window.AltIndicesSource || typeof window.AltIndicesSource.getAll !== 'function') return;
    window.AltIndicesSource.getAll().then((d) => {
      if (!host.isConnected || !d || !d.sentiment || !d.sentiment.cnnFng) return;
      const AS = window.AltIndicesSource;
      const f = d.sentiment.cnnFng;
      const b = AS.scoreBand(f.score);
      const subs = Array.isArray(f.subIndicators) ? f.subIndicators : [];
      const cmp = [
        f.previousClose != null ? '昨收 ' + f.previousClose : '',
        f.previous1Week != null ? '1周 ' + f.previous1Week : '',
        f.previous1Month != null ? '1月 ' + f.previous1Month : '',
        f.previous1Year != null ? '1年 ' + f.previous1Year : '',
      ].filter(Boolean).join(' · ');
      host.innerHTML = `<div class="alt-card alt-card-wide">
        <div class="alt-card-head">
          <span class="alt-card-k"><span title="CNN 综合动量、宽度、期权、VIX、信用利差与避险需求的 0–100 情绪读数" tabindex="0">CNN 美股恐慌与贪婪指数</span></span>
          <span class="alt-badge is-${b.tone}">${escapeHTML(b.label)} · ${escapeHTML(String(f.score))}</span>
        </div>
        ${AS.renderGaugeBar(f.score, b.tone)}
        <div class="alt-card-meta num">${escapeHTML(cmp)}${f.asof ? ' · ' + escapeHTML(f.asof.slice(0, 10)) : ''}</div>
        ${subs.length ? `<div class="alt-sub-grid">${subs.map((s) => {
          const sb = AS.scoreBand(s.score);
          return `<div class="alt-sub-item"><span class="alt-sub-k">${escapeHTML(s.label)}</span><span class="num alt-sub-v is-${sb.tone}">${escapeHTML(String(s.score))} · ${escapeHTML(s.ratingZh || sb.label)}</span></div>`;
        }).join('')}</div>` : ''}
      </div>`;
      host.hidden = false;
    }).catch(() => {});
  }

  /* 宽度/情绪面板的 DOM 骨架（只建一次）。
     原来每次 renderMood 都 innerHTML 重建整块（4 格 + 7 列 ≈ 45 个节点），两个后果：
     ① 每 10 秒销毁重建一遍节点，.dist-bar 的 scaleY 过渡因为节点是新建的而**永远不播放**
        （看着像"数据在跳"而不是"柱子在长"）；
     ② 10 秒一次的全量 DOM 重建，在 A股 tab 上是纯浪费。
     现在：骨架建一次，之后只改 textContent / transform —— 与卡片墙 patchCards 同一思路。 */
  let moodSkeleton = null;

  function buildMoodSkeleton() {
    el.breadthGrid.innerHTML = '<div class="bd-cell"><div class="bd-label"></div><div class="bd-value num"></div><div class="bd-sub num"></div></div>'.repeat(4);
    el.distWrap.innerHTML = '<div class="dist-col"><div class="dist-count num"></div><div class="dist-bar-area"><span class="dist-bar"></span></div><div class="dist-label"></div></div>'.repeat(7);
    moodSkeleton = {
      cells: Array.prototype.map.call(el.breadthGrid.querySelectorAll('.bd-cell'), c => ({
        label: c.querySelector('.bd-label'), value: c.querySelector('.bd-value'), sub: c.querySelector('.bd-sub'),
      })),
      cols: Array.prototype.map.call(el.distWrap.querySelectorAll('.dist-col'), c => ({
        root: c, count: c.querySelector('.dist-count'),
        bar: c.querySelector('.dist-bar'), label: c.querySelector('.dist-label'),
      })),
    };
  }

  function renderMood() {
    const b = state.breadth;
    if (!b || !b.total) {
      el.moodSub.textContent = '数据源暂不可用，稍后自动重试';
      el.breadthGrid.innerHTML = '<div class="empty">暂无市场宽度数据</div>';
      el.distWrap.innerHTML = '';
      moodSkeleton = null;
      if (window.MacroLabView) window.MacroLabView.refresh();
      return;
    }
    // 情绪页数据来自 A 股全市场（cn），读 cn 槽位，不被加密热力图的加载状态污染
    const cnVia = state.heatVia.cn;
    const viaTxt = cnVia === 'cache' ? '缓存 · ' + fmtTime(state.heatCachedAt.cn)
      : cnVia === 'backup' ? '备用源'
      : cnVia === 'recent' ? '主源 · ' + fmtAgo(state.heatFetchedAt)
      : '东方财富全市场';
    el.moodSub.textContent = `${b.total} 只 A 股 · ${viaTxt} · 每 ${window.Store.settings.get().refresh}s 刷新`;

    // 温度计（"上涨占比"与情绪指数同口径：up/(up+down)，剔除平盘，避免同屏两个口径）
    const band = window.Breadth.scoreBand(b.score);
    animateScore(b.score);
    el.moodBand.textContent = band.label + (b.score === null ? '' : ` · 上涨占比 ${b.score.toFixed(1)}%`);
    el.moodBand.className = 'thermo-band ' + band.cls;
    el.moodFill.style.transform = `scaleX(${b.score === null ? 0 : (b.score / 100).toFixed(4)})`;

    // 宽度指标
    const cells = [
      { label: '上涨 / 下跌', value: `<span class="up">${b.up}</span> / <span class="down">${b.down}</span>`, sub: `平盘 ${b.flat}` },
      { label: '涨停 / 跌停', value: `<span class="up">${b.limitUp}</span> / <span class="down">${b.limitDown}</span>`, sub: '含 ST 与 20% 板' },
      { label: '平均涨跌幅', value: `<span class="${pctClass(b.avgPct)}">${fmtPct(b.avgPct)}</span>`, sub: `中位数 ${fmtPct(b.medianPct)}` },
      { label: '两市成交额', value: b.amount ? (b.amount >= 1e12 ? fmt(b.amount / 1e12, 2) + ' 万亿' : fmtVol(b.amount)) : '--', sub: b.amount ? '沪深京合计' : '该源未返回成交额' },
    ];
    if (!moodSkeleton) buildMoodSkeleton();
    cells.forEach((c, i) => {
      const t = moodSkeleton.cells[i];
      if (!t) return;
      t.label.textContent = c.label;
      t.value.innerHTML = c.value;      // 值里带 <span class="up/down">，只换这一个小叶子
      t.sub.textContent = c.sub;
    });

    // 七段分布
    const maxRatio = Math.max(...b.dist.map(d => d.ratio), 0.0001);
    el.distSub.textContent = `七段合计 ${b.dist.reduce((s, d) => s + d.count, 0)} 只`;
    b.dist.forEach((d, i) => {
      const t = moodSkeleton.cols[i];
      if (!t) return;
      const h = (d.ratio / maxRatio).toFixed(3);
      const color = d.dir === 'up' ? 'var(--up)' : d.dir === 'down' ? 'var(--down)' : 'var(--text-tertiary)';
      t.count.textContent = d.count;
      t.label.textContent = d.label;
      t.bar.style.transform = `scaleY(${h})`;
      t.bar.style.background = color;
      t.root.title = `${d.label}：${d.count} 只（${(d.ratio * 100).toFixed(1)}%）`;
    });

    renderMoodSpark();
    if (window.MacroLabView) window.MacroLabView.refresh();
  }

  // 情绪走势 sparkline：手写 SVG 折线（不引新库），数据来自本机逐日快照
  function renderMoodSpark() {
    const box = el.moodSpark;
    if (!box) return;
    const hist = state.breadthHist || window.Store.get('breadthHist', []);
    const { pts, norm } = window.Breadth.sparkPoints(hist, 30);
    if (norm.length < 2) {
      box.innerHTML = `<div class="spark-empty">情绪走势需积累 ≥2 个交易日的本机快照（当前 ${pts.filter(v => v !== null).length} 天），每天打开看板会自动记录</div>`;
      return;
    }
    const W = 100, H = 32, PAD = 2;
    const step = (W - PAD * 2) / (norm.length - 1);
    const y = (v) => PAD + (1 - v) * (H - PAD * 2);
    let d = '';
    let started = false;
    norm.forEach((v, i) => {
      if (v === null) { started = false; return; }   // 缺日断线，不硬连
      d += (started ? ' L' : ' M') + (PAD + i * step).toFixed(1) + ',' + y(v).toFixed(1);
      started = true;
    });
    const validPts = pts.filter(v => v !== null);
    const first = validPts[0], last = validPts[validPts.length - 1];   // 末点可能是 null（脏数据），直接取会 TypeError
    const rising = last >= first;
    const col = rising ? 'var(--up)' : 'var(--down)';
    box.innerHTML = `<div class="spark-head">
        <span class="spark-title">近 ${norm.length} 日情绪走势</span>
        <span class="spark-range num">${first.toFixed(0)} → <b class="${pctClass(last - first)}">${last.toFixed(0)}</b>
        <span class="ws-dim">（本机记录 · ${rising ? '回暖' : '转冷'}）</span></span>
      </div>
      <svg class="spark-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img"
        aria-label="最近 ${norm.length} 日情绪指数走势，从 ${first.toFixed(0)} 到 ${last.toFixed(0)}">
        <line x1="${PAD}" y1="${y(0.5)}" x2="${W - PAD}" y2="${y(0.5)}" class="spark-mid"></line>
        <path d="${d}" fill="none" stroke="${col}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"></path>
      </svg>`;
  }

  // 情绪指数 count-up（rAF 驱动，reduce-motion 下直接给终值）
  function animateScore(score) {
    const node = el.moodScore;
    if (score === null || score === undefined || isNaN(score)) { node.textContent = '--'; return; }
    const target = Math.round(score);
    const from = parseInt(node.textContent, 10);
    const start = Number.isFinite(from) ? from : 0;
    // 先写终值：rAF 在后台标签页/隐藏视图里可能永远不触发，
    // 数值正确性不能依赖动画是否跑起来（原实现此时会一直停在 "--"）。
    node.textContent = String(target);
    if (reduceMotion() || start === target) return;
    const t0 = performance.now();
    const dur = 600;
    const step = (now) => {
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      node.textContent = String(Math.round(start + (target - start) * eased));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /* ==================== 详情页上下文匹配（S2：产业链 + 标的百科） ====================
     纯匹配逻辑抽成 window.AppMatch（vm 单测直测，_test/sprint2-detail.test.mjs），
     app.js 只负责消费。不新发请求：产业链定义来自 js/data/industry-chains.js
     （window.INDUSTRY_CHAINS，chains[].links[].stocks[].symbol，腾讯格式 sh/sz/hk/us+码），
     百科清单来自 js/data/academy-assets.js（window.AcademyAssets.symbols，终端符号裸字符串数组，
     由 _scripts/collect-academy-terms.mjs 自动同步——不在表里的点过去是半空页，不给链接）。 */
  window.AppMatch = (() => {
    /* 统一归一：美股双侧过 U.normUsSymbol（裸 AAPL 与 usAAPL 归一形态），其余小写原样。 */
    function canonSymbol(s) {
      const t = String(s == null ? '' : s).trim();
      if (!t) return '';
      const norm = (typeof window !== 'undefined' && window.U && window.U.normUsSymbol)
        ? window.U.normUsSymbol(t) : '';
      return (norm || t).toLowerCase();
    }
    /* 一个 symbol 的全部可匹配键：规范形 + 裸码别名（sh/sz/bj/hk 前缀剥掉、
       us 剥前缀、EM:116.xxxxx ↔ hkxxxxx）。索引侧与查询侧共用，保证两侧对得上。 */
    function aliasKeys(s) {
      const keys = [];
      const push = (v) => { if (v && keys.indexOf(v) < 0) keys.push(v); };
      const canon = canonSymbol(s);
      if (!canon) return keys;
      push(canon);
      /* A 股 1 位市场码（EM:0/1 + 6 位，搜索直达详情的 secid 形态）：em 三码
         正则不覆盖该形态，字符串解析兜住（sh600111 / sz000333 → 裸 6 位键）。 */
      if (canon.indexOf('em:') === 0) {
        const rest = canon.slice(3);
        const dot = rest.indexOf('.');
        if (dot === 1 && rest.length === 8 && /^\d{6}/.test(rest.slice(2))) {
          const mkt1 = rest.slice(0, 1);
          const code6 = rest.slice(2);
          push((mkt1 === '0' ? 'sz' : mkt1 === '1' ? 'sh' : '') + code6);
        }
      }
      const pre = /^(sh|sz|bj|hk)(\d{5,6})$/.exec(canon);
      if (pre) push(pre[2]);                       // 裸 A股 6 位 / 港股 5 位
      const um = /^us([a-z0-9._\-]+)$/.exec(canon);
      if (um) push(um[1]);                         // 裸美股 ticker
      const em = /^em:(\d{3})\.(.+)$/.exec(canon);
      if (em) {                                    // 东财 secid 形态的详情目标（南向港股、美股、A 股搜索直达等）
        const mkt = em[1];
        const code6 = em[2];
        if (mkt === '116') { push('hk' + code6); }
        else if (mkt === '0' && code6.length === 6 && /^\d{6}/.test(code6)) { push('sz' + code6); }
        else if (mkt === '1' && code6.length === 6 && /^\d{6}/.test(code6)) { push('sh' + code6); }
        if (em[1] === '105' || em[1] === '106' || em[1] === '107') { push('us' + em[2]); }
      }
      return keys;
    }
    /* 产业链索引：symbol 键 → { chainId, chainName, linkName, stockName, stockSymbol }。
       同键冲突时保留先出现的链条（确定性）。 */
    function chainIndex(chains) {
      const map = new Map();
      (chains || []).forEach(c => {
        (c && c.links || []).forEach(l => {
          (l && l.stocks || []).forEach(st => {
            if (!st || !st.symbol) return;
            aliasKeys(st.symbol).forEach(k => {
              if (!map.has(k)) map.set(k, {
                chainId: c.id, chainName: c.name,
                linkName: l.name, stockName: st.name || '', stockSymbol: st.symbol,
              });
            });
          });
        });
      });
      return map;
    }
    /* symbol → 命中的产业链环节；未命中返回 null。 */
    function matchChain(symbol, chains) {
      const src = chains || (typeof window !== 'undefined' ? window.INDUSTRY_CHAINS : null);
      if (!src || !src.length) return null;
      const map = chainIndex(src);
      const keys = aliasKeys(symbol);
      for (let i = 0; i < keys.length; i++) {
        if (map.has(keys[i])) return map.get(keys[i]);
      }
      return null;
    }
    /* symbol → 科普站标的百科页链接；不在 AcademyAssets.symbols 里（假入口）返回 null。 */
    function assetHref(symbol, assets) {
      const src = assets || (typeof window !== 'undefined' ? window.AcademyAssets : null);
      const list = src && Array.isArray(src.symbols) ? src.symbols : [];
      if (!list.length) return null;
      const keys = aliasKeys(symbol);
      if (!keys.length) return null;
      const set = new Set();
      list.forEach(s => aliasKeys(s).forEach(k => set.add(k)));
      for (let i = 0; i < keys.length; i++) {
        if (!set.has(keys[i])) continue;
        const entry = list.find(s => aliasKeys(s).indexOf(keys[i]) >= 0) || keys[i];
        return 'academy/#/assets/' + encodeURIComponent(entry)
          + '?from=lens&sym=' + encodeURIComponent(String(symbol || ''));
      }
      return null;
    }
    return { canonSymbol, aliasKeys, chainIndex, matchChain, assetHref };
  })();

  /* ---- 详情页上下文挂载：产业链胶囊（detailStats 之前）+ 白话百科链接（detailGloss 旁）----
     每次都先摘掉上一标的的残留再按当前 symbol 重建（sibling 节点不随 innerHTML 清空，
     不摘会残留到下一个标的）。纯匹配在 window.AppMatch，这里只做 DOM。 */
  function mountDetailContext(t) {
    if (!t || !el.detailStats || !el.detailStats.parentNode) return;
    document.querySelectorAll('#view-detail .detail-context, #view-detail .detail-asset-link')
      .forEach(n => n.remove());
    const am = window.AppMatch;
    if (!am) return;
    // a. 产业链命中 → 「所属产业链」胶囊：点击进产业链页（最小实现：setTab('chain')，
    //    链内定位交给 chain 视图自己的渲染与展开逻辑）。
    const hit = am.matchChain(t.symbol);
    if (hit) {
      const wrap = document.createElement('div');
      wrap.className = 'detail-context';
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'pill chain-pill';
      pill.textContent = hit.chainName + ' · ' + hit.linkName;
      pill.title = '所属产业链（' + hit.chainName + '）：本环节成员含「' + hit.stockName + '」。点击进入产业链页查看全链（人工维护清单）';
      pill.setAttribute('aria-label', '所属产业链：' + hit.chainName + '，环节 ' + hit.linkName);
      pill.addEventListener('click', () => setTab('chain'));
      wrap.appendChild(pill);
      el.detailStats.parentNode.insertBefore(wrap, el.detailStats);
    }
    // b. 标的百科命中 → 「白话标的百科 ↗」：与 detailGloss 的词条解释不同页（assets/ id 页），
    //    只给真的采到月线序列的标的（AcademyAssets 同步清单），设置里关掉科普站就一起关。
    const acadOn = window.Store.settings.get().academy !== false;
    const href = acadOn ? am.assetHref(t.symbol) : null;
    if (href && el.detailGloss && el.detailGloss.parentNode) {
      const a = document.createElement('a');
      a.className = 'detail-gloss detail-asset-link';
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = '白话标的百科 ↗';
      a.title = '去「白话金融 OpenFin Academy」看这只标的的百科页（带真实月线数据卡）';
      el.detailGloss.parentNode.insertBefore(a, el.detailGloss.nextSibling);
    }
  }

  /* 同步详情页顶栏「在白话金融里看解释 / 查」链接：关闭时也填充有效 href，重新开启即可点击 */
  function syncDetailGloss(target) {
    if (!el.detailGloss || !target) return;
    const gt = window.AcademyGloss
      ? window.AcademyGloss.targetFor(target.symbol, target.name || '')
      : null;
    const acadOn = window.Store.settings.get().academy !== false;
    if (gt) {
      el.detailGloss.href = gt.href + '?from=lens&sym=' + encodeURIComponent(target.symbol);
      el.detailGloss.textContent = gt.kind === 'search' ? '在白话金融里查 ↗' : '在白话金融里看解释 ↗';
      el.detailGloss.title = '去「白话金融 OpenFin Academy」把这个词讲清楚';
      el.detailGloss.hidden = !acadOn;
    } else {
      el.detailGloss.hidden = true;
      el.detailGloss.removeAttribute('href');
    }
  }

  /* ==================== 技术面板块（替换原"大师视角"） ==================== */

  /* ---- 详情页财报摘要（A 股静态快照）：按需读 data/financials.json（约 33KB，成功一次后内存缓存）----
     只在有快照的 A 股详情出现；数据缺失/请求失败时安静留空，不占位、不编造。 */
  let finViewCache = null;
  let finViewPromise = null;
  function ensureFinView() {
    if (finViewCache) return Promise.resolve(finViewCache);
    if (!finViewPromise) {
      finViewPromise = fetch('data/financials.json', { cache: 'no-store' })
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(j => {
          if (!j || j.schemaVersion !== 1 || !j.symbols) throw new Error('财报快照格式不符');
          finViewCache = j;
          return j;
        })
        .catch(() => { finViewPromise = null; return null; });
    }
    return finViewPromise;
  }
  /* 三表快照（约 100KB）：只在用户点开「利润表 / 资产负债表 / 现金流量表」页签时才拉，成功一次内存缓存；
     失败返回 null（页签内安静提示，不占位、不编造）。 */
  let finStmtsCache = null;
  let finStmtsPromise = null;
  function ensureFinStatements() {
    if (finStmtsCache) return Promise.resolve(finStmtsCache);
    if (!finStmtsPromise) {
      finStmtsPromise = fetch('data/financials-statements.json', { cache: 'no-store' })
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(j => {
          if (!j || j.schemaVersion !== 1 || !j.symbols) throw new Error('三表快照格式不符');
          finStmtsCache = j;
          return j;
        })
        .catch(() => { finStmtsPromise = null; return null; });
    }
    return finStmtsPromise;
  }
  /* 三表展示白名单（与 _scripts/collect-financials.mjs 的 STATEMENT_LINES 对齐，round6.test 双向核对）：
     [字段, 中文名, 单位]。单位只决定格式化：money=元→亿/万，pct=百分比，eps=每股元。 */
  const FIN_STMT_LINES = {
    income: [
      ['totalRevenue', '营业总收入', 'money'],
      ['revenue', '营业收入', 'money'],
      ['operatingCost', '营业成本', 'money'],
      ['sellingExpense', '销售费用', 'money'],
      ['adminExpense', '管理费用', 'money'],
      ['researchExpense', '研发费用', 'money'],
      ['financeExpense', '财务费用', 'money'],
      ['operatingProfit', '营业利润', 'money'],
      ['totalProfit', '利润总额', 'money'],
      ['netProfit', '净利润', 'money'],
      ['parentNetProfit', '归母净利润', 'money'],
      ['deductedNetProfit', '扣非净利润', 'money'],
      ['basicEps', '基本每股收益', 'eps'],
    ],
    balance: [
      ['totalAssets', '资产总计', 'money'],
      ['totalLiabilities', '负债合计', 'money'],
      ['totalEquity', '所有者权益合计', 'money'],
      ['parentEquity', '归母股东权益', 'money'],
      ['currentAssets', '流动资产合计', 'money'],
      ['currentLiabilities', '流动负债合计', 'money'],
      ['cash', '货币资金', 'money'],
      ['accountsReceivable', '应收账款', 'money'],
      ['inventory', '存货', 'money'],
      ['fixedAssets', '固定资产', 'money'],
      ['goodwill', '商誉', 'money'],
      ['debtRatio', '资产负债率', 'pct'],
    ],
    cashflow: [
      ['salesCash', '销售商品收到的现金', 'money'],
      ['operatingNetCash', '经营活动现金流净额', 'money'],
      ['investingNetCash', '投资活动现金流净额', 'money'],
      ['financingNetCash', '筹资活动现金流净额', 'money'],
      ['capex', '购建固定资产等支付', 'money'],
      ['freeCashFlow', '自由现金流', 'money'],
      ['cashNetIncrease', '现金及等价物净增加', 'money'],
      ['cashEnd', '期末现金及等价物', 'money'],
    ],
  };
  const FIN_STMT_TITLE = { income: '利润表', balance: '资产负债表', cashflow: '现金流量表' };
  /* 资金流轻量视图（data/moneyflow.json，约 40KB，28 只 A 股 × 最近 10 个交易日）：
     仅 A 股详情「资金流」页签按需/空闲预取；成功一次内存缓存，失败安静回退。 */
  let moneyFlowCache = null;
  let moneyFlowPromise = null;
  function ensureMoneyFlow() {
    if (moneyFlowCache) return Promise.resolve(moneyFlowCache);
    if (!moneyFlowPromise) {
      moneyFlowPromise = fetch('data/moneyflow.json', { cache: 'no-store' })
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(j => {
          if (!j || j.schemaVersion !== 1 || !j.symbols) throw new Error('资金流快照格式不符');
          moneyFlowCache = j;
          return j;
        })
        .catch(() => { moneyFlowPromise = null; return null; });
    }
    return moneyFlowPromise;
  }
  function finMoneyFlowPaneHTML(key, data) {
    const rec = data && data.symbols ? data.symbols[key] : null;
    const rows = rec && Array.isArray(rec.rows) ? rec.rows.filter(r => r && r.date) : [];
    if (!rows.length) return '<div class="fin-wait">该标的暂无资金流快照。</div>';
    const num = (v) => (v === null || v === undefined || !isFinite(v)) ? null : Number(v);
    const netSum = rows.reduce((s, r) => s + (num(r.mainNet) || 0), 0);
    const pos = rows.filter(r => (num(r.mainNet) || 0) > 0).length;
    const latest = rows[rows.length - 1];
    const yi = (v) => { const n = num(v); return n === null ? '--' : (n > 0 ? '+' : '') + (n / 1e8).toFixed(2) + ' 亿'; };
    const pct = (v) => { const n = num(v); return n === null ? '--' : (n > 0 ? '+' : '') + n.toFixed(2) + '%'; };
    const sumTxt = '近 ' + rows.length + ' 个交易日主力净流入合计 ' + yi(netSum)
      + ' · 净流入 ' + pos + ' 天 / 净流出 ' + (rows.length - pos) + ' 天'
      + ' · 最新 ' + String(latest.date || '').slice(5) + ' ' + yi(latest.mainNet) + '（净占比 ' + pct(latest.mainPct) + '）';
    const head = '<thead><tr><th scope="col">日期</th><th scope="col">收盘</th><th scope="col">涨跌幅</th>'
      + '<th scope="col">主力净流入</th><th scope="col">主力净占比</th><th scope="col">超大单净流入</th><th scope="col">大单净流入</th></tr></thead>';
    const body = rows.slice().reverse().map(r =>
      '<tr><th scope="row">' + escapeHTML(String(r.date || '').slice(5)) + '</th>'
      + '<td>' + (num(r.close) === null ? '--' : num(r.close).toFixed(2)) + '</td>'
      + '<td>' + finPct(num(r.changePct)) + '</td>'
      + '<td>' + yi(r.mainNet) + '</td><td>' + pct(r.mainPct) + '</td>'
      + '<td>' + yi(r.superLargeNet) + '</td><td>' + yi(r.largeNet) + '</td></tr>').join('');
    return '<p class="tech-hint fin-flow-sum">' + escapeHTML(sumTxt) + '</p>'
      + '<div class="fin-table-wrap"><table class="fin-table fin-flow-table">' + head + '<tbody>' + body + '</tbody></table></div>'
      + '<p class="tech-hint">按成交单金额分类统计（正=净流入，负=净流出），不代表真实交易者身份 · 公开行情静态快照 · 只陈述事实，不构成投资建议</p>';
  }
  function finStmtFmt(v, kind) {
    if (v === null || v === undefined || !isFinite(v)) return '--';
    const n = Number(v);
    if (kind === 'pct') return n.toFixed(2) + '%';
    if (kind === 'eps') return Math.abs(n) >= 10 ? n.toFixed(2) : n.toFixed(3);
    const abs = Math.abs(n);
    if (abs >= 1e8) return (n / 1e8).toFixed(2) + ' 亿';
    if (abs >= 1e4) return (n / 1e4).toFixed(0) + ' 万';
    return n.toFixed(2);
  }
  function finStatementPaneHTML(key, data, which) {
    const rec = data && data.symbols ? data.symbols[key] : null;
    const periods = rec && Array.isArray(rec.periods) ? rec.periods.slice(0, 4) : [];
    const title = FIN_STMT_TITLE[which] || '三表';
    if (!periods.length) return '<div class="fin-wait">该标的暂无' + title + '快照。</div>';
    const lines = FIN_STMT_LINES[which] || [];
    const head = '<thead><tr><th scope="col">科目</th>'
      + periods.map(p => '<th scope="col">' + escapeHTML(p.reportName || String(p.reportDate || '').slice(0, 7)) + '</th>').join('')
      + '</tr></thead>';
    const body = lines.map(([field, label, kind]) => '<tr><th scope="row">' + escapeHTML(label) + '</th>'
      + periods.map(p => '<td>' + finStmtFmt(p[which] ? p[which][field] : null, kind) + '</td>').join('') + '</tr>').join('');
    return '<div class="fin-table-wrap"><table class="fin-table">' + head + '<tbody>' + body + '</tbody></table></div>'
      + '<p class="tech-hint">' + escapeHTML(periods[0].reportName || '') + ' 为报告期累计口径 · 公开披露静态快照 · 金额折亿/万 · 缺失为 --</p>';
  }
  const finYi = (v) => (v === null || v === undefined || !isFinite(v)) ? '--'
    : (Math.abs(v) >= 1e8 ? (v / 1e8).toFixed(2) + ' 亿' : (v / 1e4).toFixed(0) + ' 万');
  const finPct = (v) => (v === null || v === undefined || !isFinite(v)) ? '--'
    : (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%';
  const finRatio = (v) => (v === null || v === undefined || !isFinite(v)) ? '--' : Number(v).toFixed(2) + '%';
  const FIN_GLOSS = {
    '营业总收入': 'revenue', '归母净利润': 'net-profit', '净资产收益率': 'roe',
    '毛利率': 'gross-margin', '净利率': 'net-margin', '资产负债率': 'debt-ratio',
    '总市值': 'market-cap', '流通市值': 'float-market-cap',
    '市盈率（TTM）': 'pe-ratio', '市净率': 'pb-ratio', '换手率': 'turnover-rate',
    '股息率': 'dividend-yield', '自由现金流': 'free-cash-flow',
  };
  function finKpi(label, value, sub) {
    const gid = FIN_GLOSS[label];
    const lblHtml = gid
      ? `<span data-gloss="${gid}" tabindex="0">${escapeHTML(label)}</span>`
      : escapeHTML(label);
    return '<div class="bd-cell"><div class="bd-label">' + lblHtml + '</div>'
      + '<div class="bd-value"><span>' + escapeHTML(value) + '</span></div>'
      + '<div class="bd-sub">' + escapeHTML(sub || '') + '</div></div>';
  }
  function financialBlockHTML(name, rec) {
    const m = rec && rec.latest;
    if (!m || !m.reportDate) return '';
    const kpis = [
      finKpi('营业总收入', finYi(m.revenue), '同比 ' + finPct(m.revenueYoY)),
      finKpi('归母净利润', finYi(m.netProfit), '同比 ' + finPct(m.netProfitYoY)),
      finKpi('净资产收益率', finRatio(m.roe), 'ROE · 报告期累计'),
      finKpi('毛利率', finRatio(m.grossMargin), '销售毛利率'),
      finKpi('净利率', finRatio(m.netMargin), '销售净利率'),
      finKpi('资产负债率', finRatio(m.debtRatio), '总负债 / 总资产'),
    ].join('');
    const hist = Array.isArray(rec.history) ? rec.history.filter(h => h && h.reportDate) : [];
    const histTxt = hist.length > 1
      ? '<p class="tech-hint">近 ' + hist.length + ' 期营收同比：' + hist.map(h =>
        escapeHTML(String(h.reportDate).slice(0, 7) + ' ' + finPct(h.revenueYoY))).join(' · ') + '</p>'
      : '';
    const tabs = [['kpi', '关键指标']].concat(Object.keys(FIN_STMT_TITLE).map(k => [k, FIN_STMT_TITLE[k]]), [['moneyflow', '资金流']])
      .map(([k, label], i) => '<button type="button" class="pill' + (i === 0 ? ' active' : '') + '" role="tab" id="fintab-' + k + '"'
        + ' aria-controls="finpane-' + k + '" data-fintab="' + k + '" tabindex="' + (i === 0 ? '0' : '-1')
        + '" aria-selected="' + (i === 0 ? 'true' : 'false') + '">' + label + '</button>').join('');
    const stmtPanes = Object.keys(FIN_STMT_TITLE).concat(['moneyflow']).map(k =>
      '<div class="fin-pane" data-finpane="' + k + '" id="finpane-' + k + '" role="tabpanel" aria-labelledby="fintab-' + k + '" hidden></div>').join('');
    return '<section class="fin-block" aria-label="财报摘要">'
      + '<div class="section-head"><h2 class="section-title">财报摘要 · 「' + escapeHTML(name || rec.name || '') + '」</h2>'
      + '<span class="section-sub">' + escapeHTML(m.reportDate + (m.reportName ? ' · ' + m.reportName : '')) + ' · 公开披露静态快照 · 只陈述事实</span></div>'
      + '<div class="fin-tabs" role="tablist" aria-label="财报口径切换">' + tabs + '</div>'
      + '<div class="fin-pane" data-finpane="kpi" id="finpane-kpi" role="tabpanel" aria-labelledby="fintab-kpi">'
      + '<div class="breadth-grid tech-kpi">' + kpis + '</div>'
      + histTxt
      + '</div>'
      + stmtPanes
      + '</section>';
  }
  /* 三表页签切换：关键指标默认已在 DOM 里；首次点开某张表时才去拉 statements 快照（约 100KB）。 */
  async function switchFinTab(btn) {
    const host = btn.closest ? btn.closest('.fin-block') : null;
    if (!host) return;
    const which = btn.getAttribute('data-fintab') || 'kpi';
    host.querySelectorAll('[data-fintab]').forEach(b => {
      const on = b === btn;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      b.setAttribute('tabindex', on ? '0' : '-1');   // roving tabindex：Tab 只停在当前页签，左右键在组内切换
    });
    host.querySelectorAll('[data-finpane]').forEach(p => { p.hidden = p.getAttribute('data-finpane') !== which; });
    if (which === 'kpi') return;
    const pane = host.querySelector('[data-finpane="' + which + '"]');
    if (!pane || pane.getAttribute('data-ready') === '1') return;
    const t = state.detail;
    const key = finKeyOf(t);
    const label = which === 'moneyflow' ? '资金流' : (FIN_STMT_TITLE[which] || '三表');
    pane.innerHTML = '<div class="fin-wait">正在载入' + label + '快照…</div>';
    const data = which === 'moneyflow' ? await ensureMoneyFlow() : await ensureFinStatements();
    if (!host.isConnected || state.detail !== t) return;   // 等待期间已换标的/离开详情：丢弃
    if (!data) { pane.innerHTML = '<div class="fin-wait">' + label + '快照暂不可用，稍后重试。</div>'; return; }
    pane.innerHTML = which === 'moneyflow' ? finMoneyFlowPaneHTML(key, data) : finStatementPaneHTML(key, data, which);
    pane.setAttribute('data-ready', '1');
  }
  let finTabsBound = false;
  function bindFinTabs() {
    if (finTabsBound) return;
    const view = document.getElementById('view-detail');
    if (!view || !view.addEventListener) return;
    finTabsBound = true;
    view.addEventListener('click', (e) => {
      const tab = e.target && e.target.closest ? e.target.closest('[data-fintab]') : null;
      if (tab) switchFinTab(tab);
    });
    view.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
      const tab = e.target && e.target.closest ? e.target.closest('[data-fintab]') : null;
      const list = tab && tab.closest ? tab.closest('.fin-tabs') : null;
      if (!tab || !list) return;
      const tabs = Array.prototype.slice.call(list.querySelectorAll('[data-fintab]'));
      if (!tabs.length) return;
      const i = tabs.indexOf(tab);
      const next = e.key === 'ArrowLeft' ? (i - 1 + tabs.length) % tabs.length
        : e.key === 'ArrowRight' ? (i + 1) % tabs.length
        : e.key === 'Home' ? 0 : tabs.length - 1;
      e.preventDefault();
      tabs[next].focus();
      switchFinTab(tabs[next]);
    });
  }
  /* 把详情目标归一成财报快照键（sh/sz/bj + 6 位）。搜索直达详情的 A 股目标用东财 secid 形态
     （EM:1.600519 沪 / EM:0.000001 深），旧版只认 sh/sz/bj 前缀导致「搜茅台进详情看不到财报摘要」。
     非 A 股返回 ''（不拉、不占位）。 */
  function finKeyOf(t) {
    if (!t) return '';
    const k = String(t.symbol || '').toLowerCase();
    if (/^(sh|sz|bj)\d{6}$/.test(k)) return k;
    const m = /^em:([01])\.(\d{6})$/.exec(k);
    if (m) return (m[1] === '1' ? 'sh' : 'sz') + m[2];
    if (t.market === 'cn' && /^\d{6}$/.test(t.code || '')) {
      const c = t.code;
      return (/^[689]/.test(c) ? 'sh' : /^[48]/.test(c) ? 'bj' : 'sz') + c;
    }
    return '';
  }
  async function loadDetailFinancials(t) {
    if (!t) return;
    const key = finKeyOf(t);
    if (!key) return;                             // 仅 A 股：其它市场不拉、不占位
    bindFinTabs();
    const data = await ensureFinView();
    if (state.detail !== t) return;              // 等待期间已换标的：丢弃
    const host = document.getElementById('detailFin');
    if (!host) return;
    const rec = data && data.symbols ? data.symbols[key] : null;
    host.innerHTML = rec ? financialBlockHTML(rec.name || t.name || key, rec) : '';   // 快照中文名优先于深链占位代码
    void loadDetailValuation(t);        // 独立估值区块（仅 A 股；快照无该标的则安静留空）
    void loadDetailAnnouncements(t);   // 独立公告区块（仅 A 股；快照无该标的则安静留空）
    // KPI 渲染完后的空闲时预取三表快照（约 100KB）：用户点「利润表/资产负债表/现金流量表」时通常已到手；
    // 预取失败静默，点页签时 switchFinTab 会再拉一次并给出提示。
    if (rec) {
      const idle = window.requestIdleCallback || function (f) { return setTimeout(f, 1500); };
      idle(function () { void ensureFinStatements(); void ensureMoneyFlow(); });
    }
  }

  /* ---- 详情页「最新公告」区块（Round 10）：data/announcements.json 静态视图（每只 A 股最近 6 条），
     仅 A 股按需懒加载；快照键复用 finKeyOf(t)（含 EM:1.600519 搜索直达形态）；
     失败/无快照安静留空，不占位。只展示披露日期 / 分类 / 标题（事实性摘录，不含正文与链接）。 ---- */
  let annViewCache = null;
  let annViewPromise = null;
  function ensureAnnView() {
    if (annViewCache) return Promise.resolve(annViewCache);
    if (!annViewPromise) {
      annViewPromise = fetch('data/announcements.json', { cache: 'no-store' })
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(j => {
          if (!j || j.schemaVersion !== 1 || !j.symbols) throw new Error('公告视图格式不符');
          annViewCache = j;
          return j;
        })
        .catch(() => { annViewPromise = null; return null; });
    }
    return annViewPromise;
  }
  function announcementBlockHTML(name, rec) {
    const rows = rec && Array.isArray(rec.rows) ? rec.rows.filter(r => r && r.noticeDate && r.title) : [];
    if (!rows.length) return '';
    const items = rows.map(r => '<li class="ann-row">'
      + '<time class="ann-date" datetime="' + escapeHTML(r.noticeDate) + '">' + escapeHTML(r.noticeDate) + '</time>'
      + '<span class="ann-type">' + escapeHTML(r.type || '未分类') + '</span>'
      + '<span class="ann-title">' + escapeHTML(r.title) + '</span>'
      + '</li>').join('');
    return '<section class="ann-block" aria-label="最新公告">'
      + '<div class="section-head"><h2 class="section-title">最新公告 · 「' + escapeHTML(name || rec.name || '') + '」</h2>'
      + '<span class="section-sub">最近 ' + rows.length + ' 条 · 最新披露 ' + escapeHTML(rows[0].noticeDate) + ' · 公开披露标题索引 · 只陈述事实</span></div>'
      + '<ul class="ann-list">' + items + '</ul>'
      + '</section>';
  }
  async function loadDetailAnnouncements(t) {
    if (!t) return;
    const key = finKeyOf(t);
    if (!key) return;                             // 仅 A 股：其它市场不拉、不占位
    const host = document.getElementById('detailAnn');
    if (!host) return;
    const data = await ensureAnnView();
    if (state.detail !== t) return;              // 等待期间已换标的：丢弃
    if (!host.isConnected) return;               // 已离开详情视图：不写孤立节点
    const rec = data && data.symbols ? data.symbols[key] : null;
    host.innerHTML = rec ? announcementBlockHTML(rec.name || t.name || key, rec) : '';
  }

  /* ---- 详情页「估值快照」区块（Round 12）：data/valuation.json 轻量视图（28 只 A 股），
     仅 A 股按需懒加载；复用 finKeyOf(t) 快照键与 finKpi 读数格；失败/无快照安静留空。 ---- */
  let valViewCache = null;
  let valViewPromise = null;
  function ensureValView() {
    if (valViewCache) return Promise.resolve(valViewCache);
    if (!valViewPromise) {
      valViewPromise = fetch('data/valuation.json', { cache: 'no-store' })
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(j => {
          if (!j || j.schemaVersion !== 1 || !j.symbols) throw new Error('估值视图格式不符');
          valViewCache = j;
          return j;
        })
        .catch(() => { valViewPromise = null; return null; });
    }
    return valViewPromise;
  }
  function valuationBlockHTML(name, rec) {
    if (!rec) return '';
    const num = (v) => (typeof v === 'number' && isFinite(v)) ? v : null;
    const fields = ['totalMarketCap', 'floatMarketCap', 'peDynamic', 'peStatic', 'peTtm', 'pb', 'turnoverPct', 'roe'];
    if (fields.every(k => num(rec[k]) === null)) return '';
    const yi = (v) => { const n = num(v); if (n === null) return '--'; return Math.abs(n) >= 1e12 ? (n / 1e12).toFixed(2) + ' 万亿' : (n / 1e8).toFixed(2) + ' 亿'; };
    const fx = (v) => { const n = num(v); return n === null ? '--' : n.toFixed(2); };
    const pct = (v) => { const n = num(v); return n === null ? '--' : n.toFixed(2) + '%'; };
    const peT = num(rec.peTtm);
    const peCell = peT === null ? '--' : (peT < 0 ? '亏损' : peT.toFixed(2));
    const peSub = peT !== null && peT < 0
      ? '亏损期 PE 为负 · 动态\u00A0' + fx(rec.peDynamic) + ' · 静态\u00A0' + fx(rec.peStatic)
      : '动态\u00A0' + fx(rec.peDynamic) + ' · 静态\u00A0' + fx(rec.peStatic);
    const cells = [
      finKpi('总市值', yi(rec.totalMarketCap), '全部股份口径'),
      finKpi('流通市值', yi(rec.floatMarketCap), '流通股口径'),
      finKpi('市盈率（TTM）', peCell, peSub),
      finKpi('市净率', fx(rec.pb), '最近报告期'),
      finKpi('净资产收益率', pct(rec.roe), 'ROE · 报告期累计'),
      finKpi('换手率', pct(rec.turnoverPct), '当日换手'),
    ].join('');
    return '<section class="val-block" aria-label="估值快照">'
      + '<div class="section-head"><h2 class="section-title">估值快照 · 「' + escapeHTML(name || rec.name || '') + '」</h2>'
      + '<span class="section-sub">公开行情快照 · 只陈述事实，不判断贵贱</span></div>'
      + '<div class="breadth-grid tech-kpi">' + cells + '</div>'
      + '</section>';
  }
  async function loadDetailValuation(t) {
    if (!t) return;
    const key = finKeyOf(t);
    if (!key) return;                             // 仅 A 股：其它市场不拉、不占位
    const host = document.getElementById('detailVal');
    if (!host) return;
    const data = await ensureValView();
    if (state.detail !== t) return;              // 等待期间已换标的：丢弃
    if (!host.isConnected) return;
    const rec = data && data.symbols ? data.symbols[key] : null;
    host.innerHTML = rec ? valuationBlockHTML(rec.name || t.name || key, rec) : '';
  }

  // 打开详情时与图表并行取一次日K → Technical.analyze → 渲染指标卡
  async function loadTechnical() {
    if (!window.Explain) return;   // 懒加载包未到（详情入口已门控，这里兜底）
    const t = state.detail;
    const box = el.detailInsight;
    if (!t || !box) return;
    // S2：产业链胶囊 + 白话标的百科链接在技术面开跑前挂上（与 sigCard 同批，不依赖日K 结果）
    mountDetailContext(t);
    box.innerHTML = '';

    // Wave 1（Gemini 裁定 4）：信号表带来的 usSignals 协议对象在这里正式消费——
    // Meridian 信号胶囊卡插在技术面最上方（不依赖本地日K，数据不足时也能看信号）。
    // 渲染口在 us-signals.js（window.UsSignals.renderCard，纯函数有单测）。
    let sigCard = '';
    if (t.usSignals && window.UsSignals && typeof window.UsSignals.renderCard === 'function') {
      try { sigCard = window.UsSignals.renderCard(t.usSignals); } catch (e) { sigCard = ''; }
    }

    const ex = window.Explain.of(t);
    // 加密没有腾讯/东财 secid，画像用币安日K（klineFor 有同参去重，与图表并行时只发一次）
    const klines = t.market === 'crypto'
      ? await window.BinanceSource.getKline(t.binance || t.code, '1d', 320)
      : await klineFor(t, 'day');
    // 竞态守卫：等待期间用户可能已切到别的标的
    if (state.detail !== t || !box) return;
    const an = window.Technical.analyze(klines);
    const prof = window.Technical.computeProfile ? window.Technical.computeProfile(klines) : null;

    const what = (ex && !(el.detailProfile && !el.detailProfile.hidden)) ? `<div class="explain-box">
        <p class="explain-what"><span class="explain-kind">这是什么</span>${escapeHTML(ex.text)}</p>
      </div>` : '';

    if (!an) {
      box.innerHTML = `${sigCard}<div class="section-head">
          <h2 class="section-title">关键读数 · 「${escapeHTML(t.name || t.code || '')}」</h2>
          <span class="section-sub">日K 数据不足（需要 60 根以上），指标暂无法计算</span>
        </div><div id="detailFin"></div><div id="detailVal"></div><div id="detailAnn"></div>${what}`;
      void loadDetailFinancials(t);   // 日K 不足不挡财报摘要（两者数据源独立）
      return;
    }

    /* 2026-12 改版：删掉 7 张长篇技术指标解读卡（均线/MACD/RSI/KDJ/BOLL/ATR/量能），
       换成 6 格可扫读的事实读数（趋势/20日动量/52周位置/最大回撤/年化波动/量比）。
       完整指标仍保留在上方「指标」菜单，按需叠加到图表；这里不再重复铺满页面。 */
    const pctText = (v) => (v === null || v === undefined || !isFinite(v)) ? '--' : fmtPct(v);
    const trendTxt = an.ma
      ? (an.ma.trend === 'bull' ? '多头排列' : an.ma.trend === 'bear' ? '空头排列' : '均线纠缠')
      : '--';
    const trendCls = an.ma ? (an.ma.trend === 'bull' ? 'up' : an.ma.trend === 'bear' ? 'down' : '') : '';
    const pos52 = (prof && prof.high52w > prof.low52w && an.price !== null)
      ? ((an.price - prof.low52w) / (prof.high52w - prof.low52w) * 100) : null;
    const kpis = [
      {
        label: '趋势', gloss: 'moving-average', value: trendTxt, cls: trendCls,
        sub: an.ma ? ('站上 ' + an.ma.above + '/4 条均线') : '均线数据不足',
      },
      {
        label: '20日动量', gloss: 'momentum', value: pctText(prof && prof.mom20Pct), cls: prof && prof.mom20Pct !== null ? pctClass(prof.mom20Pct) : '',
        sub: '近 20 个交易日涨跌',
      },
      {
        label: '52周位置', value: pos52 === null ? '--' : pos52.toFixed(0) + '%', cls: '',
        sub: prof ? ('距高 ' + pctText(prof.offHighPct) + ' · 距低 ' + pctText(prof.offLowPct)) : '区间数据不足',
      },
      {
        label: '最大回撤', gloss: 'max-drawdown', value: pctText(prof && prof.maxDDPct), cls: prof && prof.maxDDPct !== null ? 'down' : '',
        sub: '近一年峰谷回撤',
      },
      {
        label: '年化波动', gloss: 'volatility', value: prof && prof.volAnnual !== null ? prof.volAnnual.toFixed(1) + '%' : '--', cls: '',
        sub: an.atr && an.atr.pct !== null ? ('ATR 日均 ' + an.atr.pct.toFixed(1) + '%') : '日收益年化',
      },
      {
        label: '量比', gloss: 'volume-ratio', value: an.volRatio !== null ? an.volRatio.toFixed(2) : '--',
        cls: an.volRatio !== null ? (an.volRatio >= 1.5 ? 'up' : an.volRatio <= 0.7 ? 'down' : '') : '',
        sub: 'vs 5 日均量',
      },
    ];
    const kpiHtml = kpis.map(k => `<div class="bd-cell">
        <div class="bd-label">${k.gloss ? `<span data-gloss="${k.gloss}" tabindex="0">${k.label}</span>` : k.label}</div>
        <div class="bd-value"><span class="${k.cls}">${escapeHTML(k.value)}</span></div>
        <div class="bd-sub">${escapeHTML(k.sub)}</div>
      </div>`).join('');

    box.innerHTML = `${sigCard}<div class="section-head">
        <h2 class="section-title">关键读数 · 「${escapeHTML(t.name || t.code || '')}」</h2>
        <span class="section-sub">基于日K与公开行情的事实摘要 · 仅描述事实，不构成投资建议</span>
      </div>
      <div class="breadth-grid tech-kpi">${kpiHtml}</div>
      <p class="tech-hint">完整技术指标（MACD / RSI / KDJ / BOLL / ATR 等）已收进上方「指标」菜单，可按需叠加到图表。</p>
      <div id="detailFin"></div><div id="detailVal"></div><div id="detailAnn"></div>
      ${what}`;
    void loadDetailFinancials(t);   // 财报摘要异步补进 #detailFin：不阻塞关键读数，失败安静留空
  }

  /* ---- 详情页「一键加入对比」（S2）：动态按钮，插在 maToggle 前 ----
     对比列表本体在 compareview.js（window.CompareView，localStorage 键 'cmp'，
     条目 {code, secid}，上限 MAX_FUNDS=8）——这里不另起存储：先按 CompareView.state
     做去重/上限预检并给出诚实反馈，能加才走它自己的 addItem（持久化 + 刷新都归它管）。 */
  let cmpAddBtn = null;
  function compareSupported(t) {
    if (!t) return false;
    if (t.market === 'crypto') return true;                                  // 加密详情可加（对比页取数失败时自会诚实空态）
    if (t.market === 'cn' || t.market === 'hk' || t.market === 'us') return true;
    // A股指数（sh/sz/bj 前缀）有可解析 secid，长历史取得到；EM 宏观/外汇/海外指数不行
    if (t.market === 'index' && /^(sh|sz|bj)/.test(t.symbol || '')) return true;
    return false;
  }
  function compareHas(t) {
    const cv = window.CompareView;
    if (!cv || !cv.state || !Array.isArray(cv.state.items) || !t) return false;
    const code = String(t.symbol || '').trim().toUpperCase();
    return !!code && cv.state.items.some(i => String(i.code || '').trim().toUpperCase() === code);
  }
  function compareBtnFlash(text) {
    if (!cmpAddBtn) return;
    clearTimeout(compareBtnFlash._t);
    cmpAddBtn.textContent = text;
    compareBtnFlash._t = setTimeout(() => {
      compareBtnFlash._t = null;
      if (cmpAddBtn) cmpAddBtn.textContent = '加入对比';
      syncCompareBtn();
    }, 1200);
  }
  function addCurrentToCompare() {
    const t = state.detail;
    const cv = window.CompareView;
    if (!t || !cv) return;
    const code = String(t.symbol || '').trim();
    if (!code) return;
    const items = (cv.state && cv.state.items) || [];
    const max = cv.MAX_FUNDS || 8;
    if (compareHas(t)) { compareBtnFlash('已在对比 ✓'); return; }
    if (items.length >= max) {
      if (window.AlertCenter && typeof window.AlertCenter.toast === 'function') {
        window.AlertCenter.toast('对比列表已满（' + max + ' 只），请先在对比页移除后再加入');
      }
      compareBtnFlash('已满');
      return;
    }
    // code 用终端 symbol（sh600519 / hk00700 / usAAPL）：HistorySource.candidatesOf 对
    // 前缀形态是无歧义解析，比详情里那份裸 6 位 code 更稳；secid 交给对比页自己解析补记。
    cv.addItem(code, null, t.name || '');
    compareBtnFlash('已加入 ✓');
    syncCompareBtn();
  }
  function ensureCompareBtn() {
    if (cmpAddBtn || !el.maToggle || !el.maToggle.parentNode) return;
    cmpAddBtn = document.createElement('button');
    cmpAddBtn.type = 'button';
    cmpAddBtn.className = 'pill cmp-add-btn';
    cmpAddBtn.id = 'cmpAddDetail';
    cmpAddBtn.title = '把当前标的加入「对比」页的多标的对比列表（最多 8 只）';
    cmpAddBtn.textContent = '加入对比';
    cmpAddBtn.addEventListener('click', addCurrentToCompare);
    el.maToggle.parentNode.insertBefore(cmpAddBtn, el.maToggle);
  }
  function syncCompareBtn() {
    if (!cmpAddBtn) return;
    const t = state.detail;
    if (!t) { cmpAddBtn.hidden = true; return; }
    cmpAddBtn.hidden = false;
    const ok = compareSupported(t);
    cmpAddBtn.disabled = !ok;
    cmpAddBtn.title = ok
      ? '把当前标的加入「对比」页的多标的对比列表（最多 8 只）'
      : '该标的类型暂无长历史对比能力（仅 A股/港股/美股/加密可加），宏观察汇率/海外指数等不放这个入口';
    if (!compareBtnFlash._t) cmpAddBtn.textContent = compareHas(t) ? '已在对比 ✓' : '加入对比';
  }

  /* ==================== 详情页 + K线 ==================== */

  // 分钟级周期按市场放行（2026-10-21 数据面更新，修 issue #1）：
  // A股/A股指数走腾讯 mkline；港/美股走东财 push2his 分钟K（约 1 个月深度，需东财 secid）；
  // 加密走币安分钟K。港美标的缺 secid 时诚实藏按钮，不亮着却白屏。
  const INTRADAY_PERIODS = ['m5', 'm15', 'm60'];
  function intradayAvailable(t) {
    if (!t) return false;
    if (t.market === 'crypto') return true;
    if (t.market === 'cn') return true;
    if (t.market === 'index') return /^(sh|sz|bj)/.test(t.symbol || '');
    if (t.market === 'hk' || t.market === 'us') return !!t.secid;
    return false;
  }

  /* ---- 详情即时反馈：打开先切页 + 占位，图表库/懒加载包异步补齐 ----
     旧实现把「切到详情视图」卡在懒加载包（带 12s×3 重试）与图表库下载之后：
     用户点了美股信号行，页面几秒甚至半分钟纹丝不动，看起来就是"打不开"。
     现在同步切视图、立刻拉报价，重资源到位后再填图与读数；失败给可重试提示。 */
  let detailLibsP = null;
  function ensureDetailLibs() {
    if (!detailLibsP) {
      detailLibsP = (async () => {
        if (!_lazyDone) { try { await loadLazyBundle(); } catch (e) { /* 下面守卫兜底 */ } }
        if (!window.LightweightCharts) { try { await loadChartVendor(); } catch (e) { /* 下面守卫兜底 */ } }
      })().finally(() => { detailLibsP = null; });
    }
    return detailLibsP;
  }
  function setChartStatus(html) {
    if (!el.chartBox) return;
    let box = $('chartStatus');
    if (!box) {
      box = document.createElement('div');
      box.id = 'chartStatus';
      box.className = 'chart-status';
      box.setAttribute('role', 'status');
      el.chartBox.appendChild(box);
    }
    if (!html) { box.hidden = true; box.innerHTML = ''; return; }
    box.innerHTML = html;
    box.hidden = false;
  }
  function chartLoadingHtml() {
    return '<div class="chart-status-inner"><p>正在载入图表…</p></div>';
  }
  function chartRetryHtml(msg) {
    return '<div class="chart-status-inner"><p>' + escapeHTML(msg) + '</p>' +
      '<button type="button" class="pill" data-chart-retry="1">重试加载图表</button></div>';
  }
  function showChartLoading() {
    if (!el.chartBox) return;
    el.chartBox.classList.remove('off');
    setChartStatus(chartLoadingHtml());
  }
  async function refreshDetailChartSurface(t) {
    if (state.detail !== t) return;
    await ensureDetailLibs();
    if (state.detail !== t) return;
    if (!window.LightweightCharts) { setChartStatus(chartRetryHtml('图表库加载失败，请检查网络后重试。')); syncToggleNoChart(); return; }
    try { await loadDetailChart(); }
    catch (e) { if (state.detail === t) setChartStatus(chartRetryHtml('图表加载失败，请稍后重试。')); return; }
    if (state.detail === t) setChartStatus('');
  }
  async function refreshDetailProfileSurface(t) {
    if (!t || !el.detailProfile) return;
    if (window.AssetProfile && typeof window.AssetProfile.quickProfile === 'function') {
      const quick = window.AssetProfile.quickProfile(t);
      if (quick) {
        const qEx = window.Explain ? window.Explain.of(t) : null;
        const qHtml = window.AssetProfile.renderHTML(quick, t, qEx);
        if (qHtml) {
          el.detailProfile.innerHTML = qHtml;
          el.detailProfile.hidden = false;
        }
      }
    }
    if (!window.AssetProfile) {
      el.detailProfile.innerHTML = '<div class="detail-wait">正在载入公司 / ETF 简介…</div>';
      el.detailProfile.hidden = false;
      await ensureDetailLibs();
    }
    if (state.detail !== t || !el.detailProfile) return;
    if (!window.AssetProfile) {
      el.detailProfile.innerHTML = '';
      el.detailProfile.hidden = true;
      return;
    }
    let prof = null;
    try { prof = await window.AssetProfile.fetchProfile(t); } catch { prof = null; }
    if (state.detail !== t || !el.detailProfile) return;
    const ex = window.Explain ? window.Explain.of(t) : null;
    const html = window.AssetProfile.renderHTML(prof, t, ex);
    el.detailProfile.innerHTML = html || '';
    el.detailProfile.hidden = !html;
    if (html && el.detailInsight) {
      el.detailInsight.querySelectorAll('.explain-box').forEach(n => n.remove());
    }
  }

  async function refreshDetailTechSurface(t) {
    if (state.detail !== t) return;
    await ensureDetailLibs();
    if (state.detail !== t) return;
    if (!window.Technical) {
      if (el.detailInsight) el.detailInsight.innerHTML = '<div class="detail-wait">指标模块加载失败，请稍后重试。</div>';
      return;
    }
    try { await loadTechnical(); }
    catch (e) { if (state.detail === t && el.detailInsight) el.detailInsight.innerHTML = '<div class="detail-wait">关键读数计算失败，请稍后重试。</div>'; }
  }

  async function openDetail(target, opts) {
    if (target && target.market === 'crypto' && !CRYPTO_ON) return;   // 合规开关：加密标的详情不放行
    // 防御：hashchange/popstate 可能在 el 尚未填充时触发（真深链由 init 尾部 renderFromHash 兜底）
    if (!el.detailName) return;
    // 纵深防御：若调用方（如地图金融中心/快捷图全屏按钮）只传了 symbol，自动补齐 secid/tencent/binance
    if (target && target.symbol && !target.secid && !target.tencent && !target.binance) {
      const inferred = targetFromHashSymbol(target.symbol);
      target = Object.assign({}, inferred, target, {
        code: target.code && target.code !== target.symbol ? target.code : inferred.code,
        secid: target.secid || inferred.secid,
        tencent: target.tencent || inferred.tencent,
        binance: target.binance || inferred.binance,
      });
    }
    const prevSymbol = state.detail && state.detail.symbol;
    // 深链 #tab=ussig 时行可能早于 init 末尾的 renderFromHash 可点：以地址栏里的 tab 为准落定来源，
    // 否则返回会落到"全部"且一级高亮停在市场
    const hashTab = (String(location.hash || '').match(/^#tab=([a-z]+)/) || [])[1];
    const originTab = (hashTab && VIEW_OF_TAB[hashTab]) ? hashTab : state.tab;
    state.prevView = state.view === 'detail' ? state.prevView : originTab;
    if (state.view !== 'detail' && originTab !== state.tab) {
      state.tab = originTab;
      if (NM()) lastSubOfPrimary[NM().tabToPrimary(originTab)] = originTab;
      syncNavDom();
    }
    state.detail = target;
    if (window.CommandPalette && typeof window.CommandPalette.noteRecent === 'function') window.CommandPalette.noteRecent(target);
    // 换标的不继承上一个标的的对比线：对比会话整体重置（cmpSeq 作废在途对比请求）
    state.cmpTarget = null;
    ++state.cmpSeq;
    if (el.kcmpStatus) el.kcmpStatus.textContent = '';    // 上个标的留下的分钟级周期在新市场没有数据源时回退日K，避免按钮亮着却白屏
    if (!intradayAvailable(target) && INTRADAY_PERIODS.includes(state.detailPeriod)) state.detailPeriod = 'day';
    if (el.intradaySeg) el.intradaySeg.hidden = !intradayAvailable(target);
    setView('detail');
    if (!opts || opts.push !== false) navigate('#symbol=' + encodeURIComponent(target.symbol));
    el.detailName.textContent = target.name || target.code || '--';
    el.detailCode.textContent = target.code || '';
    if (el.detailLogo) {
      const lhtml = logoImg(target, 'detail-logo-img');
      el.detailLogo.innerHTML = lhtml;
      el.detailLogo.hidden = !lhtml;
    }
    el.detailPrice.textContent = '--';
    el.detailChg.textContent = '--';
    /* 焦点移到详情面板：原来进详情页焦点还留在列表那行，
       读屏用户不知道"换了一个页面"（面板本来就带 tabindex="-1"，就是等着接焦点）。 */
    const detailPanel = $('view-detail');
    if (detailPanel && detailPanel.focus) {
      try { detailPanel.focus({ preventScroll: true }); } catch (e) { detailPanel.focus(); }
    }
    // 详情页顶栏：给一个去科普站看解释的入口（每个标的都有；设置里可关）
    syncDetailGloss(target);
    el.detailStats.innerHTML = '';
    document.title = (target.name || target.code || '详情') + ' · OpenFinLens';
    updateStar();
    // S2：「一键加入对比」按钮随详情目标走（可加/禁用/对比中三态）
    ensureCompareBtn();
    syncCompareBtn();
    // 布局/联动三态在作图前先收敛一次：K 线源不可用/加载失败时，联动钮也不会停在 HTML 默认的可点未选中态
    applyMultiLayoutUi();
    // 周期按钮 active 与 state 同步（detailPeriod 跨详情保留上次选择）
    document.querySelectorAll('[data-period]').forEach(b =>
      b.classList.toggle('active', b.dataset.period === state.detailPeriod));
    // 换标的先清掉旧图/旧读数并立刻给加载占位：点哪里就显示哪里的骨架，不留上一个标的的画面
    if (prevSymbol !== target.symbol) {
      state.detailBars = [];
      if (state.chart) disposeChart();
      hideChartEventUi();
      if (el.detailProfile) { el.detailProfile.innerHTML = ''; el.detailProfile.hidden = true; }
      if (el.detailInsight) el.detailInsight.innerHTML = '<div class="detail-wait">正在载入关键读数…</div>';
    }
    showChartLoading();
    // 财报快照与报价/K线并行起步（仅 A 股）：不再等日K 解析完才发请求，KPI 到手即渲染
    if (finKeyOf(target) && !finViewCache) void ensureFinView();
    if (finKeyOf(target) && !annViewCache) void ensureAnnView();   // 公告视图与报价/K线并行起步
    if (finKeyOf(target) && !valViewCache) void ensureValView();   // 估值视图同样并行起步
    // 报价不依赖懒加载包/图表库，立即发；图表、简介与关键读数由各 surface 并行填充
    await Promise.allSettled([
      refreshDetailQuote(),
      refreshDetailChartSurface(target),
      refreshDetailProfileSurface(target),
      refreshDetailTechSurface(target),
    ]);
  }

  async function refreshDetailQuote() {
    const t = state.detail;
    if (!t) return;
    let q = null;
    if (t.market === 'crypto') {
      q = (await window.BinanceSource.getQuotes([t.binance || t.code]))[0]
        || (await window.OkxSource.getQuotes([t.binance || t.code]))[0];
    } else if (t.tencent) {
      q = (await window.TencentSource.getQuotes([t.tencent]))[0];
      if (!q && t.secid) q = (await window.EastmoneySource.getQuotes([t.secid]))[0];
    } else if (t.secid) {
      q = (await window.EastmoneySource.getQuotes([t.secid]))[0];
    }
    if (!q) {
      const c = Cache.raw('q:' + t.symbol);
      if (c) q = c.val;
    }
    // 竞态守卫：等待期间用户可能已切到别的标的，慢响应不得写进新详情页
    if (state.detail !== t) return;
    if (!q) return;
    Cache.set('q:' + t.symbol, q);   // 详情页取到的行情也进缓存，自选/重开有兜底
    state.detail.quote = q;
    if (q.name && !/^\d+$/.test(q.name)) el.detailName.textContent = q.name;
    // 宏观利率与外汇（国债收益率/汇率）固定 4 位小数，与卡片墙同口径
    const digits = (q.market === 'macro' || q.market === 'fx') ? 4 : U.priceDigits(q.price);
    const cls = pctClass(q.changePct);
    el.detailPrice.textContent = fmt(q.price, digits);
    el.detailPrice.className = 'detail-price num ' + cls;
    el.detailChg.innerHTML = `<span class="num">${fmtChg(q.change, digits)}</span><span class="num">${fmtPct(q.changePct)}</span>`;
    el.detailChg.className = 'detail-chg num ' + cls;
    // 港/美指数的成交量与成交额同源（腾讯 f[36]≈f[37]），同屏两个一样的数是假象；
    // A股指数成交量是真实手数，保留
    const volIsFake = t.market === 'index' && !/^(sh|sz|bj)/.test(t.symbol || '');
    const STAT_GLOSS = { '成交量': 'volume-price', '成交额': 'amount' };
    el.detailStats.innerHTML = [
      ['今开', fmt(q.open, digits)], ['昨收', fmt(q.prevClose, digits)],
      ['最高', fmt(q.high, digits)], ['最低', fmt(q.low, digits)],
      volIsFake ? null : ['成交量', fmtVol(q.volume)],
      q.amount ? ['成交额', fmtVol(q.amount)] : null,
      ['更新', fmtTime(q.updatedAt)],
    ].filter(Boolean).map(([k, v]) => {
      const gid = STAT_GLOSS[k];
      const lbl = gid ? `<span data-gloss="${gid}" tabindex="0">${k}</span>` : k;
      return `<div>${lbl}<b>${v}</b></div>`;
    }).join('');
  }

  function disposeChart() {
    if (state.chart) { state.chart.remove(); state.chart = null; state.chartKind = null; }
    // 提醒价格线挂在旧图表系列上，图表销毁必须解绑
    if (window.AlertCenter) window.AlertCenter.attachChart(null);
    el.klineChart.innerHTML = '';
    // 副格与注册表一并清场（kind 切换/空数据/离开详情统一走这里；
    // loadDetailChart 尾部 loadMultiCells 会按当前布局重建）
    destroyMultiCells();
  }

  /* ---- 画线持久化（2026-10-31）：键 = 标的 symbol（跨市场唯一，同自选口径），值 = 画线数组 ----
     存储键 drawV1（落盘为 gfd_drawV1）；读写两侧都过 Charts.sanitizeDraw* 净化，
     localStorage 里的脏数据（旧版本/手改）进不了渲染管线。 */
  function saveDrawings(list) {
    const t = state.detail;
    if (!t) return;                 // 详情已关：无处回灌，丢弃
    const all = window.Charts.sanitizeDrawStore(Store.get('drawV1', {}));
    const clean = window.Charts.sanitizeDrawings(list);
    if (clean.length) all[t.symbol] = clean;
    else delete all[t.symbol];      // 画线清空即删键，不留空数组
    Store.set('drawV1', all);
  }

  function drawFor(symbol) {
    if (!symbol) return [];
    return window.Charts.sanitizeDrawStore(Store.get('drawV1', {}))[symbol] || [];
  }

  // 画线模式与按钮 active 态同步（maToggle 同款模式）：按钮点击与 Esc 退出两条路径
  // 的 UI 状态都收敛到这一处；图表可能已随切标的换新，回调里按当前 state.chart 走。
  // 「隐藏全部画线」也在这一处同步：按钮 active/aria-pressed + 图表侧 setHidden
  // （分时图没有 setHidden，存在性守卫同 setDrawTool 一行）；换标的/换周期时
  // loadDetailChart 的 K 线分支每次 setDrawings + applyDrawTool，隐藏态自动重放。
  function applyDrawTool() {
    document.querySelectorAll('[data-draw]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.draw === state.drawTool);
    });
    if (state.chart && state.chart.setDrawTool) state.chart.setDrawTool(state.drawTool);
    if (el.drawHide) {
      el.drawHide.classList.toggle('active', !!state.drawHidden);
      el.drawHide.setAttribute('aria-pressed', String(!!state.drawHidden));
    }
    if (state.chart && state.chart.setHidden) state.chart.setHidden(state.drawHidden);
  }

  /* 价格标尺：UI（radio checked/label.on）与图表侧都收敛到 applyScale；
     saveScale 落 chartScaleV1 持久化 */
  function applyScale() {
    document.querySelectorAll('#scaleMenu [data-scale]').forEach(row => {
      const on = row.dataset.scale === state.chartScale;
      row.classList.toggle('on', on);
      const radio = row.querySelector('input[type="radio"]');
      if (radio) radio.checked = on;
    });
    if (state.chart && state.chart.setScale) state.chart.setScale(state.chartScale);
  }

  function saveScale(v) {
    state.chartScale = window.Charts.sanitizeScale(v);
    Store.set('chartScaleV1', state.chartScale);
    applyScale();
  }

  /* 图表类型：UI（radio checked/label.on）与图表侧都收敛到 applyType；
     saveType 落 chartTypeV1 持久化。换类型 = 换主系列，到价提醒线挂在其上，
     须重挂（applyChartLines 先逐条 removePriceLine 再新建，无双挂）。 */
  function applyType() {
    document.querySelectorAll('#ktypeMenu [data-ktype]').forEach(row => {
      const on = row.dataset.ktype === state.chartType;
      row.classList.toggle('on', on);
      const radio = row.querySelector('input[type="radio"]');
      if (radio) radio.checked = on;
    });
    if (state.chart && state.chart.setType) state.chart.setType(state.chartType);
    if (window.AlertCenter && window.AlertCenter.applyChartLines) window.AlertCenter.applyChartLines();
  }

  function saveType(v) {
    state.chartType = window.Charts.sanitizeChartType(v);
    Store.set('chartTypeV1', state.chartType);
    applyType();
  }

  /* ================= 多图布局（P1 工作台：1×1 / 1×2 / 2×2 网格 + 同步） =================
     关键裁定（防后人推翻）：
     · 同步按 param.logical 逻辑下标对齐而非时间——跨市场日历不同（A股/美股节假日
       错位、加密 7×24），时间集不保证相交；逻辑下标确定性对齐 bar 位置；
     · 副格 = 轻量 K 线：createKline 无回调 + setMAVisible(false)——无均线/副图/
       画线持久化/对比/提醒线/事件标记，仅 setData+setInfo；主格保留全部既有能力；
     · 重入守卫：广播前 multiSyncing++、finally 自减，订阅处理器首行早退——vendor
       程序化 set 是否同步触发订阅者两种行为下都安全（值幂等 + 守卫防递归）。 */

  // 副格加密周期映射（loadDetailChart 的 CRYPTO_IV 同款口径：加密 24h 交易无分时概念）
  const MULTI_CRYPTO_IV = { min: '5m', m5: '5m', m15: '15m', m60: '1h', week: '1w', month: '1M' };
  let multiSyncing = 0;   // 同步广播重入计数器（模块级：主/副格共用）

  // 格头下拉选项：自选 ∪ 当前主标的（CRYPTO_ON 关时滤加密，与自选渲染同一过滤口径）
  function cellOptions() {
    const t = state.detail;
    const out = window.Store.watchlist.all()
      .filter(w => CRYPTO_ON || !/USDT$/i.test(w.symbol))
      .map(w => ({ symbol: w.symbol, name: w.name || w.symbol }));
    const cur = t ? t.symbol : '';
    if (cur && !out.some(o => o.symbol === cur)) out.push({ symbol: cur, name: t.name || t.code || cur });
    return out;
  }

  function applyMultiLayout() {
    loadMultiCells();          // 内部按当前布局清场/补建/装配（grid=false 时只清场）
    applyMultiLayoutUi();
  }

  // 联动按钮统一「无图表可用」收敛（K 线源失败 / 数据为空 / 图表库缺失）：
  // 即使历史保存了 1×2 / 2×2 布局，没有图可联动时也保持 disabled + 未选中，避免看起来能点却同步不了（verifier 第 3 轮 D1）。
  function syncToggleNoChart() {
    if (!el.syncToggle) return;
    el.syncToggle.disabled = true;
    el.syncToggle.classList.remove('active');
    el.syncToggle.setAttribute('aria-pressed', 'false');
    el.syncToggle.title = '联动：K 线数据未加载，暂不可用';
  }

  // 布局菜单 radio 回显 + 联动按钮三态（active/aria-pressed/disabled=布局为 1x1 或图区已收起）
  function applyMultiLayoutUi() {
    document.querySelectorAll('#layoutMenu [data-layout]').forEach(row => {
      const on = row.dataset.layout === state.multiLayout;
      row.classList.toggle('on', on);
      const radio = row.querySelector('input[type="radio"]');
      if (radio) radio.checked = on;
    });
    if (el.syncToggle) {
      if (el.chartBox && el.chartBox.classList && el.chartBox.classList.contains('off')) { syncToggleNoChart(); return; }
      const off = state.multiLayout === '1x1';
      const on = !!state.multiSync && !off;
      el.syncToggle.disabled = off;
      el.syncToggle.classList.toggle('active', on);
      el.syncToggle.setAttribute('aria-pressed', String(on));
      el.syncToggle.title = off ? '联动：切到 1×2 / 2×2 多图布局后可用' : '十字线与缩放范围在多图间同步';
    }
  }

  function saveMultiLayout(v) {
    state.multiLayout = window.Charts.sanitizeMultiLayout(v);
    Store.set('multiLayoutV1', state.multiLayout);
    applyMultiLayout();
  }

  function saveMultiSync(v) {
    state.multiSync = !!v;
    Store.set('multiSyncV1', state.multiSync);
    applyMultiLayoutUi();
  }

  // 副格 DOM：1×2→1 格、2×2→3 格，直接挂 chartBox（grid 子元素 = .kcell）。
  // 幂等：已有多少补多少（前面先 destroyMultiCells 即等价全量重建）。
  function buildMultiCells() {
    const need = state.multiLayout === '1x2' ? 1 : state.multiLayout === '2x2' ? 3 : 0;
    const have = el.chartBox.querySelectorAll('.kcell[data-mcell]').length;
    const opts = cellOptions();
    for (let i = have; i < need; i++) {
      const cell = document.createElement('div');
      cell.className = 'kcell';
      cell.dataset.mcell = String(i);
      const head = document.createElement('div');
      head.className = 'kcell-head';
      const sel = document.createElement('select');
      sel.className = 'kcell-sel';
      sel.dataset.mcellsel = String(i);
      sel.setAttribute('aria-label', '副格' + (i + 1) + '的标的');
      sel.innerHTML = opts.map(o =>
        '<option value="' + escapeHTML(o.symbol) + '">' + escapeHTML(o.name) + '</option>').join('');
      head.appendChild(sel);
      const promo = document.createElement('button');
      promo.type = 'button';
      promo.className = 'kcell-promo';
      promo.textContent = '设为主图';
      promo.title = '把该副格的标的切换为主图显示';
      promo.dataset.mcpromo = String(i);
      head.appendChild(promo);
      cell.appendChild(head);
      const box = document.createElement('div');
      box.className = 'kcell-chart';
      cell.appendChild(box);
      el.chartBox.appendChild(cell);
    }
  }

  // 副格清场：销毁注册表里的副格实例（主格归 disposeChart 管）+ 摘格子 DOM。
  // gen 自增让在途副格请求醒来即作废（同 chartGen 惯例）。
  function destroyMultiCells() {
    ++state.multiGen;
    (state.multiCharts || []).forEach((c, idx) => {
      if (idx === 0 || !c || !c.h) return;
      try { c.h.remove(); } catch { /* ignore */ }
    });
    state.multiCharts = [];
    if (el.chartBox) el.chartBox.querySelectorAll('.kcell[data-mcell]').forEach(n => n.remove());
  }

  // 同步订阅（每实例挂一次，随 chart.remove 销毁）：十字线 + 缩放范围双向广播，
  // 注册表内任一图变化，其余全部跟随（主→副、副→主、副→副都走这里）。
  function attachSync(h) {
    try {
      h.chart.subscribeCrosshairMove((param) => {
        if (multiSyncing > 0 || !state.multiSync) return;
        multiSyncing++;
        try {
          state.multiCharts.forEach(T => {
            if (!T.h || T.h === h || !T.h.chart) return;
            if (!param || param.time === undefined || param.time === null) {
              try { T.h.chart.clearCrosshairPosition(); } catch { /* ignore */ }
              return;
            }
            // 定位逻辑在 Charts.crossAt（纯函数、有单测）：按逻辑下标取目标图自身
            // 序列的 time/close，null = 越界/空数据 → 诚实降级清十字线
            const hit = window.Charts.crossAt(T.h.getKlines(), param.logical);
            try {
              if (!hit) T.h.chart.clearCrosshairPosition();
              else T.h.chart.setCrosshairPosition(hit.price, hit.time, T.h.candle);
            } catch { /* 老版本无该 API */ }
          });
        } finally { multiSyncing--; }
      });
      h.chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
        if (multiSyncing > 0 || !range || !state.multiSync) return;
        multiSyncing++;
        try {
          state.multiCharts.forEach(T => {
            if (!T.h || T.h === h || !T.h.chart) return;
            try { T.h.chart.timeScale().setVisibleLogicalRange(range); } catch { /* ignore */ }
          });
        } finally { multiSyncing--; }
      });
    } catch { /* 老版本无该订阅：退化为不同步 */ }
  }

  // 副格数据装配：主图 kind==='kline' 才建（分时无逻辑下标同步的锚，分钟下标广播给
  // 日K副格会错乱——从根上消除）；每次干净重建（方案口径「重建」：销毁旧实例再装配，
  // 不跨轮复用——中途 stale 退出也不留已摘除未销毁的实例与监听）。
  async function loadMultiCells() {
    const t = state.detail;
    // 副格有效周期：非加密 period='min' 且 kind 已是 kline 只有一种来源——分时取数
    // 失败回退日K（loadDetailChart 的兜底分支），副格跟随主图实际口径保持同周期对齐
    const effPeriod = () => (state.detailPeriod === 'min' && t.market !== 'crypto') ? 'day' : state.detailPeriod;
    const grid = !!t && !!state.chart && state.chartKind === 'kline' && state.multiLayout !== '1x1';
    // 布局 class 只在网格真正生效时挂（分时主图带 1×2 class 会把主图挤成半宽）
    el.chartBox.classList.toggle('layout-1x2', grid && state.multiLayout === '1x2');
    el.chartBox.classList.toggle('layout-2x2', grid && state.multiLayout === '2x2');
    if (!grid) { destroyMultiCells(); return; }
    const period = effPeriod();
    destroyMultiCells();
    buildMultiCells();
    const gen = ++state.multiGen;
    const stale = () => gen !== state.multiGen || state.detail !== t
      || state.chartKind !== 'kline' || effPeriod() !== period;
    state.multiPeriod = period;
    const need = state.multiLayout === '1x2' ? 1 : 3;
    // 每格符号：落盘清单优先（空位不占座），缺位按自选补（过滤主标的与重复）
    const syms = [];
    const blanks = [];
    for (let i = 0; i < need; i++) {
      if (state.multiCells[i]) syms.push(state.multiCells[i]);
      else { syms.push(''); blanks.push(i); }
    }
    if (blanks.length) {
      const pool = cellOptions().map(o => o.symbol).filter(s => syms.indexOf(s) < 0);
      const picks = window.Charts.pickCellSymbols(blanks.length, t.symbol, pool);
      blanks.forEach((idx, k) => { syms[idx] = picks[k] || ''; });
      state.multiCells = window.Charts.sanitizeCellSymbols(syms);
      Store.set('multiCellsV1', state.multiCells);
    }
    const pbtn = document.querySelector('[data-period].active');
    const ptxt = pbtn ? pbtn.textContent.trim() : '';
    const subs = [];
    for (let i = 0; i < need; i++) {
      const cellEl = el.chartBox.querySelector('.kcell[data-mcell="' + i + '"]');
      const box = cellEl ? cellEl.querySelector('.kcell-chart') : null;
      const sel = cellEl ? cellEl.querySelector('select') : null;
      if (sel) sel.value = syms[i] || '';
      if (!box) continue;
      const sym = syms[i] || '';
      const target = sym ? targetFromSymbol(sym) : null;
      if (!target) {
        // 空符号/解析失败：诚实空态（家规 4），不留半装实例
        box.classList.add('kcell-empty');
        box.textContent = '从上方下拉里选一个自选标的';
        subs.push({ sym: sym, period: period, h: null });
        continue;
      }
      box.classList.remove('kcell-empty');
      box.textContent = '';
      const h = window.Charts.createKline(box);   // 轻量 K 线：无回调（无画线持久化）
      if (!h) { subs.push({ sym: sym, period: period, h: null }); continue; }
      h.setMAVisible(false);                      // 副格无均线（「轻量 K 线」声明的前提）
      attachSync(h);                              // 同步订阅挂一次，随 chart.remove 销毁
      let rows = [];
      try {
        rows = target.market === 'crypto'
          ? await window.BinanceSource.getKline(target.binance || target.code, MULTI_CRYPTO_IV[period] || '1d', 320)
          : await klineFor(target, period);       // 复用 in-flight 去重管线，零新增端点
      } catch { rows = []; }
      if (stale()) {
        try { h.remove(); } catch { /* ignore */ }   // 本轮实例不遗孤（监听随销毁摘净）
        return;
      }
      h.setData(Array.isArray(rows) ? rows : []);
      if (h.setInfo) h.setInfo({ code: target.code || sym, period: ptxt });
      subs.push({ sym: sym, period: period, h: h });
    }
    state.multiCharts = [{ sym: t.symbol, period: period, h: state.chart }].concat(subs);
  }

  // 副格「设为主图」：候选来自自选∪主标的，构造上必然可解析；失败仅出现在自选被
  // 并发移除的竞态窗口——不动 UI 不猜（该格空态已如实呈现），加密合规由 openDetail 自带守卫
  function promoteCell(sym) {
    const target = sym ? targetFromSymbol(sym) : null;
    if (!target) return;
    openDetail(target);
  }

  function klineCacheKey(t, period) {
    if (!t) return '';
    return 'kline:' + (t.tencent || t.secid || t.binance || t.symbol || '') + '|' + period;
  }

  function barTimeCmp(a, b) {
    return (typeof a === 'number' && typeof b === 'number') ? a - b : String(a).localeCompare(String(b));
  }

  function mergeBarsAsc(a, b, maxKeep = 5000) {
    const map = new Map();
    for (const arr of [a, b]) {
      if (!Array.isArray(arr)) continue;
      for (const k of arr) {
        if (!k || k.time === null || k.time === undefined) continue;
        map.set(String(k.time), k);
      }
    }
    const merged = Array.from(map.values()).sort((x, y) => barTimeCmp(x.time, y.time));
    return merged.length > maxKeep ? merged.slice(-maxKeep) : merged;
  }

  function historyRangeLabel(bars, suffix) {
    if (!Array.isArray(bars) || !bars.length) return suffix || '';
    const first = bars[0].time;
    const tStr = typeof first === 'number' ? U.fmtDay(first * 1000) : String(first).slice(0, 10);
    return `${bars.length.toLocaleString('en-US')} 根 · ${tStr} 起` + (suffix ? ' · ' + suffix : '');
  }

  function prevDateStr(earliestTime, compact) {
    if (typeof earliestTime === 'number') {
      const d = new Date((earliestTime - 86400) * 1000);
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, '0');
      const day = String(d.getUTCDate()).padStart(2, '0');
      return compact ? `${y}${m}${day}` : `${y}-${m}-${day}`;
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(earliestTime || ''));
    if (!m) return '';
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] - 1));
    const y = d.getUTCFullYear();
    const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
    const da = String(d.getUTCDate()).padStart(2, '0');
    return compact ? `${y}${mo}${da}` : `${y}-${mo}-${da}`;
  }

  async function fetchStaticKlineFallback(t, period) {
    if (!t || !t.symbol || period !== 'day') return [];
    const safeSym = String(t.symbol).replace(/[^A-Za-z0-9._:-]/g, '');
    if (!safeSym) return [];
    try {
      const res = await fetch(`api/v1/klines/${encodeURIComponent(safeSym)}.json`);
      if (!res || !res.ok) return [];
      const env = await res.json();
      const rows = (env && env.data && (env.data.bars || env.data.klines)) || [];
      if (!Array.isArray(rows) || !rows.length) return [];
      return rows.map(r => ({
        time: r.time || r.t || r.date,
        open: U.num(r.open !== undefined ? r.open : r.o),
        high: U.num(r.high !== undefined ? r.high : r.h),
        low: U.num(r.low !== undefined ? r.low : r.l),
        close: U.num(r.close !== undefined ? r.close : r.c),
        volume: 0,
      })).filter(k => k.time && k.open !== null && k.close !== null);
    } catch { return []; }
  }

  function ensureDetailChartInstance(kind) {
    if (state.chartKind === kind && state.chart) return state.chart;
    disposeChart();
    state.chart = kind === 'trend' ? window.Charts.createTrend(el.klineChart) : window.Charts.createKline(el.klineChart, {
      onDrawings: saveDrawings,
      onToolEnd: () => { state.drawTool = null; applyDrawTool(); },
      onHideAll: (h) => { state.drawHidden = !!h; Store.set('drawHideV1', state.drawHidden); applyDrawTool(); },
      onPanesChange: (list) => {
        const cur = maCfgPanes();
        const merged = (list || []).map((p) => {
          const old = cur.find(q => q.key === p.key);
          return { key: p.key, params: Object.assign({}, old ? old.params : p.params), h: p.h };
        });
        state.detailMACfg = { lines: maCfgLines(), panes: merged };
        Store.set('maCfg', state.detailMACfg);
      },
      onNeedMoreHistory: (info) => { void loadMoreDetailHistory(info); },
    });
    state.chartKind = kind;
    if (kind === 'kline' && state.chart) attachSync(state.chart);
    return state.chart;
  }

  async function loadMoreDetailHistory(info) {
    const t = state.detail;
    const period = state.detailPeriod;
    if (!t || !state.chart || state.chartKind !== 'kline') return;
    if (state.detailHistLoading || state.detailHistExhausted) return;
    if (!info || info.earliestTime === null || info.earliestTime === undefined) return;
    if (state.detailBars && state.detailBars.length >= 5000) {
      state.detailHistExhausted = true;
      if (state.chart.setHistoryBadge) state.chart.setHistoryBadge(historyRangeLabel(state.detailBars, '已达上限'));
      return;
    }
    const gen = state.chartGen;
    const stale = () => gen !== state.chartGen || state.detail !== t || state.detailPeriod !== period || !state.chart;
    state.detailHistLoading = true;
    if (state.chart.setHistoryBadge) state.chart.setHistoryBadge('加载更早历史…');
    let older = [];
    try {
      if (t.market === 'crypto') {
        const CRYPTO_IV = { min: '5m', m5: '5m', m15: '15m', m60: '1h', week: '1w', month: '1M' };
        const iv = CRYPTO_IV[period] || '1d';
        const et = info.earliestTime;
        const endMs = typeof et === 'number'
          ? (et * 1000) - 1
          : Date.parse(String(et) + 'T00:00:00Z') - 1;
        if (Number.isFinite(endMs) && endMs > 0) {
          older = await window.BinanceSource.getKline(t.binance || t.code, iv, 1000, endMs);
        }
      } else if (INTRADAY_PERIODS.includes(period)) {
        if (t.secid) {
          const endCompact = prevDateStr(info.earliestTime, true);
          if (endCompact) older = await window.EastmoneySource.getMinuteKline(t.secid, period, 480, endCompact);
        }
      } else {
        const klt = period === 'week' ? 102 : period === 'month' ? 103 : 101;
        const endCompact = prevDateStr(info.earliestTime, true);
        const endDash = prevDateStr(info.earliestTime, false);
        const sym = t.tencent || tencentOfSecid(t.secid);
        if (sym && endDash) {
          older = await window.TencentSource.getKline(sym, period, 640, endDash);
        }
        if ((!older || older.length < 5) && t.secid && endCompact) {
          older = await window.EastmoneySource.getKline(t.secid, klt, 1000, endCompact);
        }
      }
    } catch { older = []; }
    if (stale()) { state.detailHistLoading = false; return; }
    const added = (older && older.length && state.chart.prependData) ? state.chart.prependData(older) : 0;
    state.detailHistLoading = false;
    if (added > 0) {
      state.detailBars = state.chart.getKlines ? state.chart.getKlines() : mergeBarsAsc(older, state.detailBars, 5000);
      if (window.IdbCache) {
        const ttl = INTRADAY_PERIODS.includes(period) ? 60000 : 600000;
        window.IdbCache.set(klineCacheKey(t, period), state.detailBars.slice(-5000), ttl);
      }
      if (state.chart.setHistoryBadge) state.chart.setHistoryBadge(historyRangeLabel(state.detailBars, ''));
    } else {
      state.detailHistExhausted = true;
      if (state.chart.setHistoryBadge) state.chart.setHistoryBadge(historyRangeLabel(state.detailBars, '已到最早'));
    }
  }

  function applyChartPresentation(t, kind, data, gen, useUpdate) {
    const chart = ensureDetailChartInstance(kind);
    if (!chart) { el.chartBox.classList.add('off'); return null; }
    if (chart.setInfo) {
      const pbtn = document.querySelector('[data-period].active');
      chart.setInfo({ code: t.code || t.symbol || '', period: pbtn ? pbtn.textContent.trim() : '' });
    }
    const maCfg = state.detailMACfg || MA_CFG_DEFAULT;
    if (chart.setPanes) chart.setPanes(maCfg.panes || [maCfg.pane]);
    if (kind === 'trend') {
      const cached = findQuote(t.symbol);
      const prev = (state.detail.quote && state.detail.quote.prevClose !== null) ? state.detail.quote.prevClose
        : (cached && cached.prevClose !== null && cached.prevClose !== undefined) ? cached.prevClose : null;
      chart.setData(data, prev);
    } else {
      if (useUpdate && chart.updateData) chart.updateData(data);
      else chart.setData(data);
      chart.setMAVisible(maCfg.lines);
      if (chart.setDrawings) chart.setDrawings(drawFor(t.symbol));
      applyDrawTool();
      if (chart.setScale) chart.setScale(state.chartScale);
      if (chart.setType) chart.setType(state.chartType);
      applyCompareOverlay(gen);
    }
    state.detailBars = data;
    applyDetailEvents();
    syncLiveView();
    if (window.AlertCenter) window.AlertCenter.attachChart(kind === 'kline' ? chart : null, t);
    if (el.maToggle) el.maToggle.disabled = (kind === 'trend' && t.market !== 'crypto');
    if (el.scaleToggle) el.scaleToggle.disabled = kind === 'trend';
    if (el.kcmpToggle) el.kcmpToggle.disabled = kind === 'trend';
    if (el.ktypeToggle) el.ktypeToggle.disabled = kind === 'trend';
    if (el.layoutToggle) el.layoutToggle.disabled = kind === 'trend';
    if (el.syncToggle) {
      const offSync = kind === 'trend' || state.multiLayout === '1x1';
      const onSync = !offSync && !!state.multiSync;
      el.syncToggle.disabled = offSync;
      el.syncToggle.classList.toggle('active', onSync);
      el.syncToggle.setAttribute('aria-pressed', String(onSync));
      el.syncToggle.title = offSync ? '联动：切到 1×2 / 2×2 多图布局后可用（趋势图不支持）' : '十字线与缩放范围在多图间同步';
    }
    return chart;
  }

  async function loadDetailChart() {
    const t = state.detail;
    if (!t) return;
    const period = state.detailPeriod;
    // 竞态守卫：快速切周期/换标的时，慢的旧请求回来不许覆盖新图
    const gen = ++state.chartGen;
    state.detailHistLoading = false;
    state.detailHistExhausted = false;
    const stale = () => gen !== state.chartGen || state.detail !== t;
    el.chartBox.classList.remove('off');
    let kind = period === 'min' ? 'trend' : 'kline';
    const cKey = klineCacheKey(t, period);
    let renderedFromCache = false;
    let cachedBars = null;

    // 0ms SWR：先用 IndexedDB/L1 缓存秒开图，再后台静默拉取最新数据合并更新
    if (kind === 'kline' && window.IdbCache && cKey) {
      try {
        const hit = await window.IdbCache.getStale(cKey);
        if (stale()) return;
        if (Array.isArray(hit) && hit.length >= 2) {
          cachedBars = hit;
          const ch = applyChartPresentation(t, 'kline', hit, gen, false);
          if (ch && ch.setHistoryBadge) ch.setHistoryBadge(historyRangeLabel(hit, '刷新中…'));
          renderedFromCache = true;
        }
      } catch { /* 忽略缓存读取失败 */ }
    }

    let data = [];
    if (t.market === 'crypto') {
      const CRYPTO_IV = { min: '5m', m5: '5m', m15: '15m', m60: '1h', week: '1w', month: '1M' };
      const iv = CRYPTO_IV[period] || '1d';
      data = await window.BinanceSource.getKline(t.binance || t.code, iv, period === 'min' ? 288 : 1000);
      kind = 'kline';
    } else if (period === 'min') {
      const sym = t.tencent || tencentOfSecid(t.secid);
      const symSafe = /^[a-z]{2}[0-9a-z.]{1,12}$/i.test(String(sym)) ? sym : '';
      if (symSafe) data = await window.TencentSource.getMinute(symSafe);
      if (data.length < 2) {
        kind = 'kline';
        data = await klineFor(t, 'day');
      }
    } else {
      data = await klineFor(t, period);
    }

    if (stale()) return;

    let fromStatic = false;
    if (!data.length && renderedFromCache && cachedBars) {
      if (state.chart && state.chart.setHistoryBadge) {
        state.chart.setHistoryBadge(historyRangeLabel(cachedBars, '缓存'));
      }
      return;
    }
    if (!data.length && kind === 'kline') {
      data = await fetchStaticKlineFallback(t, period);
      if (stale()) return;
      fromStatic = data.length > 0;
    }

    if (!data.length) {
      state.detailBars = [];
      disposeChart();
      el.chartBox.classList.add('off');
      syncToggleNoChart();
      return;
    }

    if (kind === 'kline' && !fromStatic && window.IdbCache && cKey) {
      const merged = cachedBars ? mergeBarsAsc(cachedBars, data, 5000) : data;
      data = merged;
      const ttl = INTRADAY_PERIODS.includes(period) ? 60000 : 600000;
      window.IdbCache.set(cKey, merged, ttl);
    }

    const ch = applyChartPresentation(t, kind, data, gen, renderedFromCache && state.chartKind === 'kline');
    if (ch && ch.setHistoryBadge && kind === 'kline') {
      ch.setHistoryBadge(fromStatic ? historyRangeLabel(data, '静态快照') : historyRangeLabel(data, ''));
    }
    if (kind === 'trend') {
      if (el.scaleMenu) el.scaleMenu.hidden = true;
      if (el.kcmpMenu) el.kcmpMenu.hidden = true;
      if (el.ktypeMenu) el.ktypeMenu.hidden = true;
      if (el.layoutMenu) el.layoutMenu.hidden = true;
      destroyMultiCells();
    } else {
      await loadMultiCells();
    }
  }

  // in-flight 去重：详情页 loadDetailChart 与 loadTechnical 并行时会同参请求两次日K，
  // 以 symbol+period 为 key 共享同一个 Promise，省一半请求
  const klineInflight = new Map();
  function klineFor(t, period) {
    const key = (t.tencent || t.secid || t.binance || t.symbol) + '|' + period;
    if (!klineInflight.has(key)) {
      klineInflight.set(key, klineForRaw(t, period).finally(() => klineInflight.delete(key)));
    }
    return klineInflight.get(key);
  }

  async function klineForRaw(t, period) {
    const sym = t.tencent || tencentOfSecid(t.secid);
    if (INTRADAY_PERIODS.includes(period)) {
      if (t.market === 'crypto') return [];
      const isCN = t.market === 'cn' || (t.market === 'index' && /^(sh|sz|bj)/.test(t.symbol || ''));
      if (isCN && sym) {
        const rows = await window.TencentSource.getMinuteKline(sym, period, 480);
        if (rows.length >= 2) return rows;
      }
      if (t.secid) return window.EastmoneySource.getMinuteKline(t.secid, period, 480);
      return [];
    }
    const klt = period === 'week' ? 102 : period === 'month' ? 103 : 101;
    // Hedged Request Racing：主备双源都有时，先发腾讯；超过 1200ms 未返回或为空则并行拉东财 push2his(1000 根)，先到且有效者胜
    if (sym && t.secid) {
      return await new Promise((resolve) => {
        let settled = false;
        let doneCount = 0;
        let best = [];
        let hedgeTimer = null;
        const finish = (rows) => {
          if (settled) return;
          settled = true;
          if (hedgeTimer) clearTimeout(hedgeTimer);
          resolve(rows || []);
        };
        const startBackup = () => {
          if (settled) return;
          window.EastmoneySource.getKline(t.secid, klt, 1000)
            .catch(() => [])
            .then((rows) => {
              doneCount++;
              if (rows && rows.length) {
                if (!best.length || rows.length > best.length) best = rows;
                finish(rows);
              } else if (doneCount >= 2) {
                finish(best);
              }
            });
        };
        window.TencentSource.getKline(sym, period, 640)
          .catch(() => [])
          .then((rows) => {
            doneCount++;
            if (rows && rows.length) {
              if (!best.length || rows.length > best.length) best = rows;
              finish(rows);
            } else if (!hedgeTimer) {
              startBackup();
            } else if (doneCount >= 2) {
              finish(best);
            }
          });
        hedgeTimer = setTimeout(() => {
          hedgeTimer = null;
          if (!settled) startBackup();
        }, 1200);
      });
    }
    if (sym) {
      const d = await window.TencentSource.getKline(sym, period, 640);
      if (d.length) return d;
    }
    if (t.secid) {
      const d = await window.EastmoneySource.getKline(t.secid, klt, 1000);
      if (d.length) return d;
    }
    return [];
  }

  /* ---- 对比叠加（compare overlay，会话级不落盘）：零新增取数——候选来自
     EastmoneySource.search（与顶栏搜索同源），K 线复用 klineFor（in-flight 去重 +
     周期分源）。双 stale 守卫（gen 对齐 chartGen、seq 对齐 cmpSeq）防慢响应写回；
     加密主图时间编码不同、跨市场无共同交易日都得到空 points，一律诚实空态（红线 4）。 */
  async function applyCompareOverlay(gen) {
    const t = state.detail;
    if (!t) return;
    const seq = state.cmpSeq;
    const target = state.cmpTarget;
    if (!target) {
      // 无对比：图表侧与 UI 一并收敛（清除对比/换标的/从分时切回来的路径）
      if (state.chart && state.chart.setCompare) state.chart.setCompare(null);
      syncCompareUi('');
      return;
    }
    syncCompareUi('加载对比数据…');
    let rows = [];
    try { rows = await klineFor(state.cmpTarget, state.detailPeriod); } catch { rows = []; }
    // 等待期间切了图（chartGen）/换了标的/换了对比会话（cmpSeq）：一律丢弃
    if (gen !== state.chartGen || state.detail !== t || seq !== state.cmpSeq) return;
    // 主图序列取 setData 过滤脏 bar 后的干净序列（getKlines），与画布完全同源
    const main = (state.chart && state.chart.getKlines) ? state.chart.getKlines() : [];
    const rebased = window.Charts.rebaseCompare(main, rows);
    if (!rebased.points.length) {
      if (seq !== state.cmpSeq) return;    // 空态同样防旧会话覆盖
      if (state.chart && state.chart.setCompare) state.chart.setCompare(null);
      syncCompareUi('没有共同交易日');   // 诚实空态：跨市场无共同交易日/分钟级无交集
      return;
    }
    if (seq !== state.cmpSeq) return;
    if (state.chart && state.chart.setCompare) {
      state.chart.setCompare({ name: target.name || target.code || '', points: rebased.points });
    }
    syncCompareUi('');
  }

  /* 对比 UI 三处收敛：toggle active（= 对比生效中，evtToggle 同款语义）、
     清除按钮显隐、状态行文案（undefined = 保持现有文案不动） */
  function syncCompareUi(statusText) {
    const on = !!state.cmpTarget;
    if (el.kcmpToggle) el.kcmpToggle.classList.toggle('active', on);
    if (el.kcmpClear) el.kcmpClear.hidden = !on;
    if (el.kcmpStatus && statusText !== undefined) el.kcmpStatus.textContent = statusText;
  }


  function updateStar() {
    const t = state.detail;
    if (!t) return;
    const on = window.Store.watchlist.has(t.symbol);
    if (!el.detailStar.querySelector('svg')) el.detailStar.textContent = on ? '★' : '☆';
    el.detailStar.classList.toggle('on', on);
    // 读屏器需要知道按钮身份与收藏状态（卡片墙星标有，详情页这颗曾漏掉）
    el.detailStar.setAttribute('aria-label', on ? '取消收藏' : '收藏');
    el.detailStar.setAttribute('aria-pressed', String(on));
  }

  /* ==================== 新闻流 ==================== */

  async function loadNews() {
    if (!window.NewsSource) return;   // 懒加载包未到（进入该页已由 setTab 挂起）
    const { list, via, feeds, cachedAt } = await window.NewsSource.getNews();
    const known = new Set(state.news.map(x => x.id));
    state.news = list;
    state.newsVia = via;
    state.newsFeeds = Array.isArray(feeds) ? feeds : [];
    state.newsCachedAt = cachedAt;
    state.newsLoadedAt = Date.now();   // 进入新闻 tab 时据此判断要不要立刻重拉
    renderNews(known);
    if (window.HomeWidgets) window.HomeWidgets.patch();
  }

  const NEWS_SRC_ORDER = ['jin10', 'cls', 'wscn', 'gelonghui', 'em', 'sina'];
  const NEWS_SRC_LABELS = { all: '全部来源', jin10: '金十', cls: '财联社', wscn: '见闻', gelonghui: '格隆汇', em: '东财', sina: '新浪' };
  function newsSourceGroup(it) {
    if (window.NewsSource && typeof window.NewsSource.sourceGroupOf === 'function') {
      return window.NewsSource.sourceGroupOf(it);
    }
    const f = it && it.feed;
    if (f === 'em724' || f === 'eastmoney') return 'em';
    if (f === 'sina724' || f === 'sina') return 'sina';
    return f || 'other';
  }

  function getNewsPrefs() {
    const raw = window.Store ? window.Store.get('newsPrefsV1', null) : null;
    if (window.NewsSource && typeof window.NewsSource.normalizePrefs === 'function') {
      return window.NewsSource.normalizePrefs(raw);
    }
    return { mode: 'all', tags: [], customTags: [], sources: [], mutes: [], onlyImportant: false };
  }

  function saveNewsPrefs(next) {
    if (!window.NewsSource) return;
    const norm = window.NewsSource.normalizePrefs(next);
    if (window.Store) window.Store.set('newsPrefsV1', norm);
    if (window.Bus) window.Bus.emit('newsPrefs', norm);
  }

  function getWatchlistSafe() {
    return (window.Store && window.Store.watchlist) ? window.Store.watchlist.all() : [];
  }

  function renderNewsSrcBar() {
    if (!el.newsSrcBar) return;
    const counts = Object.create(null);
    state.news.forEach(it => {
      const g = newsSourceGroup(it);
      counts[g] = (counts[g] || 0) + 1;
    });
    const active = NEWS_SRC_ORDER.filter(g => counts[g] > 0);
    if (state.newsSrc !== 'all' && !counts[state.newsSrc]) state.newsSrc = 'all';
    if (active.length < 2) { el.newsSrcBar.innerHTML = ''; return; }
    el.newsSrcBar.innerHTML = ['all'].concat(active).map(g =>
      `<button class="chip${state.newsSrc === g ? ' active' : ''}" data-newssrc="${g}">${escapeHTML(NEWS_SRC_LABELS[g] || g)}<b class="num">${g === 'all' ? state.news.length : counts[g]}</b></button>`
    ).join('');
  }

  function renderNewsCfgPanel() {
    if (!el.newsCfgPanel) return;
    if (!window.NewsSource) return;
    const prefs = getNewsPrefs();
    const ruleCnt = prefs.tags.length + prefs.customTags.length +
      ((prefs.sources.length > 0 && prefs.sources.length < NEWS_SRC_ORDER.length) ? 1 : 0) +
      prefs.mutes.length + (prefs.onlyImportant ? 1 : 0);
    if (el.newsAllBtn) el.newsAllBtn.classList.toggle('active', prefs.mode === 'all');
    if (el.newsMyBtn) {
      el.newsMyBtn.classList.toggle('active', prefs.mode === 'my');
      el.newsMyBtn.innerHTML = ruleCnt > 0 ? `我的流<b class="num">${ruleCnt}</b>` : '我的流';
    }
    if (el.newsCfgBtn) {
      el.newsCfgBtn.classList.toggle('active', state.newsCfgOpen);
      el.newsCfgBtn.setAttribute('aria-expanded', String(state.newsCfgOpen));
    }
    if (!state.newsCfgOpen) {
      el.newsCfgPanel.hidden = true;
      return;
    }
    const NS = window.NewsSource;
    const presetsHtml = (NS.PREFS_PRESETS || []).map(p =>
      `<button type="button" class="chip" data-evncpreset="${escapeHTML(p.id)}">${escapeHTML(p.label)}</button>`
    ).join('');
    const builtinTags = (NS.TAG_DEFS || []).filter(t => !(t.cryptoOnly && !CRYPTO_ON)).map(t =>
      `<button type="button" class="chip${prefs.tags.includes(t.id) ? ' active' : ''}" data-evnctag="${escapeHTML(t.id)}">${escapeHTML(t.label)}</button>`
    ).join('');
    const customTagsHtml = prefs.customTags.map(kw =>
      `<span class="chip active nc-rem"><span>${escapeHTML(kw)}</span><button type="button" class="nc-del" data-evncdeltag="${escapeHTML(kw)}" aria-label="删除自定义标签 ${escapeHTML(kw)}">×</button></span>`
    ).join('');
    const srcHtml = (NS.SRC_GROUPS || NEWS_SRC_ORDER).map(g =>
      `<button type="button" class="chip${prefs.sources.includes(g) ? ' active' : ''}" data-evncsrc="${escapeHTML(g)}">${escapeHTML((NS.SRC_LABELS && NS.SRC_LABELS[g]) || NEWS_SRC_LABELS[g] || g)}</button>`
    ).join('');
    const muteHtml = prefs.mutes.map(kw =>
      `<span class="chip nc-rem"><span>${escapeHTML(kw)}</span><button type="button" class="nc-del" data-evncdelmute="${escapeHTML(kw)}" aria-label="移除屏蔽词 ${escapeHTML(kw)}">×</button></span>`
    ).join('');
    el.newsCfgPanel.innerHTML = `
      <div class="nc-sec nc-top">
        <span class="nc-label">一键模板</span>
        <div class="nc-chips">${presetsHtml}</div>
        <div class="nc-top-acts">
          <button type="button" class="hw-more" data-evncreset>重置</button>
          <button type="button" class="hw-more" data-evncclose>收起</button>
        </div>
      </div>
      <div class="nc-sec">
        <span class="nc-label">关注标签（多选）</span>
        <div class="nc-chips">${builtinTags}${customTagsHtml}</div>
        <form class="nc-form" data-evncaddtag-form>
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
          <button type="button" class="chip${prefs.onlyImportant ? ' active' : ''}" data-evncimp>仅看重要快讯</button>
          ${muteHtml}
        </div>
        <form class="nc-form" data-evncaddmute-form>
          <input class="nc-inp" type="text" maxlength="20" placeholder="屏蔽噪音词，如 票房 / 天气 / 寒潮" aria-label="屏蔽词">
          <button type="submit" class="chip">屏蔽</button>
        </form>
      </div>`;
    el.newsCfgPanel.hidden = false;
  }

  function renderNewsTagBar() {
    if (!el.newsTagBar) return;
    if (!window.NewsSource) return;
    const prefs = getNewsPrefs();
    const watchlist = getWatchlistSafe();
    const counts = Object.create(null);
    const labels = Object.create(null);
    state.news.forEach(it => {
      window.NewsSource.tagsOf(it, { watchlist, customTags: prefs.customTags, cryptoOn: CRYPTO_ON }).forEach(t => {
        counts[t.id] = (counts[t.id] || 0) + 1;
        if (!labels[t.id]) labels[t.id] = t.watch ? '自选相关' : t.label;
      });
    });
    if (state.newsTag !== 'all' && !counts[state.newsTag]) state.newsTag = 'all';
    const ordered = [];
    const used = new Set();
    const push = (id) => { if (!used.has(id) && counts[id]) { used.add(id); ordered.push(id); } };
    if (counts.watch) push('watch');
    prefs.customTags.forEach(kw => push('custom:' + kw));
    prefs.tags.forEach(id => push(id));
    Object.keys(counts).sort((a, b) => counts[b] - counts[a]).forEach(push);
    if (!ordered.length) { el.newsTagBar.innerHTML = ''; return; }
    const subSet = new Set(prefs.tags.concat(prefs.customTags.map(k => 'custom:' + k)));
    el.newsTagBar.innerHTML = `<button class="chip${state.newsTag === 'all' ? ' active' : ''}" data-newstag="all">全部标签</button>` +
      ordered.map(id => {
        const sub = subSet.has(id) ? ' is-sub' : '';
        return `<button class="chip${state.newsTag === id ? ' active' : ''}${sub}" data-newstag="${escapeHTML(id)}">${escapeHTML(labels[id] || id)}<b class="num">${counts[id]}</b></button>`;
      }).join('');
  }

  function newsFiltered() {
    if (!window.NewsSource) return [];
    const kw = (el.searchInput.value || '').trim();
    const isNewsView = state.tab === 'events' && state.eventsSub === 'news';
    const prefs = getNewsPrefs();
    return window.NewsSource.filterList(state.news, prefs, {
      watchlist: getWatchlistSafe(),
      cryptoOn: CRYPTO_ON,
      activeTag: state.newsTag,
      market: state.newsMkt,
      source: state.newsSrc,
      cat: state.newsCat,
      keyword: isNewsView ? kw : '',
    });
  }

  // 新闻板块 pill：由当前新闻池动态生成（有内容的板块才显示），横滚
  function renderNewsCatBar() {
    if (!window.NewsSource) return;
    if (!el.newsCatBar) return;
    const counts = {};
    state.news.forEach(it => {
      const c = window.NewsSource.classify(it);
      if (c) counts[c] = (counts[c] || 0) + 1;
    });
    const chainNames = {};
    window.INDUSTRY_CHAINS.forEach(c => { chainNames[c.id] = c.name; });
    chainNames.macro = '宏观';
    const cats = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
    if (!cats.length) { el.newsCatBar.innerHTML = ''; return; }
    el.newsCatBar.innerHTML = ['all'].concat(cats).map(c =>
      `<button class="chip${state.newsCat === c ? ' active' : ''}" data-newscat="${c}">${c === 'all' ? '全部板块' : escapeHTML(chainNames[c] || c)}<b class="num">${c === 'all' ? state.news.length : counts[c]}</b></button>`
    ).join('');
  }

  // 新闻时间：绝对时刻（mono），比相对时间"X 分钟前"更符合终端/报刊排版
  function fmtNewsTime(ts) {
    if (!ts) return '--';
    const d = new Date(ts);
    const p = (x) => String(x).padStart(2, '0');
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    return sameDay ? p(d.getHours()) + ':' + p(d.getMinutes())
      : (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  const newsItemHTML = (it, isNew, itemTags) => {
    // 只放行 http(s)，防 javascript: 之类 scheme（escapeHTML 挡不住协议层）
    const safeUrl = /^https?:\/\//i.test(it.url || '') ? it.url : '';
    const titleHtml = safeUrl
      ? `<a class="news-title" href="${escapeHTML(safeUrl)}" target="_blank" rel="noopener">${escapeHTML(it.title)}</a>`
      : `<div class="news-title">${escapeHTML(it.title)}</div>`;
    const impCls = it.important ? ' is-imp' : '';
    const tags = Array.isArray(itemTags) ? itemTags.slice(0, 3) : [];
    const tagsHtml = tags.length
      ? `<div class="news-tags">${tags.map(tg => {
        const cls = tg.watch ? ' is-watch' : (tg.custom ? ' is-custom' : '');
        return `<button type="button" class="news-tag${cls}" data-newspicktag="${escapeHTML(tg.id)}">#${escapeHTML(tg.label)}</button>`;
      }).join('')}</div>`
      : '';
    return `<div class="news-item${isNew ? ' news-new' : ''}${impCls}" data-id="${escapeHTML(it.id)}">
        <div class="news-meta">
          <span class="num">${escapeHTML(fmtNewsTime(it.time))}</span>
          ${it.important ? '<span class="news-imp">重要</span>' : ''}
          <span class="news-src">${escapeHTML(it.source || it.feedLabel || '财经快讯')}</span>
        </div>
        ${titleHtml}
        ${it.summary ? `<div class="news-summary">${escapeHTML(it.summary)}</div>` : ''}
        ${tagsHtml}
      </div>`;
  };

  function renderNews(knownIds) {
    if (!window.NewsSource) return;
    renderNewsCfgPanel();
    renderNewsTagBar();
    renderNewsSrcBar();
    renderNewsCatBar();
    const prefs = getNewsPrefs();
    const watchlist = getWatchlistSafe();
    const hasRules = window.NewsSource.hasActiveMyRules(prefs);
    const fm = window.NewsSource.FEED_META || {};
    const viaTxt = state.newsVia === 'cache' ? '缓存 · ' + fmtTime(state.newsCachedAt)
      : state.newsVia === 'multi'
        ? '多源快讯（' + [...new Set(state.newsFeeds.map(f => (fm[f] && fm[f].label) || f))].join('·') + '）'
        : state.newsVia === 'eastmoney' ? '备用源 · 东方财富'
          : (state.newsVia && fm[state.newsVia]) ? fm[state.newsVia].full
            : state.newsVia === 'sina' ? '新浪滚动' : '暂无数据源';
    if (prefs.mode === 'my' && !hasRules) {
      el.newsSub.textContent = `${viaTxt} · 尚未配置「我的流」规则 · 页面每 30s 拉取`;
      const pBtns = (window.NewsSource.PREFS_PRESETS || []).map(p =>
        `<button type="button" class="chip" data-evncpreset="${escapeHTML(p.id)}">${escapeHTML(p.label)}</button>`
      ).join('');
      el.newsList.innerHTML = `<div class="hw-news-onboard">
        <div class="hw-no-title">打造你的专属新闻流</div>
        <div class="hw-no-sub">选择一个模板，或点上方「定制我的新闻流」自由选择关注标签、自选股、新闻源与屏蔽词。</div>
        <div class="nc-chips">${pBtns}<button type="button" class="chip active" id="newsOnboardCfg">打开定制</button></div>
      </div>`;
      state.newsFilterKey = null;
      return;
    }
    const list = newsFiltered();
    const shown = Math.min(list.length, 120);
    const modeNote = prefs.mode === 'my' ? ` · 我的流命中 ${list.length}/${state.news.length}` : '';
    el.newsSub.textContent = `${viaTxt}${modeNote} · 显示 ${shown} / 共 ${list.length} 条 · 页面每 30s 拉取`;
    if (!list.length) {
      el.newsList.innerHTML = '<div class="empty">当前标签或筛选条件下暂无相关新闻</div>';
      state.newsFilterKey = null;
      return;
    }

    const tagsFor = (it) => window.NewsSource.tagsOf(it, { watchlist, customTags: prefs.customTags, cryptoOn: CRYPTO_ON });
    const isNewsSearch = state.tab === 'events' && state.eventsSub === 'news';
    const filterKey = JSON.stringify(prefs) + '|' + state.newsTag + '|' + state.newsSrc + '|' + state.newsMkt + '|' + state.newsCat + '|' +
      (isNewsSearch ? (el.searchInput.value || '').trim().toLowerCase() : '');
    const domSeq = Array.from(el.newsList.querySelectorAll('.news-item')).map(n => n.dataset.id);
    const newList = list.slice(0, shown);
    const domSet = new Set(domSeq);
    const fresh = newList.filter(it => !domSet.has(it.id));
    const kept = newList.filter(it => domSet.has(it.id)).map(it => it.id);
    const removed = domSeq.filter(id => !newList.some(it => it.id === id));
    const purePrepend = state.newsFilterKey === filterKey && domSeq.length > 0 &&
      removed.length === 0 && kept.join('') === domSeq.join('');
    const anim = !reduceMotion() && knownIds && knownIds.size;

    if (purePrepend) {
      if (fresh.length) {
        const frag = document.createElement('template');
        frag.innerHTML = fresh.map(it => newsItemHTML(it, anim && !knownIds.has(it.id), tagsFor(it))).join('');
        el.newsList.prepend(frag.content);
      }
      // 超出 120 条的旧节点从尾部裁掉；时间文案原地刷新（"X 分钟前"随时间走）
      const nodes = el.newsList.querySelectorAll('.news-item');
      for (let i = nodes.length - 1; i >= shown; i--) nodes[i].remove();
      const byId = new Map(state.news.map(x => [x.id, x]));
      el.newsList.querySelectorAll('.news-item').forEach(n => {
        const it = byId.get(n.dataset.id);
        if (!it) return;
        const t = n.querySelector('.news-meta .num');
        const txt = fmtNewsTime(it.time);
        if (t && t.textContent !== txt) t.textContent = txt;
      });
      state.newsFilterKey = filterKey;
      return;
    }

    el.newsList.innerHTML = list.slice(0, 120).map(it => newsItemHTML(it, anim && knownIds && !knownIds.has(it.id), tagsFor(it))).join('');
    state.newsFilterKey = filterKey;
  }

  /* ==================== 大V喊单（新闻聚合口径） ==================== */
  // 免费无推特 API：用新浪+东财新闻池按人名关键词聚合"关于他们的发言/动作"，诚实标注口径。
  async function loadVoices() {
    if (!window.NewsSource) return;   // 懒加载包未到
    const gen = ++state.voicesGen;
    el.voicesList.innerHTML = '<div class="sk sk-row"></div>'.repeat(4);
    // 喊单页要的新闻池和快讯页是**同一组接口**（新浪财经 + 东财财经要闻）。
    // 原来两处各打一轮：一分钟里同一组接口被请求两次，外部源的压力和我们的延迟都白翻倍。
    // 快讯那边刚取过、还新鲜，就直接用它的结果；没有或太旧了才自己再拉一轮。
    const fresh = state.news && state.news.length &&
      Date.now() - (state.newsLoadedAt || 0) < 55000;
    const pool = fresh ? state.news : await window.NewsSource.getNewsPool(60);
    if (gen !== state.voicesGen) return;
    state.voices = pool.filter(it => window.NewsSource.matchVoices(it).length);
    state.voicesAt = Date.now();
    renderVoices();
  }

  function renderVoices() {
    if (!window.NewsSource) return;
    if (!el.voicesList) return;
    const list = state.voices || [];
    el.voicesSub.textContent = list.length
      ? `${list.length} 条 · 新浪+东财新闻聚合 · 页面每 60s 拉取 · 非原始推文`
      : '新闻池里暂时没有相关发言（口径：新闻聚合，非原始推文）';
    if (!list.length) {
      el.voicesList.innerHTML = '<div class="empty">暂无相关新闻</div>';
      return;
    }
    el.voicesList.innerHTML = list.slice(0, 60).map(it => {
      const people = window.NewsSource.matchVoices(it);
      const badges = people.map(p => `<span class="vb"><span class="vb-en">${escapeHTML(p.en)}</span>${escapeHTML(p.name)}<span class="vb-title">${escapeHTML(p.title)}</span></span>`).join('');
      const safeUrl = /^https?:\/\//i.test(it.url || '') ? it.url : '';
      const tag = safeUrl ? 'a' : 'div';
      const href = safeUrl ? ` href="${escapeHTML(safeUrl)}" target="_blank" rel="noopener"` : '';
      return `<${tag} class="news-item voice-item"${href}>
        <div class="news-meta"><span class="num">${escapeHTML(fmtNewsTime(it.time))}</span><span class="news-src">${escapeHTML(it.source)}</span></div>
        <div class="voice-badges">${badges}</div>
        <div class="news-title">${escapeHTML(it.title)}</div>
        ${it.summary ? `<div class="news-summary">${escapeHTML(it.summary)}</div>` : ''}
      </${tag}>`;
    }).join('');
  }

  /* ==================== 全球指数 ticker（日/德/英/法/韩/印） ====================
     清单在 js/data/universe.js 里（GLOBAL_INDEX）——那边是跨站共享的标的清单，
     科普站要靠它判断「终端能不能链到本站的哪一页」，所以不放本地。 */
  const GLOBAL_IDX = (window.GLOBAL_INDEX || []).map((x) => ({
    symbol: x.symbol, secid: x.secid, flag: x.flag, name: x.name,
  }));
  async function loadGlobe() {
    if (state.globeLoading) return;            // v3.3：提前并发启动后，setTab 再触发不重复请求
    // v3.3：先用缓存把这一条铺上，网络回来再刷新（老访客不再看 566ms 的空条）
    if (!state.globeQuotes) {
      const cached = [];
      GLOBAL_IDX.forEach(function (x) {
        const c = Cache.raw('gq:' + x.secid);
        if (c && c.val) cached.push(Object.assign({}, c.val, { cachedAt: c.at }));
      });
      if (cached.length) {
        state.globeQuotes = new Map(cached.map(function (q) { return [q.secid, q]; }));
        renderGlobe();
      }
    }
    state.globeLoading = true;
    let qs = [];
    try { qs = await window.EastmoneySource.getQuotes(GLOBAL_IDX.map(x => x.secid)) || []; }
    catch (e) { qs = []; }
    finally { state.globeLoading = false; }
    if (!qs.length && window.SinaSource) {
      const SINA_TO_GL = {
        int_nikkei: '100.N225', znb_DAX: '100.GDAXI', znb_UKX: '100.FTSE',
        znb_CAC: '100.FCHI', znb_KOSPI: '100.KS11', znb_SENSEX: '100.SENSEX',
      };
      try {
        const sList = await window.SinaSource.getQuotes(Object.keys(SINA_TO_GL));
        qs = sList.map(q => SINA_TO_GL[q.symbol] ? Object.assign({}, q, { secid: SINA_TO_GL[q.symbol], symbol: 'EM:' + SINA_TO_GL[q.symbol] }) : null).filter(Boolean);
      } catch { /* 保持空走降级 */ }
    }
    if (qs.length) {
      qs.forEach(function (q) { if (q && q.secid) Cache.set('gq:' + q.secid, q); });
      state.globeQuotes = new Map(qs.map(q => [q.secid, q]));
      renderGlobe();
      if (window.HomeWidgets) window.HomeWidgets.patch();
    } else if (!state.globeQuotes || !state.globeQuotes.size) {
      // 首拉失败/空结果：不能把 6 个骨架格永远钉在地球条上（骨架是静态 HTML，没人来收）。
      // 置成空 Map（真值）让 60s 调度器照常重试，同时铺一条诚实空态。
      state.globeQuotes = new Map();
      renderGlobe();
    }
  }

  function renderGlobe() {
    if (!el.globeBar || !state.globeQuotes) return;
    const cells = GLOBAL_IDX.map(x => {
      const q = state.globeQuotes.get(x.secid);
      if (!q) return '';
      const cls = pctClass(q.changePct);
      const digits = U.priceDigits(q.price);
      // 与 hero-cell 同构：国旗+名称 / 大数字 / 涨跌行——六大市场与中美平级，不再挤成一行小字。
      // 接入 K 线（用户 2026-10-20："图片上的指数都没有接入 k 线"）：
      // 这六张卡原先是纯展示卡，点不开。symbol 用 EM:<东财 secid>，
      // 详情页的 klineForRaw 会自动按「腾讯 → 东财」降级取日K；
      // 两边都取不到时详情页整块收起（不留空壳），不编假线。
      return `<div class="gcard" data-gidx="${escapeHTML(x.secid)}" tabindex="0" role="button"
        aria-label="${escapeHTML(quoteAriaLabel(x.name, q, digits))}" title="点击看 ${escapeHTML(x.name)} 走势">
        <div class="hero-label"><span>${window.Flags.flag(x.flag)}${escapeHTML(x.name)}</span></div>
        <div class="hero-value">${fmt(q.price, digits)}</div>
        <div class="hero-chg ${cls}"><span>${fmtChg(q.change, digits)}  ${fmtPct(q.changePct)}</span></div>
      </div>`;
    }).join('');
    el.globeBar.innerHTML = cells || '<span class="gcell">全球指数暂不可用 · 稍后自动重试</span>';   // .gcell 整行跨满居中（.empty 在 6 列栅格里只占 1 列）
  }

  /* ==================== 全球事件（GDELT 采集 JSON → 地球 / 列表 / K线标记） ==================== */

  function eventsFiltered() {
    if (state.eventsType === 'all') return state.events || [];
    return (state.events || []).filter(e => e.type === state.eventsType);
  }

  async function loadEvents() {
    const { events, via, generatedAt, stale, source } = await window.EventsSource.getEvents();
    state.events = events;
    state.eventsVia = via;
    state.eventsSource = source;
    state.eventsLoadedAt = Date.now();
    state.eventsGeneratedAt = generatedAt || null;   // S2：产物生成时间给健康度浮层（EventsSource 已折算成 ms）
    renderGlobeStatus();
    renderEvTypeBar();
    renderEventList();
    renderGlobeLegend();
    renderEvAltStrip();
    applyDetailEvents();   // 新事件可能补上 K 线标记
    syncGeoViews();
    if (window.HomeWidgets) window.HomeWidgets.patch();
  }

  let _evAltData = null;
  let _evAltOpen = '';
  function loadEvAltStrip() {
    if (!window.AltIndicesSource || typeof window.AltIndicesSource.getAll !== 'function') return;
    window.AltIndicesSource.getAll().then((d) => {
      _evAltData = d;
      renderEvAltStrip();
    }).catch(() => {});
  }

  function renderEvAltStrip() {
    const strip = el.evAltStrip;
    const detail = el.evAltDetail;
    if (!strip) return;
    const AS = window.AltIndicesSource;
    const evs = state.events || [];
    const geoCnt = evs.filter((e) => e.type === 'conflict' || e.type === 'geopolitics').length;
    const geoPct = evs.length ? Math.round((geoCnt / evs.length) * 100) : 0;

    if (!_evAltData && !evs.length) {
      strip.hidden = true;
      if (detail) detail.hidden = true;
      return;
    }
    const geo = (_evAltData && _evAltData.geopolitics) || {};
    const pz = AS ? AS.pizzintSummary(geo.pizzint) : { live: false, badge: '待加载', sub: '—', tone: 'neutral', detailText: '' };
    const ep = geo.epu;
    const wh = AS ? AS.wikiHeadline(geo.wikiPulse) : null;

    const epRatio = ep && ep.mean30 > 0 ? ep.value / ep.mean30 : 1;
    const epTone = epRatio >= 1.5 ? 'warn' : (epRatio >= 1.15 ? 'accent' : 'neutral');

    strip.innerHTML = `
      <button type="button" class="alt-chip${_evAltOpen === 'pizza' ? ' active' : ''}" data-evalt="pizza">
        <span class="alt-chip-k">五角大楼披萨指数</span>
        <span class="alt-chip-v num is-${pz.tone}">${escapeHTML(pz.badge)}</span>
        <span class="alt-chip-s">${escapeHTML(pz.sub)}</span>
      </button>
      <button type="button" class="alt-chip${_evAltOpen === 'epu' ? ' active' : ''}" data-evalt="epu">
        <span class="alt-chip-k">政策不确定性 EPU</span>
        <span class="alt-chip-v num is-${epTone}">${ep ? Number(ep.value).toFixed(0) : '--'}</span>
        <span class="alt-chip-s num">${ep && ep.mean30 != null ? ('30日均值 ' + Number(ep.mean30).toFixed(0) + ' · ' + ep.asof.slice(5)) : '等待快照'}</span>
      </button>
      <button type="button" class="alt-chip${_evAltOpen === 'wiki' ? ' active' : ''}" data-evalt="wiki">
        <span class="alt-chip-k">维基关注度脉冲</span>
        <span class="alt-chip-v num is-${wh ? wh.tone : 'neutral'}">${wh ? (wh.ratio.toFixed(2) + '×') : '--'}</span>
        <span class="alt-chip-s">${wh ? (escapeHTML(wh.shortName) + ' · ' + escapeHTML(wh.statusZh)) : '等待快照'}</span>
      </button>
      <button type="button" class="alt-chip" data-evalt="conflict">
        <span class="alt-chip-k">本轮冲突/地缘占比</span>
        <span class="alt-chip-v num is-${geoPct >= 30 ? 'warn' : 'accent'}">${evs.length ? (geoPct + '%') : '--'}</span>
        <span class="alt-chip-s num">${evs.length ? (geoCnt + ' / ' + evs.length + ' 条 · 点此筛选') : '事件加载中'}</span>
      </button>`;
    strip.hidden = false;

    if (!strip.dataset.bound) {
      strip.dataset.bound = '1';
      strip.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-evalt]');
        if (!btn) return;
        const kind = btn.getAttribute('data-evalt');
        if (kind === 'conflict') {
          state.eventsType = state.eventsType === 'conflict' ? 'all' : 'conflict';
          renderEvTypeBar();
          renderEventList();
          renderGlobeLegend();
          syncGeoViews();
          return;
        }
        _evAltOpen = _evAltOpen === kind ? '' : kind;
        renderEvAltStrip();
      });
    }

    if (!detail) return;
    if (!_evAltOpen) { detail.hidden = true; detail.innerHTML = ''; return; }
    if (_evAltOpen === 'pizza') {
      const pObj = geo.pizzint || {};
      const venues = Array.isArray(pObj.venues) ? pObj.venues : [];
      detail.innerHTML = `<div class="alt-detail-head"><strong>五角大楼披萨指数（PizzINT）</strong><span class="alt-card-meta num">${escapeHTML(pObj.checkedAt ? '探测 ' + pObj.checkedAt.slice(0, 16).replace('T', ' ') + 'Z' : '')}</span></div>
        <p class="alt-card-note">${escapeHTML(pz.detailText)}</p>
        ${venues.length ? `<div class="alt-sub-grid">${venues.slice(0, 8).map((v) => `<div class="alt-sub-item"><span class="alt-sub-k">${escapeHTML(v.name)}</span><span class="num alt-sub-v${v.isSpike ? ' is-warn' : ''}">${v.busyness != null ? v.busyness + '%' : '--'}${v.ratio != null ? ' (' + v.ratio + '×)' : ''}</span></div>`).join('')}</div>` : '<p class="alt-card-meta">说明：本站严格遵守不伪造数据原则。PizzINT 上游当前返回 ' + escapeHTML(pObj.httpStatus ? ('HTTP ' + pObj.httpStatus) : (/timeout|abort/i.test(String(pObj.reason || '')) ? '连接超时' : (pObj.reason || '不可达'))) + '，待上游恢复 200 后采集脚本将自动回填各门店繁忙度与 DOUGHCON 等级。</p>'}`;
      detail.hidden = false;
    } else if (_evAltOpen === 'epu') {
      detail.innerHTML = `<div class="alt-detail-head"><strong>美国经济政策不确定性指数（FRED · USEPUINDXD）</strong><span class="alt-card-meta num">${ep ? escapeHTML(ep.asof) : ''}</span></div>
        <p class="alt-card-note">统计主流报纸中经济、政策与不确定性相关词汇共现频率，高于 30 日均值显著飙升时常对应关税、财政或地缘博弈升温期。${ep && ep.prev != null ? ' 前值 ' + ep.prev + '，30 日均值 ' + ep.mean30 + '。' : ''}</p>`;
      detail.hidden = false;
    } else if (_evAltOpen === 'wiki') {
      const list = wh && Array.isArray(wh.list) ? wh.list : [];
      detail.innerHTML = `<div class="alt-detail-head"><strong>维基百科地缘/衰退词条关注度脉冲</strong><span class="alt-card-meta num">${wh ? escapeHTML(wh.latestDate) : ''} · 对比前 30 日均值</span></div>
        <div class="alt-sub-grid">${list.map((it) => `<div class="alt-sub-item"><span class="alt-sub-k">${escapeHTML(it.label)}</span><span class="num alt-sub-v is-${it.status === 'spike' ? 'warn' : (it.status === 'elevated' ? 'accent' : 'neutral')}">${Number(it.views).toLocaleString()} 次 · ${Number(it.ratio).toFixed(2)}×</span></div>`).join('')}</div>
        <p class="alt-card-meta">注：仅反映公众信息搜索热度，易受新闻标题党与周期话题干扰，不构成事件预测。</p>`;
      detail.hidden = false;
    }
  }

  // 状态行：新鲜度看"最新事件的年龄"而不是文件生成时间——
  // "2 小时没有新事件"是世界太平，不是数据坏了；只有最新事件本身变旧才是真滞后。
  // （旧逻辑按 generatedAt+30min 判滞后，采集节奏一慢就永久亮"滞后"吓人）
  function renderGlobeStatus() {
    if (!el.globeStatus) return;
    if (!state.eventsVia) {
      el.globeStatus.classList.add('warn');
      el.globeStatus.textContent = '数据更新中，请稍候 · 通常几分钟内自动恢复';
      return;
    }
    const evs = state.events || [];
    const newest = evs.reduce((m, e) => Math.max(m, e.publishedAt || 0), 0);
    const ageMs = newest ? Date.now() - newest : 0;
    const stale = !newest || ageMs > 2 * 3600 * 1000;   // 最新事件也老过 2 小时 = 上游真停了
    el.globeStatus.classList.toggle('warn', stale);
    const ageTxt = newest ? fmtAgo(newest) : '时间未知';
    // 这一行只讲两件事：数据从哪来、还新不新。
    // 地图点数统计是地图自己的信息（它有独立的图例与落点），
    // 塞进状态行会把它撑成一长串换行，把工具栏顶高——信息各归其位。
    // v3：只留「来源 · 最新事件多长时间前 · 是否滞后」，去掉采集器技术名（GDELT DOC 2.0/artlist 这类）。
    const src = (state.eventsVia === 'cache' ? '缓存 · ' : '') +
      String(state.eventsSource || '').replace(/（[^）]*）/g, '').replace(/s*DOCs*[d.]*/i, '').trim() +
      ' · 最新 ' + ageTxt +
      (stale ? ' · 已滞后' : '');
    el.globeStatus.textContent = src;
    el.globeStatus.title = src;
  }

  function renderEvTypeBar() {
    if (!el.evTypeBar) return;
    if (!window.Events) return;   // 懒加载包未到：先不画类型条（包到了会重画）
    const list = state.events || [];
    if (!list.length) { el.evTypeBar.innerHTML = ''; return; }
    const counts = {};
    list.forEach(e => { counts[e.type] = (counts[e.type] || 0) + 1; });
    const types = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
    el.evTypeBar.innerHTML = ['all'].concat(types).map(t => {
      const meta = window.Events.TYPE_META[t];
      const dot = meta ? `<i class="ev-dot" style="background:${meta.color}"></i>` : '';
      const label = t === 'all' ? '全部类型' : window.Events.typeLabel(t);
      return `<button class="chip${state.eventsType === t ? ' active' : ''}" data-evtype="${t}">${dot}${label}<b class="num">${t === 'all' ? list.length : counts[t]}</b></button>`;
    }).join('');
  }

  function renderGlobeLegend() {
    if (!window.Events) return;   // 懒加载包未到
    const html = Array.from(new Set(eventsFiltered().map(e => e.type))).slice(0, 6).map(t =>
      `<span class="gl-item"><i class="ev-dot" style="background:${window.Events.typeColor(t)}"></i>${escapeHTML(window.Events.typeLabel(t))}</span>`).join('');
    if (el.mapLegend) el.mapLegend.innerHTML = html;
  }

  function renderEventList() {
    if (!el.eventList) return;
    if (!window.Events) return;   // 懒加载包未到
    const list = eventsFiltered();
    if (!list.length) {
      el.eventList.innerHTML = '<div class="empty">暂无事件数据 · 数据更新中，稍后自动出现</div>';
      return;
    }
    // 列表截断到 80 条要有明示：否则"列表 80 条 vs 统计 102 条"看起来像丢了数据
    const sliced = list.slice(0, 80);
    el.eventList.innerHTML = sliced.map(ev => {
      const sel = state.selEvent && state.selEvent.id === ev.id;
      return `<div class="news-item event-row${sel ? ' sel' : ''}" data-ev="${escapeHTML(ev.id)}" tabindex="0" role="button"
          aria-label="${escapeHTML(ev.title)}">
        <div class="news-meta">
          <span class="ev-dot" style="background:${window.Events.typeColor(ev.type)}"></span>
          <span>${escapeHTML(window.Events.typeLabel(ev.type))}</span>
          <span class="num">${escapeHTML(fmtNewsTime(ev.publishedAt))}</span>
          <span class="news-src">${escapeHTML(ev.source || '')}</span>
          ${ev.importance === 'high' ? '<span class="ev-imp">重要</span>' : ''}
        </div>
        <div class="news-title">${escapeHTML(ev.title)}</div>
      </div>`;
    }).join('') + (list.length > 80 ? `<div class="empty">共 ${list.length} 条 · 仅显示最近 80 条</div>` : '');
  }

  /* ==================== 市场预测（Polymarket 隐含概率，只读展示） ====================
     采集在 Actions（30 分钟/轮）产出静态 JSON，浏览器只读自己的文件（同 gdelt.js 架构）。
     合规口径：只展示"事件发生概率"；行数据无链接字段，UI 不外链、不引导交易；
     概率是市场定价隐含值，副标题与页脚都注明"仅供参考，不构成预测或投资建议"。

     图形层（2026-10-20）：每个事件一张卡——
       · 环图：只给互斥事件（Polymarket negRisk，档位互不重叠、合计≈100%）。
         独立问句型事件（"停火持续到10月22吗/24吗"这类嵌套问句）只给概率条——
         画成环图等于暗示了并不存在的互斥关系，是范畴错误；
       · 概率走势：该档位近 7 天的隐含概率序列（CLOB 公开只读历史，采集端回填）。
         点档位行即可切换走势图跟的是哪个档位。历史缺失就显示空态，不画假线。 */

  async function loadPmMarkets() {
    const res = await window.PmSource.getMarkets();
    // 历史是可选件：拿不到只影响走势图，不能拖垮整个面板
    const hist = await window.PmSource.getHistory().catch(() => ({ grid: null }));
    state.pmEvents = res.events;
    state.pmVia = res.via;
    state.pmGenAt = res.generatedAt;
    state.pmStale = !!res.stale;   // 采集 30 分钟一轮，超过 1 小时没更新 = 已滞后
    state.pmHistory = (hist && hist.grid) ? hist.grid : null;
    state.pmLoadedAt = Date.now();
    renderPmList();
    if (window.HomeWidgets) window.HomeWidgets.patch();
  }

  function renderPmList() {
    if (!window.Polymarket) return;   // 懒加载包未到：预测卡先不画
    if (!el.pmList) return;
    const list = state.pmEvents || [];
    if (el.pmSub) {
      if (!state.pmVia) {
        el.pmSub.textContent = '数据更新中，请稍候 · 概率仅为市场隐含参考';
      } else {
        // 这里**不能写"实时"**：via='live' 的意思是"这次成功读到了采集产物文件"，
        // 而采集本身是 30 分钟一轮的定时任务，不是实时行情。
        // 之前写「实时」会和后面的「数据 5 小时前」自相矛盾（用户看到会以为标注错了）。
        // 口径改成"定时采集"，并按数据年龄给出准确的措辞。
        const stale = state.pmStale;
        const ageTxt = state.pmGenAt ? '数据 ' + fmtAgo(state.pmGenAt) : '';
        const viaTxt = state.pmVia === 'cache' ? '本地缓存' : '定时采集';
        // v3：标题下一行只留「口径 + 新鲜度」，免责声明收进底部说明，不再在页头重复一遍
        el.pmSub.textContent = `隐含概率 · ${viaTxt}${ageTxt ? ' · ' + ageTxt : ''}${stale ? ' · 已滞后' : ''}`;
      }
    }
    const V = window.PMView;
    if (el.pmOverview) el.pmOverview.innerHTML = V.overviewHTML(list);
    if (!list.length) {
      el.pmList.innerHTML = state.pmVia
        ? '<div class="empty">暂无符合口径的预测市场数据（只保留可能影响市场的类别）</div>'
        : '<div class="empty">采集任务未运行或不可达 · 稍后自动恢复，绝不造假数据</div>';
      return;
    }
    // 渲染在 js/pmview.js（纯数据→HTML，可离线单测）；这里只做取数与交互状态
    const groups = window.Polymarket.groupByCategory(list);
    el.pmList.innerHTML = V.sectionsHTML(groups, {
      history: state.pmHistory,
      sel: state.pmSel,
      expand: state.pmExpand,
    });
  }

  function renderEventDetail(ev) {
    if (!el.eventDetail) return;
    if (!ev) { el.eventDetail.hidden = true; el.eventDetail.innerHTML = ''; return; }
    const meta = window.Events.TYPE_META[ev.type] || {};
    const isCryptoSym = (s) => /USDT$/i.test(s);
    const rel = ev.relatedSymbols.filter(s => CRYPTO_ON || !isCryptoSym(s)).map(sym => {
      const q = findQuote(sym);
      return { sym, name: q ? q.name : sym };
    });
    const safeUrl = /^https?:\/\//i.test(ev.sourceUrl || '') ? ev.sourceUrl : '';
    el.eventDetail.hidden = false;
    el.eventDetail.innerHTML = `<div class="evd-head" style="border-left-color:${meta.color || '#8a93a6'}">
        <span class="evd-type" style="color:${meta.color || '#8a93a6'}">${escapeHTML(window.Events.typeLabel(ev.type))}</span>
        ${ev.importance === 'high' ? '<span class="ev-imp">重要</span>' : ''}
        <span class="num evd-time">${escapeHTML(fmtNewsTime(ev.publishedAt))}</span>
        <button class="evd-close" data-evclose aria-label="关闭事件详情">×</button>
      </div>
      <div class="evd-title">${escapeHTML(ev.title)}</div>
      <div class="evd-meta num">来源 ${escapeHTML(ev.source || '--')}${safeUrl ? ` · <a href="${escapeHTML(safeUrl)}" target="_blank" rel="noopener">原文链接</a>` : ''}${ev.country ? ' · ' + escapeHTML(ev.country) : ''}</div>
      ${rel.length ? `<div class="evd-rel"><span class="evd-rel-label">直接关联</span>${rel.map(r =>
        `<button class="rel-chip num" data-relsym="${escapeHTML(r.sym)}">${escapeHTML(r.name)}</button>`).join('')}</div>` : ''}
      ${(ev.relatedAssets && ev.relatedAssets.length) ? `<div class="evd-rel"><span class="evd-rel-label">宏观相关</span>${ev.relatedAssets.filter(r => CRYPTO_ON || !isCryptoSym(r.sym)).map(r => {
        const q = findQuote(r.sym);
        return `<button class="rel-chip rel-soft num" data-relsym="${escapeHTML(r.sym)}" title="宏观映射口径（相关≠因果）">${escapeHTML(q ? q.name : r.sym)}</button>`;
      }).join('')}</div>` : ''}
      ${renderImpactEdges(ev)}`;
  }

  /* ================= 影响边 / 时间轴 / 国家详情（engine 接线） ================= */

  // 采集侧事件类型 → engine 的 NewsCategory（近似映射，推断用）
  const TYPE2CAT = {
    central_bank: 'central_bank', policy: 'trade', macro: 'economy', trade: 'trade',
    conflict: 'war', geopolitics: 'geopolitics', market: 'markets',
    company: 'economy', disaster: 'natural_disaster',
  };
  const IMPACT_KIND_META = {
    DATA: { label: '机制事实', cls: 'k-data' },
    CORRELATION: { label: '历史相关', cls: 'k-corr' },
    AI: { label: 'AI 分析', cls: 'k-ai' },
  };
  const DIR_ARROW = { up: '↑', down: '↓', flat: '→' };
  // relationship 的人话：机制/历史口径认为这个事件对资产是利好还是利空
  const DIR_TEXT = { positive: '利好', inverse: '利空', risk_off: '避险', risk_on: '风偏' };
  // 事件种类的一句话机制综述：给用户"分析"的第一眼（口径描述，不是预测）
  const KIND_SUMMARY = {
    CENTRAL_BANK_HIKE: '政策利率上行 → 国债收益率与本币汇率倾向上行，股票估值与无息资产承压',
    CENTRAL_BANK_CUT: '政策利率下行 → 收益率回落、估值受益；本币倾向走弱、黄金受益',
    RATE_DECISION_HOLD: '利率不变没有机制性方向，各资产按决议后的政策措辞波动',
    ARMED_CONFLICT: '风险偏好受挫 → 避险资产受益、股指承压；冲突未扩散时快速修复',
    OIL_SUPPLY_SHOCK: '供给收缩推高油价 → 进口型经济体成本与通胀上升',
    SANCTIONS: '资本外流与融资受限 → 被制裁方货币承压，避险资产受益',
    TRADE_TARIFF: '贸易条件恶化 → 出口方货币与股市承压',
    EARTHQUAKE: '生产中断与重建支出并存 → 本地股市短期承压为主',
  };

  // 单条事件的资产影响边（News → Event → Impact → Asset 的"Impact"段）
  function renderImpactEdges(ev) {
    if (!window.ImpactEngine || !window.EngineGeo) return '';
    const iso = EngineGeo.iso2OfName(ev.country || '') ||
      (EngineGeo.resolveCountry(ev.title) || {}).country || null;
    const cat = TYPE2CAT[ev.type] || 'economy';
    const edges = window.ImpactEngine.inferImpacts({ title: ev.title, countries: iso ? [iso] : [], categories: [cat] });
    if (!edges.length) return '';
    const groups = { DATA: [], CORRELATION: [], AI: [] };
    edges.forEach(e => { (groups[e.evidence.kind] || (groups[e.evidence.kind] = [])).push(e); });
    const quoteOf = (sym) => {
      const q = findQuote(sym);
      if (!q) return '<span class="imp-q imp-q-na num">行情未接入</span>';
      const pct = q.changePct;
      // 名称已在 chip 上，这里只报"现价"：现价是此刻实际行情，可以和预期方向相反
      return `<span class="imp-q num" title="该资产此刻的实际行情">现 ${fmtPrice(q.price)} <b class="${pctClass(pct)}">${fmtPct(pct)}</b></span>`;
    };
    // 实时对照：当前涨跌与预期方向是否一致（按符号判定，纯描述不做评级）
    const trackOf = (e) => {
      const q = findQuote(e.assetSymbol);
      if (!q || e.direction === 'flat' || q.changePct === null || q.changePct === undefined || isNaN(q.changePct) || q.changePct === 0) return '';
      const same = (e.direction === 'up') === (q.changePct > 0);
      return same ? '<span class="imp-track">与预期同向</span>'
        : '<span class="imp-track rev" title="当前走势与该类事件的机制/历史方向相反——反向不代表会回转，只是如实标注">与预期相反</span>';
    };
    const section = (kind) => {
      const meta = IMPACT_KIND_META[kind];
      const list = groups[kind] || [];
      if (!list.length) return '';   // 空数组也是真值：曾渲染出光秃秃的"AI 分析"标签
      return `<div class="imp-group"><span class="imp-kind ${meta.cls}">${meta.label}</span>` +
        list.map(e => {
          const q = findQuote(e.assetSymbol);
          const chipLabel = (q && q.name) || e.assetSymbol;
          const relTxt = DIR_TEXT[e.relationship] ? ' ' + DIR_TEXT[e.relationship] : '';
          return `<div class="imp-edge">
          <span class="imp-dir ${e.direction} num" title="这类事件对该资产的预期方向（规则/历史口径，非实时预测）">预期${DIR_ARROW[e.direction] || '→'}${relTxt}</span>
          <button class="rel-chip num" data-relsym="${escapeHTML(e.assetSymbol)}" title="${escapeHTML(e.assetSymbol)}">${escapeHTML(chipLabel)}</button>
          <span class="imp-live">${quoteOf(e.assetSymbol)}${trackOf(e)}</span>
          <span class="imp-conf num" title="该条影响的置信度（机制事实高于历史相关）">${Math.round(e.confidence * 100)}%</span>
          <div class="imp-note">${escapeHTML(e.evidence.note)}${e.historicalCases.length ? ' · 案例：' + escapeHTML(e.historicalCases.map(c => c.label + '（' + c.move + '）').join('；')) : ''}</div>
        </div>`;
        }).join('') + '</div>';
    };
    const kind = edges[0].eventKind;
    return `<div class="evd-impacts"><div class="evd-rel-label">资产影响（证据分级）</div>
      ${KIND_SUMMARY[kind] ? `<div class="imp-sum">${KIND_SUMMARY[kind]}</div>` : ''}
      ${section('DATA')}${section('CORRELATION')}${section('AI')}
      <div class="imp-disclaim">「预期」= 这类事件对该资产的机制/历史口径方向；「现」= 该资产此刻的实际行情，两者可以相反（如预期避险涨、现价暂跌）。非投资建议；点击资产查看行情。</div>
    </div>`;
  }

  /* 72h 时间轴已按用户决策移除（"这个表没用"）：无新事件时它几乎全空，
     滞后信息由状态行的"最新事件 N 前"承担 */
  /* 平面地图图层开关条 */
  function renderMapLayers() {
    if (!el.mapLayers || !window.WorldMapView) return;
    const st = window.WorldMapView.layerState();
    const defs = [['points', '事件点'], ['grid', '网格']];
    el.mapLayers.innerHTML = defs.map(([id, label]) =>
      `<button class="map-btn${st[id] ? ' active' : ''}" data-maplayer="${id}">${label}</button>`).join('');
  }

  /* 国家详情（平面地图点空白 / 后续可从列表国家 chip 进入） */
  function renderCountryDetail(iso2, name) {
    if (!el.countryDetail) return;
    const evs = (state.events || []).filter(e => e.country === name);
    const impRank = { high: 80, med: 60, low: 40 };
    const sev = evs.length ? Math.round(evs.reduce((s, e) => s + (impRank[e.importance] || 40), 0) / evs.length) : 0;
    const assets = window.ImpactEngine ? window.ImpactEngine.countryAssets(iso2) : {};
    const assetRow = ([kind, sym]) => {
      if (!sym) return '';
      const q = findQuote(sym);
      // 涨跌幅读 changePct（q.pct 不存在，曾恒显示 "--" 并恒标跌色）
      const pct = q ? q.changePct : null;
      return `<div class="cd-asset"><span class="cd-kind">${kind === 'fx' ? '汇率' : kind === 'equity' ? '股市' : '国债'}</span>
        <button class="rel-chip num" data-relsym="${escapeHTML(sym)}">${escapeHTML(q ? q.name : sym)}</button>
        ${q ? `<span class="num">${fmtPrice(q.price)} <b class="${pctClass(pct)}">${fmtPct(pct)}</b></span>` : '<span class="num imp-q-na">行情未接入</span>'}</div>`;
    };
    el.countryDetail.hidden = false;
    el.eventDetail.hidden = true;      // 右侧同一时刻二选一：事件详情 or 国家详情
    el.countryDetail.innerHTML = `<div class="evd-head">
        <span class="evd-type">${escapeHTML(name)}</span>
        <span class="num evd-time">近窗事件 ${evs.length} 条 · 事件热度 ${sev}/100</span>
        <button class="evd-close" data-cdclose aria-label="关闭国家详情">×</button>
      </div>
      <div class="evd-title">${escapeHTML(name)} · 国家视图</div>
      ${Object.entries(assets).length ? '<div class="cd-assets">' + Object.entries(assets).map(assetRow).join('') + '</div>'
        : '<div class="empty">该国代表性资产暂未接入行情</div>'}
      <div class="evd-rel-label" style="margin-top:var(--sp-12)">该国最新事件与新闻</div>
      ${evs.length ? evs.slice(0, 6).map(e => `<div class="evd-item" data-ev="${escapeHTML(e.id)}" tabindex="0" role="button">
          <span class="ev-dot" style="background:${window.Events.typeColor(e.type)}"></span>
          <span class="evd-item-t">${escapeHTML(e.title.slice(0, 56))}</span>
          <span class="num evd-item-s">${escapeHTML(fmtNewsTime(e.publishedAt))}</span></div>`).join('')
        : '<div class="empty">窗口内暂无该国事件</div>'}`;
  }

  // 地球聚合点（● N EVENTS）点击 → 展开该区域事件清单
  function showCluster(d) {
    if (!el.eventDetail) return;
    el.eventDetail.hidden = false;
    el.eventDetail.innerHTML = `<div class="evd-head">
        <span class="evd-type num">${d.count} EVENTS</span>
        ${d.evs[0].country ? `<span class="num evd-time">${escapeHTML(d.evs[0].country)}</span>` : ''}
        <button class="evd-close" data-evclose aria-label="关闭事件详情">×</button>
      </div>` +
      d.evs.map(ev => `<div class="evd-item" data-ev="${escapeHTML(ev.id)}" tabindex="0" role="button">
        <span class="ev-dot" style="background:${window.Events.typeColor(ev.type)}"></span>
        <span class="evd-item-t">${escapeHTML(ev.title.slice(0, 64))}</span>
        <span class="num evd-item-s">${escapeHTML(fmtNewsTime(ev.publishedAt))}</span>
      </div>`).join('');
  }

  function selectGlobalEvent(ev) {
    state.selEvent = ev;
    state.countryFocus = null;          // 右侧切回事件详情，退出国家视图
    if (el.countryDetail) el.countryDetail.hidden = true;
    renderEventList();
    renderEventDetail(ev);
    if (window.WorldMapView && state.mapReady) window.WorldMapView.select(ev);   // 平移居中 + 脉冲环
  }

  function syncGeoViews() {   // 事件数据/筛选变化：刷新平面地图（唯一地理视图）
    const evs = eventsFiltered();
    if (state.mapReady && window.WorldMapView) window.WorldMapView.setEvents(evs);
  }

  async function ensureWorldMap() {
    if (state.mapReady || state.mapFailed || !el.mapStage) return null;
    if (!window.WorldMapView) return null;
    /* d3-geo / topojson 不再进首屏：首次进事件地图时按需加载（带重试）。
       失败不写 mapFailed，下次进入/切换会重新尝试。 */
    try { await loadMapVendors(); } catch (e) { console.warn('[OpenFinLens] 地图底图库加载失败，稍后重试', e); return null; }
    return window.WorldMapView.create(el.mapStage, {
      onSelect: selectGlobalEvent,
      onCluster: showCluster,
      onStatus: (t) => {
        // 落点统计是地图自己的信息，显示在地图角落（与操作提示同一处），
        // 不塞进顶部状态行——那边只讲"数据从哪来、还新不新"。
        state.mapStatusPts = t;
        if (el.mapStatusPts) el.mapStatusPts.textContent = t ? t + ' · ' : '';
      },
      onCountryPick: ({ lat, lng, land }) => {
        // 平面地图空白点击：优先用 countries-110m 点在多边形（精确国界命中，
        // 修复"点新疆判给巴基斯坦"的最近首都算法），海面/无多边形国家再退
        // 最近首都（25° 容差）兜底 → 右侧切国家详情
        let hit = null;
        if (land && land.id && window.EngineGeo) {
          const iso2 = window.EngineGeo.iso2OfNumeric(land.id);
          if (iso2) hit = { country: iso2, name: window.EngineGeo.ISO2_NAME[iso2] || land.name || iso2 };
        }
        if (!hit && window.EngineGeo) hit = window.EngineGeo.nearestCountry(lat, lng, 25);
        if (hit) { state.countryFocus = hit; renderCountryDetail(hit.country, hit.name); }
      },
    }).then(ok => {
      if (ok) {
        state.mapReady = true;
        window.WorldMapView.setEvents(eventsFiltered());
        renderGlobeStatus();
      } else {
        state.mapFailed = true;   // 地图数据不可用：不再反复尝试（事件列表/快讯仍可用）
      }
      return ok;
    });
  }

  function refreshEventsData() {
    if (!state.events || Date.now() - state.eventsLoadedAt > 70000) {
      return loadEvents().catch(() => { /* 降级角标已表达 */ });
    }
    return Promise.resolve();
  }

  function setEventsSub(sub) {
    // 'globe' 存量值归一为 'map'：3D 地球已按用户决策移除，平面地图是唯一地理视图。
    // 兜底用 'pm'（市场预测）：用户 2026-10-20 指定事件页默认落在市场预测。
    if (sub !== 'news' && sub !== 'map' && sub !== 'pm') sub = 'pm';
    state.eventsSub = sub;
    Store.set('evModeV2', sub);                // 记住上次用的视图（平面 / 快讯 / 市场预测）
    document.querySelectorAll('[data-evsub]').forEach(b => {
      const on = b.dataset.evsub === state.eventsSub;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));   // 屏幕阅读器需要知道当前选中项
    });
    const newsMode = sub === 'news', pmMode = sub === 'pm';
    if (el.evGlobePane) el.evGlobePane.hidden = newsMode || pmMode;   // 面板宿主（现仅平面地图）
    if (el.evNewsPane) el.evNewsPane.hidden = !newsMode;
    if (el.evPmPane) el.evPmPane.hidden = !pmMode;
    if (pmMode) {
      // 只读概率榜单：进面板刷新一次（5 分钟窗口），其余沿用已有渲染
      if (!state.pmLoadedAt || Date.now() - state.pmLoadedAt > 300000) {
        loadPmMarkets().catch(() => { /* 降级角标已表达 */ });
      } else {
        renderPmList();
      }
      return;
    }
    if (!newsMode) {
      ensureWorldMap();
      loadEvAltStrip();
      refreshEventsData();
      renderMapLayers();
    } else if (!state.news.length) {
      state.newsCat = 'all';   // 进快讯面板重置板块过滤（旧新闻 tab 行为）
      el.newsList.innerHTML = '<div class="sk sk-row"></div>'.repeat(6);
      loadNews();
    } else if (Date.now() - (state.newsLoadedAt || 0) > 25000) {
      loadNews();
    } else {
      renderNews();
    }
  }

  /* ==================== 资金动向（A股龙虎榜 + 公开言论） ==================== */

  async function loadLhb() {
    if (!window.LhbSource) return;   // 懒加载包未到（开屏后台预取可能早于它）
    const res = await window.LhbSource.getLhb();
    state.lhb = res;
    state.lhbVia = res.via;          // 'em' = 东财实时拉到，'cache' = 用的本地缓存
    state.lhbCachedAt = res.at;
    state.lhbAt = Date.now();
    renderLhb();
    applyDetailEvents();   // A 股详情页可能因此补上"龙虎榜"标记
    // 席位目录跟龙虎榜同源（披露日后有数据就拉一次，10 分钟缓存窗口）
    if (!state.actors || Date.now() - state.actorsAt > 600000) {
      loadSeatActors().catch(() => { renderSeatDirectory(); });
    }
  }

  function fmtAmt(v) {
    if (v === null || v === undefined || isNaN(v)) return '--';
    const a = Math.abs(v);
    if (a >= 1e8) return (v / 1e8).toFixed(2) + '亿';
    if (a >= 1e4) return (v / 1e4).toFixed(1) + '万';
    return String(Math.round(v));
  }

  function renderLhb() {
    if (!el.lhbBox) return;
    const res = state.lhb;
    if (!res || !res.rows.length) {
      el.lhbBox.innerHTML = '<div class="empty">龙虎榜暂不可用，稍后自动重试</div>';
      if (el.lhbVia) el.lhbVia.textContent = '';
      return;
    }
    // 条数写死在文案里会跟着取数上限漂（曾写"前 60"而实际已是 73 行）——用真实行数
    // 来源必须说清楚：走缓存时不能还写着「东财数据中心」——那是把几小时前的快照
    // 标成实时数据。东财有 IP 级封禁前禁，被封时正是这种情况。
    // 口径与基金持仓 / 因子 ETF / 13F 那几块保持一致。
    const lhbSrc = res.via === 'cache'
      ? '缓存 · ' + fmtTime(state.lhbCachedAt) + ' · '
      : res.via === 'em' ? '东财数据中心 · ' : '';
    if (el.lhbVia) el.lhbVia.textContent =
      res.tradeDate + ' 披露 · ' + lhbSrc + '按净买额降序 ' + res.rows.length + ' 只 · 点击行进K线';
    el.lhbBox.innerHTML = `<div class="lrow-head" aria-hidden="true">
        <span>#</span><span>股票 / 代码</span><span>涨跌幅</span><span>龙虎榜净买</span><span>榜上成交</span><span title="上榜后第一个交易日的涨跌幅，T+1 收盘后才由数据源补齐；最新披露日必然为空">次日</span><span title="上榜后第 5 个交易日的涨跌幅，T+5 收盘后才有值；最新约 5 个披露日都会是空">5日</span><span>上榜原因</span>
      </div>` + res.rows.map((r, i) => `<div class="lrow" data-lhb="${escapeHTML(r.symbol)}" tabindex="0" role="button"
        aria-label="${escapeHTML(r.name)} 龙虎榜净买 ${fmtAmt(r.netAmt)}">
      <span class="lr-no num">${String(i + 1).padStart(2, '0')}</span>
      <span class="lr-name">${escapeHTML(r.name)}<span class="lr-code num">${escapeHTML(r.code)}</span></span>
      <span class="lr-pct num ${pctClass(r.changePct)}">${fmtPct(r.changePct)}</span>
      <span class="lr-net num ${pctClass(r.netAmt)}">${fmtAmt(r.netAmt)}</span>
      <span class="lr-deal num">${fmtAmt(r.dealAmt)}</span>
      <span class="lr-d num">${r.d1 === null ? '--' : fmtPct(r.d1)}</span>
      <span class="lr-d num">${r.d5 === null ? '--' : fmtPct(r.d5)}</span>
      <span class="lr-tag" title="${escapeHTML(r.reason)}">${escapeHTML(r.reason)}</span>
    </div>`).join('');
  }

  /* ==================== 席位动向（Actor Directory / Actor Profile） ==================== */

  async function loadSeatActors() {
    if (!window.LhbSource) return;
    const date = (state.lhb && state.lhb.tradeDate) || window.Events.latestLhbDate();
    if (!date) return;
    const { buyRows, sellRows } = await window.LhbSource.getDayDetails(date);
    const actors = window.Actors.buildSeatActors(buyRows, sellRows);
    state.actors = actors;
    state.actorsDate = date;
    state.actorsAt = Date.now();
    renderSeatDirectory();
  }

  function nameOfStockCode(code) {
    const sym = code.length === 6 && /^6/.test(code) ? 'EM:1.' + code : 'EM:0.' + code;
    const q = findQuote(sym);
    return (q && q.name) || code;
  }

  /* ---- 证券名字解析层 ----
     实测：东财龙虎榜"席位明细"报表（RPT_BILLBOARD_DAILYDETAILSBUY/SELL）不含证券简称，
     档案页"上榜记录"里的股票名必须由解析层补齐：先查本机缓存（localStorage 持久化），
     缺的批量走东财 quote 接口（f14，50 个/请求），仍拿不到就显示代码——绝不造名字。 */
  function stockDisplayName(a) {
    return (a && a.stockName) || state.stockNames[a && a.code] || nameOfStockCode(a && a.code);
  }

  async function ensureStockNames(codes) {
    const missing = [...new Set((codes || []).filter(c => c && !state.stockNames[c]))];
    if (!missing.length) return;
    for (let i = 0; i < missing.length; i += 50) {
      const chunk = missing.slice(i, i + 50);
      const secids = chunk.map(c => (/^6/.test(c) ? '1.' : '0.') + c);
      const quotes = await window.EastmoneySource.getQuotes(secids).catch(() => []);
      quotes.forEach(q => {
        if (q && q.name && q.code) state.stockNames[String(q.code)] = q.name;
      });
    }
    try { window.Store.set('stockNames', state.stockNames); } catch { /* 存储满不致命 */ }
  }

  /* ---- 港股通（南向）持有个股（日频）----
     与"席位/龙虎榜"并列的第三类披露口径：这是**通道合计**（内地资金经港股通合计持有多少），
     不是可识别机构——港股没有美股 13F 那种可按机构拆分的免费结构化披露（HKEX 权益披露只有
     HTML 交互、CCASS 条款明文禁止程序化访问），所以到这一层为止，界面上必须这么标。 */
  async function loadSouthbound() {
    try {
      const { date, rows } = await window.SouthboundSource.latest();
      if (rows.length) {
        state.southbound = rows; state.southboundDate = date; state.southboundAt = Date.now();
        state.southboundVia = 'live';
        Cache.set('sb', { date, rows });
        return;
      }
    } catch (e) { /* 落到缓存 */ }
    const c = Cache.raw('sb');
    if (c && c.val) {
      state.southbound = c.val.rows; state.southboundDate = c.val.date;
      state.southboundVia = 'cache'; state.southboundCachedAt = c.at;
    }
  }

  function renderSouthbound() {
    if (!el.sbBox) return;
    const list = state.southbound || [];
    if (!list.length) {
      el.sbBox.innerHTML = '<div class="empty">南向持仓暂不可用，稍后自动重试</div>';
      if (el.sbVia) el.sbVia.textContent = '';
      return;
    }
    // 排序用"当日持仓市值变动"（股数 × 收盘价）而不是持股比：比的是**今天动了多少钱**，
    // 否则一个持仓占比极小、但当日翻倍的票会挤掉真正的大额增减。
    const ranked = list
      .map(x => Object.assign({}, x, {
        chgValue: (x.changeShares !== null && x.price !== null) ? x.changeShares * x.price : null,
      }))
      .filter(x => x.chgValue !== null)
      .sort((a, b) => Math.abs(b.chgValue) - Math.abs(a.chgValue));
    // 来源要说清楚：走缓存时不能还当成实时数据标（口径与龙虎榜 / 13F / ETF 几块一致）
    const sbSrc = state.southboundVia === 'cache'
      ? '缓存 · ' + fmtTime(state.southboundCachedAt) + ' · '
      : '';
    if (el.sbVia) el.sbVia.textContent =
      state.southboundDate + ' 持仓 · ' + sbSrc + '共 ' + list.length + ' 只 · 按当日持仓市值变动 Top 30 · 点击进 K 线';
    el.sbBox.innerHTML = `<div class="srow-head" aria-hidden="true">
        <span>#</span><span>股票 / 代码</span><span>南向持股比</span><span>持股市值</span><span>当日增减</span><span>参与券商</span><span></span>
      </div>` + ranked.slice(0, 30).map((x, i) => {
      const cls = pctClass(x.chgValue);
      return `<div class="srow" data-sb="${escapeHTML(x.code)}" data-sb-name="${escapeHTML(x.name)}"
          tabindex="0" role="button" aria-label="${escapeHTML(x.name)} 南向持股 ${x.ratio === null ? '未知' : x.ratio + '%'} 当日增减 ${fmtAmt(x.chgValue)}">
        <span class="sr-no num">${String(i + 1).padStart(2, '0')}</span>
        <span class="sr-name" title="${escapeHTML(x.name)}">${escapeHTML(x.name)}</span>
        <span class="sr-net num">${x.ratio === null ? '--' : x.ratio.toFixed(2) + '%'}</span>
        <span class="sr-buy num">${fmtAmt(x.marketCap)}</span>
        <span class="sr-sell num ${cls}">${fmtAmt(x.chgValue)}</span>
        <span class="sr-count num">${x.participants === null ? '--' : x.participants}</span>
        <span class="sr-arrow">▸</span>
      </div>`;
    }).join('');
  }

  /* ---- A股 基金持仓变动（季度，采集静态 JSON）----
     口径必须随数据一起讲清楚：这是**基金合计**（含 ETF/指数基金），被动申赎也体现为加仓/减仓，
     榜单前列常是宽基权重股——不能读成"主动基金经理在买"。 */
  async function loadFundHolds() {
    let via = 'live';
    try {
      const d = await window.FundHoldsSource.getFundHolds();
      state.fundHolds = d;
      state.fundHoldsAt = Date.now();
      state.fundHoldsVia = via;
      Cache.set('fundholds', d);
    } catch {
      const c = Cache.raw('fundholds');
      if (c && c.val) { state.fundHolds = c.val; state.fundHoldsVia = 'cache'; state.fundHoldsCachedAt = c.at; }
      else { state.fundHoldsVia = 'none'; }
    }
    renderFundHolds();
  }

  function renderFundHolds() {
    if (!el.fundBox) return;
    const d = state.fundHolds;
    if (!d) {
      el.fundBox.innerHTML = '<div class="empty">基金持仓暂不可用，稍后自动重试</div>';
      if (el.fundVia) el.fundVia.textContent = '';
      return;
    }
    const isAdd = state.fundDir !== 'trim';
    const rows = (isAdd ? d.topAdd : d.topTrim) || [];
    document.querySelectorAll('[data-funddir]').forEach(b => {
      const on = b.getAttribute('data-funddir') === (isAdd ? 'add' : 'trim');
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    if (el.fundVia) {
      /* 口径行必须说清三件事（2026-10-20 补）：
         ① 这一期是不是披露完整的（季报只披露前十大重仓股，中报/年报才全量；
            不完整的期会让"减仓榜"变成"没几家基金交报告"的假信号）；
         ② 下一期还在披露中（读者会问"为什么不是最新的"）；
         ③ 披露范围：TOP10 时必须注明"仅前十大重仓股"。 */
      const scopeTxt = d.disclosureScope === 'TOP10' ? ' · 仅前十大重仓股' : '';
      const fundsTxt = d.fundsReporting ? '（约 ' + d.fundsReporting + ' 只基金）' : '';
      const nextTxt = d.nextPeriodPending && d.nextPeriod
        ? ' · 下一期 ' + d.nextPeriod.reportDate + ' 仍在披露中' +
          (d.nextPeriod.fundsReporting ? '（目前约 ' + d.nextPeriod.fundsReporting + ' 只已披露）' : '') +
          (d.nextPeriod.usableAfter ? '，预计 ' + d.nextPeriod.usableAfter + ' 后可用' : '')
        : '';
      el.fundVia.textContent = (state.fundHoldsVia === 'cache' ? '缓存 · ' + fmtTime(state.fundHoldsCachedAt) + ' · ' : '') +
        (d.reportDate || '?') + (d.reportDateName ? ' ' + d.reportDateName : '') +
        (d.lagDays === null || d.lagDays === undefined ? '' : '（距期末 ' + d.lagDays + ' 天）') +
        ' · 基金合计口径（含 ETF）' + scopeTxt +
        (d.partial === false && d.fundsReporting ? ' · 披露完整' + fundsTxt : '') +
        nextTxt +
        ' · 按变动金额 Top ' + rows.length;
      if (el.fundVia.title) {
        el.fundVia.title = d.refReportDate
          ? ('完整度以去年同期同类型报告期为基准（' + d.refReportDate + '）：' + (d.completenessBasis || ''))
          : '';
      }
    }
    el.fundBox.innerHTML = `<div class="srow-head" aria-hidden="true">
        <span>#</span><span>股票 / 代码</span><span>基金占流通</span><span>持仓市值</span><span>变动金额</span><span>变动幅度</span><span></span>
      </div>` + rows.slice(0, 40).map((x, i) => {
      // 用东财 secucode（300308.SZ）反推腾讯 symbol（sz300308），走详情页已有的 A股 路径
      const [code, ex] = String(x.secucode || '').split('.');
      const sym = code ? ((ex === 'SH' ? 'sh' : 'sz') + code) : '';
      return `<div class="srow" ${sym ? `data-fundsym="${escapeHTML(sym)}"` : ''} data-fundname="${escapeHTML(x.name)}"
          tabindex="0" role="button" aria-label="${escapeHTML(x.name)} 基金${isAdd ? '增持' : '减持'} ${fmtAmt(x.chgValue)}">
        <span class="sr-no num">${String(i + 1).padStart(2, '0')}</span>
        <span class="sr-name" title="${escapeHTML(x.name)}">${escapeHTML(x.name)}</span>
        <span class="sr-net num">${x.freeRatio === null ? '--' : x.freeRatio.toFixed(2) + '%'}</span>
        <span class="sr-buy num">${fmtAmt(x.holdValue)}</span>
        <span class="sr-sell num ${pctClass(x.chgValue)}">${fmtAmt(x.chgValue)}</span>
        <span class="sr-count num">${x.chgRatio === null ? '--' : fmtPct(x.chgRatio)}</span>
        <span class="sr-arrow">${sym ? '▸' : ''}</span>
      </div>`;
    }).join('');
  }

  /* ---- 美股 因子 ETF 持仓（Invesco 官方日更持仓，采集静态 JSON）----
     动量 ETF 的持仓回答"趋势资金集中在哪"，低波 ETF 回答"防御资金在哪"，
     交集是同时被两类因子选中的股票。这是编制规则调仓后的被动持仓，不是基金经理的主观判断。 */
  async function loadEtf() {
    try {
      const d = await window.EtfSource.getEtfHoldings();
      state.etf = d;
      state.etfAt = Date.now();
      state.etfVia = 'live';
      Cache.set('etf', d);
    } catch {
      const c = Cache.raw('etf');
      if (c && c.val) { state.etf = c.val; state.etfVia = 'cache'; state.etfCachedAt = c.at; }
      else { state.etfVia = 'none'; }
    }
    renderEtf();
  }

  function renderEtf() {
    if (!el.etfBox) return;
    const d = state.etf;
    if (!d) {
      el.etfBox.innerHTML = '<div class="empty">因子 ETF 持仓暂不可用，稍后自动重试</div>';
      if (el.etfVia) el.etfVia.textContent = '';
      return;
    }
    document.querySelectorAll('[data-etfsub]').forEach(b => {
      const on = b.getAttribute('data-etfsub') === state.etfSub;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    // 三个子视图共用一套 7 列网格（与基金持仓行同款）；三列数值的格式由调用方定死——
    // 交集视图三列都是百分比，单基金视图是 占净值% / 市值 / 股数，不能在行内按列号猜格式
    const rowHtml = (x, i, cells, tag) => {
      const nm = x.zh || x.ticker;
      // 问号只挂在有 symbol 的行上（成分股），点它不触发行跳转
      const ask = x.sym ? askBtn(x.sym, nm) : '';
      // aria-label 要带字段名：光把数字拼进去，读屏会念成
      // 「苹果 9.78% 2148828244.50 6329391」，分不清哪个是占净值、哪个是市值。
      const aria = state.etfSub === 'both'
        ? [nm, '同时被动量与低波选中', '合计占净值 ' + cells[2]]
        : [nm, '占净值 ' + cells[0], '持仓市值 ' + cells[1], '持股 ' + cells[2]];
      return `<div class="srow" ${x.sym ? `data-etfsym="${escapeHTML(x.sym)}"` : ''} data-etfname="${escapeHTML(nm)}"
          tabindex="0" role="button" aria-label="${escapeHTML(aria.join('，'))}">
        <span class="sr-no num">${String(i + 1).padStart(2, '0')}</span>
        <span class="sr-name" title="${escapeHTML(x.zh || x.ticker)}"><span class="sr-nm-wrap">${escapeHTML(nm)}<span class="lr-code num">${escapeHTML(x.ticker || '')}</span></span>${ask}</span>
        ${cells.map(c => `<span class="sr-net num">${c}</span>`).join('')}
        <span class="sr-count">${tag || ''}</span>
        <span class="sr-arrow">${x.sym ? '▸' : ''}</span>
      </div>`;
    };
    const pctCell = (v) => (v === null || v === undefined || isNaN(v)) ? '--' : v.toFixed(2) + '%';
    let head, rowsHtml, via;
    if (state.etfSub === 'both') {
      const ov = d.overlap || { keys: [], labels: {}, rows: [] };
      const k = ov.keys || [];
      head = `<div class="srow-head" aria-hidden="true">
        <span>#</span><span>股票 / 代码</span><span>${escapeHTML((ov.labels || {})[k[0]] || '动量')}占净值</span><span>${escapeHTML((ov.labels || {})[k[1]] || '低波')}占净值</span><span>合计</span><span>类型</span><span></span>
      </div>`;
      rowsHtml = ov.rows.map((x, i) => rowHtml(x, i, [
        pctCell(x.pcts[k[0]]), pctCell(x.pcts[k[1]]),
        pctCell((x.pcts[k[0]] || 0) + (x.pcts[k[1]] || 0)),
      ], x.type === 'REIT' ? 'REIT' : '')).join('');
      via = d.asOf + ' 持仓基准 · 同时被动量与低波 ETF 持有 ' + ov.rows.length + ' 只 · 按两者占净值合计排序';
    } else {
      const f = d.funds.find(x => x.key === state.etfSub) || d.funds[0];
      head = `<div class="srow-head" aria-hidden="true">
        <span>#</span><span>股票 / 代码</span><span>占净值</span><span>持仓市值</span><span>持股数</span><span>类型</span><span></span>
      </div>`;
      rowsHtml = f.holdings.map((x, i) => rowHtml(x, i, [
        pctCell(x.pct), fmtUsd(x.valueUsd), x.units === null || x.units === undefined ? '--' : fmtVol(x.units),
      ], x.type === 'REIT' ? 'REIT' : '')).join('');
      // Top 覆盖度必须显示：低波近乎等权，Top40 只占约一半净值，不写会误读成"前 40 = 主力"
      via = d.asOf + ' 持仓基准 · 官网发布 ' + d.published + ' · ' + f.zh + '（' + f.ticker +
        '）Top' + f.shownCount + ' 占净值 ' + f.shownPct.toFixed(1) + '%（共 ' + f.equityCount + ' 只股票）';
    }
    if (el.etfVia) el.etfVia.textContent = (state.etfVia === 'cache' ? '缓存 · ' + fmtTime(state.etfCachedAt) + ' · ' : '') + via + ' · 点击行进 K 线';
    el.etfBox.innerHTML = head + rowsHtml;
    // 深链 #etf=spmo 进来的：滚到这一块（数据到位后才滚，否则滚了个空位置）
    if (state.pendingEtfScroll) {
      state.pendingEtfScroll = false;
      requestAnimationFrame(() => {
        const box = document.getElementById('etfBox');
        if (box && box.scrollIntoView) box.scrollIntoView({ block: 'center' });
      });
    }
  }

  /* 披露面板的子页切换：按钮 data-fundssub="<key>" ↔ 内容 data-fundspane="<key>"。
     加基金持仓后 A股 面板有三块，竖排会让这一屏越滚越长（用户要求"别都堆在一起"）。 */
  function switchFundsSub(bar, key) {
    const panel = bar.parentElement;
    if (!panel) return;
    bar.querySelectorAll('[data-fundssub]').forEach(b => {
      const on = b.getAttribute('data-fundssub') === key;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    panel.querySelectorAll('[data-fundspane]').forEach(p => {
      p.hidden = p.getAttribute('data-fundspane') !== key;
    });
  }

  function renderSeatDirectory() {
    if (!el.seatDir) return;
    const list = state.actors || [];
    if (!list.length) {
      el.seatDir.innerHTML = '<div class="empty">席位明细暂不可用，稍后自动重试</div>';
      if (el.seatDirVia) el.seatDirVia.textContent = '';
      return;
    }
    // 深股通专用 / 沪股通专用 / 机构专用不是"可识别的营业部席位"，而是通道合计：
    // 实测单日 深股通专用 买 39.2 亿 / 卖 30.8 亿，净额只 +8.4 亿——把两个方向的巨额对冲
    // 压成一个数字排在真实营业部榜的前列（实测它常占第 1、第 2 名），读者会误读成
    // "某个聪明钱席位在大举买入"。拆成独立分组：既不丢信息，也不再冒充席位。
    const isChannel = (a) => /专用$/.test(a.name);
    const channels = list.filter(isChannel);
    const seats = list.filter(a => !isChannel(a));
    if (el.seatDirVia) el.seatDirVia.textContent =
      state.actorsDate + ' · 按净额绝对值 Top 30 · 可识别席位 ' + seats.length + ' 个' +
      (channels.length ? ' + 通道合计 ' + channels.length + ' 个' : '') + ' · 点击进席位档案';
    const rowOf = (a, i, mode) => {
      const cls = pctClass(a.stats.net);
      const lastCol = mode === 'channel'
        ? '<span class="sr-count num">全市场汇总</span>'
        : `<span class="sr-count num">${a.stats.stockCount} 股 / ${a.stats.activityCount} 次</span>`;
      // 通道行不给 data-actor：通道没有"席位档案"（90 天轨迹对聚合口径无意义），避免点进空档案
      const attrs = mode === 'channel'
        ? 'aria-label="' + escapeHTML(a.name) + ' 净额 ' + fmtAmt(a.stats.net) + '（通道合计）"'
        : 'data-actor="' + escapeHTML(a.id) + '" tabindex="0" role="button" aria-label="' + escapeHTML(a.name) + ' 净买 ' + fmtAmt(a.stats.net) + '"';
      return `<div class="srow${mode === 'channel' ? ' srow-static' : ''}" ${attrs}>
        <span class="sr-no num">${String(i + 1).padStart(2, '0')}</span>
        <span class="sr-name" title="${escapeHTML(a.name)}">${escapeHTML(a.name)}</span>
        <span class="sr-net num ${cls}">${fmtAmt(a.stats.net)}</span>
        <span class="sr-buy num up">${fmtAmt(a.stats.buy)}</span>
        <span class="sr-sell num down">${fmtAmt(a.stats.sell)}</span>
        ${lastCol}
        <span class="sr-arrow">${mode === 'channel' ? '' : '▸'}</span>
      </div>`;
    };
    const chanHtml = channels.length ? `<div class="srow-head" aria-hidden="true">
        <span>#</span><span>通道合计（不是可识别席位）</span><span>净额</span><span>买入</span><span>卖出</span><span>口径</span><span></span>
      </div>` + channels.map((a, i) => rowOf(a, i, 'channel')).join('') + '<div class="srow-gap" aria-hidden="true"></div>' : '';
    el.seatDir.innerHTML = chanHtml + `<div class="srow-head" aria-hidden="true">
        <span>#</span><span>席位（营业部）</span><span>净额</span><span>买入</span><span>卖出</span><span>动向</span><span></span>
      </div>` + seats.slice(0, 30).map((a, i) => rowOf(a, i, 'seat')).join('');
  }

  /* ---- 席位档案（#actor=seat:CODE 深链，一级视图） ---- */

  async function openActor(id, opts) {
    if (!window.LhbSource) return;   // 席位档案的数据在懒加载包里
    state.prevView = state.view === 'actor' ? state.prevView : state.tab;
    state.view = 'actor';
    setView('actor');
    // 焦点移到档案面板（同详情页：新页面要有落点，读屏才知道换页了）
    const actorPanel = $('view-actor');
    if (actorPanel && actorPanel.focus) {
      try { actorPanel.focus({ preventScroll: true }); } catch (e) { actorPanel.focus(); }
    }
    if (!opts || opts.push !== false) navigate('#actor=' + encodeURIComponent(id));
    const gen = ++state.actorGen;
    state.actor = { id };
    const code = String(id).replace(/^seat:/, '');
    // 席位代码会拼进东财的 filter 表达式（`OPERATEDEPT_CODE="..."`），
    // 所以这里必须做白名单校验——URL 参数是可控的，不校验就等于把上游查询条件
    // 交给别人写。同仓库的板块 / 分钟 K 线入口都有同样的白名单约定，这里也得有。
    if (!/^\d{4,10}$/.test(code)) {
      el.actorName.textContent = '席位参数不合法';
      el.actorMeta.innerHTML = '';
      el.actorStats.innerHTML = '';
      el.actorTimeline.innerHTML = '<div class="empty">席位代码格式不对（应为 4—10 位数字）</div>';
      return;
    }
    // 首屏：先给目录里已知的基本信息，历史明细异步补
    const known = (state.actors || []).find(a => a.id === id);
    el.actorName.textContent = known ? known.name : '席位 ' + code;
    document.title = (known ? known.name : '席位档案') + ' · OpenFinLens';
    el.actorMeta.innerHTML = '';
    el.actorStats.innerHTML = '';
    el.actorTimeline.innerHTML = '<div class="sk sk-row"></div>';
    if (known) renderActorStats(known.stats, known.stats);

    let hist;
    try {
      const raw = await window.LhbSource.getSeatRawHistory(code, 90);
      if (gen !== state.actorGen) return;   // 等待期间用户已离开/切换席位
      hist = window.Actors.buildSeatHistory(raw.buyRows, raw.sellRows, 24);
    } catch {
      if (gen !== state.actorGen) return;
      el.actorTimeline.innerHTML = '<div class="empty">席位历史明细暂不可用（东财数据中心未响应）</div>';
      return;
    }
    state.actor = { id, code, name: known ? known.name : null, hist };
    renderActorStats(known ? known.stats : null, hist.stats);
    renderActorTimeline(hist, code);
    // 明细报表不带证券简称：异步补齐后原地重渲（名称先出结构，名字随后跟上）
    ensureStockNames(hist.activities.map(a => a.code)).then(() => {
      if (state.actor && state.actor.id === id && state.actor.hist) {
        renderActorTimeline(state.actor.hist, state.actor.code);
      }
    });
  }

  function renderActorStats(todayStats, histStats) {
    if (!el.actorStats) return;
    const cells = [
      { label: '近90天上榜', value: histStats.activityCount + ' 次' },
      { label: '买入 / 卖出笔数', value: `<span class="up">${histStats.buyCount}</span> / <span class="down">${histStats.sellCount}</span>` },
      { label: '涉及股票', value: histStats.stockCount + ' 只' },
      { label: '上榜股 3 日上涨概率(历史)', value: (histStats.avgRiseProb3d === null || histStats.avgRiseProb3d === undefined) ? '--' : histStats.avgRiseProb3d.toFixed(1) + '%' },
    ];
    if (todayStats) {
      cells.push(
        { label: '今日买入', value: `<span class="up">${fmtAmt(todayStats.buy)}</span>` },
        { label: '今日卖出', value: `<span class="down">${fmtAmt(todayStats.sell)}</span>` },
        { label: '今日净额', value: `<span class="${pctClass(todayStats.net)}">${fmtAmt(todayStats.net)}</span>` },
        { label: '今日涉及', value: todayStats.stockCount + ' 只' },
      );
    }
    el.actorStats.innerHTML = cells.map(c => `<div class="bd-cell">
        <div class="bd-label">${c.label}</div>
        <div class="bd-value num">${c.value}</div>
      </div>`).join('');
    if (el.actorStatsSub) el.actorStatsSub.textContent = window.Actors.SOURCE;
    if (el.actorMeta) el.actorMeta.innerHTML =
      `<div>口径<b>营业部席位（非个人账户）</b></div><div>披露<b>交易所龙虎榜 · 日频</b></div><div>可信度<b>${window.Actors.CONFIDENCE}</b></div>`;
  }

  function renderActorTimeline(hist, seatCode) {
    if (!el.actorTimeline) return;
    if (!hist.activities.length) {
      el.actorTimeline.innerHTML = '<div class="empty">近 90 天无龙虎榜上榜记录</div>';
      return;
    }
    el.actorTimeline.innerHTML = `<div class="srow-head" aria-hidden="true">
        <span>日期</span><span>股票</span><span>方向</span><span>净额</span><span>买入</span><span>卖出</span><span>上榜原因</span>
      </div>` + hist.activities.map(a => {
      const cls = pctClass(a.net);
      return `<div class="srow" data-activity="${escapeHTML(a.id)}" tabindex="0" role="button"
          aria-label="${escapeHTML(a.tradeDate)} ${escapeHTML(a.code)} ${escapeHTML(a.action)}">
        <span class="sr-date num">${escapeHTML(a.tradeDate.slice(5))}</span>
        <span class="sr-stock">${escapeHTML(stockDisplayName(a))}<span class="lr-code num">${escapeHTML(a.code)}</span></span>
        <span class="sr-act num ${a.action === 'BUY' ? 'up' : 'down'}">${a.action === 'BUY' ? '买入' : '卖出'}</span>
        <span class="sr-net num ${cls}">${fmtAmt(a.net)}</span>
        <span class="sr-buy num up">${a.buy === null ? '--' : fmtAmt(a.buy)}</span>
        <span class="sr-sell num down">${a.sell === null ? '--' : fmtAmt(a.sell)}</span>
        <span class="sr-tag" title="${escapeHTML(a.explanation)}">${escapeHTML(a.explanation)}</span>
      </div>`;
    }).join('');
    el.actorTimeline.querySelectorAll('[data-activity]').forEach((row, i) => {
      row.addEventListener('click', () => {
        const a = hist.activities[i];
        state.pendingActivity = a;   // K 线加载后叠"席位买/卖"标记
        openDetail({ symbol: a.symbol, name: stockDisplayName(a), code: a.code, market: 'cn', secid: a.symbol.slice(3), tencent: tencentOfSecid(a.symbol.slice(3)) });
      });
    });
    void seatCode;
  }

  function leaveActor() {
    state.actor = null;
    state.actorGen++;
    document.title = 'OpenFinLens · 全球金融看板';
  }

  /* ==================== 机构持仓 · 13F（SEC → 静态 JSON，多家机构） ====================
     采集脚本 _scripts/collect-13f.mjs 跑在本地/Actions，浏览器只读静态文件。
     口径诚实：13F 是季度披露的多头持仓；**报告期末到提交日实测滞后 34~45 天**，
     所以标题里必须写天数——否则会被当成"最近持仓"。期权行单列（kind=CALL/PUT），
     其"股数"是名义合约股数，不是持股。 */

  function fmtUsd(v) {
    if (v === null || v === undefined || isNaN(v)) return '--';
    // 分级到"万"：13F 里期权行的市值常在百万美元级，只按"亿美元"取一位小数会显示成
    // "0.0 亿美元"——比不显示更误导（实测 ARK 那张 Call = $71.9 万）。
    const a = Math.abs(v);
    if (a >= 1e12) return (v / 1e12).toFixed(2) + ' 万亿美元';
    if (a >= 1e8) return (v / 1e8).toFixed(1) + ' 亿美元';
    if (a >= 1e4) return (v / 1e4).toFixed(1) + ' 万美元';
    return v.toFixed(0) + ' 美元';
  }
  const BRK_CHANGE_META = {
    NEW:  { label: '新进', cls: 'up' },
    ADD:  { label: '增持', cls: 'up' },
    TRIM: { label: '减持', cls: 'down' },
    HOLD: { label: '不变', cls: 'flat' },
    EXIT: { label: '退出', cls: 'down' },
    // UNKNOWN：上期 13F 没取到，环比**无法判断**（不是"新进"！）。
    // 采集端以前把这种情况一律标 NEW，界面于是断言"Pershing 14 只全部新进"——是假的。
    // 现在用独立取值 + 中性灰显示，宁可说不知道也不说错。
    UNKNOWN: { label: '环比不可用', cls: 'flat' },
  };

  async function loadBrk() {
    let d;
    try {
      d = await window.SecSource.get13F();   // 采集静态 JSON（sources/sec.js）
      window.SourceState.ok('brk');
    } catch {
      const c = Cache.raw('brk');
      if (c && c.val && Array.isArray(c.val.institutions) && c.val.institutions.length) {
        d = Object.assign({}, c.val, { via: 'cache' });
      } else {
        window.SourceState.fail('brk', 'SEC 13F 采集不可用');
        renderBrkEmpty();
        return;
      }
    }
    state.brk = d;
    state.brkAt = Date.now();
    if (d.via !== 'cache') Cache.set('brk', d);
    renderBrk();
  }

  function renderBrkEmpty() {
    if (!el.brkBox) return;
    el.brkBox.innerHTML = '<div class="empty">暂无 13F 持仓数据 · 数据来自 SEC 官方季度披露，更新中</div>';
    if (el.brkVia) el.brkVia.textContent = '';
  }

  function renderBrk() {
    if (!el.brkBox) return;
    const d = state.brk;
    const list = (d && Array.isArray(d.institutions)) ? d.institutions : [];
    if (!list.length) { renderBrkEmpty(); return; }
    const idx = Math.min(Math.max(state.brkIdx || 0, 0), list.length - 1);
    state.brkIdx = idx;
    const cur = list[idx];
    // 采集 JSON 字段容错：holdings 缺失/畸形时诚实显示空态，不静默停在骨架
    if (!Array.isArray(cur.holdings) || !cur.holdings.length) { renderBrkEmpty(); return; }
    if (el.brkVia) {
      // 滞后天数必须显示：13F 是季度披露，实测报告期末→提交日滞后 34~45 天，
      // 不写天数用户会把它当成"最近持仓"。
      // 上期没取到时（priorAvailable === false）必须说明"环比不可用"——
      // 否则读者会把一屏"无法判断"读成"全部新进"。
      const priorOk = cur.priorAvailable !== false;
      el.brkVia.textContent = (d.via === 'cache' ? '缓存 · ' : '') +
        cur.reportDate + ' 报告期 · 提交 ' + (cur.filedAt || '?') +
        (cur.lagDays === null || cur.lagDays === undefined ? '' : '（滞后 ' + cur.lagDays + ' 天）') +
        ' · 组合 ' + fmtUsd(cur.totalValueUsd) +
        (cur.optionRows ? ' · 含 ' + cur.optionRows + ' 项期权' : '') +
        (priorOk ? '' : ' · 上期未取得，环比不可用' + (cur.priorNote ? '（' + cur.priorNote + '）' : ''));
      if (el.brkVia.title) el.brkVia.title = priorOk ? '' : ('上期 13F 未取得：' + (cur.priorNote || '原因未知') + '；本期持仓照常展示，但涨跌判定不可用');
    }
    const changeChip = (h) => {
      const m = BRK_CHANGE_META[h.change] || { label: '--', cls: 'flat' };
      // 不变/新进不带百分比（HOLD 的 0.00% 是噪音）
      const pctTxt = (h.change === 'ADD' || h.change === 'TRIM') && h.sharesChangePct !== null && h.sharesChangePct !== undefined && !isNaN(h.sharesChangePct)
        ? ' ' + fmtPct(h.sharesChangePct) : '';
      return `<span class="brk-chg ${m.cls}">${m.label}${pctTxt}</span>`;
    };
    // 期权行必须与现货分开标注：kind=CALL/PUT 的"股数"是名义合约股数，不是持股
    const kindTag = (h) => h.kind === 'CALL' ? '<span class="qc-flag">看涨期权</span>'
      : h.kind === 'PUT' ? '<span class="qc-flag">看跌期权</span>' : '';
    // 期权行**必须**出现在可见列表里：它们按市值排序常排到 Top40 之外（实测 ARK 那张 Call 就是），
    // 但期权恰恰是"这家机构在做什么方向"最该看的东西。所以先取 Top40，再把漏掉的期权行补进来。
    const top40 = cur.holdings.slice(0, 40);
    const missingOpts = cur.holdings.filter(h => h.kind !== 'SH' && !top40.includes(h));
    const shown = top40.concat(missingOpts);
    el.brkBox.innerHTML = `<div class="heat-toolbar" role="tablist" aria-label="13F 申报机构">` +
        list.map((x, i) => `<button class="pill ${i === idx ? 'active' : ''}" data-brk-idx="${i}"
          role="tab" aria-selected="${i === idx}" title="${escapeHTML(x.reportDate + ' 报告期' + (x.viaNtAccession ? ' · 经 13F-NT 顺藤申报主体' : ''))}"
          >${escapeHTML(x.name)}</button>`).join('') +
      `</div><div class="brow-head" aria-hidden="true">
        <span>发行公司</span><span>持仓市值</span><span>持股数</span><span>占比</span><span>环比</span>
      </div>` + shown.map(h => `
      <div class="brow">
        <span class="br-name">${kindTag(h)}${escapeHTML(h.issuer)}<span class="lr-code num">${escapeHTML(h.cusip || '')}</span></span>
        <span class="br-val num">${fmtUsd(h.valueUsd)}</span>
        <span class="br-shares num">${h.shares === null ? '--' : fmtVol(h.shares) + (h.kind === 'SH' ? ' 股' : ' 张')}</span>
        <span class="br-pct num">${h.pctOfTotal === null || h.pctOfTotal === undefined ? '--' : h.pctOfTotal.toFixed(1) + '%'}</span>
        <span class="br-chg-cell">${changeChip(h)}</span>
      </div>`).join('') +
      (cur.exits && cur.exits.length
        ? `<div class="brk-exits">上期持有、本期已退出：${cur.exits.map(x => escapeHTML(x.issuer)).join('、')}</div>`
        : '');
  }

  /* ==================== Event-on-Chart：详情页 K 线事件标记（全球事件 + 龙虎榜） ==================== */

  function chartEventsFor(t) {
    if (!t) return [];
    const out = [];
    (state.events || []).forEach(ev => {
      if (window.Events.eventsForSymbol([ev], t.symbol).length) {
        const ce = window.Events.toChartEvent(ev);
        if (ce) out.push(ce);
      }
    });
    if (state.lhb && state.lhb.rows.length) {
      state.lhb.rows.forEach(r => {
        if (r.symbol === t.symbol && r.tradeDate) {
          out.push({ time: r.tradeDate, color: 'rgb(' + ACCENT_RGB + ')', text: '龙虎榜', ev: { kind: 'lhb', row: r } });
        }
      });
    }
    // 从席位档案点进来的活动：该股 K 线上叠"席位买/卖"标记（颜色跟红涨绿跌主题）
    const pa = state.pendingActivity;
    if (pa && pa.symbol === t.symbol) {
      const ce = window.Actors.activityToChartEvent(pa, window.Charts.themeColors());
      if (ce) out.push(ce);
    }
    out.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    return out.slice(0, 40);
  }

  function hideChartEventUi() {
    if (el.chartEventCard) el.chartEventCard.hidden = true;
    if (el.chartEventTip) el.chartEventTip.hidden = true;
  }

  function applyDetailEvents() {
    if (!state.chart || state.chartKind !== 'kline') return;
    const evs = state.chartEventsOn ? chartEventsFor(state.detail) : [];
    state.chart.setEvents(evs);
    if (el.evtToggle) {
      el.evtToggle.textContent = '事件 ' + (evs.length ? '●' + evs.length : '○0');
      el.evtToggle.classList.toggle('active', state.chartEventsOn);
    }
    if (!state.chartEventsOn) hideChartEventUi();
  }

  /* 事件悬停摘要（chart:event-hover）：图表十字线落到有事件的交易日时，在图上方显示轻提示 */
  function renderChartEventTip(m) {
    const tip = el.chartEventTip;
    if (!tip) return;
    const list = (m && m.events) || [];
    if (!list.length) { tip.hidden = true; return; }
    const first = list[0];
    let summary = '';
    if (first.ev && first.ev.kind === 'seat') {
      const a = first.ev.activity || {};
      summary = '席位' + (a.action === 'BUY' ? '买' : '卖') + ' · ' + (a.seatName || '席位');
    } else if (first.ev && first.ev.kind === 'lhb') {
      const r = first.ev.row || {};
      summary = '龙虎榜 · 净买 ' + fmtAmt(r.netAmt);
    } else {
      const ev = first.ev || {};
      summary = (window.Events && window.Events.typeLabel ? window.Events.typeLabel(ev.type) : '事件') + ' · ' + (ev.title || '');
    }
    tip.textContent = (m.time ? m.time + ' · ' : '') + summary + (list.length > 1 ? '（共 ' + list.length + ' 条）' : '');
    tip.hidden = false;
    const box = el.chartBox;
    const boxW = box ? box.clientWidth : 0;
    const tipW = tip.offsetWidth || 0;
    const x = (m.x === null || m.x === undefined) ? (boxW / 2) : m.x;
    const left = boxW > 0 ? Math.max(8, Math.min(x - tipW / 2, Math.max(8, boxW - tipW - 8))) : 8;
    tip.style.left = Math.round(left) + 'px';
  }

  /* 单个事件条目（同日多事件时逐条渲染；所有上游字符串一律转义） */
  function chartEventItemHtml(item) {
    const ev = item && item.ev;
    if (ev && ev.kind === 'seat') {
      const a = ev.activity || {};
      const isBuy = a.action === 'BUY';
      return `<div class="ce-item">
          <div class="ce-item-head">
            <span class="ce-tag num" style="color:${isBuy ? 'var(--up)' : 'var(--down)'}">席位${isBuy ? '买' : '卖'} · ${escapeHTML(a.tradeDate || item.time || '')}</span>
            ${a.actorId ? `<button class="ce-link" data-actor="${escapeHTML(a.actorId)}">查看席位档案</button>` : ''}
          </div>
          <div class="ce-line">${escapeHTML(a.seatName || '席位')}</div>
          <div class="ce-line num">净 <b class="${pctClass(a.net)}">${fmtAmt(a.net)}</b>${a.buy !== null && a.buy !== undefined ? ` · 买 ${fmtAmt(a.buy)}` : ''}${a.sell !== null && a.sell !== undefined ? ` · 卖 ${fmtAmt(a.sell)}` : ''} · ${escapeHTML(a.explanation || '')}</div>
          <div class="ce-line">交易所龙虎榜公开披露（日频）· 营业部口径，非个人账户实时交易</div>
        </div>`;
    }
    if (ev && ev.kind === 'lhb') {
      const r = ev.row || {};
      return `<div class="ce-item">
          <div class="ce-item-head"><span class="ce-tag" style="color:var(--accent-signature)">龙虎榜 · ${escapeHTML(r.tradeDate || item.time || '')}</span></div>
          <div class="ce-line num">净买 <b class="${pctClass(r.netAmt)}">${fmtAmt(r.netAmt)}</b> · 榜上成交 ${fmtAmt(r.dealAmt)}${r.d1 !== null && r.d1 !== undefined ? ` · 次日 <b class="${pctClass(r.d1)}">${fmtPct(r.d1)}</b>` : ''}${r.d5 !== null && r.d5 !== undefined ? ` · 5日 <b class="${pctClass(r.d5)}">${fmtPct(r.d5)}</b>` : ''}</div>
          <div class="ce-line">上榜原因：${escapeHTML(r.reason || '--')} · 交易所公开披露（日频），非实时交易</div>
        </div>`;
    }
    const e = ev || {};
    const meta = window.Events.TYPE_META[e.type] || {};
    const safeUrl = /^https?:\/\//i.test(e.sourceUrl || '') ? e.sourceUrl : '';
    return `<div class="ce-item">
        <div class="ce-item-head"><span class="ce-tag" style="color:${meta.color || '#8a93a6'}">${escapeHTML(window.Events.typeLabel(e.type))}</span><span class="ce-sub num">${escapeHTML(item.time || '')}</span></div>
        <div class="ce-line">${escapeHTML(e.title || '')}</div>
        <div class="ce-line num">来源 ${escapeHTML(e.source || '--')}${safeUrl ? ` · <a href="${escapeHTML(safeUrl)}" target="_blank" rel="noopener">原文</a>` : ''} · 按报道日期落位，非成交时间</div>
      </div>`;
  }

  /* 点击事件标记 → 图表右上浮层（不再把卡片塞在图下方；同日多事件合并成列表） */
  function renderChartEventCard(m) {
    if (!el.chartEventCard) return;
    const list = (m && m.events) || [];
    if (!list.length) { el.chartEventCard.hidden = true; return; }
    if (el.chartEventTip) el.chartEventTip.hidden = true;
    const day = m.time || list[0].time || '';
    el.chartEventCard.hidden = false;
    el.chartEventCard.innerHTML = `<div class="ce-head">
        <span class="ce-tag num">事件 · ${escapeHTML(day)} · ${list.length} 条</span>
        <button class="evd-close" data-ceclose aria-label="关闭">×</button></div>
      <div class="ce-list">${list.map(chartEventItemHtml).join('')}</div>`;
  }

  /* ==================== 世界经济仪表盘（世界银行，免密钥） ==================== */
  async function loadMacro() {
    if (!el.macroBox) return;
    const c = Cache.raw('wbmacro');
    if (c && Date.now() - c.at < 86400000) { renderMacro(c.val, 'cache'); return; }   // 年度数据缓存 24h
    el.macroBox.innerHTML = '<div class="sk sk-row"></div>';
    const data = await window.WorldBankSource.getMacro();
    if (data) {
      Cache.set('wbmacro', data);
      renderMacro(data, 'live');
    } else if (c) {
      // 上游失败：展示上次成功值并标注缓存时间，不再与实时数据混为一谈
      renderMacro(c.val, 'cache');
    } else {
      el.macroBox.innerHTML = '<div class="empty">世界银行数据暂不可用（年度指标，每日更新）</div>';
    }
  }

  function renderMacro(data, via) {
    if (!el.macroBox || !data) return;
    const inds = data.indicators;
    const keys = Object.keys(inds);
    const fmtVal = (k, cell) => {
      if (!cell) return '<span class="num mv">--</span>';
      const v = cell.v;
      const txt = k === 'gdp' ? (v / 1e12).toFixed(2) + 'T' : v.toFixed(v >= 100 ? 0 : 1) + '%';
      return `<span class="num mv">${txt}</span><span class="num my">${escapeHTML(cell.date)}</span>`;
    };
    // 色阶：只在"同年份"的国家之间归一（GDP 列量纲不同不着色）。
    // 旧实现把整列所有年份混进一个 min-max：拿 1990 年的德国和 2024 年的美国比
    // 债务率没有意义，颜色深浅会误导出假结论（四轮审核 N-2）
    const colRange = {};
    const colYear = {};
    keys.forEach(k => {
      const cells = data.rows.map(r => r.values[k]).filter(Boolean);
      const byYear = {};
      cells.forEach(c => { (byYear[c.date] = byYear[c.date] || []).push(c.v); });
      let bestYear = null, bestList = [];
      Object.keys(byYear).forEach(y => {
        if (byYear[y].length > bestList.length) { bestYear = y; bestList = byYear[y]; }
      });
      colYear[k] = bestYear;
      colRange[k] = bestList.length ? { min: Math.min(...bestList), max: Math.max(...bestList) } : null;
    });
    const shade = (k, cell) => {
      const rg = colRange[k];
      if (k === 'gdp' || !rg || !cell || rg.max === rg.min) return '';
      const yr = String(cell.date || '');
      if (yr !== colYear[k]) {
        // 非基准年份：中性底、不参与横比；特别老的年份标"数据陈旧"
        const old = parseInt(yr.slice(0, 4), 10) < 2000;
        return ` title="数据年份 ${escapeHTML(yr)}，${old ? '数据陈旧，' : ''}不参与同列色阶横比" style="background:rgba(255,255,255,0.04)"`;
      }
      const t = (cell.v - rg.min) / (rg.max - rg.min);
      const warm = ['cpi', 'debt', 'unemp'].includes(k);
      const alpha = (0.08 + t * 0.30).toFixed(2);
      return ` style="background:${warm ? `rgba(${ACCENT_RGB},${alpha})` : `rgba(77,182,172,${alpha})`}"`;
    };
    el.macroBox.innerHTML = `<div class="section-head">
        <h2 class="section-title">世界经济仪表盘</h2>
        <span class="section-sub">世界银行年度指标（每国最新值）· 免密钥数据源${via === 'cache' && data.updatedAt ? ' · 缓存于 ' + fmtTime(data.updatedAt) : ''}</span>
      </div>
      <div class="macro-table">
        <div class="mrow mhead"><span class="mcell mname">国家 / 指标</span>${keys.map(k => `<span class="mcell" title="${escapeHTML(inds[k].hint)}">${escapeHTML(inds[k].label)}</span>`).join('')}</div>
        ${data.rows.map(r => `<div class="mrow"><span class="mcell mname">${window.Flags.flag(r.flag)}${escapeHTML(r.name)}</span>${keys.map(k => `<span class="mcell"${shade(k, r.values[k])}>${fmtVal(k, r.values[k])}</span>`).join('')}</div>`).join('')}
      </div>
      <p class="insight-disclaimer">GDP 为总量（万亿美元）；增长/通胀/失业为百分比；政府债务为中央政府口径占 GDP 比重（部分国家无此口径，恒为 --）。缺失分两种：指标级（该国无此口径，等不来）与年份级（该年尚未发布）；跨年份的数字不参与同列色阶横比。</p>`;
  }

  /* ==================== 产业链 ==================== */

  function chainSymbols() {
    const out = [];
    window.INDUSTRY_CHAINS.forEach(c => c.links.forEach(l => l.stocks.forEach(s => out.push(s.symbol))));
    return Array.from(new Set(out));
  }

  /* ==================== 今日热门概念（东财板块榜 → 人工产业链） ==================== */
  // 两层拼接：榜单实时（东财概念板块涨跌幅排行，免密钥），图谱静态（INDUSTRY_CHAINS 人工维护）。
  // chip 点击：能对上人工链条 → 展开该链并滚动定位；对不上 → 拉成分股抽屉兜底，股可进详情。
  const CHAIN_HINTS = {
    nev: ['新能源车', '汽车整车', '汽车零部件', '充电桩', '动力电池', '锂电池', '锂矿', '盐湖提锂', '固态电池', '无人驾驶', '智能驾驶', '汽车'],
    semicon: ['半导体', '芯片', '光刻', '集成电路', '晶圆', '存储器', '封测', '电子化学品'],
    ai: ['算力', '人工智能', 'AIGC', 'ChatGPT', 'AI', '光模块', 'CPO', '数据中心', 'IDC', '液冷', '英伟达'],
    pv: ['光伏', '太阳能', '钙钛矿', '硅料', '硅片', '异质结', 'TOPCon'],
    consumer: ['消费电子', '苹果概念', '智能手机', '面板', 'OLED', '折叠屏', '无线耳机', 'VR', 'AR', 'MR'],
    pharma: ['创新药', 'CXO', 'CRO', '医药', '疫苗', '医疗器械', '中药', '减肥药', 'GLP'],
    defense: ['军工', '航天', '卫星', '大飞机', '船舶', '兵器', '无人机', '核聚变'],
    robot: ['机器人', '减速器', '人形', '伺服', '执行器', '机床'],
    storage: ['储能', '虚拟电厂', '特高压', '电网', '电力', '核电'],
    xinchuang: ['信创', '国产软件', '操作系统', '数据库', '网络安全', '华为', '鸿蒙', 'ERP', '国资云', '数据要素'],
  };
  function matchChain(name) {
    const s = String(name || '');
    if (!s) return null;
    for (const c of window.INDUSTRY_CHAINS) {
      const kws = CHAIN_HINTS[c.id] || [];
      if (kws.some(k => s.includes(k) || k.includes(s))) return c.id;
    }
    return null;
  }

  async function loadBoards() {
    const gen = ++state.boardGen;
    let list = await window.EastmoneySource.getBoardRank('concept', 24);
    let via = list.length ? 'em' : null;
    if (!list.length && window.SinaSource && typeof window.SinaSource.getBoardRank === 'function') {
      list = await window.SinaSource.getBoardRank('concept', 24);
      via = list.length ? 'sina' : null;
    }
    if (gen !== state.boardGen) return;
    state.boardItems = list;
    state.boardLoadedAt = Date.now();
    state.boardVia = via;
    renderBoards();
  }

  function renderBoards() {
    if (!el.boardStrip) return;
    if (!state.boardItems.length) {
      // 降级：榜单拿不到时只藏这一小块，产业链表照常工作，绝不弹错误
      el.boardStrip.innerHTML = '<span class="board-empty">热门概念暂不可用，稍后自动重试</span>';
      if (el.boardVia) el.boardVia.textContent = '';
      return;
    }
    if (el.boardVia) el.boardVia.textContent = (state.boardVia === 'sina' ? '新浪概念榜 · ' : '东财概念榜 · ') + fmtTime(state.boardLoadedAt);
    el.boardStrip.innerHTML = state.boardItems.map((b, i) => {
      const chainId = matchChain(b.name);
      const chainName = chainId ? (window.INDUSTRY_CHAINS.find(c => c.id === chainId) || {}).name : null;
      return `<button class="bchip" data-bk="${escapeHTML(b.bk)}" data-i="${i}"${chainName ? ` title="属产业链：${chainName}"` : ''}>
        <span class="bc-name">${escapeHTML(b.name)}</span>
        <span class="bc-pct num ${pctClass(b.changePct)}">${fmtPct(b.changePct)}</span>
        <span class="bc-lead">${b.leadName ? escapeHTML(b.leadName) : ''}</span>
      </button>`;
    }).join('');
    if (state.boardOpenBk) {
      const cur = el.boardStrip.querySelector(`[data-bk="${state.boardOpenBk}"]`);
      if (cur) cur.classList.add('open');
    }
  }

  function closeBoardDrawer() {
    state.boardOpenBk = null;
    state.boardStocks = [];
    if (el.boardDrawer) { el.boardDrawer.hidden = true; el.boardDrawer.innerHTML = ''; }
    el.boardStrip.querySelectorAll('.bchip.open').forEach(x => x.classList.remove('open'));
  }

  async function toggleBoard(bk, i) {
    if (state.boardOpenBk === bk) { closeBoardDrawer(); return; }
    state.boardOpenBk = bk;
    const b = state.boardItems[i];
    const chainId = b ? matchChain(b.name) : null;
    renderBoards();
    if (chainId) {
      // 命中人工产业链：展开该链，滚动定位并短暂闪烁
      closeBoardDrawer();
      state.openChains.add(chainId);
      renderChains();
      const row = el.chainList.querySelector(`[data-chain="${chainId}"]`);
      if (row) {
        try { row.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'center' }); } catch { /* 旧浏览器 */ }
        row.classList.add('flash');
        setTimeout(() => row.classList.remove('flash'), 1600);
      }
      return;
    }
    // 未命中人工链：成分股抽屉兜底（榜单层是全网 500+ 概念，图谱层只人工维护了 10 条）
    el.boardDrawer.hidden = false;
    el.boardDrawer.innerHTML = '<div class="sk sk-row"></div>';
    const stocks = /^BK\d{4,6}$/.test(String(bk || ''))
      ? await window.EastmoneySource.getBoardStocks(bk, 12)
      : (window.SinaSource && typeof window.SinaSource.getBoardStocks === 'function'
        ? await window.SinaSource.getBoardStocks(bk, 12)
        : []);
    if (state.boardOpenBk !== bk) return;   // 等待期间用户点了别的板块
    if (!stocks.length) {
      el.boardDrawer.innerHTML = '<span class="board-empty">成分股列表暂不可用</span>';
      return;
    }
    state.boardStocks = stocks;
    el.boardDrawer.innerHTML = `<div class="bd-head">${b ? escapeHTML(b.name) + ' · ' : ''}领涨成分股<span class="bd-hint">点击进详情</span></div>` +
      stocks.map(s => `<button class="bs-row" data-symbol="EM:${escapeHTML(s.secid)}">
          <span class="bs-name">${escapeHTML(s.name)}</span>
          <span class="bs-code num">${escapeHTML(s.code)}</span>
          <span class="bs-pct num ${pctClass(s.changePct)}">${fmtPct(s.changePct)}</span>
        </button>`).join('');
  }

  async function loadChainQuotes() {
    const syms = chainSymbols();
    let list = await window.TencentSource.getQuotes(syms);
    let via = 'primary';
    if (!list.length) {
      const map = new Map();
      syms.forEach(s => map.set(toSecid(s), s));
      const em = await window.EastmoneySource.getQuotes(Array.from(map.keys()));
      list = em.map(q => Object.assign({}, q, { symbol: map.get(q.secid) || q.symbol }));
      via = 'backup';
    }
    list.forEach(q => {
      state.chainQuotes.set(q.symbol, q);
      Cache.set('q:' + q.symbol, q);
      if (via !== 'primary') state.degraded.set(q.symbol, via);
    });
    syms.forEach(s => {
      if (state.chainQuotes.has(s)) return;
      const c = Cache.raw('q:' + s);
      if (c) { state.chainQuotes.set(s, c.val); state.degraded.set(s, 'cache'); }
    });
  }

  function linkAvg(link) {
    const vals = link.stocks
      .map(s => { const q = state.chainQuotes.get(s.symbol); return q ? q.changePct : null; })
      .filter(v => v !== null && v !== undefined && !isNaN(v));
    if (!vals.length) return null;
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  }

  // 热度条刻度：按当日各板块平均涨跌幅的极值归一。renderChains（初始渲染）与
  // patchChains（10s 增量刷新）必须同源——旧 patchChains 写死 maxAbs=3，
  // 极端行情日两套刻度会让条长跳变
  function chainHeatMaxAbs() {
    const avgs = window.INDUSTRY_CHAINS.map(chain => {
      const vals = chain.links.flatMap(l => l.stocks)
        .map(sk => { const q = state.chainQuotes.get(sk.symbol); return q ? q.changePct : null; })
        .filter(v => v !== null && v !== undefined && !isNaN(v));
      return Math.abs(vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0);
    });
    return Math.max(0.5, ...avgs);
  }

  function renderChains() {
    const stats = window.INDUSTRY_CHAINS.map(chain => {
      const all = chain.links.flatMap(l => l.stocks);
      const vals = all.map(sk => { const q = state.chainQuotes.get(sk.symbol); return q ? q.changePct : null; })
        .filter(v => v !== null && v !== undefined && !isNaN(v));
      const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
      let best = null, worst = null;
      all.forEach(sk => {
        const q = state.chainQuotes.get(sk.symbol);
        if (!q || q.changePct === null || q.changePct === undefined || isNaN(q.changePct)) return;
        if (!best || q.changePct > best.pct) best = { name: sk.name, pct: q.changePct };
        if (!worst || q.changePct < worst.pct) worst = { name: sk.name, pct: q.changePct };
      });
      const mix = { A: 0, H: 0, US: 0 };
      all.forEach(sk => {
        if (/^hk/.test(sk.symbol)) mix.H++;
        else if (/^us/i.test(sk.symbol)) mix.US++;
        else mix.A++;
      });
      return { chain, avg, best, worst, mix, total: all.length };
    }).sort((a, b) => (b.avg ?? -99) - (a.avg ?? -99));

    const maxAbs = chainHeatMaxAbs();
    const rows = stats.map((st, i) => {
      const open = state.openChains.has(st.chain.id);
      const cls = pctClass(st.avg);
      const ratio = st.avg === null ? 0 : Math.min(1, Math.abs(st.avg) / maxAbs);
      // "15A · 2US"是维护口径；用户语言是"17 只（含港美股 2 只）"，明细放 title
      const overseas = st.mix.H + st.mix.US;
      const mixDetail = ['A ' + st.mix.A, st.mix.H ? 'H ' + st.mix.H : '', st.mix.US ? '美股 ' + st.mix.US : '']
        .filter(Boolean).join(' · ');
      const mixTxt = st.total + ' 只' + (overseas ? `（含港美股 ${overseas} 只）` : '');
      return `<div class="crow${open ? ' open' : ''}" data-chain="${st.chain.id}" tabindex="0" role="button"
          aria-expanded="${open}">
        <span class="cr-no num">${String(i + 1).padStart(2, '0')}</span>
        <span class="cr-name">${escapeHTML(st.chain.name)}</span>
        <span class="cr-mix num" title="市场分布：${escapeHTML(mixDetail)}">${escapeHTML(mixTxt)}</span>
        <span class="cr-avg num ${cls}">${fmtPct(st.avg)}</span>
        <span class="cr-best num" title="领涨">${st.best ? escapeHTML(st.best.name) + ' <b class="up">' + fmtPct(st.best.pct) + '</b>' : '--'}</span>
        <span class="cr-worst num" title="领跌">${st.worst ? escapeHTML(st.worst.name) + ' <b class="down">' + fmtPct(st.worst.pct) + '</b>' : '--'}</span>
        <span class="cr-heat"><span class="cr-heat-bar" style="transform:scaleX(${ratio.toFixed(3)})"></span></span>
        <span class="cr-arrow">${open ? '▾' : '▸'}</span>
      </div>` +
      (open ? renderChainOpen(st.chain) : '');
    }).join('');
    // 热度条图例：说明归一口径，用户才知道长条代表几个点
    el.chainList.innerHTML = `<div class="chain-legend">板块平均涨跌幅 · 热度条按当日最强板块（${fmtPct(maxAbs)}）归一</div>` +
      `<div class="chain-table">${rows || '<div class="empty">板块数据加载中…</div>'}</div>`;
  }

  // 展开的单个板块：环节流程条 + 已展开环节的成分股
  function renderChainOpen(chain) {
    // 环节条与板块行共用一个刻度，并在此设初值——否则首次 patch 前是 CSS 默认 scaleX(0)，条形会跳变
    const maxAbs = chainHeatMaxAbs();
    const nodes = chain.links.map((link, i) => {
      const key = chain.id + ':' + i;
      const open = state.openLinks.has(key);
      const avg = linkAvg(link);
      const cls = pctClass(avg);
      const ratio = avg === null ? 0 : Math.min(1, Math.abs(avg) / maxAbs);
      return `<div class="link-node${open ? ' open' : ''}" data-link="${key}" tabindex="0" role="button"
          title="${escapeHTML(link.name)} ${fmtPct(avg)} · ${escapeHTML(link.desc || '')}">
        <div class="link-name">${escapeHTML(link.name)}</div>
        <div class="link-pct num ${cls}">${fmtPct(avg)}</div>
        <div class="link-bar-track"><span class="link-bar" style="transform:scaleX(${ratio.toFixed(3)})"></span></div>
        <div class="link-count">${link.stocks.length} 只成分股</div>
      </div>`;
    }).join('<span class="chain-arrow" aria-hidden="true">→</span>');
    const details = chain.links.map((link, i) => {
      const key = chain.id + ':' + i;
      if (!state.openLinks.has(key)) return '';
      const cards = link.stocks.map(sj => {
        const q = state.chainQuotes.get(sj.symbol) ||
          { symbol: sj.symbol, name: sj.name, code: sj.symbol.replace(/^[a-z]{2}/i, ''), market: 'cn', price: null, change: null, changePct: null };
        return rowHTML(q, false);
      }).join('');
      return `<div class="link-detail open">
        <div class="section-head"><h3 class="section-title">${escapeHTML(link.name)} · 全球成分股</h3></div>
        <div class="card-grid">${cards}</div></div>`;
    }).join('');
    return `<div class="chain-open"><div class="chain-flow">${nodes}</div>${details}</div>`;
  }

  // 增量更新：只改数字/条形/颜色，不重建 DOM（否则展开态、hover、焦点每 10s 丢一次）
  function patchChains() {
    const heatMaxAbs = chainHeatMaxAbs();
    window.INDUSTRY_CHAINS.forEach(chain => {
      // 热度表行
      const row = el.chainList.querySelector(`[data-chain="${chain.id}"]`);
      if (row) {
        const avgs = chain.links.map(linkAvg);
        const valid = avgs.filter(v => v !== null);
        const avg = valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
        let best = null, worst = null;
        chain.links.flatMap(l => l.stocks).forEach(sk => {
          const q = state.chainQuotes.get(sk.symbol);
          if (!q || q.changePct === null || q.changePct === undefined || isNaN(q.changePct)) return;
          if (!best || q.changePct > best.pct) best = { name: sk.name, pct: q.changePct };
          if (!worst || q.changePct < worst.pct) worst = { name: sk.name, pct: q.changePct };
        });
        const cls = pctClass(avg);
        const avgEl = row.querySelector('.cr-avg');
        if (avgEl) {
          avgEl.textContent = fmtPct(avg);
          avgEl.className = 'cr-avg num ' + cls;
        }
        const bestEl = row.querySelector('.cr-best');
        if (bestEl && best) bestEl.innerHTML = escapeHTML(best.name) + ' <b class="up">' + fmtPct(best.pct) + '</b>';
        const worstEl = row.querySelector('.cr-worst');
        if (worstEl && worst) worstEl.innerHTML = escapeHTML(worst.name) + ' <b class="down">' + fmtPct(worst.pct) + '</b>';
        const bar = row.querySelector('.cr-heat-bar');
        if (bar && avg !== null) {
          bar.style.transform = 'scaleX(' + Math.min(1, Math.abs(avg) / heatMaxAbs).toFixed(3) + ')';
        }
      }
      // 环节节点
      chain.links.forEach((link, i) => {
        const node = el.chainList.querySelector(`[data-link="${chain.id}:${i}"]`);
        if (!node) return;
        const avg = linkAvg(link);
        const pctEl = node.querySelector('.link-pct');
        if (pctEl) {
          pctEl.textContent = fmtPct(avg);
          pctEl.className = 'link-pct num ' + pctClass(avg);
        }
        const bar = node.querySelector('.link-bar');
        if (bar) {
          // 与板块行同源刻度（heatMaxAbs），且复用 linkAvg 的滤空口径——不再写死 /3
          bar.style.transform = 'scaleX(' + Math.min(1, Math.abs(avg ?? 0) / heatMaxAbs).toFixed(3) + ')';
          bar.style.background = avg === null ? 'rgba(255,255,255,0.15)'
            : `var(--${avg > 0 ? 'up' : avg < 0 ? 'down' : 'text-tertiary'})`;
        }
      });
    });
    patchCards(el.chainList);
  }

  /* ==================== 视图路由 ==================== */

  const VIEW_OF_TAB = {
    all: 'market', cn: 'market', hk: 'market', us: 'market', crypto: 'market', fxmacro: 'market',
    option: 'option',   // 期权：独立视图（T 型报价），#tab=option 深链经 /#tab=([a-z]+)/ 命中
    events: 'events', chain: 'chain', watch: 'watch',
    compare: 'compare',   // 基金：独立视图（对比 + 画像两个子面板）
    portfolio: 'portfolio',   // 持仓跟踪：本机记账 + 实时盈亏
    ussig: 'ussig',   // 美股信号（Meridian）：独立视图，js/us-signals.js 自渲染
    mood: 'market',   // 旧 hash：情绪已并入 A股板块
    // 旧快捷方式/hash 兼容：新闻→事件页，喊单→事件页的公开言论，资金页→A股（席位/龙虎榜已归位到 A股）
    news: 'events', voices: 'events', funds: 'market',
  };
  /* 旧 hash → 现有 tab。资金页拆掉了：龙虎榜/席位动向 归 A股 tab，伯克希尔归美股 tab，
     公开言论归事件页——所以 #tab=funds 落到 A股，用户要找的东西就在那一屏。 */
  const TAB_ALIAS = { news: 'events', voices: 'events', funds: 'cn', mood: 'cn' };

  /* ==================== 顶栏板块：顺序与显隐可自定义 ====================
     用户 2026-10-20："图二的 tag 顺序应该有设置可以自定义调整（顺序和是否显示）"。
     合法性规则全在 js/tabscope.js（纯函数、可单测），这里只把结果落到 DOM。

     顶栏按钮原本是 index.html 里的静态标签：改顺序/隐藏只能改源码。
     现在改成**运行时渲染**——按用户配置重排、隐藏，多余的按钮直接不建。 */
  function tabCfg() {
    const saved = window.Store.get('tabCfg', null);
    if (saved) return saved;
    return {
      order: [],
      hidden: window.TabScope && Array.isArray(window.TabScope.DEFAULT_HIDDEN)
        ? window.TabScope.DEFAULT_HIDDEN.slice()
        : ['ussig'],
    };
  }

  function saveTabCfg(cfg) {
    window.Store.set('tabCfg', cfg);
    applyTabCfg();
  }

  /* ==================== 一级 / 二级导航（UI v2 · 12 → 5） ====================
     一级（市场/事件/资产/基金/洞察）是 5 个胶囊按钮 + 一枚滑动的 .nav-ink 指示器；
     二级是原来那 12 个按钮，收成一条 segmented control，只显示当前一级的子项，
     且只在子项 ≥2 时出现（单子项不为了"有导航"而造导航）。

     为什么 state.tab 不改成一级 key：深链（#tab=cn）、js/tabscope.js、js/zones.js、
     js/marketscope.js 与既有测试全都以这 12 个旧 key 为契约。一级只是展示层分组，
     映射在 js/ui/navmap.js（纯函数、可离线单测），这里只把结论落到 DOM。

     tabscope 的「顺序与显隐自定义」原样保留：顺序仍按用户配置排（同级内生效），
     隐藏的板块不渲染进 DOM（不是 display:none——那样它还在 Tab 序里、
     还会被数字快捷键选中）。 */

  const TAB_NODES = {};        // 12 个二级按钮的常驻引用（隐藏时只是暂时移出 DOM）
  let lastSubOfPrimary = {};   // 每个一级上次停留的子项：从事件页回市场时回到 A股 而不是「全部」

  function NM() { return window.Navmap || null; }

  function cacheTabNodes() {
    if (Object.keys(TAB_NODES).length || !el.tabs) return;
    Array.prototype.forEach.call(el.tabs.querySelectorAll('.tab'), n => { TAB_NODES[n.dataset.tab] = n; });
  }

  function primaryButtons() {
    return el.primaryNav ? Array.prototype.slice.call(el.primaryNav.querySelectorAll('[data-primary]')) : [];
  }

  /* 一级栏的滑动指示器：只写自定义属性，位移由 CSS 的 transform 完成
     （合成层动画，不触发布局）。motion 层若接管，会给元素写内联 transform/width，
     内联优先级更高，两边不打架。 */
  function moveNavInk(primary) {
    const ink = el.navInk;
    if (!ink) return;
    // 被隐藏的一级（子项全被藏掉）不占列：轨道数与指示器基准只看可见按钮
    const btns = primaryButtons().filter(b => !b.hidden);
    const i = Math.max(0, btns.findIndex(b => b.dataset.primary === primary));
    ink.style.setProperty('--ink-i', String(i));
    ink.style.setProperty('--ink-n', String(btns.length || 1));
  }

  /* 外壳度量：顶栏在窄屏会折成两行，--topbar-h 只是下限（56/92px 的约定值）。
     二级条、跑马条、内容留白都要跟**真实**高度对齐，否则 3~5px 的错位会一直存在
     （实测 390px 下 topbar 95px vs 约定 92px）。量一次写进 --shell-topbar-real，
     两层 CSS 都读它；ResizeObserver 兜住字体加载/横竖屏切换。 */
  function syncShellMetrics() {
    const bar = document.querySelector('.topbar');
    if (!bar) return;
    const h = Math.round(bar.getBoundingClientRect().height);
    if (h > 0) document.documentElement.style.setProperty('--shell-topbar-real', h + 'px');
  }
  let shellMetricsObs = null;
  function watchShellMetrics() {
    syncShellMetrics();
    if (shellMetricsObs || !('ResizeObserver' in window)) return;
    const bar = document.querySelector('.topbar');
    if (!bar) return;
    shellMetricsObs = new ResizeObserver(() => syncShellMetrics());
    shellMetricsObs.observe(bar);
  }

  /* 把当前 state.tab 落到两级导航上：一级胶囊状态 + 二级条显隐/顺序 + roving tabindex */
  function syncNavDom() {
    const map = NM();
    const nav = el.tabs;
    if (!map || !nav) return;
    cacheTabNodes();
    const keys = window.TabScope ? window.TabScope.visibleTabs(tabCfg(), CRYPTO_ON, OPTIONS_ON) : map.ALL_TABS;
    // 隐藏当前 tab 的归位在 setTab / applyTabCfg 里处理；这里只负责把状态画出来，
    // 不再在渲染函数里重入 setTab（旧写法会把 ussig 误判成"被藏掉"而打回 all）。
    const primary = map.tabToPrimary(state.tab) || map.DEFAULT_PRIMARY;
    const kids = map.childrenOf(primary);
    const visible = keys.filter(k => kids.indexOf(k) >= 0);

    // 二级条：属于当前一级的按 tabscope 顺序移到末尾，其余用 hidden 收起。
    // 不把节点摘出 DOM：document.getElementById('tab-cn') 这类引用在别处
    // （人肉排查、外部脚本、深链修复）不能因为切了个一级就变成 null；
    // hidden 元素同样不进 Tab 序、不参与方向键（getClientRects 为空）。
    visible.forEach(k => { const node = TAB_NODES[k]; if (node) { node.hidden = false; nav.appendChild(node); } });
    Object.keys(TAB_NODES).forEach(k => { if (visible.indexOf(k) < 0) TAB_NODES[k].hidden = true; });
    // 二级按钮的选中态/aria（读屏与测试都读 aria-selected，不只读 .active）
    Array.prototype.forEach.call(nav.querySelectorAll('.tab'), b => {
      const on = b.dataset.tab === state.tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      b.setAttribute('tabindex', on ? '0' : '-1');
    });

    // 一级按钮状态（aria-selected = 读屏唯一能读到的"当前在哪一级"）；
    // 其子项被用户全部隐藏时整枚收起——不留能点进空页的入口
    const shownPrimary = [];
    primaryButtons().forEach(b => {
      const hasVisible = map.childrenOf(b.dataset.primary).some(k => keys.indexOf(k) >= 0);
      b.hidden = !hasVisible;
      if (hasVisible) shownPrimary.push(b.dataset.primary);
      const on = hasVisible && b.dataset.primary === primary;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      b.setAttribute('tabindex', on ? '0' : '-1');
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    if (el.primaryNav) el.primaryNav.style.setProperty('--nav-n', String(Math.max(1, shownPrimary.length)));
    moveNavInk(primary);

    // 二级条只在子项 ≥2 时出现；隐藏时给 body 打标记（.main 留白与跑马条位置读它）
    const showSub = visible.length >= 2;
    if (el.subbar) el.subbar.hidden = !showSub;
    document.body.classList.toggle('has-subbar', showSub);
    syncShellMetrics();   // 顶栏折行/字体到位后的真实高度同步给 CSS（二级条定位读它）
    if (showSub) syncRovingTab(nav);   // 板块被隐藏/重排后，roving tabindex 要重新对一次
  }

  /* 按配置重排顶栏 / 二级条。隐藏的板块不渲染（不是 display:none——
     那样它还在 Tab 序里、还会被数字快捷键选中）。 */
  function applyTabCfg() {
    if (!NM() || !el.tabs) return;
    cacheTabNodes();
    renderTabCfgUI();
    const map = NM();
    const keys = window.TabScope ? window.TabScope.visibleTabs(tabCfg(), CRYPTO_ON, OPTIONS_ON) : map.ALL_TABS;
    if (keys.indexOf(state.tab) < 0) { setTab('all', { animate: false }); return; }
    syncNavDom();
  }

  /* 点一级：回到这个一级上次停留的子项（没有就落到默认子项）；
     用户藏掉的子项不选（否则点「市场」会切到一个不在二级条里的页）。 */
  function navToPrimary(p) {
    const map = NM();
    if (!map) { setTab(p); return; }
    const keys = window.TabScope ? window.TabScope.visibleTabs(tabCfg(), CRYPTO_ON, OPTIONS_ON) : map.ALL_TABS;
    const kids = map.childrenOf(p).filter(k => keys.indexOf(k) >= 0);
    if (!kids.length) return;   // 该一级没有可见子项（整枚按钮已收起）
    const remembered = lastSubOfPrimary[p];
    const target = (remembered && kids.indexOf(remembered) >= 0) ? remembered : kids[0];
    setTab(target);
  }

  /* 设置弹层里的顶栏板块配置列表：按一级分组（两级 IA 要在设置里也看得见），
     组内仍保留「显隐 + 顺序」两个能力——功能一个都不删。 */
  function renderTabCfgUI() {
    const box = el.tabCfg;
    const map = NM();
    if (!box || !window.TabScope || !map) return;
    const n = window.TabScope.normalize(tabCfg(), CRYPTO_ON, OPTIONS_ON);
    const hidden = n.hidden;
    const rowOf = (k) => {
      const isAll = k === 'all';
      const off = hidden.indexOf(k) >= 0;
      const sibs = map.childrenOf(map.tabToPrimary(k));
      const si = sibs.indexOf(k);
      return '<div class="tab-cfg-row' + (isAll ? ' fixed' : '') + '">'
        + '<label class="tab-cfg-name">'
        + '<input type="checkbox" data-tabcfg-hide="' + k + '"' + (off ? '' : ' checked') + (isAll ? ' disabled' : '') + '>'
        + '<span>' + window.TabScope.labelOf(k) + '</span>'
        + '</label>'
        + '<span class="tab-cfg-move">'
        + '<button type="button" data-tabcfg-move="' + k + '" data-dir="-1"' + (isAll || si <= 0 ? ' disabled' : '') + ' aria-label="上移">↑</button>'
        + '<button type="button" data-tabcfg-move="' + k + '" data-dir="1"' + (isAll || si >= sibs.length - 1 ? ' disabled' : '') + ' aria-label="下移">↓</button>'
        + '</span>'
        + '</div>';
    };
    const usable = new Set(window.TabScope.normalize(tabCfg(), CRYPTO_ON, OPTIONS_ON).order);
    box.innerHTML = map.PRIMARY_DEFS.map(p => {
      const kids = p.children.filter(k => usable.has(k));
      if (!kids.length) return '';
      return '<fieldset class="tab-cfg-group"><legend class="tab-cfg-group-t">' + p.label + '</legend>'
        + kids.map(rowOf).join('') + '</fieldset>';
    }).join('');
  }

  function setView(view) {
    state.view = view;
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    const node = $('view-' + view);
    if (node) node.classList.add('active');
    /* v3.2：切视图时一律瞬时回到顶部。原来是 smooth —— 每次切 tab 页面都在"缓慢上滑"，
       同时内容又换了一批，两种运动叠加就是这个站点最明显的"不丝滑"（profile 里 scrollTo 占 5.6%）。
       平滑滚动只保留给"点 logo / 返回顶部"这类明确动作。 */
    if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'auto' });
  }

  /* ==================== 二级分区（一级 tab 下的第二层）====================
     原来 view-market 里十来个板块纵向平铺，滚三四屏才看完，信息熵过高。
     现在把重内容收成分区：概览 / 焦点 / 热力图 / 情绪 / 披露。
     判定逻辑放在 js/zones.js（纯函数，可离线单测），这里只负责把结论落到 DOM。

     两条设计约束：
     ① 分区按钮按当前 tab 实际有内容的分区动态生成；只剩一个分区时整条栏撤掉——
        不为了"有导航"而造导航（那正是熵高的来源之一）。
     ② 分区显隐用 class 而不是 hidden 属性：hidden 已经被 tab 维度占用了
        （"这个市场有没有这一块"），分区是第二个维度，两者要能叠加。
        因此凡是判断"是否在屏上"的地方一律走 isOn()。 */

  const ZONE_DEFS = window.Zones.ZONE_DEFS;
  const ZONE_HINTS = window.Zones.ZONE_HINTS;

  /* 元素是否真的在屏上：tab 维度（hidden）与分区维度（zone-off）都要看。
     只看 hidden 会在分区切换后误判——热力图切走时 hidden 仍是 false。 */
  function isOn(node) {
    return !!node && !node.hidden && !node.classList.contains('zone-off');
  }

  /* 当前 tab 下哪些分区有内容。判定只看 tab 维度的 hidden，不看 zone 维度，
     否则会自锁（上一轮分区把元素藏起来，这一轮就以为它不存在了）。 */
  function zoneAvailability() {
    const nodes = [];
    document.querySelectorAll('#view-market [data-zone]').forEach(n => {
      nodes.push({ zone: n.getAttribute('data-zone'), hidden: n.hidden });
    });
    return window.Zones.availability(nodes);
  }

  function applyZone(key, animate) {
    const view = $('view-market');
    if (!view) return;
    state.zone = key;
    const nodes = view.querySelectorAll('[data-zone]');
    window.Zones.applyTo(nodes, key);
    view.classList.add('zone-active');
    if (animate && !reduceMotion()) {
      // 先摘掉旧类再强制重排，否则重播不了入场动画（类没变 = 动画不重启）
      void view.offsetHeight;
      nodes.forEach(n => { if (!n.classList.contains('zone-off')) n.classList.add('zone-in'); });
    }
    if (el.zoneBar) {
      el.zoneBar.querySelectorAll('[data-zone-btn]').forEach(b => {
        const on = b.getAttribute('data-zone-btn') === key;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
      });
      const hint = el.zoneBar.querySelector('.zone-hint');
      if (hint) hint.textContent = ZONE_HINTS[key] || '';
      syncRovingTab(el.zoneBar);   // 分区栏也是 tablist：roving tabindex 要跟着选中项走
    }
    // 热力图 canvas 在 display:none 时尺寸为 0，切回来必须重画一次。
    // 不查 state.heat：直进市场 tab 再切热力图分区时实例还没建过，
    // 这里一跳守卫会把首画永远挡掉（守卫本意只是防隐藏时白画，drawHeat 自己会查可见性）
    if (key === 'heat' || key === 'overview') {
      requestAnimationFrame(() => drawHeat());
    }
  }

  /* 切 tab / 首次进入后重算分区。必须在 setTab 把各 section 的 hidden 设完之后调用。 */
  function syncZones() {
    const bar = el.zoneBar;
    const view = $('view-market');
    if (!bar || !view) return;
    // 首页由 HomeWidgets 12 栅格工作台接管，避免分区栏隐藏已挂载的小组件节点
    if (state.tab === 'all' && window.HomeWidgets) {
      bar.hidden = true;
      bar.innerHTML = '';
      bar.dataset.zones = '';
      view.querySelectorAll('[data-zone]').forEach(n => {
        n.classList.remove('zone-off');
        n.classList.remove('zone-in');
      });
      view.classList.remove('zone-active');
      return;
    }
    const avail = zoneAvailability();
    const keys = window.Zones.keysOf(avail);
    if (!window.Zones.shouldShowBar(keys)) {
      // 只有一个分区（或零个）：撤掉整条栏，内容回到 tab 维度的原始显隐
      bar.hidden = true;
      bar.innerHTML = '';
      bar.dataset.zones = '';
      view.querySelectorAll('[data-zone]').forEach(n => {
        n.classList.remove('zone-off');
        n.classList.remove('zone-in');
      });
      view.classList.remove('zone-active');
      state.zone = window.Zones.resolveZone(keys, state.zone);
      return;
    }
    state.zone = window.Zones.resolveZone(keys, state.zone);
    bar.hidden = false;
    /* 分区集合没变就不要重建 innerHTML：重建会把按钮换掉，
       那一刻正好点在按钮上的手会落到下层元素上（实测点到了指数行，URL 跳成 #symbol=...）。
       重建只在分区集合真的变了时发生。 */
    const sig = keys.join(',');
    if (bar.dataset.zones !== sig) {
      bar.dataset.zones = sig;
      bar.innerHTML = keys.map(k => {
        const d = ZONE_DEFS.find(x => x.key === k);
        const on = k === state.zone;
        return `<button class="zone-btn${on ? ' active' : ''}" data-zone-btn="${k}" role="tab" aria-selected="${on}">${d.label}</button>`;
      }).join('') + '';
    }
    applyZone(state.zone, false);
  }

  /* ---- hash 路由（方法论：MarketAtlas 等仪表盘的深链/导航）----
     #tab=mood / #symbol=sh600519。浏览器后退/前进可用；file:// 下 pushState
     若被安全策略拒绝，退回 location.hash（原生进历史，靠 hashLock 防重入）。 */
  function navigate(hash) {
    try {
      if (location.hash === hash) return;
      history.pushState(null, '', hash);
      state.pushed++;
    } catch {
      state.hashLock = true;
      location.hash = hash;
    }
  }

  // 由 hash 还原视图；symbol 不在缓存里时按前缀规则重建详情目标（name 会被报价补上）
  function targetFromHashSymbol(sym) {
    // Wave 1 修复：裸美股 ticker（AAPL/BRK.B，来自旧版美股信号表写入的自选与分享链接）
    // 曾被下面的宽泛正则误判成币安符号（binance:'AAPL'）→ 详情/K线全空。
    // 判定顺序：USDT 结尾才是币安形态；裸美股代码（utils.js 同一份规则）→ 终端命名空间；
    // 其余维持旧兜底。
    if (/^[A-Z0-9]{2,12}USDT$/i.test(sym)) return { symbol: sym, name: sym, code: sym, market: 'crypto', binance: sym };
    if (window.U && window.U.isBareUsTicker && window.U.isBareUsTicker(sym)) {
      const usSym = 'us' + String(sym).trim().toUpperCase();
      return { symbol: usSym, name: sym, code: sym, market: 'us', tencent: usSym };
    }
    if (/^[A-Z0-9]{4,12}$/.test(sym)) return { symbol: sym, name: sym, code: sym, market: 'crypto', binance: sym };
    if (sym.startsWith('EM:')) {
      const secid = sym.slice(3);
      return { symbol: sym, name: secid.split('.')[1], code: secid.split('.')[1], market: window.EastmoneySource.marketOfSecid(secid), secid, tencent: tencentOfSecid(secid) };
    }
    const mkt = /^[a-z]{2}/.test(sym) ? sym.slice(0, 2) : '';
    return { symbol: sym, name: sym.slice(2), code: sym.slice(2), market: mkt === 'hk' ? 'hk' : mkt === 'us' ? 'us' : mkt === 'sh' || mkt === 'sz' || mkt === 'bj' ? 'cn' : 'other', tencent: sym, secid: toSecid(sym) };
  }

  function applyGuidedStudy(studyId) {
    const id = String(studyId || '').trim().toLowerCase();
    if (!/^[a-z0-9-]+$/.test(id)) return;
    if (document.documentElement.dataset.academy === 'off' || (document.body && document.body.dataset.academy === 'off')) return;
    try {
      const cleaned = location.hash.replace(/([?&])study=[a-z0-9-]+(&?)/i, (_m, p1, p2) => (p2 ? p1 : ''));
      if (cleaned !== location.hash && history.replaceState) history.replaceState(null, '', cleaned || '#');
    } catch { /* ignore */ }
    const ZONE_MAP = {
      'market-breadth': { tab: 'cn', zone: 'sentiment', sel: '#moodPanel' },
      'dragon-tiger-list': { tab: 'cn', zone: 'disclosure', sel: '#aFundsPanel' },
      'fund-holdings': { tab: 'cn', zone: 'disclosure', sel: '#aFundsPanel' },
      'sec-13f': { tab: 'us', zone: 'disclosure', sel: '#usFundsPanel' },
      'southbound': { tab: 'hk', zone: 'disclosure', sel: '#hkFundsPanel' },
    };
    const SEL_MAP = {
      'pe-ratio': '.val-block, #detailStats',
      'pb-ratio': '.val-block, #detailStats',
      'roe': '.val-block, #detailStats',
      'dividend-yield': '.val-block, #detailStats',
      'turnover-rate': '#detailStats',
      'market-cap': '.val-block, #detailStats',
      'candlestick': '#chartBox',
      'moving-average': '#chartBox',
      'rsi': '#chartBox',
      'macd': '#chartBox',
      'bollinger': '#chartBox',
      'kdj': '#chartBox',
      'volume': '#chartBox',
      'vwap': '#chartBox',
      'scale-log': '#chartBox',
      'max-drawdown': '#chartBox',
      'yield-curve': '#macCurves, #macroBox',
      'inversion': '#macSpreadBar, #macCurves, #macroBox',
      'risk-free-rate': '#macCurves, #macroBox',
      'cpi': '#macroBox',
      'dollar-index': '#macroBox',
      'prediction-market': '#pmBox, #view-events',
    };
    const zm = ZONE_MAP[id];
    if (zm && state.tab === zm.tab) applyZone(zm.zone, false);
    const sel = (zm && zm.sel) || SEL_MAP[id] || '';
    const open = () => {
      if (window.WikiDrawer && typeof window.WikiDrawer.openTerm === 'function') {
        window.WikiDrawer.openTerm(id, { guided: true });
      }
    };
    setTimeout(() => {
      if (sel) {
        const node = document.querySelector(sel);
        if (node && !node.hidden) {
          node.classList.remove('study-spotlight');
          void node.offsetWidth;
          node.classList.add('study-spotlight');
          try { node.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'center' }); } catch { /* ignore */ }
          setTimeout(() => node.classList.remove('study-spotlight'), 2800);
        }
      }
      if (window.WikiDrawer && typeof window.WikiDrawer.openTerm === 'function') open();
      else if (typeof ensureLazy === 'function') ensureLazy().then(open).catch(() => {});
    }, 260);
  }

  function renderFromHash() {
    // 畸形 hash（如未编码完的 % 序列）会让 decodeURIComponent 抛 URIError → 按空 hash 处理
    let h = '';
    try { h = decodeURIComponent(location.hash || ''); } catch { h = ''; }
    const mStudy = h.match(/[?&]study=([a-z0-9-]+)/i);
    const studyId = mStudy ? mStudy[1].toLowerCase() : '';
    const mSym = h.match(/#symbol=([^&]+)/);
    if (mSym) {
      const t = targetFromHashSymbol(mSym[1]);
      // 只有真在详情视图里且同一标的才跳过（避免"切走后后退死点"）
      if (state.view === 'detail' && state.detail && state.detail.symbol === t.symbol) {
        if (studyId) applyGuidedStudy(studyId);
        return;
      }
      openDetail(t, { push: false });
      if (studyId) applyGuidedStudy(studyId);
      return;
    }
    const mEtf = h.match(/#etf=(spmo|splv|both)/);
    if (mEtf) {
      // 科普站那边「动量选股 / 低波选股 / 因子 ETF」的词条直接落到这块持仓
      state.etfSub = mEtf[1];
      state.pendingEtfScroll = true;
      setTab('us', { push: false });   // 深链还原不新增历史，浏览器后退可回到来源
      applyZone('disclosure', false);            // 「披露」分区：13F / 因子 ETF 都在这儿
      const bar = document.getElementById('usFundsBar');
      if (bar) switchFundsSub(bar, 'etf');
      // 滚到因子 ETF 持仓块：数据已到就立刻滚，晚到则由 renderEtf 接手
      // 900ms 后那次补滚必须让位给用户：深链进来后读者往往已经在往上翻，
      // 无条件再滚一次会把他硬拽回来（实测：落在 13F 那块的人被拽走）。
      let userScrolled = false;
      const onScroll = () => { userScrolled = true; };
      window.addEventListener('scroll', onScroll, { once: true, passive: true });
      const scrollEtf = () => {
        window.removeEventListener('scroll', onScroll);
        if (userScrolled) return;      // 用户自己动过了，就别抢
        state.pendingEtfScroll = false;
        const box = document.getElementById('etfBox');
        if (box && box.scrollIntoView) box.scrollIntoView({ block: 'center' });
      };
      requestAnimationFrame(scrollEtf);
      setTimeout(scrollEtf, 900);
      if (studyId) applyGuidedStudy(studyId);
      return;
    }
    // Wave 1：旧版美股信号站（Meridian）的迁移深链是裸 #ussig（redirect 页写的），
    // 终端 hash 语法只有 #tab= ——不认就落默认市场页，老用户"看起来跳了但没到位"
    if (h === '#ussig' || h === '#us-signals') {
      state.allowHiddenUssig = true;
      setTab('ussig', { push: false });
      return;
    }
    const mTab = h.match(/#tab=([a-z]+)/);
    if (mTab) {
      /* UI v2 深链兼容：三种形态都认——
         · #tab=cn（旧深链，子项 key 直接当 tab）
         · #tab=market&sub=cn（新格式）
         · #tab=market（新格式，只有一级 → 落到它的默认子项）
         解析交给 js/ui/navmap.js（纯函数、有单测）。旧别名（news/voices/funds/mood）
         优先：它们不在 navmap 的 12 个 key 里，由 setTab 自己的 TAB_ALIAS 继续兜住
         （news/voices 还要设快讯子面板，不能在这里拦掉）。 */
      const parsed = window.Navmap ? window.Navmap.parseHash(h) : null;
      const tabKey = TAB_ALIAS[mTab[1]] || (parsed ? parsed.tab : mTab[1]);
      if (VIEW_OF_TAB[tabKey]) {
        // 基金对比的深链带自己的参数（f/start/end/g/n/a/log）→ 交给视图自己解析后取数，
        // 直接 setTab 会按"上次选择"渲染，用户点开分享链接看到的就不是那条曲线了
        const visibleNow = window.TabScope ? window.TabScope.visibleTabs(tabCfg(), CRYPTO_ON, OPTIONS_ON) : null;
        if (tabKey === 'compare' && (!visibleNow || visibleNow.indexOf('compare') >= 0)) {
          if (state.view !== 'compare') { if (state.view === 'actor') leaveActor(); leaveDetail(); }
          // 先落定 state.tab 再同步导航：旧顺序用旧 tab 画高亮，一级会停在「市场」
          if (NM()) lastSubOfPrimary[NM().tabToPrimary('compare')] = 'compare';
          state.tab = 'compare';
          syncNavDom();
          setView('compare');
          const targetCmpMode = cmpModeOfHash(h);
          if (targetCmpMode === 'compare') {
            // 懒加载包未到时先跳过：init 末尾的深链还原（已在懒加载之后）会再走一遍
            if (window.CompareView) window.CompareView.applyHash(h);
            setCmpMode('compare', { skipEnter: true, syncUrl: false });
          } else {
            // 画像/测评默认态绝不提前触发 CompareView 全量历史取数，也不锁死 entered
            applyCmpModeFromHash(h, { syncUrl: false });
          }
          renderStatus();
          return;
        }
        // actor 视图不能进这个短路：openActor 不改 state.tab，从档案后退到 #tab=xx 时
        // tab 未变但 view 还是 actor，必须落下去执行 leaveActor + setTab，否则后退失效
        if (state.view !== 'detail' && state.view !== 'actor' && state.tab === tabKey) {
          if (studyId) applyGuidedStudy(studyId);
          return;
        }
        if (state.view === 'actor') leaveActor();
        leaveDetail();
        // 别名原样传给 setTab（它负责 eventsSub=news 等副作用）；其余走解析结果
        if (tabKey === 'ussig') state.allowHiddenUssig = true;
        setTab(TAB_ALIAS[mTab[1]] ? mTab[1] : tabKey, { push: false });
        if (studyId) applyGuidedStudy(studyId);
        return;
      }
    }
    const mActor = h.match(/#actor=([^&]+)/);
    if (mActor) {
      // h 在 renderFromHash 开头已经 decodeURIComponent 过了，这里**不能再解一次**：
      // 再解一次会把手抄的畸形序列（如 %zz）变成未捕获的 URIError，
      // 冲出 hashchange 处理器——导航静默失败，页面停在旧内容。
      const actorId = mActor[1];
      if (state.view === 'actor' && state.actor && state.actor.id === actorId) return;
      if (state.view === 'detail') { disposeChart(); state.detail = null; }
      openActor(actorId, { push: false });
      return;
    }
    if (!h || h === '#') {
      // 无 hash 首屏（默认 全部）：后退回空 hash 时也要把详情/席位/其他 tab 还原，不能停在旧画面
      if (state.view === 'detail') leaveDetail();
      else if (state.view === 'actor') leaveActor();
      if (state.view !== 'market' || state.tab !== 'all') setTab('all', { push: false });
    }
  }

  // 离开详情的统一清理（图表实例、详情态、标题、事件卡、席位活动上下文）
  function leaveDetail() {
    disposeChart();
    state.detail = null;
    state.pendingActivity = null;
    hideChartEventUi();
    document.title = 'OpenFinLens · 全球金融看板';
  }

  /* ---- 基金页子视图（画像与持仓 / 多标的对比 / 风格测评）----
     默认落点是「基金画像与持仓」（直接展示热门 ETF/公募与前十大重仓股）；
     对比分享链接（m=compare 或 s=）切到「多标的对比」，m=quiz 切到「风格测评」。 */
  let cmpMode = 'profile';
  function cmpModeOfHash(h) {
    const mMode = h.match(/[?&]m=([a-z]+)/);
    const mP = h.match(/[?&]p=([^&]+)/);
    const hasCompareList = /[?&](?:s|f)=[^&]+/.test(h);
    if ((mMode && mMode[1] === 'compare') || (hasCompareList && !mP && (!mMode || mMode[1] === 'compare'))) return 'compare';
    if (mMode && mMode[1] === 'quiz') return 'quiz';
    return 'profile';
  }
  function setCmpMode(mode, opts) {
    cmpMode = mode === 'compare' ? 'compare' : mode === 'quiz' ? 'quiz' : 'profile';
    document.querySelectorAll('[data-cmpmode]').forEach(b => {
      const on = b.getAttribute('data-cmpmode') === cmpMode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    if (el.cmpBar) el.cmpBar.hidden = cmpMode !== 'compare';
    if (el.cmpComparePane) el.cmpComparePane.hidden = cmpMode !== 'compare';
    if (el.fundProfilePane) el.fundProfilePane.hidden = cmpMode !== 'profile';
    if (el.fundQuizPane) el.fundQuizPane.hidden = cmpMode !== 'quiz';
    if (el.cmpSub) {
      el.cmpSub.textContent = cmpMode === 'compare'
        ? '多标的归一化对比 · 区间指标 / 年度收益 / 相关性'
        : cmpMode === 'quiz'
          ? '6 道题了解自身波动承受度与资产配置偏好 · 不构成投资建议'
          : '热门 ETF 与公募基金重仓持仓透视 · 净值档案与多标的对比';
    }
    syncRovingTab(el.cmpModeBar);
    const skipEnter = !!(opts && opts.skipEnter);
    const syncUrl = !(opts && opts.syncUrl === false);
    if (cmpMode === 'compare' && !skipEnter && window.CompareView) window.CompareView.onEnter();
    if (cmpMode === 'profile' && window.FundProfile && window.FundProfile.onEnter) window.FundProfile.onEnter();
    if (syncUrl && state.tab === 'compare') {
      let nextHash = '#tab=compare';
      if (cmpMode === 'quiz') nextHash = '#tab=compare&m=quiz';
      else if (cmpMode === 'compare') {
        nextHash = window.CompareView ? window.CompareView.hashFor() : '#tab=compare&m=compare';
        if (!/[?&](?:f|m)=/.test(nextHash)) nextHash += '&m=compare';
      }
      if (location.hash !== nextHash) {
        try { history.replaceState(null, '', nextHash); }
        catch { try { location.hash = nextHash; } catch { /* ignore */ } }
      }
    }
  }
  function applyCmpModeFromHash(h, opts) {
    const mode = cmpModeOfHash(h);
    const mP = h.match(/[?&]p=([^&]+)/);
    setCmpMode(mode, { skipEnter: opts && opts.skipEnter, syncUrl: opts && opts.syncUrl });
    if (mode === 'profile') {
      const codeM = mP ? mP[1].trim().match(/^(\d{5,6})$/) : null;
      if (codeM && window.FundProfile) window.FundProfile.open(codeM[1]);
    }
  }

  /* ==================== 一级 tab（ARIA tabs）====================
     原来 10 个 tab 全在 Tab 序里，键盘用户要连按 10 次 Tab 才到得到内容，
     而且全站没有方向键——ARIA tabs 的约定是 ←→ 切换 + 同一时刻只有一个 tab 在 Tab 序里。
     roving tabindex：选中的那个 tabindex=0，其余 -1（方向键在 tablist 内移动）。 */

  // tablist 里真正可见的 tab（隐藏的板块不参与方向键，也不占 Tab 位）
  function isVisibleEl(el) {
    if (!el) return false;
    // getClientRects 对 display:none 的元素返回空列表，比 offsetParent 稳
    if (typeof el.getClientRects === 'function') return el.getClientRects().length > 0;
    return el.offsetParent !== null;
  }
  function visibleTabsOf(list) {
    if (!list || !list.querySelectorAll) return [];
    return Array.prototype.slice.call(list.querySelectorAll('[role="tab"]'))
      .filter(t => isVisibleEl(t));
  }

  // 同步一个 tablist 的 roving tabindex：选中的 0，其余 -1
  function syncRovingTab(list) {
    const tabs = visibleTabsOf(list);
    if (!tabs.length) return;
    const sel = tabs.find(t => t.getAttribute('aria-selected') === 'true');
    const keep = sel || tabs[0];
    tabs.forEach(t => { if (t.getAttribute('tabindex') !== (t === keep ? '0' : '-1')) t.setAttribute('tabindex', t === keep ? '0' : '-1'); });
  }

  // 全站所有 tablist 都同步一次（动态生成的分区栏/披露子栏要跟着更新）
  function syncAllRovingTabs() {
    document.querySelectorAll('[role="tablist"]').forEach(syncRovingTab);
  }

  /* 方向键在 tablist 内移动并激活。
     委托在 document 上：分区栏、披露子栏这些 tablist 是运行时生成的，
     每生成一个就重新绑一遍太容易漏。 */
  function onTablistKeydown(e) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
    const tab = e.target.closest && e.target.closest('[role="tab"]');
    if (!tab) return;
    const list = tab.closest('[role="tablist"]');
    if (!list) return;
    const tabs = visibleTabsOf(list);
    const i = tabs.indexOf(tab);
    if (i < 0) return;
    e.preventDefault();
    let next = i;
    if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    const t = tabs[next];
    if (!t) return;
    try { t.focus({ preventScroll: true }); } catch (err) { t.focus(); }
    t.click();   // 自动激活：ARIA tabs 的标准行为
    syncRovingTab(list);   // 激活后 roving tabindex 跟着换（各子栏只切 class/aria-selected）
  }

  function setTab(tab, opts) {
    /* 懒加载包未到时的点击：先挂起，包到了重放。事件/预测/基金/持仓这些页的模块都在懒加载包里，
       否则会渲染出半截面板（还伴随 TypeError）。重放时代入参原样，不会被吞掉。 */
    if (!_lazyDone) { whenLazy(function () { setTab(tab, opts); }); return; }
    // 旧 tab 名兼容：新闻/喊单→事件页的快讯子面板（公开言论已并入该页），情绪→A股(已并入)，
    // 资金页→A股（聪明钱 tab 已拆解：席位/龙虎榜归 A股、13F 归美股、公开言论归事件页）
    if (TAB_ALIAS[tab]) {
      if (tab === 'news' || tab === 'voices') state.eventsSub = 'news';
      tab = TAB_ALIAS[tab];
    }
    if (tab === 'crypto' && !CRYPTO_ON) tab = 'all';   // 合规开关：加密深链/快捷键归位「全部」
    if (tab === 'option' && !OPTIONS_ON) tab = 'all';   // 合规开关：期权深链/快捷键归位「全部」（照抄加密）
    // 被用户在设置里隐藏的板块 / 失效深链 → 归位「全部」（渲染函数不再重入 setTab）；
    // 直链 #tab=ussig 放行一次性 allowHiddenUssig 标记，方便作者本人书签直达。
    const allowHiddenUssig = (tab === 'ussig' && state.allowHiddenUssig);
    state.allowHiddenUssig = false;
    if (window.TabScope && window.Navmap && window.Navmap.ALL_TABS.indexOf(tab) >= 0) {
      const keys = window.TabScope.visibleTabs(tabCfg(), CRYPTO_ON, OPTIONS_ON);
      if (!allowHiddenUssig) {
        if (keys.indexOf(tab) < 0) tab = 'all';
      }
    }
    const animate = !opts || opts.animate !== false;   // 返回详情/改设置时不重播入场动画
    const prevView = state.view;                       // 用于区分「换面板」与「同面板换二级」
    // 重复点击同一 tab：省略正文重建，但幂等同步一次导航态（高亮/二级条/aria 可自愈）
    if (tab === state.tab && state.view === (VIEW_OF_TAB[tab] || 'market')) { syncNavDom(); return; }
    // 从详情/席位档案直接切走（数字键/点 tab）：统一走 leaveDetail，清图表/事件卡/席位居中上下文
    if (state.view === 'detail' && (VIEW_OF_TAB[tab] || 'market') !== 'detail') leaveDetail();
    if (state.view === 'actor' && (VIEW_OF_TAB[tab] || 'market') !== 'actor') leaveActor();
    state.tab = tab;
    window.Bus.emit('tab', tab);   // 跨面板激活信号（美股信号 Tab 惰性首拉自己的产物）
    if (NM()) lastSubOfPrimary[NM().tabToPrimary(tab)] = tab;   // 记住每个一级上次的子项
    syncNavDom();   // 一级胶囊 + 二级条显隐/顺序 + 12 个按钮的 .active/aria 一起对
    const activeBtn = el.tabs.querySelector('.tab.active');
    const view = VIEW_OF_TAB[tab] || 'market';
    /* 面板名跟着当前 tab 走：六个市场 tab 共用 #view-market，
       面板原来写死 aria-label="全球市场"，切到 A股 后读屏还在念"全球市场"。
       二级条隐藏时（单子项一级）指向一级按钮——否则 aria-labelledby
       会指向一个不在 DOM 里的 id，读屏念不出面板名。 */
    const panel = $('view-' + view);
    const primaryBtn = el.primaryNav ? el.primaryNav.querySelector('[data-primary].active') : null;
    const labelNode = (el.subbar && !el.subbar.hidden) ? activeBtn : (primaryBtn || activeBtn);
    if (panel && labelNode && labelNode.id) panel.setAttribute('aria-labelledby', labelNode.id);
    if (activeBtn && !(el.subbar && el.subbar.hidden) && activeBtn.scrollIntoView) {
      /* v3.2：原来用 scrollIntoView({behavior:'smooth'}) —— 它会把**整页**一起平滑滚动，
         切一次 tab 页面跟着滚一下，这是「不丝滑」最明显的一处（profile 里 scrollTo 占 7%）。
         现在只把二级条自己的横向滚动位置调一下，纵向一律不动。 */
      try {
        const bar = el.tabs;
        if (bar && bar.scrollWidth > bar.clientWidth) {
          const br = bar.getBoundingClientRect();
          const ar = activeBtn.getBoundingClientRect();
          if (ar.left < br.left || ar.right > br.right) {
            bar.scrollLeft += Math.round(ar.left - br.left - (br.width - ar.width) / 2);
          }
        }
      } catch { /* 无布局信息时忽略 */ }
    }
    /* 焦点跟着切换走：读屏用户按数字键切板块时，焦点原来还留在 body，
       没有任何"已切换"的提示。焦点落到激活的 tab 上，读屏会念出 tab 名 + 面板名。 */
    if (opts && opts.focus && activeBtn && activeBtn.focus) {
      try { activeBtn.focus({ preventScroll: true }); } catch (e) { activeBtn.focus(); }
    }
    setView(view);
    /* v3.2：同一个面板内换二级（全部↔A股、自选↔持仓…）时，DOM 只改局部文字，
       旧版没有过渡，眼睛读到的是「硬切」。这里给面板补一次 160ms 的轻微淡入 + 4px 上浮；
       换面板时不加——那条路由 .view.active 入场动画 + View Transition 负责，两边不叠加。 */
    if (prevView === view && animate && panel) {
      panel.classList.remove('mo-sub-in');
      void panel.offsetWidth;            // 强制重排，让动画能重播
      panel.classList.add('mo-sub-in');
      clearTimeout(panel.__moSubTimer);
      panel.__moSubTimer = setTimeout(function () { panel.classList.remove('mo-sub-in'); }, 240);
    }
    // 视图切完再对一次 roving tabindex：新露出来的面板里那些 tablist
    // （基金页子视图等）在隐藏时是同步不到可见 tab 的
    syncAllRovingTabs();
    // 标的计数跟随 tab：renderStatus 平时只在轮询 tick 里跑，不补这次的话
    // 切板块后"47 个标的"要等下一个刷新周期才变
    renderStatus();
    syncLiveView();
    // 「全球市场」总览：切离首页时先归还 HomeWidgets 接管的节点（#globalOverview/#watchSection/#heatSection）
    if (tab !== 'all' && window.HomeWidgets) window.HomeWidgets.leaveHome();
    const MKT_TITLE = { all: '全球市场', cn: 'A股市场', hk: '港股市场', us: '美股市场', crypto: '加密市场', fxmacro: '宏观策略', portfolio: '持仓跟踪' };
    if (el.marketTitle) el.marketTitle.textContent = MKT_TITLE[tab] || '全球市场';
    if (el.globalOverview) el.globalOverview.hidden = tab !== 'all';
    // 宏观 tab 只看世界经济仪表盘，不再叠一墙行情卡
    if (el.cardWall) el.cardWall.hidden = tab === 'fxmacro';
    // 情绪与市场宽度：A股板块底部的小节
    if (el.moodPanel) el.moodPanel.hidden = tab !== 'cn';
    // 披露类区块按市场归位（原"聪明钱"tab）：席位/龙虎榜 在 A股，13F 在美股
    if (el.aFundsPanel) el.aFundsPanel.hidden = tab !== 'cn';
    if (el.usFundsPanel) el.usFundsPanel.hidden = tab !== 'us';
    if (el.hkFundsPanel) el.hkFundsPanel.hidden = tab !== 'hk';
    // 各市场的"情绪与宽度"只在各自的 tab 上出现（原本加密/美股宽度都塞在 A股 页里）
    if (el.cryptoMoodPanel) el.cryptoMoodPanel.hidden = tab !== 'crypto';
    if (el.usMoodPanel) el.usMoodPanel.hidden = tab !== 'us';
    // 热力图：市场维度只由一级 tab 表达（js/marketscope.js）。
    // 「全部」页没有单一市场归属，热力图市场由用户自己选；
    // 具体市场页（A股/港股/美股/加密）市场已定，工具栏里的市场切换组必须撤掉——
    // 否则用户能在 A股 页里切出美股热力图，标题写着「A股市场」画布却是美股。
    const heatMkt = window.MarketScope.heatMarketOf(tab, CRYPTO_ON);
    el.heatSection.hidden = !window.MarketScope.showsHeat(tab, CRYPTO_ON);
    // 市场切换组与市场标签互斥：具体市场页显示"这张图是谁的"（只读），
    // 「全部」页显示可点的切换组（那里它是唯一的市场选择入口）。
    const heatSwitchable = window.MarketScope.showsMarketSwitcher(tab, CRYPTO_ON);
    if (el.heatMktSwitch) el.heatMktSwitch.hidden = !heatSwitchable;
    if (el.heatMktTag) {
      el.heatMktTag.hidden = heatSwitchable;
      el.heatMktTag.textContent = heatMkt ? window.MarketScope.marketTitle(heatMkt) : '';
    }
    // Movers 三榜：只对有全市场行情的市场 tab 显示（2026-09-17）
    if (MOVERS_DEFS[tab]) {
      afterPaint(renderMovers);
      if (validMoverRows(MOVERS_DEFS[tab].rows()).length < 5) loadMovers();
    } else if (el.moversSection) {
      el.moversSection.hidden = true;
    }
    /* v3.2：热力图重排 + 榜单渲染是这个处理器里最重的两段（实测切 tab 有 57ms 长任务）。
       推迟到本帧绘制之后执行：用户先看到新面板，再看到图补齐——比「卡一下再一起出来」顺。 */
    afterPaint(function () {
      // 进哪个市场 tab 就自动切到该市场的热力图，不用手点
      if (heatMkt) switchHeat(heatMkt);
    });
    // 世界经济仪表盘与宏观策略面板只在外汇宏观 tab 显示；全球指数条首次进市场视图时加载
    if (el.macroBox) el.macroBox.hidden = tab !== 'fxmacro';
    if (el.macroStrategy) el.macroStrategy.hidden = tab !== 'fxmacro';
    if (tab === 'fxmacro') {
      loadMacro();
      if (window.MacroView) window.MacroView.onEnter();
    }
    if (tab === 'all' && !state.globeQuotes) loadGlobe();
    // 「全部」是唯一显示首屏指数 + 我的自选的板块：进页即渲染，并懒加载走势线（失败静默）
    if (tab === 'all') {
      renderHero();
      renderHomeWatch();
      ensureSparks();
      if (window.HomeWidgets) window.HomeWidgets.enterHome();
    }
    // 分区重算：必须等各 section 的 hidden 全部定下来（renderHomeWatch 才会解开自选块），
    // 否则可用分区会算错——比如把「概览」误判成这个市场没有内容
    syncZones();
    // hidden→visible 时之前所有 drawHeat 都被可见性守卫跳过了，回视图必须补一次，
    // 否则画布停留在旧尺寸/旧布局（黑屏或命中错位）。
    // 分区可见性由 applyZone 负责（切到热力图分区时补画），这里只管 tab 维度。
    if (state.view === 'market' && isOn(el.heatSection) && !el.heatSection.hidden) drawHeat();
    // hash 深链：除非本次切换本身由"后退/前进"触发（push=false），否则写入历史。
    // 基金对比把自己的选择（标的/区间/口径）写进 hash，复制地址就是把这个对比分享出去。
    if (!opts || opts.push !== false) {
      navigate(view === 'compare' && cmpMode === 'compare' && window.CompareView ? window.CompareView.hashFor() : '#tab=' + tab);
    }

    if (view === 'market') renderCardWall(animate);
    if (view === 'watch') renderWatchlist();
    if (view === 'portfolio' && window.PortfolioView) window.PortfolioView.onEnter();
    if (view === 'events') setEventsSub(state.eventsSub);
    // 默认落「画像与持仓」自动展示 510300 重仓；对比模式下才拉多标的十年长历史
    if (view === 'compare') {
      if (cmpMode === 'profile' && window.FundProfile && window.FundProfile.onEnter) window.FundProfile.onEnter();
      else if (cmpMode === 'compare' && window.CompareView) window.CompareView.onEnter();
    }
    if (tab === 'cn') {
      if (state.breadth) renderMood();
      loadMood();
      // 席位动向 + 今日龙虎榜（原"聪明钱"tab，按市场归位到 A股）：龙虎榜 4 分钟过期；
      // 席位目录随 loadLhb 一起拉。注意：这块历史上曾重复出现两次（进页全链路双请求），只保留一份。
      if (!state.lhb || Date.now() - state.lhbAt > 240000) loadLhb().catch(() => { /* 降级角标 */ });
      else {
        renderLhb();
        if (!state.actors || Date.now() - state.actorsAt > 600000) loadSeatActors().catch(() => renderSeatDirectory());
        else renderSeatDirectory();
      }
      // 状态行的"龙虎榜 N 只上榜"要等数据到了才准，否则首次进页永远是旧值
      renderStatus();
      // 基金持仓（采集静态 JSON，季度）：入页时过期(>6h)才重拉
      if (!state.fundHolds || Date.now() - (state.fundHoldsAt || 0) > 6 * 3600000) loadFundHolds();
      else renderFundHolds();
    }
    if (tab === 'us') {
      // 伯克希尔 13F（原"聪明钱"tab，归位到美股）：季度数据，入页时过期(>6h)才拉
      if (!state.brk || Date.now() - (state.brkAt || 0) > 6 * 3600000) loadBrk().then(renderStatus).catch(() => {});
      else renderBrk();
      // 因子 ETF 持仓（Invesco 采集静态 JSON，日更）：入页时过期(>12h)才重拉
      if (!state.etf || Date.now() - (state.etfAt || 0) > 12 * 3600000) loadEtf();
      else renderEtf();
      // 美股宽度（原挂在 A股 页，现归位）
      mountUsAltMood();
      ensureUSRows().then(renderMoodUS);
    }
    if (tab === 'crypto' && CRYPTO_ON) {
      // 加密宽度（原挂在 A股 页，现归位）
      mountCryptoAltMood();
      ensureCryptoRows().then(renderMoodCrypto);
    }
    if (tab === 'hk') {
      // 南向持股（港股口径的"聪明钱"）：日频、当日收盘后才发布，过期(>6h)才重拉
      if (!state.southbound || Date.now() - (state.southboundAt || 0) > 6 * 3600000) {
        loadSouthbound().then(() => { renderSouthbound(); renderStatus(); });
      } else renderSouthbound();
    }
    if (view === 'events') {
      // 公开言论（原"聪明钱"tab 第 4 块）：本质是"新闻流里出现人名"，与事件页同源，55s 过期重拉
      if (!state.voices || Date.now() - (state.voicesAt || 0) > 55000) loadVoices();
      else renderVoices();
    }
    if (view === 'chain') {
      renderChains();
      // 概念榜单懒加载：无数据立即拉，过期(>55s)重拉，否则直接渲染缓存
      if (!state.boardItems.length || Date.now() - state.boardLoadedAt > 55000) loadBoards();
      else renderBoards();
      // 定时器只在 chain 视图内轮询，所以每次进入都主动补一轮，避免展示过期行情
      loadChainQuotes().then(() => patchChains());
    }
    if (tab === 'option' && OPTIONS_ON) {
      if (isCryptoUly(state.optKind) && !CRYPTO_ON) state.optKind = 'IO';  // 双开关兜底（照抄加密归位）
      renderOptControls();               // 纯 DOM：kind 高亮 + 月 pills；中金所用 monthsOf（纯函数，零网络）
      if (!state.optChain || Date.now() - state.optChainAt > 30000) loadOptionChain();
      else renderOptionChain();          // 30s 内新鲜：直接重渲，不发请求
    }
  }

  /* ==================== 期权 T 型报价（受 OPTIONS_ON 合规开关管辖） ====================
     加密标的（BTC-USD/ETH-USD）另受 CRYPTO_ON 双重管辖。数据层是 js/sources/option.js
     （window.OptionSource）：中金所换月是 server 参数（cffexChain），加密一包给全到期、
     月过滤在客户端做（expiry 是行内字段）。全程零 rAF、整表一次 innerHTML、签名没变不碰 DOM。 */
  const isCryptoUly = (k) => k === 'BTC-USD' || k === 'ETH-USD';
  const OPT_VIA_LABEL = { eastmoney: '东财', okx: 'OKX', deribit: 'Deribit' };
  let optMonthSig = '';   // 月 pills 内容签名：kind+月份列表没变就不重写 innerHTML（不打断 hover/焦点）

  function resetOptTable() {
    if (el.optTable) {
      el.optTable.classList.remove('is-empty');
      el.optTable.innerHTML = '<div class="sk sk-row"></div>';
    }
    state.optSig = '';
  }

  /* 控制条（纯 DOM，零网络）：kind 高亮 + 到期月 pills。
     中金所 = monthsOf(kind)（'2611' 原码直出，不做月名换算——诚实零歧义）；
     加密 = 最近一次链内 distinct expiry 升序（数据层一包给全到期）。
     无月份可展示时整条 bar 撤掉（hidden），加载中保持隐藏。 */
  function renderOptControls() {
    if (!el.optKindBar || !el.optMonthBar) return;
    el.optKindBar.querySelectorAll('.chip').forEach(b =>
      b.classList.toggle('active', b.dataset.optkind === state.optKind));
    const crypto = isCryptoUly(state.optKind);
    const months = crypto
      ? Array.from(new Set(((state.optChain && state.optChain.rows) || []).map(r => r && r.expiry).filter(Boolean))).sort()
      : (window.OptionSource ? window.OptionSource.monthsOf(state.optKind) : state.optMonths.slice());
    if (!months.length) {
      el.optMonthBar.hidden = true;
      el.optMonthBar.innerHTML = '';
      optMonthSig = '';
      return;
    }
    const sig = state.optKind + '|' + months.join(',');
    if (sig !== optMonthSig) {
      el.optMonthBar.innerHTML = months.map(m =>
        `<button class="chip num" data-optmonth="${escapeHTML(m)}">${escapeHTML(m)}</button>`).join('');
      optMonthSig = sig;
    }
    el.optMonthBar.hidden = false;
    el.optMonthBar.querySelectorAll('.chip').forEach(b =>
      b.classList.toggle('active', b.dataset.optmonth === state.optMonth));
  }

  function setOptKind(kind) {
    // 入参先过白名单再进状态/数据层（不拼任何 URL；SSRF 惯例同 js/sources/tencent.js）；加密标的需加密开关
    if (!/^(IO|MO|HO|BTC-USD|ETH-USD)$/.test(kind)) return;
    if (isCryptoUly(kind) && !CRYPTO_ON) return;
    state.optKind = kind;
    state.optMonth = null;
    state.optChain = null;
    state.optChainAt = 0;
    state.optFail = false;
    state.optMonths = [];            // 旧 kind 的月份表作废，链到位后由 loadOptionChain 重填
    resetOptTable();
    setText(el.optUnder, '');
    setText(el.optVia, '—');
    setText(el.optPcr, '认购/认沽成交量比为描述性统计，仅报数不下结论。');
    renderOptControls();             // kind 高亮立即切换；月条清空回 hidden（加载前置空）
    loadOptionChain();
  }

  function setOptMonth(m) {
    if (!/^\d{4}$|^\d{6}$/.test(m)) return;   // '2611' 中金所 / '261127' 加密
    if (isCryptoUly(state.optKind)) {
      // 加密：全到期已在本端，月过滤纯客户端，不发请求
      state.optMonth = m;
      if (el.optMonthBar) el.optMonthBar.querySelectorAll('.chip').forEach(b =>
        b.classList.toggle('active', b.dataset.optmonth === m));
      renderOptionChain();
      return;
    }
    // 中金所：月是 server 参数，换月 = 换链，清态重拉（同 setOptKind）。
    // 先 renderOptControls 再拉链：月 pill 高亮立即切换，别等 EM 响应回来才动（评审发现 4）
    state.optMonth = m;
    state.optChain = null;
    state.optChainAt = 0;
    state.optFail = false;
    resetOptTable();
    renderOptControls();
    loadOptionChain();
  }

  async function loadOptionChain() {
    if (!OPTIONS_ON) return;
    const OS = window.OptionSource;
    if (!OS) { state.optFail = true; renderOptionChain(); return; }   // option.js 未就绪：诚实空态，不编数据
    if (isCryptoUly(state.optKind) && !CRYPTO_ON) return;             // 双开关第二道防线
    const gen = ++state.optGen;
    // 调用点白名单（纵深防御，与 js/sources/option.js 入口闸门同一套；同 getMinute 的
    // symSafe 惯例）：拷贝 → 校验拷贝 → 只传拷贝，state 原值不进网络调用
    const kSafe = String(state.optKind || '');
    if (!/^(IO|MO|HO|BTC-USD|ETH-USD)$/.test(kSafe)) return;
    const mRaw = state.optMonth;
    const mSafe = (mRaw === null || mRaw === undefined) ? null : String(mRaw);
    if (mSafe !== null && !/^\d{4}$|^\d{6}$/.test(mSafe)) return;
    try {
      // 中金所兜底月最终落到 monthsOf(kSafe)[0]（纯函数零网络）：首拉/换 kind 时 optMonths
      // 尚空，没有这层 cffexChain 的入参闸门会把 null 拒成零请求空链，30s 心跳也无法自愈。
      // 走 OS.chain 统一入口（option.js 内部分流加密/中金所，同 tencent.getKline 的编排层惯例）
      const chain = await OS.chain({ kind: kSafe, month: mSafe || (state.optMonths[0] || OS.monthsOf(kSafe)[0] || null) });
      if (gen !== state.optGen) return;          // 慢响应不得覆盖新选择
      state.optChain = chain || null;
      state.optFail = !chain;                    // 数据层契约：全空返回 null
      if (chain) {
        state.optChainAt = Date.now();
        if (!isCryptoUly(kSafe)) {
          state.optMonths = OS.monthsOf(kSafe);
          // 冒烟发现（2026-10-24）：首拉/切 kind 用 monthsOf[0] 当请求参数却不写回 optMonth，
          // 月条全灰——用户不知道表里是哪个月。写回的必须是请求用的那个月，UI 与数据才一致
          if (!state.optMonth) state.optMonth = state.optMonths[0] || null;
        } else {
          // 加密同一缺陷的另一种表现：一包含全到期，optMonth 为空时月过滤跳过，
          // 全部到期月混进一张表（同 strike 重复多行）。默认选最近到期月（expiry 升序首个）
          const exps = Array.from(new Set((chain.rows || []).map(r => r && r.expiry).filter(Boolean))).sort();
          if (!state.optMonth && exps.length) state.optMonth = exps[0];
        }
      }
    } catch { if (gen === state.optGen) state.optFail = true; }
    renderOptionChain();
    renderOptControls();                         // 链到位后补月 pills（中金所首拉 / 加密 expiry 汇总）
  }

  /* T 型报价渲染：拼 HTML 后一次 innerHTML（不逐行建 DOM）；签名没变就整表跳过
     （setText 哲学：读屏用户对整段重写敏感）。行序 = 行权价降序；缺数一律 '--'，宁缺毋假。 */
  function renderOptionChain() {
    const box = el.optTable;
    if (!box) return;
    const chain = state.optChain;
    if (!chain) {
      // 状态机：optFail=true 且无 chain → 诚实空态（自动重试 = 30s 心跳链）；
      // 否则是首访在途，保持骨架屏不打断
      if (!state.optFail) return;
      // is-empty：撤掉 T 表的 640/760px 最小宽度，否则窄屏里居中空态只剩左半截、被右缘渐隐切掉
      box.classList.add('is-empty');
      box.innerHTML = '<div class="empty">数据源暂时不可用，稍后自动重试</div>';
      setText(el.optVia, '源不可用');
      setText(el.optUnder, '行情暂不可用');
      setText(el.optPcr, '认购/认沽成交量比为描述性统计，仅报数不下结论。');
      state.optSig = '';
      return;
    }
    const via = OPT_VIA_LABEL[chain.via] || chain.via || '--';
    setText(el.optVia, via + ' · ' + fmtTime(chain.updatedAt));
    const u = chain.underlying || {};
    setText(el.optUnder, (u.name ? u.name + ' · ' : '') + fmtPrice(u.price));
    // 加密月过滤：state.optMonth 有值时按行内 expiry 过滤（中金所的月已是 server 参数）
    let rows = chain.rows || [];
    if (state.optMonth && isCryptoUly(state.optKind)) rows = rows.filter(r => r && r.expiry === state.optMonth);
    if (!rows.length) {
      box.classList.add('is-empty');
      box.innerHTML = '<div class="empty">该到期月暂无可展示的合约</div>';
      setText(el.optPcr, '认购/认沽成交量比为描述性统计，仅报数不下结论。');
      state.optSig = '';
      return;
    }
    rows = rows.slice().sort((a, b) => (num(b && b.strike) || 0) - (num(a && a.strike) || 0));   // 行权价降序
    // 描述性 PCR：对当前展示行只报数不下结论（null 记 0；两侧全程无量则整句 '--'）
    let sumCall = 0, sumPut = 0, sawVol = false;
    rows.forEach(r => {
      if (r && r.call && num(r.call.volume) !== null) { sumCall += num(r.call.volume); sawVol = true; }
      if (r && r.put && num(r.put.volume) !== null) { sumPut += num(r.put.volume); sawVol = true; }
    });
    setText(el.optPcr, sawVol
      ? `认购 ${fmtVol(sumCall)} / 认沽 ${fmtVol(sumPut)} · 比值 ${sumPut > 0 ? (sumCall / sumPut).toFixed(2) : '--'} · 认购/认沽成交量对比，仅为描述，不构成判断`
      : '--');
    // 增量守卫：签名相同不整表替换（30s 心跳里数据没变是常态）
    const sig = state.optKind + '|' + state.optMonth + '|' + via + '|' + chain.updatedAt + '|' + rows.length;
    if (sig === state.optSig) return;
    state.optSig = sig;
    const cell = (txt) => `<span class="opt-cell num" role="cell">${txt}</span>`;
    const volC = (s) => cell(fmtVol(s && s.volume));
    const pctC = (s) => `<span class="opt-cell num ${pctClass(s && s.chgPct)}" role="cell">${fmtPct(s && s.chgPct)}</span>`;
    const prcC = (s) => cell(fmtPrice(s && s.price));
    // 单边缺失（call/put 为 null）：fmt 系列对 null 一律出 '--'，该侧三格自然全 '--'
    const head = '<div class="opt-tr opt-th" role="row">'
      + '<span class="opt-cell" role="columnheader"><span data-gloss="option-call" tabindex="0">认购量</span></span>'
      + '<span class="opt-cell" role="columnheader">认购涨跌%</span>'
      + '<span class="opt-cell" role="columnheader"><span data-gloss="option-call" tabindex="0">认购最新价</span></span>'
      + '<span class="opt-strike" role="columnheader"><span data-gloss="strike-price" tabindex="0">行权价</span></span>'
      + '<span class="opt-cell" role="columnheader"><span data-gloss="option-put" tabindex="0">认沽最新价</span></span>'
      + '<span class="opt-cell" role="columnheader">认沽涨跌%</span>'
      + '<span class="opt-cell" role="columnheader"><span data-gloss="option-put" tabindex="0">认沽量</span></span>'
      + '</div>';
    box.classList.remove('is-empty');
    box.innerHTML = head + rows.map(r =>
      '<div class="opt-tr" role="row">'
      + volC(r.call) + pctC(r.call) + prcC(r.call)
      + `<span class="opt-strike num">${escapeHTML(String(r.strike))}</span>`
      + prcC(r.put) + pctC(r.put) + volC(r.put)
      + '</div>').join('');
  }

  /* 热力图换市场。两条调用路径要分清：
   *   ① 程序化（切一级 tab 时跟随该市场）——总是允许，这正是"市场归一级 tab 管"的实现；
   *   ② 用户手动点工具栏的市场按钮——只在这一屏允许选市场时才允许。
   *      具体市场 tab（A股/港股/美股/加密）的市场已由一级 tab 表达过一遍，
   *      此时再切就是"同一维度表达两次"：用户在 A股 页里点出美股热力图，
   *      标题写着「A股市场」画布却是美股。
   *      「全部」页没有单一市场归属，那里切换合法（也是唯一的市场选择入口）。 */
  function switchHeat(mode, byUser) {
    if (byUser && !window.MarketScope.showsMarketSwitcher(state.tab, CRYPTO_ON)) return;
    if (state.heatMode === mode) return;
    state.heatMode = mode;
    document.querySelectorAll('[data-heat]').forEach(b => b.classList.toggle('active', b.dataset.heat === mode));
    // 范围开关只对 A股有意义：加密只有 80 个币（块块有字），港股/美股默认市值 Top 500
    if (el.heatTopToggle) el.heatTopToggle.hidden = !HEAT_RANGE_MODES[mode];
    // 指数成分筛选只属于美股（标普500/道指30/纳指100）；其他市场整组藏掉
    if (el.heatIdxSwitch) el.heatIdxSwitch.hidden = mode !== 'us';
    // 换视图重置视口：否则从 ×6 的 A股视图切到加密，进来是一个陌生的放大视图
    if (state.heat) state.heat.resetView();
    if (!state.heatItems[mode].length) {
      HEAT_LOADERS[mode]().then(() => { drawHeat(); if (state.heatTable) renderHeatTable(); });
    } else { drawHeat(); if (state.heatTable) renderHeatTable(); }
  }

  /* ==================== 搜索 ==================== */

  function marketFromSecid(secid) {
    return window.EastmoneySource.marketOfSecid(secid);
  }

  async function runSearch(kw) {
    if (state.tab === 'events' && state.eventsSub === 'news') { state.searchKw = kw; renderNews(); return; }
    if (!kw) { ++state.searchGen; hideSearch(); return; }   // 作废在途请求：否则清空输入后旧结果会把下拉弹回来
    // 竞态守卫：快速连续输入时，慢的旧响应不得覆盖新关键词的结果（与 chartGen 同理）
    const gen = ++state.searchGen;
    const list = await window.EastmoneySource.search(kw);
    if (gen !== state.searchGen) return;
    state.searchKw = kw;   // 结果与关键词对上号（Enter 判断用）
    state.searchItems = list;
    state.searchSel = -1;
    if (!list.length) {
      el.searchResults.innerHTML = '<div class="sr-empty">没有匹配的标的</div>';
      el.searchResults.classList.add('active');
      // 没有候选就是"没展开"：aria-expanded 写 true 会让读屏以为下面还有东西
      el.searchInput.setAttribute('aria-expanded', 'false');
      el.searchInput.removeAttribute('aria-activedescendant');
      return;
    }
    // 每个候选要有唯一 id：↑↓ 移动时靠 aria-activedescendant 指到当前那一项，
    // 读屏才会念出"当前选中的是哪一条"（原来只有一个 .sel 的 class，读屏完全无感知）。
    el.searchResults.innerHTML = list.map((x, i) => `<div class="sr-item" id="sr-opt-${i}" data-idx="${i}"
      role="option" aria-selected="false">
        <span class="sr-name">${escapeHTML(x.name)}</span>
        <span class="sr-code num">${escapeHTML(x.code)}</span>
        <span class="sr-mkt">${escapeHTML(x.marketName || '')}</span>
      </div>`).join('');
    el.searchResults.classList.add('active');
    el.searchInput.setAttribute('aria-expanded', 'true');
    el.searchInput.removeAttribute('aria-activedescendant');
  }
  const doSearch = debounce(runSearch, 250);

  function hideSearch() {
    el.searchResults.classList.remove('active');
    el.searchInput.setAttribute('aria-expanded', 'false');
    el.searchInput.removeAttribute('aria-activedescendant');
    state.searchSel = -1;
  }

  function pickSearch(i) {
    const x = state.searchItems[i];
    if (!x) return;
    hideSearch();
    el.searchInput.value = '';
    openDetail({
      symbol: 'EM:' + x.secid, name: x.name, code: x.code,
      market: marketFromSecid(x.secid), secid: x.secid, tencent: tencentOfSecid(x.secid),
    });
  }

  /* ==================== 设置 ==================== */

  /* 分段控件的选中态：光有 CSS 类不够——读屏用户完全不知道当前是哪一档。
     .active 之外再写一份 aria-pressed，两边同步（三个分段控件：皮肤/涨跌配色/刷新间隔）。 */
  function syncSegPressed(seg, isOn) {
    if (!seg) return;
    seg.querySelectorAll('button').forEach(b => {
      const on = !!isOn(b);
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function applySettings() {
    const s = window.Store.settings.get();
    document.body.dataset.updown = s.updown === 'green' ? 'green' : 'red';
    syncSegPressed(el.segUpdown, b => b.dataset.updown === s.updown);
    syncSegPressed(el.segRefresh, b => +b.dataset.refresh === s.refresh);
    if (el.swDegraded) {
      el.swDegraded.classList.toggle('on', !!s.showDegraded);
      el.swDegraded.setAttribute('aria-checked', String(!!s.showDegraded));
    }
    // 白话金融（科普与 Wiki 解释）：设置里可关；懒加载包到达前同步兜底，避免刷新回弹
    const acadOn = s.academy !== false;
    if (window.AcademyGate) {
      window.AcademyGate.apply(acadOn);
    } else {
      document.body.dataset.academy = acadOn ? 'on' : 'off';
      if (document.documentElement && document.documentElement.dataset) {
        document.documentElement.dataset.academy = acadOn ? 'on' : 'off';
      }
      if (el.academyLink) el.academyLink.hidden = !acadOn;
      if (el.detailGloss) el.detailGloss.hidden = !acadOn;
      const eg = $('etfGloss');
      if (eg) eg.hidden = !acadOn;
      if (el.swAcademy) {
        el.swAcademy.classList.toggle('on', acadOn);
        el.swAcademy.setAttribute('aria-checked', String(acadOn));
      }
      if (window.GlossTip) window.GlossTip.apply(acadOn);
      if (!acadOn && window.WikiDrawer && typeof window.WikiDrawer.close === 'function') window.WikiDrawer.close();
    }
    applyTheme(s.theme);
    syncLiveStat(s);
    // 红涨绿跌切换会改 --up-rgb/--down-rgb，价格闪烁的颜色缓存要失效
    invalidateFlashColors();
  }

  /* ==================== 界面模式（UI v2：一套语言、两个模式） ====================
     旧 8 套皮肤（dark/aurora/oled/paper/swiss/bauhaus/clay/memphis）与「随机换肤」
     已按 docs/UI-V2-SPEC.md §1 删除：nexus = 深空 / daylight = 日光。
     白底 daylight 是官方默认（瑞士哑光白纸 + 机构钴蓝 #1563C0），DEFAULT_THEME 常量是唯一出处；
     顶栏 themeToggle 一键切到深空（nexus，黑曜炭灰 + #4F9EFF），老用户已存设置原样保留。
     存量 localStorage 里可能是旧皮肤名（含 'random'、空值、脏值）——
     applyTheme 一律 sanitize 到 DEFAULT_THEME；css/style.css 里已经没有那些主题块，
     停在旧值上会得到一块没有令牌可用的页面（老用户白屏/发灰）。 */
  const THEMES = ['nexus', 'daylight'];
  const DEFAULT_THEME = 'daylight';
  let themeTimer = 0;

  // 外围同步：原生控件明暗 + 移动端状态栏色。与换肤同值早退时也要跑
  function syncThemeChrome(t) {
    const root = document.documentElement;
    // 明暗归属跟模式走：表单控件/滚动条的原生渲染要和底色一致
    root.style.colorScheme = t === 'daylight' ? 'light' : 'dark';
    // 顶栏一键明暗模式切换按钮同步读屏标签（图标显隐交给 CSS 双层 SVG 淡切）
    if (el.themeToggle) {
      const isLight = t === 'daylight';
      el.themeToggle.title = isLight ? '切换到深空模式' : '切换到日光模式';
      el.themeToggle.setAttribute('aria-label', isLight ? '切换到深空模式' : '切换到日光模式');
      el.themeToggle.setAttribute('aria-pressed', String(!isLight));
    }
    // 移动端状态栏/标题栏颜色跟随模式。等 450ms 换肤过渡走完再读底色，
    // 否则 rAF 时刻读到的是过渡前的旧色（实测滞后一步）
    setTimeout(() => {
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) {
        const bg = getComputedStyle(document.body).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)') meta.setAttribute('content', bg);
      }
    }, 500);
  }

  /* 顶栏实时状态：显示当前轮询间隔。改刷新节奏要立刻看得见，
     而不是等下一轮行情回来才变（用户会以为设置没生效）。 */
  function syncLiveStat(s) {
    if (!el.liveLabel) return;
    const sec = (s && s.refresh) || window.Store.settings.get().refresh || 10;
    el.liveLabel.textContent = sec + 's';
  }

  /* ==================== 数据源健康度浮层（S2） ====================
     顶栏 liveStat 点击 → 轻量浮层（.health-panel，挂 liveStat 内，alert-panel 同款定位语言）。
     纪律：内容全部读运行时 state，打开时不新发任何请求；读不到就写「未加载」，不装实时。
     关闭模式对齐 AlertCenter：Esc（键序在铃铛面板之后）+ 点面板外。 */
  let healthPanel = null;
  const HEAT_VIA_LABELS = { primary: '主源直连', tencent: '腾讯备源', cache: '缓存', none: '未加载' };
  // 'backup' 各市场含义不同（A股=腾讯精选兜底，加密=OKX），分开措辞；
  // A股串可能带「·已剔除指数 N」装饰（写入时拼上的），健康度面板只看源，取前缀。
  const HEAT_BACKUP_LABELS = { cn: '腾讯精选兜底', crypto: 'OKX 备源' };
  const HEAT_MKT_NAMES = { cn: 'A股', hk: '港股', us: '美股', crypto: '加密' };
  function heatViaLabel(mkt) {
    if (!state.heatVia[mkt]) return '未加载';
    const via = String(state.heatVia[mkt]);
    if (via === 'recent') {
      const at = state.heatCachedAt[mkt];
      return at ? '主源 · ' + fmtAgo(at) : '主源';
    }
    if (via.indexOf('backup') === 0) return HEAT_BACKUP_LABELS[mkt] || '备源';
    return HEAT_VIA_LABELS[via] || via;
  }
  /* 同日只报时分秒，跨天补日期（fmtTime/fmtDay 已有，别再造轮子） */
  function healthStamp(ms) {
    if (!ms) return '--';
    const day = U.fmtDay ? U.fmtDay(ms) : String(ms).slice(0, 10);
    return day === (U.fmtDay ? U.fmtDay(Date.now()) : '') ? fmtTime(ms) : day + ' ' + fmtTime(ms);
  }
  function swVersionLabel() {
    try {
      const url = (navigator.serviceWorker && navigator.serviceWorker.controller)
        ? navigator.serviceWorker.controller.scriptURL : '';
      const m = String(url || '').match(/ofl-v\d+/);
      return m ? m[0] : '未注册';
    } catch (e) { return '未注册'; }
  }
  function healthPanelHTML() {
    const heatRows = Object.keys(HEAT_MKT_NAMES).map(mkt =>
      '<div class="hp-row"><span class="hp-k">' + HEAT_MKT_NAMES[mkt] + '</span>'
      + '<span class="hp-v num">' + escapeHTML(heatViaLabel(mkt)) + '</span></div>').join('');
    return ''
      + '<div class="hp-head">数据源健康度</div>'
      + '<div class="hp-cap">热力图数据源</div>'
      + '<div class="hp-rows">' + heatRows + '</div>'
      + '<div class="hp-cap">关键产物新鲜度</div>'
      + '<div class="hp-rows">'
      +   '<div class="hp-row"><span class="hp-k">全球事件</span><span class="hp-v num">'
      +     escapeHTML(healthStamp(state.eventsGeneratedAt)) + '</span></div>'
      +   '<div class="hp-row"><span class="hp-k">美股信号</span><span class="hp-v num">'
      +     escapeHTML(healthStamp(state.usSigGeneratedAt)) + '</span></div>'
      + '</div>'
      + '<div class="hp-cap">运行环境</div>'
      + '<div class="hp-rows"><div class="hp-row"><span class="hp-k">Service Worker</span>'
      +   '<span class="hp-v num">' + escapeHTML(swVersionLabel()) + '</span></div></div>'
      + '<div class="hp-foot"><button type="button" class="pill hp-refresh" title="清掉本站所有 Cache Storage 后整页重载（Service Worker 缓存与数据缓存一并失效）">刷新缓存</button></div>';
  }
  function buildHealthPanel() {
    const p = document.createElement('div');
    p.id = 'healthPanel';
    p.className = 'health-panel';
    p.setAttribute('role', 'dialog');
    p.setAttribute('aria-label', '数据源健康度');
    p.tabIndex = -1;
    p.hidden = true;
    p.addEventListener('click', (e) => {
      const btn = e.target.closest && e.target.closest('.hp-refresh');
      if (!btn) return;
      e.stopPropagation();
      btn.disabled = true;
      btn.textContent = '清除中…';
      const go = () => { try { location.reload(); } catch (err) { /* 环境拦截则只关浮层 */ closeHealthPanel(); } };
      if (typeof caches !== 'undefined' && caches && typeof caches.keys === 'function') {
        caches.keys()
          .then(ks => Promise.all((ks || []).map(k => caches.delete(k))))
          .then(go).catch(go);
      } else go();
    });
    return p;
  }
  function openHealthPanel() {
    if (!el.liveStat) return;
    if (!healthPanel) { healthPanel = buildHealthPanel(); el.liveStat.appendChild(healthPanel); }
    // 每次打开按当前 state 现组装（不新发请求；上一态不残留）
    healthPanel.innerHTML = healthPanelHTML();
    healthPanel.hidden = false;
    el.liveStat.setAttribute('aria-expanded', 'true');
    try { healthPanel.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
  }
  function closeHealthPanel(opts) {
    if (!healthPanel || healthPanel.hidden) return;
    healthPanel.hidden = true;
    el.liveStat.setAttribute('aria-expanded', 'false');
    if (!opts || opts.focus !== false && el.liveStat && el.liveStat.focus) {
      try { el.liveStat.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
    }
  }
  function toggleHealthPanel() {
    if (healthPanel && !healthPanel.hidden) closeHealthPanel();
    else openHealthPanel();
  }
  /* S3 顺手修：详情/席位 Backspace·Esc 返回守卫此前调用了未定义的 anyModalOpen()，
     详情页按 Esc 会直接 ReferenceError（返回按钮不响应）。这里补定义：任何一层
     弹层（健康度浮层 / 到价提醒面板与弹层 / 设置弹层 / 搜索下拉）开着就不算"裸详情"。 */
  function anyModalOpen() {
    if (healthPanel && !healthPanel.hidden) return true;
    if (el.alertModal && el.alertModal.classList.contains('active')) return true;
    if (el.alertPanel && !el.alertPanel.hidden) return true;
    if (el.settingsModal && el.settingsModal.classList.contains('active')) return true;
    if (el.searchResults && el.searchResults.classList.contains('active')) return true;
    return false;
  }

  /* Wave 1-4（Gemini 裁定）：跨站主题同步。终端切肤时把映射值镜像进 academy 的
     ofa_state（nexus→night、daylight→day，并退出 academy 的跟随系统）；反向回流
     靠下方 storage 监听——同源跨 tab 才触发 storage，本 tab 自己写不会触发，无乒乓。 */
  function syncAcademyTheme(t) {
    try {
      const at = window.U.themeToAcademy(t);
      const cur = JSON.parse(localStorage.getItem('ofa_state') || '{}');
      if (cur.theme === at && cur.themeAuto === false) return;
      cur.theme = at;
      cur.themeAuto = false;
      localStorage.setItem('ofa_state', JSON.stringify(cur));
    } catch (e) { /* 隐私模式 / academy 尚未初始化过：忽略 */ }
  }
  window.addEventListener('storage', (e) => {
    if (e.key !== 'ofa_state' || !e.newValue) return;
    try {
      const t = window.U.themeToLens((JSON.parse(e.newValue) || {}).theme);
      if (t && t !== document.documentElement.dataset.theme) applyTheme(t);
    } catch (err) { /* 脏值忽略 */ }
  });

  function applyTheme(t) {
    if (THEMES.indexOf(t) < 0) t = DEFAULT_THEME;   // 旧皮肤名 / random / 脏值 → 默认（日光）
    if (el.segTheme) {
      // 只有两个模式按钮，没有一次性动作按钮了（随机换肤已删除）
      syncSegPressed(el.segTheme, b => b.dataset.theme === t);
    }
    const root = document.documentElement;
    if (root.dataset.theme === t) { syncThemeChrome(t); syncAcademyTheme(t); return; }

    // 无级换肤：切换瞬间仅给主要表面短暂挂 180ms 过渡，220ms 后摘掉
    if (!reduceMotion()) {
      root.classList.add('theming');
      clearTimeout(themeTimer);
      themeTimer = setTimeout(() => root.classList.remove('theming'), 220);
    }
    root.dataset.theme = t;
    syncThemeChrome(t);
    syncAcademyTheme(t);
    // 价格闪烁用的 --up-rgb/--down-rgb 缓存要失效（模式切换可能改涨跌色）
    invalidateFlashColors();
    // 图例色块是内联背景色（跟着 treemap 的涨/跌色走），换模式后要重画一遍
    renderHeatLegend();
    // lightweight-charts 不吃 CSS 变量：已打开的图表增量重读主题色
    if (state.chart) window.Charts.retheme(state.chart);
    // 多图注册表里的副格一并换肤（canvas 同样不吃变量；主格=state.chart 已在上面处理）
    (state.multiCharts || []).forEach(c => {
      if (c && c.h && c.h !== state.chart) window.Charts.retheme(c.h);
    });
    // 对比页图表由 CompareView 懒加载模块自持：换肤时也要重读主题（旧版漏了，日光下仍画深色底）
    if (window.CompareView && typeof window.CompareView.retheme === 'function') window.CompareView.retheme();
    if (window.HomeWidgets && typeof window.HomeWidgets.retheme === 'function') window.HomeWidgets.retheme();
  }

  /* 滚动显现（阶跃/Kimi/Apple 官网式）：区块进入视口才淡入上浮，hidden 面板在
     切进去的那一刻才触发，IntersectionObserver 天然按需。减动效用户直接全量可见。 */
  function initReveal() {
    if (reduceMotion() || !('IntersectionObserver' in window)) return;
    const io = new IntersectionObserver((entries) => {
      entries.forEach(en => {
        if (!en.isIntersecting) return;
        en.target.classList.add('rv-in');
        io.unobserve(en.target);
      });
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.04 });
    document.querySelectorAll('.section, .pm-sec').forEach(node => {
      node.classList.add('rv');
      io.observe(node);
    });
  }

  function onUpdownChanged() {
    applySettings();
    // 卡片/链路颜色全走 CSS 变量，body 换 data-updown 即全量生效，无需重建 DOM；
    // 只需重绘不吃变量的两处：热力图（canvas）与 K线（series 颜色）
    window.Treemap.refreshColors();
    if (state.heat) drawHeat();
    renderHeatLegend();      // 图例色块是内联背景色，红绿一换也得跟着换
    if (state.chart) state.chart.applyTheme();
    // 多图副格的红绿染色跟着换（主格=state.chart 已在上面处理）
    (state.multiCharts || []).forEach(c => {
      if (c && c.h && c.h !== state.chart && c.h.applyTheme) c.h.applyTheme();
    });
    if (state.view === 'watch') renderWatchlist();
    if (state.view === 'chain') {
      renderChains();
      if (!state.chainQuotes.size) loadChainQuotes().then(renderChains).catch(function () {});
    }
    if (state.tab === 'cn') renderMood();   // 情绪小节在 A股板块内，色带跟随红绿模式
  }

  let settingsTrap = null;
  function openModal() {
    el.settingsModal.classList.add('active');
    document.body.classList.add('modal-open');
    /* 焦点陷阱走公共实现（js/focus-trap.js）：进焦点 / Tab 循环 / 退出还焦点。
       候选里带 <summary>——设置弹层里的「数据源自检」是 <details>，
       原来的选择器漏了它，那个折叠块永远拿不到焦点（键盘用户打不开）。 */
    settingsTrap = window.FocusTrap.open(el.settingsModal, {
      initialFocus: el.settingsClose,
      onEscape: closeModal,
    });
  }
  function closeModal() {
    if (!el.settingsModal.classList.contains('active')) return;
    el.settingsModal.classList.remove('active');
    document.body.classList.remove('modal-open');
    if (settingsTrap) { settingsTrap.close(); settingsTrap = null; }
  }

  /* ==================== 调度器（setTimeout 链 + 隐藏暂停） ==================== */

  function schedule(name, fn, ms) {
    clearTimeout(state.timers[name]);
    // 链代号：请求在途时改刷新间隔会再次 schedule()，此时 clearTimeout 清的是已触发的旧定时器
    // （no-op）——旧链 await 醒来后若无条件写回定时器，就会覆盖新链 id、叠出第二条永久轮询链。
    const gen = (state.scheduleGen[name] = (state.scheduleGen[name] || 0) + 1);
    const tick = async () => {
      if (gen !== state.scheduleGen[name]) return;   // 本链已被新链取代：就此停转
      if (document.hidden) {                 // 隐藏时暂停：延后重试，不抓取
        state.timers[name] = setTimeout(tick, 1000);
        return;
      }
      try { await fn(); } catch (e) { /* 永不抛到页面 */ }
      if (gen !== state.scheduleGen[name]) return;   // await 期间被重挂：不复活旧链
      state.timers[name] = setTimeout(tick, typeof ms === 'function' ? ms() : ms);
    };
    state.timers[name] = setTimeout(tick, typeof ms === 'function' ? ms() : ms);
  }

  const refreshMs = () => Math.max(5, window.Store.settings.get().refresh || 10) * 1000;

  function scheduleMood() {
    schedule('mood', async () => {
      if (state.tab !== 'cn') return;
      // 情绪小节并入 A股板块后，保活条件跟着 tab 走；数据超过 30s 就重拉，
      // 否则情绪指数/宽度指标会一直冻结在进入该页时的数值（heatFetchedAt 只由 loadHeatCN 写）
      if (Date.now() - (state.heatFetchedAt || 0) > 30000) await loadHeatCN();
      await loadMood();
    }, refreshMs);
  }

  function startScheduler() {
    schedule('quotes', quotesTick, refreshMs);

    schedule('heat', async () => {
      if (state.view !== 'market' || !isOn(el.heatSection)) return;
      if (HEAT_LOADERS[state.heatMode]) await HEAT_LOADERS[state.heatMode]();
      const rows = state.heatItems[state.heatMode] || [];
      if (!state.heat) {
        // 直进市场 tab + 热力图分区的路径上，实例可能还没建过：
        // 这里不画一次，applyZone 与调度器就会互相等（state.heat 永远是 null）
        drawHeat();
        return;
      }
      // 数量对比必须用"当前渲染子集"的块数：A股默认 Top500 只画 500 块，
      // 拿全市场 5500 行对比恒不相等，会每 30s 白做一次全量重排（"只换色不闪白"失效）
      const renderCount = heatRenderCount();
      if (renderCount === state.heat.count) {
        // 数量没变（常规情况）：换色换价不重排；updatePct 按 code 匹配，直接吃全量行
        state.heat.updatePct(rows);
        renderHeatSub();
      } else {
        // 新股上市/停牌等结构性变化：全量重排，否则新增标的永远进不了图
        drawHeat();
      }
      if (state.heatTable) renderHeatTable();   // 表格视图跟着刷新（同一批行）
    }, 30000);

    // 市场宽度：跟随设置的刷新间隔，复用热力图已抓到的全市场数据（不额外发请求）
    scheduleMood();

    // 新闻 / 研报 / 产业链行情只在用户处于对应视图时轮询（进入 tab 时 setTab 会立即补一次），
    // 否则 163 只成分股每 10s、新闻每 60s 白跑请求，浪费配额还提高被上游限流的风险
    schedule('news', async () => {
      const onNews = state.view === 'events' && state.eventsSub === 'news';
      const onHomeNews = state.view === 'market' && state.tab === 'all' && window.HomeWidgets && window.HomeWidgets.isWidgetOn('news');
      if (!onNews && !onHomeNews) return;
      await loadNews();
    }, 30000);
    schedule('chain', async () => {
      if (state.view !== 'chain') return;
      await loadChainQuotes();
      // 增量更新，不重建 DOM：否则每 10s 会吞掉已展开的环节、hover 与键盘焦点
      patchChains();
    }, 10000);
    // 概念榜单 60s 一轮（同样只在 chain 视图内）；chip 量少，直接重渲染
    schedule('boards', async () => {
      if (state.view !== 'chain') return;
      await loadBoards();
    }, 60000);
    // 期权链 30s 心跳：只在期权视图内轮询（守卫写法同上面的 news/chain 链，tab 未打开零网络）；
    // 是否真发请求由数据层 Cache TTL（盘中 30s / 闭市 10min）决定，UI 固定 30s 心跳
    schedule('option', async () => {
      if (!OPTIONS_ON || state.view !== 'option') return;
      await loadOptionChain();
    }, 30000);
    // 公开言论 60s（现住事件页的快讯子页）；全球指数条 60s（仅市场视图）
    schedule('voices', async () => {
      // 只有快讯子面板展示 voices：停在地图/预测子页时别再每 60s 白拉一遍新闻池
      if (state.view !== 'events' || state.eventsSub !== 'news') return;
      await loadVoices();
    }, 60000);
    // 全球事件 JSON：采集任务 5 分钟一轮，页面停留时 60s 拉一次（用户要求的分钟级新鲜度）
    // globe 与 map 两个子视图都依赖事件数据，只有快讯子面板不需要
    schedule('events', async () => {
      if (state.view !== 'events' || state.eventsSub === 'news') return;
      await loadEvents();
    }, 60000);
    // 龙虎榜：日频披露 + 当日 17:00 后陆续更新，5 分钟轮询足够（现住 A股 tab）
    schedule('lhb', async () => {
      if (state.tab !== 'cn') return;
      await loadLhb();
    }, 300000);
    // 南向持股：同样日频、当日收盘后发布，10 分钟轮询足够（现住 港股 tab）
    schedule('southbound', async () => {
      if (state.tab !== 'hk') return;
      await loadSouthbound();
      renderSouthbound();
    }, 600000);
    schedule('globe', async () => {
      if (state.view !== 'market' || !state.globeQuotes) return;
      await loadGlobe();
    }, 60000);
    // Movers 三榜：60s 纯重排（读 state.heatItems 缓存行，不新增网络请求）；
    // 行数不足说明首拉还没到，补一次 loadMovers
    schedule('movers', async () => {
      if (state.view !== 'market' || !MOVERS_DEFS[state.tab]) return;
      if (validMoverRows(MOVERS_DEFS[state.tab].rows()).length < 5) { await loadMovers(); return; }
      renderMovers();
    }, 60000);
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && el.cardWall) {
      // 回到前台立刻补一次（fetchAllQuotes 有 in-flight 去重，与调度器重叠也只跑一轮）
      quotesTick();
    }
  });

  // 浏览器后退/前进 → 按 hash 恢复视图；编程式改 hash（pushState 不可用的回退）时跳过一次
  function onHashNav() {
    if (state.hashLock) { state.hashLock = false; return; }
    // 整体兜底：hash 是用户可控的（手抄、分享、旧链接），任何一处解析出意外
    // 都不该把 hashchange 处理器打断——那会让导航静默失败、页面停在旧内容。
    try {
      renderFromHash();
    } catch (e) {
      console.error('[hash] 解析失败', e);
    }
  }
  // 监听器注册放在 init 内：IIFE 顶层注册曾早于 el 填充，窗口期内的 hashchange
  // 会带着未初始化的 el 走进 openDetail（偶发 TypeError，详情页整条变空）
  function bindHashNav() {
    window.addEventListener('popstate', onHashNav);
    window.addEventListener('hashchange', onHashNav);
  }

  /* ==================== 状态栏 / 自检 ==================== */

  // 当前 tab 实际可见的标的数：状态栏的"47 个标的"曾取全局池大小，
  // 在 A股/港股/美股等板块下与所见行数对不上，用户以为没加载完
  function visibleQuoteCount() {
    const groups = new Set(groupsForTab(state.tab));
    const tabFilter = { cn: 'cn', hk: 'hk', us: 'us', crypto: 'crypto', fxmacro: 'fxmacro' }[state.tab];
    let n = 0;
    state.quotes.forEach(q => {
      const g = q.group || q.market;
      if (!groups.has(g)) return;
      if (tabFilter && g !== 'crypto') {
        const meta = LABELS.get(q.symbol);
        if (!meta || meta.tab !== tabFilter) return;
      }
      n++;
    });
    return n;
  }

  // 源返回的最新行情时刻（腾讯 quoteAt，沪深/港与北京同域）：与"抓取时间"分开标注，
  // 休市日不再把"上周五收盘"伪装成"刚刚的实时行情"
  function latestQuoteAt() {
    let max = 0;
    state.quotes.forEach(q => { if (q.quoteAt && q.quoteAt > max) max = q.quoteAt; });
    return max;
  }

  // 状态栏副标题按 tab 取材：卡片墙隐藏的板块（宏观/事件/聪明钱/产业链/自选）
  // 没有可见行情行，硬填一个"47 个标的"是用户看不见的数字——改给该页面自己的摘要
  function marketSubFor(tab) {
    // 不换行空格把「抓取 13:54:29」粘成一个单位：窄屏折行时不会把「抓」和「取 13:54:29」拆到两行
    const fetchTxt = '抓取\u00A0' + (state.lastUpdate ? fmtTime(state.lastUpdate) : '--');
    if (VIEW_OF_TAB[tab] !== 'market') {
      if (tab === 'events') return `全球事件 ${(state.events || []).length} 条 · ${fetchTxt}`;
      if (tab === 'chain') return `${(window.INDUSTRY_CHAINS || []).length} 条产业链 · ${fetchTxt}`;
      if (tab === 'watch') return `自选 ${window.Store.watchlist.all().length} 只 · ${fetchTxt}`;
      if (tab === 'portfolio') return `持仓 ${window.Store.portfolio.all().length} 笔 · ${fetchTxt}`;
      return fetchTxt;
    }
    if (tab === 'fxmacro') {
      const n = window.WorldBankSource ? window.WorldBankSource.COUNTRIES.length : 8;
      return `宏观策略 · ${n} 国年度指标 · ${fetchTxt}`;
    }
    // 归位到市场 tab 的披露类数据也报个数（原"聪明钱"tab 的状态行）
    if (tab === 'cn') {
      return `${visibleQuoteCount()} 个标的 · 龙虎榜 ${(state.lhb && state.lhb.rows.length) || 0} 只上榜 · 席位 ${(state.actors || []).length} 个 · ${fetchTxt}`;
    }
    if (tab === 'us') {
      // SecSource 返回 { institutions: [...] }，持仓在每个机构的 holdings 字段上
      const brkN = state.brk && Array.isArray(state.brk.institutions)
        ? state.brk.institutions.reduce((n, inst) => n + ((inst.holdings && inst.holdings.length) || 0), 0)
        : 0;
      return `${visibleQuoteCount()} 个标的${brkN ? ' · 13F ' + brkN + ' 项持仓' : ''} · ${fetchTxt}`;
    }
    if (tab === 'hk') {
      const sbN = (state.southbound || []).length;
      return `${visibleQuoteCount()} 个标的${sbN ? ' · 南向持仓 ' + sbN + ' 只' : ''} · ${fetchTxt}`;
    }
    return `${visibleQuoteCount()} 个标的 · 每 ${window.Store.settings.get().refresh}s 刷新 · ${fetchTxt}`;
  }

  function renderStatus() {
    // 数据源状态说人话：逐源代号对用户是噪音（细节保留在"开发者自检"区）。
    // 正常时**整行不出现**——"数据源全部正常"是纯噪音，没人需要被告知一切安好；
    // 只有真出问题时才留一行提示，页脚平时少一行的视觉噪音。
    //
    // 只报**与当前页相关**的源：原先统计全部源，于是产业链页数据完全正常、
    // 只因 A 股全市场源降级就飘一条红字——与自己眼前的数据无关的告警是噪音，
    // 真出事时反而被稀释（见 js/marketscope.js 的 TAB_SOURCES 映射）。
    //
    // 整段包在 try 里：这是纯展示层，它挂了不该让调用方（setTab / 轮询 tick）整条链断掉。
    // 真出过这种事：一次函数缺失让 setTab 在设置标题之前就抛异常，
    // 结果"点了 A股 tab 但标题还是全球市场"，整个页面对不上。
    try {
      const items = window.SourceState.all();
      const bad = window.MarketScope.failingSources(items, state.tab);
      const emCovered = window.EM_UNIVERSE.every(x => {
        const d = state.degraded.get(x.symbol);
        return state.quotes.has(x.symbol) && d !== 'cache' && d !== 'stale';
      });
      const visibleBad = bad.filter(k => !(k === 'eastmoney' && emCovered && bad.indexOf('tencent') < 0));
      el.sourceStatus.hidden = visibleBad.length === 0;
      el.sourceStatus.textContent = visibleBad.length
        ? '部分数据源响应异常 · 已自动切换备用源，数据仍在刷新'
        : '';
      el.sourceStatus.classList.toggle('warn', visibleBad.length > 0);
    } catch { /* 状态行显示不出来不影响内容 */ }
    const degCount = state.degraded.size;
    let staleCount = 0;
    state.degraded.forEach((v) => { if (v === 'stale') staleCount++; });
    const quoteAt = latestQuoteAt();
    const fetchAt = state.lastUpdate;
    if (el.updatedLine) {
      el.updatedLine.textContent = '行情 ' + (quoteAt ? fmtNewsTime(quoteAt) : '--') +
        ' · 抓取 ' + (fetchAt ? fmtTime(fetchAt) : '--') +
        (degCount ? ` · ${degCount} 个标的使用备源/缓存` : '') +
        (staleCount ? ` · ${staleCount} 个标的是上一轮的值` : '');
    }
    if (el.marketSub) el.marketSub.textContent = marketSubFor(state.tab);
  }

  function renderSelfTest() {
    const probes = [
      ['上证指数', 'sh000001'], ['贵州茅台', 'sh600519'], ['腾讯控股', 'hk00700'],
      ['苹果', 'usAAPL'],
      ['美元离岸人民币', 'EM:133.USDCNH'], ['COMEX黄金', 'EM:101.GC00Y'], ['美债10年', 'EM:171.US10Y'],
    ].concat(CRYPTO_ON ? [['BTC', 'BTCUSDT'], ['ETH', 'ETHUSDT']] : []);
    const lines = probes.map(([label, sym]) => {
      const q = state.quotes.get(sym);
      if (!q) return `✗ ${label} 无数据`;
      const flags = [];
      if (typeof q.price !== 'number' && q.price !== null) flags.push('price 非 Number');
      if (typeof q.changePct !== 'number' && q.changePct !== null) flags.push('changePct 非 Number');
      const deg = state.degraded.get(sym);
      return `✓ ${label} ${q.name} 价 ${fmtPrice(q.price)} ${fmtPct(q.changePct)}` +
        (deg ? ` [${deg === 'cache' ? '缓存' : '备源'}]` : '') + (flags.length ? ' ⚠ ' + flags.join(',') : '');
    });
    lines.push('', '数据源：' + window.SourceState.all().map(([k, v]) => k + '=' + (v.ok ? 'ok' : 'fail')).join(' '));
    lines.push('热力图：A股 ' + state.heatItems.cn.length + ' 块 / 加密 ' + state.heatItems.crypto.length + ' 块');
    const viaName = { sina: '新浪', eastmoney: '东财', cache: '缓存' }[state.newsVia] || '未加载';
    lines.push('新闻 ' + state.news.length + ' 条(' + viaName + ')');
    const b = state.breadth;
    lines.push(b && b.total
      ? `市场宽度：${b.total} 只 · 涨 ${b.up} 跌 ${b.down} 平 ${b.flat} · 涨停 ${b.limitUp} 跌停 ${b.limitDown}` +
        ` · 情绪 ${b.score === null ? '--' : b.score.toFixed(1)} · 均涨跌 ${fmtPct(b.avgPct)}`
      : '市场宽度：无数据');
    lines.push('PROXY=' + (window.PROXY || '(直连)'));
    const ses = ['cn', 'hk', 'us', 'crypto'].map(k => {
      const s = window.Sessions.now(k);
      return window.Sessions.MARKETS[k].name + ' ' + s.label;
    }).join(' · ');
    lines.push('市场时段：' + ses + '（按常规时段，不含节假日）');
    lines.push('情绪快照：本机已积累 ' + (window.Store.get('breadthHist', [])).length + ' 天');
    el.selftestOut.textContent = lines.join('\n');
  }

  /* ==================== 事件绑定 ==================== */

  function findQuote(sym) {
    return state.quotes.get(sym) || state.watchQuotes.get(sym) ||
      state.chainQuotes.get(sym) || (Cache.raw('q:' + sym) || {}).val || null;
  }

  function targetFromSymbol(sym) {
    let q = findQuote(sym);
    if (!q) {
      // 自选里刚加入、行情还没抓到的标的：用自选条目兜底，保证卡片可点进详情
      const w = window.Store.watchlist.all().find(x => x.symbol === sym);
      if (!w) return null;
      q = { symbol: sym, name: w.name, code: sym, market: w.market };
    }
    if (q.market === 'crypto') return { symbol: sym, name: q.name, code: q.code || sym, market: 'crypto', binance: sym };
    if (sym.startsWith('EM:')) {
      const secid = q.secid || sym.slice(3);
      return { symbol: sym, name: q.name, code: q.code, market: q.market, secid, tencent: tencentOfSecid(secid) };
    }
    return { symbol: sym, name: q.name, code: q.code || sym, market: q.market, tencent: sym, secid: toSecid(sym) };
  }

  function bindEvents() {
    /* 折叠/展开：display:none 没法参与过渡，所以用一层 .fold-out 先淡出再真正收起；
       展开时 .fold-out 一直挂着（内容已是 opacity 0），摘掉它才淡入。 */
    const foldTimers = new WeakMap();
    function setFold(sec, folded, instant) {
      const head = sec.querySelector(':scope > .section-head');
      if (head) head.setAttribute('aria-expanded', String(!folded));
      clearTimeout(foldTimers.get(sec));
      // instant：开机恢复上次的折叠态时直接落位，不做 fold-out 过渡动画
      if (instant || reduceMotion()) {
        sec.classList.toggle('folded', folded);
        sec.classList.remove('fold-out');
        return;
      }
      if (folded) {
        sec.classList.add('fold-out');
        foldTimers.set(sec, setTimeout(() => {
          sec.classList.add('folded');
          sec.classList.remove('fold-out');
        }, 200));
      } else {
        sec.classList.remove('folded');
        void sec.offsetHeight;      // 强制重排，让 opacity 从 0 起步而不是直接跳到 1
        sec.classList.remove('fold-out');
      }
    }

    /* 折叠状态持久化（gfd_foldsV1）：只记「哪些分区被收起」，展开即删。
       键是分区 id；bindEvents 时 DOM 里只有 index.html 的静态分区
       （宏观/持仓等动态分区在 mount 时才建），所以动态分区天然不参与记忆，
       维持每次展开的现状。恢复前按现存 id 净化，脏值一律回落展开。 */
    function readFolds() {
      const valid = Array.from(document.querySelectorAll('[data-fold][id]')).map(s => s.id);
      return new Set(Object.keys(window.U.sanitizeFolds(window.Store.get('foldsV1', {}), valid)));
    }
    function saveFold(sec, folded) {
      if (!sec.id) return;
      const set = readFolds();
      if (folded) set.add(sec.id); else set.delete(sec.id);
      const map = {};
      set.forEach(k => { map[k] = true; });
      window.Store.set('foldsV1', map);
    }
    // 悬停预取：鼠标在股票行/自选卡/指数卡停留 ≥120ms 时静默预热日 K（单并发上限，命中新鲜缓存跳过）
    let _prefetchTimer = null;
    let _prefetchBusy = false;
    document.addEventListener('pointerenter', (e) => {
      const card = e.target && e.target.closest ? e.target.closest('.qrow[data-symbol], .hero-cell[data-symbol], .wcard[data-symbol], .quote-card[data-symbol]') : null;
      if (!card || _prefetchBusy || !window.IdbCache) return;
      const sym = card.getAttribute('data-symbol');
      if (!sym) return;
      if (_prefetchTimer) clearTimeout(_prefetchTimer);
      _prefetchTimer = setTimeout(async () => {
        _prefetchTimer = null;
        if (_prefetchBusy || state.view === 'detail') return;
        const t = targetFromSymbol(sym);
        if (!t || t.market === 'crypto') return;
        const cKey = klineCacheKey(t, 'day');
        try {
          const fresh = await window.IdbCache.getFresh(cKey, 300000);
          if (fresh && fresh.length) return;
          _prefetchBusy = true;
          const rows = await klineFor(t, 'day');
          if (rows && rows.length) window.IdbCache.set(cKey, rows, 600000);
        } catch { /* 静默预取失败不扰动界面 */ }
        finally { _prefetchBusy = false; }
      }, 120);
    }, true);
    // 板块折叠：点标题收起/展开正文（聪明钱/情绪/热力图等长板块，按需收纳）
    document.addEventListener('click', (e) => {
      const head = e.target.closest('[data-fold] > .section-head');
      if (!head || e.target.closest('button, a, input, .pill, .ses-chip')) return;
      const sec = head.parentElement;
      const folded = !sec.classList.contains('folded');
      setFold(sec, folded);
      saveFold(sec, folded);
    });
    // 二级分区切换：直接绑在导航条上，不挂在 document——
    // 导航条是稳定节点（只换 innerHTML），事件不必冒泡到 document 才被接住。
    if (el.zoneBar) {
      el.zoneBar.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-zone-btn]');
        if (!btn) return;
        const key = btn.getAttribute('data-zone-btn');
        if (key && key !== state.zone) applyZone(key, true);
      });
    }
    // 市场预测卡片：分享为图片。
    // 用捕获阶段监听：卡片本身有点击行为，冒泡阶段再拦就晚了。
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pm-share]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      if (window.PMShare) window.PMShare.open(btn.getAttribute('data-pm-share'));
    }, true);

    // 折叠标题的 Enter/Space 统一走下方全局 [role="button"] 委托（此前两处都调 head.click()，
    // 按一次回车会连续折叠+展开两次，看起来键盘完全失效）；这里只补按钮角色与初始态
    // 可折叠标题的可访问性：按钮角色 + 初始展开态
    document.querySelectorAll('[data-fold] > .section-head').forEach(h => {
      h.setAttribute('role', 'button');
      h.setAttribute('tabindex', '0');
      h.setAttribute('aria-expanded', 'true');
    });
    // 恢复上次的折叠状态：开机直接落位（instant 不做动画），
    // aria-expanded 由 setFold 统一改对；净化后仍存在的 id 才会恢复
    const savedFolds = readFolds();
    if (savedFolds.size) {
      document.querySelectorAll('[data-fold]').forEach(sec => {
        if (savedFolds.has(sec.id)) setFold(sec, true, true);
      });
    }

    // 二级 tab（12 个旧按钮，运行时按一级显隐/重排）
    el.tabs.addEventListener('click', (e) => {
      const b = e.target.closest('.tab');
      if (b) setTab(b.dataset.tab);
    });
    // 一级栏：点一下就切到该一级（回到上次停留的子项，没有就默认子项）
    if (el.primaryNav) {
      el.primaryNav.addEventListener('click', (e) => {
        const b = e.target.closest('[data-primary]');
        if (b) navToPrimary(b.dataset.primary);
      });
    }
    // ARIA tabs 的方向键：←→ 切换、Home/End 跳首尾（委托在 document 上，动态生成的 tablist 也一样生效）
    document.addEventListener('keydown', onTablistKeydown);
    // 期权 T 型报价：标的/到期月的点击都委托在面板根上（面板常驻 DOM，这里绑一次）
    $('view-option').addEventListener('click', (e) => {
      const k = e.target.closest('[data-optkind]'); if (k) return setOptKind(k.dataset.optkind);
      const m = e.target.closest('[data-optmonth]'); if (m) return setOptMonth(m.dataset.optmonth);
    });

    // 首屏「我的自选」块右上角的「全部自选 →」：去自选页（排序/管理都在那儿）
    if (el.watchMore) el.watchMore.addEventListener('click', () => setTab('watch'));

    // 卡片：点击进详情 / 星标收藏（事件委托，覆盖卡片墙+自选+产业链）
    document.addEventListener('click', (e) => {
      // 详情页下拉菜单：点击菜单/触发按钮之外任意处 → 收起（不抢其它点击行为）
      if (state.view === 'detail' && !detailMenuOf(e.target, e.composedPath ? e.composedPath() : null)) closeDetailMenus(false);
      // 「?」只负责浮出解释，不触发行进入详情
      const ask = e.target.closest('.ask');
      if (ask) { e.stopPropagation(); return; }
      const star = e.target.closest('[data-star]');
      if (star) {
        e.stopPropagation();
        const sym = star.getAttribute('data-star');
        const q = findQuote(sym) || { symbol: sym, name: sym, market: '' };
        const on = window.Store.watchlist.toggle({ symbol: sym, name: q.name, market: q.market });
        refreshWatchSet();   // 立刻同步缓存集合：星标后直接切产业链页时 rowHTML 读到的不能是旧集合
        window.Bus.emit('watchlist', sym);   // 跨面板同步（美股信号 Tab 的星标初始态跟着变）
        star.textContent = on ? '★' : '☆';
        star.classList.toggle('on', on);
        star.title = on ? '取消自选' : '加入自选';
        // 新增的自选可能是轮询全集外的标的，立刻补抓一轮，避免自选页长时间 --
        if (on) fetchWatchQuotes().then(() => { if (state.view === 'watch') patchCards(el.watchWall); });
        if (state.view === 'watch') renderWatchlist(true);   // 收/取星不重播入场动画
        if (state.detail && state.detail.symbol === sym) updateStar();
        // 首屏指数固定，但下面的「我的自选」块要跟着收藏状态变
        renderHomeWatch();
        if (on) ensureSparks();                              // 新收藏的标的补一条走势线
        return;
      }
      // Movers 三榜行：全市场行不在 universe 轮询全集里，按渲染时登记的载荷进详情
      const mv = e.target.closest('[data-mv]');
      if (mv) {
        const t = heatTargetOf(state.moversRows.get(mv.getAttribute('data-mv')));
        if (t) {
          hideSearch();   // 点行进详情时搜索下拉还开着的话一并关掉（本分支 return 得早，到不了末尾的兜底）
          openDetail(t);
        }
        return;
      }
      const card = e.target.closest('.qrow, .hero-cell, .wcard, .quote-card, .tape-cell');
      if (card) {
        hideSearch();     // 同上：提前 return 的分支要自己关下拉
        const t = targetFromSymbol(card.getAttribute('data-symbol'));
        if (t) openDetail(t);
        return;
      }
      const bchip = e.target.closest('[data-bk]');
      if (bchip) { toggleBoard(bchip.getAttribute('data-bk'), +bchip.dataset.i); return; }
      // 全球指数卡（六大市场）：点进详情看 K 线
      const gcard = e.target.closest('[data-gidx]');
      if (gcard) {
        const t = targetFromHashSymbol('EM:' + gcard.getAttribute('data-gidx'));
        if (t) openDetail(t);
        return;
      }
      const bsRow = e.target.closest('.bs-row');
      if (bsRow) {
        const t = targetFromHashSymbol(bsRow.getAttribute('data-symbol'));
        if (t) openDetail(t);
        return;
      }
      const crow = e.target.closest('[data-chain]');
      if (crow) {
        const id = crow.getAttribute('data-chain');
        if (state.openChains.has(id)) state.openChains.delete(id);
        else state.openChains.add(id);
        renderChains();
        return;
      }
      const link = e.target.closest('[data-link]');
      if (link) {
        const key = link.getAttribute('data-link');
        if (state.openLinks.has(key)) state.openLinks.delete(key);
        else state.openLinks.add(key);
        renderChains();
        return;
      }
      const heatBtn = e.target.closest('[data-heat]');
      if (heatBtn) { switchHeat(heatBtn.dataset.heat, true); return; }
      const periodBtn = e.target.closest('[data-period]');
      if (periodBtn) {
        state.detailPeriod = periodBtn.dataset.period;
        document.querySelectorAll('[data-period]').forEach(b => b.classList.toggle('active', b === periodBtn));
        const dt = state.detail;
        if (dt) {
          showChartLoading();
          refreshDetailChartSurface(dt);
        }
        return;
      }
      const newsModeBtn = e.target.closest('[data-newsmode]');
      if (newsModeBtn) {
        const p = getNewsPrefs();
        p.mode = newsModeBtn.dataset.newsmode === 'my' ? 'my' : 'all';
        if (p.mode === 'all') state.newsTag = 'all';
        saveNewsPrefs(p);
        return;
      }
      if (e.target.closest('#newsCfgBtn') || e.target.closest('#newsOnboardCfg')) {
        state.newsCfgOpen = !state.newsCfgOpen;
        renderNewsCfgPanel();
        return;
      }
      const newsTagBtn = e.target.closest('[data-newstag]');
      if (newsTagBtn) {
        state.newsTag = newsTagBtn.dataset.newstag;
        renderNewsTagBar();
        renderNews();
        return;
      }
      const newsPickBtn = e.target.closest('[data-newspicktag]');
      if (newsPickBtn) {
        const tid = newsPickBtn.dataset.newspicktag;
        state.newsTag = (state.newsTag === tid) ? 'all' : tid;
        renderNewsTagBar();
        renderNews();
        return;
      }
      const evNcPreset = e.target.closest('[data-evncpreset]');
      if (evNcPreset && window.NewsSource) {
        const found = (window.NewsSource.PREFS_PRESETS || []).find(x => x.id === evNcPreset.dataset.evncpreset);
        if (found) saveNewsPrefs(found.prefs);
        return;
      }
      if (e.target.closest('[data-evncreset]')) {
        saveNewsPrefs({ mode: 'all', tags: [], customTags: [], sources: [], mutes: [], onlyImportant: false });
        state.newsTag = 'all';
        return;
      }
      if (e.target.closest('[data-evncclose]')) {
        state.newsCfgOpen = false;
        renderNewsCfgPanel();
        return;
      }
      const evNcTag = e.target.closest('[data-evnctag]');
      if (evNcTag) {
        const id = evNcTag.dataset.evnctag;
        const p = getNewsPrefs();
        const idx = p.tags.indexOf(id);
        if (idx >= 0) p.tags.splice(idx, 1); else p.tags.push(id);
        p.mode = 'my';
        saveNewsPrefs(p);
        return;
      }
      const evNcDelTag = e.target.closest('[data-evncdeltag]');
      if (evNcDelTag) {
        const kw = evNcDelTag.dataset.evncdeltag;
        const p = getNewsPrefs();
        p.customTags = p.customTags.filter(x => x !== kw);
        if (state.newsTag === 'custom:' + kw) state.newsTag = 'all';
        saveNewsPrefs(p);
        return;
      }
      const evNcSrc = e.target.closest('[data-evncsrc]');
      if (evNcSrc) {
        const g = evNcSrc.dataset.evncsrc;
        const p = getNewsPrefs();
        const idx = p.sources.indexOf(g);
        if (idx >= 0) p.sources.splice(idx, 1); else p.sources.push(g);
        p.mode = 'my';
        saveNewsPrefs(p);
        return;
      }
      if (e.target.closest('[data-evncimp]')) {
        const p = getNewsPrefs();
        p.onlyImportant = !p.onlyImportant;
        p.mode = 'my';
        saveNewsPrefs(p);
        return;
      }
      const evNcDelMute = e.target.closest('[data-evncdelmute]');
      if (evNcDelMute) {
        const kw = evNcDelMute.dataset.evncdelmute;
        const p = getNewsPrefs();
        p.mutes = p.mutes.filter(x => x !== kw);
        saveNewsPrefs(p);
        return;
      }
      const newsBtn = e.target.closest('[data-newsmkt]');
      if (newsBtn) {
        const mkt = newsBtn.dataset.newsmkt;
        state.newsMkt = (state.newsMkt === mkt) ? 'all' : mkt;
        document.querySelectorAll('[data-newsmkt]').forEach(b => b.classList.toggle('active', b.dataset.newsmkt === state.newsMkt));
        renderNews();
        return;
      }
      const newsSrcBtn = e.target.closest('[data-newssrc]');
      if (newsSrcBtn) {
        state.newsSrc = newsSrcBtn.dataset.newssrc;
        renderNewsSrcBar();
        renderNews();
        return;
      }
      const newsCatBtn = e.target.closest('[data-newscat]');
      if (newsCatBtn) {
        state.newsCat = newsCatBtn.dataset.newscat;
        renderNewsCatBar();
        renderNews();
        return;
      }
      const wsortBtn = e.target.closest('[data-wsort]');
      if (wsortBtn) { state.watchSort = wsortBtn.dataset.wsort; renderWatchlist(true); return; }
      // 基金页子视图：对比 / 画像 / 风格测评
      const cmpModeBtn = e.target.closest('[data-cmpmode]');
      if (cmpModeBtn) { setCmpMode(cmpModeBtn.getAttribute('data-cmpmode')); return; }
      // 投资风格测评：选项 / 看结果 / 点开画像 / 重做（面板自持 DOM，事件走这里）
      if (e.target.closest('[data-fq-o],[data-fq-go],[data-fq-open],[data-fq-again]')) {
        if (window.FundQuiz) { window.FundQuiz.onClick(e); return; }
      }
      // ---- 事件页：子面板切换 / 类型过滤 / 事件行 / 关联资产 / 聚合清单 / 详情卡 ----
      const evsub = e.target.closest('[data-evsub]');
      if (evsub) { setEventsSub(evsub.dataset.evsub); return; }
      const pmexpand = e.target.closest('[data-pmexpand]');
      if (pmexpand) {
        const cat = pmexpand.dataset.pmexpand;
        state.pmExpand[cat] = !state.pmExpand[cat];   // 展开/收起切换（会话内记忆，不落盘）
        renderPmList();
        return;
      }
      // 点档位行 = 切换这张卡的概率走势图跟的是哪个档位
      const pmout = e.target.closest('[data-pmout]');
      if (pmout) {
        const evId = pmout.getAttribute('data-pmev');
        const outId = pmout.getAttribute('data-pmout');
        state.pmSel[evId] = outId;
        renderPmList();
        // 整表重渲染会把按钮换成新节点：把焦点还给同一档位，键盘选档不断线
        if (el.pmList) {
          const again = Array.from(el.pmList.querySelectorAll('[data-pmout]'))
            .find(x => x.getAttribute('data-pmev') === evId && x.getAttribute('data-pmout') === outId);
          if (again) { try { again.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
        }
        return;
      }
      const maplayer = e.target.closest('[data-maplayer]');
      if (maplayer && window.WorldMapView) {
        const id = maplayer.dataset.maplayer;
        window.WorldMapView.setLayerVisible(id, !window.WorldMapView.layerState()[id]);
        renderMapLayers();
        return;
      }
      if (e.target.closest('[data-cdclose]')) {
        if (el.countryDetail) el.countryDetail.hidden = true;
        state.countryFocus = null;
        return;
      }
      const evtype = e.target.closest('[data-evtype]');
      if (evtype) {
        state.eventsType = evtype.dataset.evtype;
        renderEvTypeBar();
        renderEventList();
        renderGlobeLegend();
        syncGeoViews();
        return;
      }
      const evRow = e.target.closest('[data-ev]');
      if (evRow) {
        const ev = (state.events || []).find(x => x.id === evRow.getAttribute('data-ev'));
        if (ev) selectGlobalEvent(ev);
        return;
      }
      if (e.target.closest('[data-evclose]')) { renderEventDetail(null); return; }
      const relChip = e.target.closest('[data-relsym]');
      if (relChip) {
        const sym = relChip.getAttribute('data-relsym');
        const t = targetFromSymbol(sym) || targetFromHashSymbol(sym);
        if (t) openDetail(t);
        return;
      }
      // ---- 资金页：龙虎榜行进详情（K 线会自动叠加"龙虎榜"标记） ----
      const lhbRow = e.target.closest('[data-lhb]');
      if (lhbRow) {
        const t = targetFromHashSymbol(lhbRow.getAttribute('data-lhb'));
        if (t) openDetail(t);
        return;
      }
      if (e.target.closest('[data-ceclose]')) { hideChartEventUi(); return; }
      // ---- 席位档案：目录行 / 事件卡里的"查看席位档案" ----
      // ---- 披露面板的子页按钮 / 基金持仓方向 / 基金持仓行 ----
      const subBtn = e.target.closest('[data-fundssub]');
      if (subBtn) {
        const bar = subBtn.closest('.heat-toolbar');
        if (bar) switchFundsSub(bar, subBtn.getAttribute('data-fundssub'));
        return;
      }
      const dirBtn = e.target.closest('[data-funddir]');
      if (dirBtn) {
        state.fundDir = dirBtn.getAttribute('data-funddir') === 'trim' ? 'trim' : 'add';
        renderFundHolds();
        return;
      }
      const etfBtn = e.target.closest('[data-etfsub]');
      if (etfBtn) {
        state.etfSub = etfBtn.getAttribute('data-etfsub') || 'spmo';
        renderEtf();
        return;
      }
      const etfRow = e.target.closest('[data-etfsym]');
      if (etfRow) {
        const sym = etfRow.getAttribute('data-etfsym');
        openDetail({ symbol: sym, name: etfRow.getAttribute('data-etfname') || sym,
          code: sym.slice(2), market: 'us', tencent: sym });
        return;
      }
      const fundRow = e.target.closest('[data-fundsym]');
      if (fundRow) {
        const sym = fundRow.getAttribute('data-fundsym');
        const t = targetFromHashSymbol(sym);
        if (t) {
          t.name = fundRow.getAttribute('data-fundname') || t.name || sym;
          openDetail(t);   // 走统一目标构造：tencent/secid 一并带齐，报价与 K 线才取得到
        }
        return;
      }
      const brkBtn = e.target.closest('[data-brk-idx]');
      if (brkBtn) {
        state.brkIdx = +brkBtn.getAttribute('data-brk-idx') || 0;
        renderBrk();
        return;
      }
      const sbRow = e.target.closest('[data-sb]');
      if (sbRow) {
        // 南向名单里多数股票不在 universe 内，走东财 secid（116.xxxxx = 港股）而不是腾讯 symbol
        const code = sbRow.getAttribute('data-sb');
        const secid = '116.' + code;
        openDetail({ symbol: 'EM:' + secid, name: sbRow.getAttribute('data-sb-name') || code,
          code, market: 'hk', secid, tencent: tencentOfSecid(secid) });
        return;
      }
      const actorRow = e.target.closest('[data-actor]');
      if (actorRow) { openActor(actorRow.getAttribute('data-actor')); return; }
      // 只接管顶栏主搜索的下拉：子面板（持仓/基金画像）也有 .sr-item，不能劫持它们的候选点击
      const sr = e.target.closest('#searchResults .sr-item');
      if (sr) { pickSearch(+sr.dataset.idx); return; }
      if (!e.target.closest('.search-wrap')) hideSearch();
    });

    // 键盘可达：卡片/环节/行 Enter 触发
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      // 焦点在卡片内星标/问号上时走按钮原生激活，否则会被下面的卡片 click 劫持成"进详情"
      if (e.target.closest('[data-star]') || e.target.closest('.ask')) return;
      // 找最近的 role="button" 容器，让它走**和鼠标完全一样**的那条事件委托路径。
      // 之前这里写死了一份类名清单（只覆盖 5 类行），结果自选卡（.wcard）、因子 ETF
      // 持仓行（.srow）、龙虎榜行（.lrow）等十几种行只能鼠标点，
      // 键盘用户 Tab 到了按回车没反应。改成按 role 找，新增行类型不必再同步清单。
      const node = e.target.closest('[role="button"]');
      if (!node) return;
      // 焦点在行内的原生控件上（星标/问号之外的按钮、链接、输入框）时，
      // 让那个控件自己处理，不要把整行也点一遍
      if (e.target !== node && e.target.closest('button, a, input, select, textarea')) return;
      e.preventDefault();
      node.click();
    });

    // 终端式快捷键（方法论：OpenTerminalUI 的 GO bar / 快捷键导航）：
    // 1-9/0 切 tab，/ 聚焦搜索，详情页 Backspace 返回。输入框内不劫持。
    document.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape' && state.view === 'detail' && !anyModalOpen() && closeDetailMenus(true)) {
        e.preventDefault();
        return;
      }
      if (/^[0-9]$/.test(e.key)) {
        // 与 ? 速查表一致：1–6 切「可见的一级板块」（市场/事件/资产/基金/洞察/美股信号），
        // 按真实可见按钮顺序算，隐藏/合规关闭的一级不占号；数字键切换不抢焦点（保持当前操作位）
        const primaries = primaryButtons().filter(b => !b.hidden).map(b => b.dataset.primary);
        const p = primaries[+e.key === 0 ? 9 : +e.key - 1];
        if (p) { navToPrimary(p); e.preventDefault(); }
        return;
      }
      if (e.key === '/') {
        e.preventDefault();
        el.searchInput.focus();
        el.searchInput.select();
        return;
      }
      if ((state.view === 'detail' || state.view === 'actor') && (e.key === 'Backspace' || (e.key === 'Escape' && !anyModalOpen()))) {
        e.preventDefault();
        (state.view === 'detail' ? el.detailBack : el.actorBack).click();
      }
    });

    el.heatSizeToggle.addEventListener('click', () => {
      const i = HEAT_SIZES.findIndex(s => s.key === state.heatSize);
      const next = HEAT_SIZES[(i + 1) % HEAT_SIZES.length];
      state.heatSize = next.key;
      drawHeat();
    });

    // 图例即筛选器：点一下关掉该涨跌幅区间，再点恢复
    if (el.heatLegend) {
      el.heatLegend.addEventListener('click', (e) => {
        const b = e.target.closest('[data-band]');
        if (!b) return;
        const k = b.getAttribute('data-band');
        state.heatBandsOff[k] = !state.heatBandsOff[k];
        renderHeatLegend();
        drawHeat();
      });
    }

    // A股热力图范围：市值 Top 500（默认，块块有字）⇄ 全市场（放大探索用）
    el.heatTopToggle.addEventListener('click', () => {
      state.heatTopMode = state.heatTopMode === 'top' ? 'all' : 'top';
      el.heatTopToggle.textContent = state.heatTopMode === 'top' ? '范围：市值 Top 500' : '范围：全市场';
      drawHeat();
    });

    // 美股指数成分筛选：市值 Top500 ⇄ 标普500 / 道指30 / 纳指100。
    // 成分换了一批 → 全量重排 + 视口复位（旧视图放大在哪只票上已经没有意义）
    if (el.heatIdxSwitch) {
      el.heatIdxSwitch.addEventListener('click', (e) => {
        const b = e.target.closest('[data-usidx]');
        if (!b || !window.US_INDEXES) return;
        const key = b.getAttribute('data-usidx');
        if (key === state.heatUsIndex || !(key in window.US_INDEXES.LABELS)) return;
        state.heatUsIndex = key;
        el.heatIdxSwitch.querySelectorAll('[data-usidx]').forEach(x =>
          x.classList.toggle('active', x.getAttribute('data-usidx') === key));
        if (state.heat) state.heat.resetView();
        drawHeat();
      });
    }

    /* 热力图全屏：Fullscreen API（Safari 走 webkit 前缀）。元素级全屏不触发 window
       resize，画布会停在 520px 高——fullscreenchange 里补 resize + 重排。
       不支持的环境（老 iOS WebView）直接藏按钮，不出假入口。 */
    if (el.heatFull && el.heatSection) {
      const sec = el.heatSection;
      const reqFs = sec.requestFullscreen || sec.webkitRequestFullscreen;
      if (!reqFs) el.heatFull.hidden = true;
      else {
        el.heatFull.addEventListener('click', () => {
          const doc = document;
          const cur = doc.fullscreenElement || doc.webkitFullscreenElement;
          if (cur) (doc.exitFullscreen || doc.webkitExitFullscreen).call(doc);
          else {
            const p = reqFs.call(sec);
            if (p && p.catch) p.catch(() => {});
          }
        });
        const onFsChange = () => {
          const on = !!(document.fullscreenElement || document.webkitFullscreenElement);
          const lbl = el.heatFull.querySelector('.ht-lbl');
          if (lbl) lbl.textContent = on ? '退出全屏' : '全屏';
          else el.heatFull.textContent = on ? '退出全屏' : '全屏';
          requestAnimationFrame(() => { if (state.heat) { state.heat.resize(); drawHeat(); } });
        };
        document.addEventListener('fullscreenchange', onFsChange);
        document.addEventListener('webkitfullscreenchange', onFsChange);
      }
    }

    // 表格视图：canvas 的可读替代（读屏/纯键盘用户拿不到图里的数字）
    if (el.heatTableToggle) {
      el.heatTableToggle.addEventListener('click', () => {
        state.heatTable = !state.heatTable;
        applyHeatTableView();
      });
    }
    if (el.heatTable) {
      el.heatTable.addEventListener('click', (e) => {
        const b = e.target.closest('[data-ht-sym]');
        if (!b) return;
        const name = b.getAttribute('data-ht-name');
        const code = b.getAttribute('data-ht-code');
        const secid = b.getAttribute('data-ht-sec');
        if (state.heatMode === 'crypto') {
          openDetail({ symbol: code, name, code, market: 'crypto', binance: code });
          return;
        }
        const t = heatTargetOf({
          symbol: b.getAttribute('data-ht-sym'), name, code, secid,
          market: marketFromSecid(secid) || state.heatMode,
        });
        if (t) openDetail(t);
      });
    }

    el.heatReset.addEventListener('click', () => {
      if (state.heat) state.heat.resetView();
      el.heatReset.hidden = true;
    });

    if (el.detailProfile) {
      el.detailProfile.addEventListener('click', (e) => {
        const more = e.target.closest('[data-dpmore]');
        if (more) {
          const desc = more.parentElement && more.parentElement.querySelector('.dp-desc');
          if (!desc) return;
          const willExpand = desc.classList.toggle('clamped') === false;
          more.setAttribute('aria-expanded', String(willExpand));
          more.textContent = willExpand ? '收起 ▴' : '展开全部 ▾';
          return;
        }
        const cn = e.target.closest('[data-dpstock]');
        if (cn) {
          const secid = cn.getAttribute('data-dpstock');
          if (!secid) return;
          const name = cn.getAttribute('data-dpname') || secid;
          openDetail({
            symbol: 'EM:' + secid, name, code: secid.split('.')[1] || '',
            market: marketFromSecid(secid) || 'cn', secid, tencent: tencentOfSecid(secid),
          });
          return;
        }
        const other = e.target.closest('[data-dpsym]');
        if (other) {
          const sym = other.getAttribute('data-dpsym');
          if (!sym) return;
          const name = other.getAttribute('data-dpname') || sym;
          const mkt = other.getAttribute('data-dpmkt') || (/^hk/i.test(sym) ? 'hk' : 'us');
          openDetail({ symbol: sym, name, code: sym.replace(/^(us|hk)/i, ''), market: mkt, tencent: sym });
        }
      });
    }

    el.detailBack.addEventListener('click', () => {
      // 有本会话推入的历史 → 走浏览器后退（后退栈里的 tab hash 会经 renderFromHash 恢复视图）；
      // 深链直达（无历史）→ 退回进入前的 tab，用 replaceState 改当前条目而不是再压一条
      if (state.pushed > 0) { history.back(); return; }
      const prev = state.prevView || 'all';
      leaveDetail();
      if (!_lazyDone) {
        // 懒加载包未到：setTab 的落位会排进 whenLazy；先回市场外壳，不把用户晾在空详情页
        setView('market'); state.view = 'market'; state.tab = 'all'; syncNavDom();
      }
      setTab(prev, { animate: false, push: false });
      try { history.replaceState(null, '', '#tab=' + (state.tab || prev)); } catch { /* file:// 忽略 */ }
    });
    if (el.detailCode) {
      el.detailCode.setAttribute('role', 'button');
      el.detailCode.setAttribute('tabindex', '0');
      el.detailCode.setAttribute('title', '点击复制代码');
      let copyTimer = 0;
      const copyDetailCode = () => {
        const code = (el.detailCode.textContent || '').trim();
        if (!code) return;
        const done = () => {
          el.detailCode.classList.add('is-copied');
          clearTimeout(copyTimer);
          copyTimer = setTimeout(() => { if (el.detailCode) el.detailCode.classList.remove('is-copied'); }, 1200);
          if (window.AlertCenter && typeof window.AlertCenter.toast === 'function') window.AlertCenter.toast('已复制代码 ' + code);
        };
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(code).then(done).catch(done);
        } else {
          done();
        }
      };
      el.detailCode.addEventListener('click', copyDetailCode);
      el.detailCode.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); copyDetailCode(); }
      });
    }
    el.detailStar.addEventListener('click', () => {
      const t = state.detail;
      if (!t) return;
      const on = window.Store.watchlist.toggle({ symbol: t.symbol, name: t.name, market: t.market });
      updateStar();
      if (on && el.detailStar) {
        el.detailStar.classList.remove('is-popping');
        void el.detailStar.offsetWidth;
        el.detailStar.classList.add('is-popping');
        setTimeout(() => { if (el.detailStar) el.detailStar.classList.remove('is-popping'); }, 300);
      }
      if (on) fetchWatchQuotes();
      renderHomeWatch();   // 首屏指数固定，「我的自选」块跟着收藏状态变（详情页加星也要同步）
    });
    /* 指标菜单（TradingView 模型）：副图指标可切换 + 主图指标可增删。
       原来只有"均线"开关（固定 6 槽），加不了一条新指标（用户 2026-10-20 要求）。 */

    // 主图指标可用的类型（配置项 → 画线槽位数）
    const MA_TYPES = [
      { key: 'ma', label: 'MA', slots: 1 },
      { key: 'ema', label: 'EMA', slots: 1 },
      { key: 'boll', label: 'BOLL', slots: 3 },
    ];
    const MA_MAX_LINES = 8;

    function maCfgLines() {
      return (state.detailMACfg && Array.isArray(state.detailMACfg.lines)) ? state.detailMACfg.lines : [];
    }

    function maCfgPanes() {
      return (state.detailMACfg && Array.isArray(state.detailMACfg.panes)) ? state.detailMACfg.panes : [];
    }

    // 副图清单统一经 sanitizePaneList 收敛后落盘（脏键 / 超限 / 非法高度进不了存储）；
    // panes 缺省回退当前清单（只改主图线时不碰副图）。
    // Store.set / setMAVisible / setPanes 由这里一并完成
    function saveMaCfg(lines, panes) {
      const san = (window.Panes && typeof window.Panes.sanitizePaneList === 'function')
        ? window.Panes.sanitizePaneList
        : (x) => (Array.isArray(x) ? x : []);
      state.detailMACfg = { lines, panes: san(panes !== undefined ? panes : maCfgPanes()) };
      window.Store.set('maCfg', state.detailMACfg);
      if (state.chart) {
        state.chart.setMAVisible(state.detailMACfg.lines);
        state.chart.setPanes(state.detailMACfg.panes);
      }
    }

    /* 渲染指标菜单（打开时回显真实配置） */
    function renderMaMenu() {
      const linesBox = el.maLinesBox, paneBox = el.maPaneBox;
      if (!linesBox || !paneBox) return;
      const lines = maCfgLines();
      const paneList = maCfgPanes();
      const paneMax = (window.Panes && window.Panes.PANES_MAX) || 3;
      const capFull = paneList.length >= paneMax;

      // 副图：管理清单（勾选=上图表，≤3 个）+ 激活行的参数与上下重排。
      // cap 满时未勾行禁用并给 title——"为什么勾不上"要看得见；
      // ↑/↓ 首行无↑、末行无↓（disabled 表达），与相邻条目交换即重排。
      const PANE_GLOSS = { vol: 'volume-price', rsi: 'rsi', macd: 'macd', vwap: 'vwap', atr: 'atr', stochrsi: 'stoch-rsi', cci: 'cci', dmi: 'dmi' };
      const pdefs = (window.Panes && window.Panes.PANE_DEFS) || [];
      paneBox.innerHTML = pdefs.map(d => {
        const entry = paneList.find(p => p.key === d.key) || null;
        const idx = entry ? paneList.indexOf(entry) : -1;
        const params = entry ? (d.params || []).map(p => {
          const v = (entry.params && entry.params[p.key] != null) ? entry.params[p.key] : p.def;
          return `<input type="number" min="${p.min}" max="${p.max}" value="${v}" title="${p.label}" aria-label="${d.label} ${p.label}" data-paneparam="${d.key}:${p.key}">`;
        }).join('') : '';
        const blocked = !entry && capFull;
        const pg = PANE_GLOSS[d.key];
        const qBtn = pg ? `<button type="button" class="gloss-q" data-gloss="${pg}" aria-label="${d.label} 白话解释" title="查看 ${d.label} 解释">?</button>` : '';
        const btns = !entry ? '' :
          `<button type="button" data-paneup="${d.key}" aria-label="${d.label} 上移" title="上移"${idx > 0 ? '' : ' disabled'}>↑</button>` +
          `<button type="button" data-panedown="${d.key}" aria-label="${d.label} 下移" title="下移"${idx < paneList.length - 1 ? '' : ' disabled'}>↓</button>` +
          `<button type="button" data-panedel="${d.key}" aria-label="取消 ${d.label}" title="移除副图">×</button>`;
        return `<div class="ma-pane-row${entry ? ' on' : ''}">
          <label class="ma-pane-toggle"${blocked ? ' title="最多同时显示 ' + paneMax + ' 个副图"' : ''}>
            <input type="checkbox"${entry ? ' checked' : ''}${blocked ? ' disabled' : ''} data-pane="${d.key}">
            <span>${d.label}</span>
          </label>${qBtn}${params}${btns}
        </div>`;
      }).join('');

      // 主图：每行 = 开关 + 类型 + 周期 + 线宽 + 取色色板 + 删除
      linesBox.innerHTML = lines.map((l, i) => {
        const t = MA_TYPES.find(x => x.key === l.type) || MA_TYPES[0];
        // 当前指派的颜色下标：与 charts.js 的 slotStyles 同口径（归一到 0..5）；
        // 未指派（旧配置/新建行）回退槽位序号，与画图侧的回退一致
        const resolvedCi = (typeof l.ci === 'number' && isFinite(l.ci)) ? ((Math.round(l.ci) % 6) + 6) % 6 : i % 6;
        const wSel = (l.w === 2 || l.w === 3) ? l.w : 1;
        return `<div class="ma-line-row" data-maline-row="${i}">
          <input type="checkbox" data-maline="${i}"${l.on ? ' checked' : ''}>
          <select data-matype="${i}">
            ${MA_TYPES.map(x => `<option value="${x.key}"${x.key === l.type ? ' selected' : ''}>${x.label}</option>`).join('')}
          </select>
          <input type="number" min="2" max="500" value="${l.n}" data-man="${i}">
          <select data-maw="${i}" title="线宽" aria-label="这条指标的线宽">
            ${[1, 2, 3].map(w => `<option value="${w}"${w === wSel ? ' selected' : ''}>${w}px</option>`).join('')}
          </select>
          <span class="ma-swatches" title="线色（取自主题调色板）">${[0, 1, 2, 3, 4, 5].map(k =>
            `<i class="ma-swatch${k === resolvedCi ? ' on' : ''}" data-macolor="${i}:${k}" style="background:var(--ma-${k})" title="颜色${k + 1}"></i>`).join('')}</span>
          <button type="button" data-madel="${i}" title="删除这条指标" aria-label="删除这条指标">×</button>
        </div>`;
      }).join('') || '<div class="ma-empty">还没有主图指标</div>';
    }

    /* 详情页 5 个下拉（指标/标尺/类型/布局/对比）：统一开合控制器——
       打开一个先关其余；点菜单外任意处或按 Esc 收起并还焦点；aria-expanded 跟随。 */
    const DETAIL_MENUS = [
      { toggle: el.maToggle, menu: () => document.getElementById('maMenu') },
      { toggle: el.scaleToggle, menu: () => el.scaleMenu },
      { toggle: el.ktypeToggle, menu: () => el.ktypeMenu },
      { toggle: el.layoutToggle, menu: () => el.layoutMenu },
      { toggle: el.kcmpToggle, menu: () => el.kcmpMenu },
    ];
    DETAIL_MENUS.forEach(x => {
      if (!x.toggle) return;
      const m = x.menu();
      if (m && m.id) x.toggle.setAttribute('aria-controls', m.id);
      x.toggle.setAttribute('aria-haspopup', 'true');
      x.toggle.setAttribute('aria-expanded', 'false');
    });
    function closeDetailMenuItem(x) {
      const m = x.menu();
      if (!m || m.hidden) return false;
      m.hidden = true;
      x.toggle.classList.remove('active');
      x.toggle.setAttribute('aria-expanded', 'false');
      return true;
    }
    function setDetailMenu(toggle, open) {
      const entry = DETAIL_MENUS.find(x => x.toggle === toggle);
      const menu = entry && entry.menu();
      if (!menu) return;
      if (open) DETAIL_MENUS.forEach(x => { if (x.toggle !== toggle) closeDetailMenuItem(x); });
      menu.hidden = !open;
      toggle.classList.toggle('active', open);
      toggle.setAttribute('aria-expanded', String(open));
    }
    function detailMenuOf(target, path) {
      for (const x of DETAIL_MENUS) {
        const m = x.menu();
        if (Array.isArray(path) && ((x.toggle && path.includes(x.toggle)) || (m && path.includes(m)))) return x;
        if (x.toggle && x.toggle.contains(target)) return x;
        if (m && m.contains(target)) return x;
      }
      return null;
    }
    function closeDetailMenus(returnFocus) {
      let closed = null;
      DETAIL_MENUS.forEach(x => { if (closeDetailMenuItem(x)) closed = x.toggle; });
      if (closed && returnFocus && closed.focus) { try { closed.focus(); } catch (e) { /* ignore */ } }
      return closed;
    }

    // 指标菜单：打开时按真实配置回显（否则菜单全空、用户以为"都关了"图上还有线）
    el.maToggle.addEventListener('click', () => {
      const menu = document.getElementById('maMenu');
      if (!menu) return;
      const willOpen = menu.hidden;
      if (willOpen) renderMaMenu();
      setDetailMenu(el.maToggle, willOpen);
    });

    /* 价格标尺菜单：打开时按当前档位回显 radio */
    if (el.scaleToggle && el.scaleMenu) {
      el.scaleToggle.addEventListener('click', () => {
        const willOpen = el.scaleMenu.hidden;
        if (willOpen) applyScale();
        setDetailMenu(el.scaleToggle, willOpen);
      });
    }
    if (el.scaleMenu) {
      el.scaleMenu.addEventListener('change', (e) => {
        const row = e.target.closest('[data-scale]');
        if (row) saveScale(row.dataset.scale);
      });
    }

    /* 图表类型菜单：打开时按当前类型回显 radio */
    if (el.ktypeToggle && el.ktypeMenu) {
      el.ktypeToggle.addEventListener('click', () => {
        const willOpen = el.ktypeMenu.hidden;
        if (willOpen) applyType();
        setDetailMenu(el.ktypeToggle, willOpen);
      });
    }
    if (el.ktypeMenu) {
      el.ktypeMenu.addEventListener('change', (e) => {
        const row = e.target.closest('[data-ktype]');
        if (row) saveType(row.dataset.ktype);
      });
    }

    /* 多图布局菜单：打开时按当前布局回显 */
    if (el.layoutToggle && el.layoutMenu) {
      el.layoutToggle.addEventListener('click', () => {
        const willOpen = el.layoutMenu.hidden;
        if (willOpen) applyMultiLayoutUi();
        setDetailMenu(el.layoutToggle, willOpen);
      });
    }
    if (el.layoutMenu) {
      el.layoutMenu.addEventListener('change', (e) => {
        const row = e.target.closest('[data-layout]');
        if (row) { saveMultiLayout(row.dataset.layout); setDetailMenu(el.layoutToggle, false); }   // 选完即收起，不再盖住图表
      });
    }
    /* 联动开关：aria-pressed pill（drawHide 同款语言）；布局 1×1 时 disabled 由
       applyMultiLayoutUi 统一收敛，这里只翻转记忆 */
    if (el.syncToggle) {
      el.syncToggle.addEventListener('click', () => saveMultiSync(!state.multiSync));
    }
    /* 副格格头（buildMultiCells 动态建）：下拉换标的 / 设为主图，走 chartBox 委托 */
    if (el.chartBox) {
      el.chartBox.addEventListener('change', (e) => {
        const sel = e.target.closest('[data-mcellsel]');
        if (!sel) return;
        const i = +sel.dataset.mcellsel;
        const arr = state.multiCells.slice();
        while (arr.length <= i) arr.push('');
        arr[i] = sel.value;
        // sanitizeCellSymbols 会剔空串/去重——落盘清单可能压缩，重灌让 UI 以落盘为准
        state.multiCells = window.Charts.sanitizeCellSymbols(arr);
        Store.set('multiCellsV1', state.multiCells);
        loadMultiCells();
      });
      el.chartBox.addEventListener('click', (e) => {
        if (e.target.closest('[data-chart-retry]')) {
          if (state.detail) openDetail(state.detail, { push: false });
          return;
        }
        const btn = e.target.closest('[data-mcpromo]');
        if (!btn) return;
        const c = (state.multiCharts || [])[+btn.dataset.mcpromo + 1];
        promoteCell(c ? c.sym : '');
      });
    }

    /* 对比标的菜单：active = 对比生效中（evtToggle 同款，syncCompareUi 管）、菜单开合不动它。
       候选复用东财 suggest（与顶栏搜索同源）；竞态守卫用本地代号（compareview 先例，
       不与顶栏 searchGen 互踩） */
    let cmpItems = [];
    let cmpSel = -1;
    let cmpSearchGen = 0;

    // 候选渲染：复用通用 .sr-item/.sr-empty 类（css/style.css 通用候选样式）
    function renderCmpResults(items, sel) {
      if (!el.kcmpResults) return;
      if (!items.length) {
        el.kcmpResults.innerHTML = '<div class="sr-empty">没有匹配的标的</div>';
        return;
      }
      el.kcmpResults.innerHTML = items.map((x, i) =>
        `<div class="sr-item${i === sel ? ' sel' : ''}" data-kci="${i}" role="option" aria-selected="${i === sel}">
          <span class="sr-name">${escapeHTML(x.name || x.code)}</span>
          <span class="sr-code num">${escapeHTML(x.code)}</span>
          <span class="sr-mkt">${escapeHTML(x.marketName || '')}</span>
        </div>`).join('');
    }

    async function doCmpSearch(kw) {
      if (!kw) { ++cmpSearchGen; cmpItems = []; cmpSel = -1; renderCmpResults([], -1); return; }
      const gen = ++cmpSearchGen;
      let list = [];
      try { list = await window.EastmoneySource.search(kw); } catch { list = []; }
      if (gen !== cmpSearchGen) return;   // 慢的旧响应不得覆盖新输入的结果
      cmpItems = list || [];
      cmpSel = -1;
      renderCmpResults(cmpItems, cmpSel);
    }
    const doCmpSearchDebounced = debounce(doCmpSearch, 240);

    // 选中候选 → 对比会话整体切换（照 pickSearch 的标的构型：EM:secid + tencent 反查）
    function pickCmpTarget(x) {
      // 无 secid 取不了 K 线：不做裸文本兜底，诚实提示（Enter 无选中项同此路径）
      if (!x || !x.secid) {
        if (el.kcmpStatus) el.kcmpStatus.textContent = '请从候选里选择一个标的';
        return;
      }
      const picked = {
        symbol: 'EM:' + x.secid, name: x.name, code: x.code,
        market: marketFromSecid(x.secid), secid: x.secid, tencent: tencentOfSecid(x.secid),
      };
      if (state.detail && picked.symbol === state.detail.symbol) {
        if (el.kcmpStatus) el.kcmpStatus.textContent = '与当前标的相同';
        return;
      }
      ++state.cmpSeq;
      state.cmpTarget = picked;
      if (el.kcmpMenu) el.kcmpMenu.hidden = true;
      if (el.kcmpInput) el.kcmpInput.value = '';
      cmpItems = [];
      cmpSel = -1;
      syncCompareUi('');
      applyCompareOverlay(state.chartGen);
    }

    if (el.kcmpToggle && el.kcmpMenu) {
      el.kcmpToggle.addEventListener('click', () => {
        const willOpen = el.kcmpMenu.hidden;
        setDetailMenu(el.kcmpToggle, willOpen);
        if (willOpen && el.kcmpInput) el.kcmpInput.focus();
      });
    }
    if (el.kcmpInput) {
      el.kcmpInput.addEventListener('input', (e) => doCmpSearchDebounced(e.target.value.trim()));
      el.kcmpInput.addEventListener('keydown', (e) => {
        const n = cmpItems.length;
        if (e.key === 'ArrowDown' && n) { cmpSel = (cmpSel + 1) % n; renderCmpResults(cmpItems, cmpSel); e.preventDefault(); return; }
        if (e.key === 'ArrowUp' && n) { cmpSel = (cmpSel - 1 + n) % n; renderCmpResults(cmpItems, cmpSel); e.preventDefault(); return; }
        if (e.key === 'Escape') {
          setDetailMenu(el.kcmpToggle, false);
          if (el.kcmpToggle) { try { el.kcmpToggle.focus(); } catch (err) { /* ignore */ } }
          return;
        }
        if (e.key !== 'Enter') return;
        e.preventDefault();
        // Enter 无选中项不放行：无 secid 取不了 K 线（compareview 的裸文本兜底在这里不适用）
        const pick = cmpSel >= 0 ? cmpItems[cmpSel] : null;
        if (!pick) {
          if (el.kcmpStatus) el.kcmpStatus.textContent = '请从候选里选择一个标的';
          return;
        }
        pickCmpTarget(pick);
      });
    }
    if (el.kcmpResults) {
      el.kcmpResults.addEventListener('click', (e) => {
        const row = e.target.closest('[data-kci]');
        if (!row) return;
        pickCmpTarget(cmpItems[+row.dataset.kci]);
      });
    }
    if (el.kcmpClear) {
      el.kcmpClear.addEventListener('click', () => {
        ++state.cmpSeq;               // 作废在途对比请求
        state.cmpTarget = null;
        if (state.chart && state.chart.setCompare) state.chart.setCompare(null);
        syncCompareUi('');
      });
    }

    // 勾选/改周期/改类型 → 立即应用并存 localStorage（周期 clamp 到 2~500）
    const applyMaLine = (i, patch) => {
      const lines = maCfgLines();
      if (!lines[i]) return;
      saveMaCfg(lines.map((l, k) => k === i ? Object.assign({}, l, patch) : l));
      renderMaMenu();
    };
    // 新增一条指标：默认 MA20（TV 里最常用的中长均线）
    const addMaLine = () => {
      const lines = maCfgLines();
      if (lines.length >= MA_MAX_LINES) return;
      saveMaCfg(lines.concat([{ type: 'ma', n: 20, on: true }]));
      renderMaMenu();
    };
    // 删除一条指标
    const delMaLine = (i) => {
      const lines = maCfgLines();
      if (!lines[i]) return;
      saveMaCfg(lines.filter((_, k) => k !== i));
      renderMaMenu();
    };
    // 副图上下重排：与相邻条目交换（≤3 条，重排即改渲染顺序）
    const movePane = (key, dir) => {
      const cur = maCfgPanes();
      const i = cur.findIndex(p => p.key === key);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= cur.length) return;
      const next = cur.slice();
      next[i] = cur[j]; next[j] = cur[i];
      saveMaCfg(maCfgLines(), next);
      renderMaMenu();
    };
    if (el.maAdd) el.maAdd.addEventListener('click', addMaLine);
    // 一键重置：回到默认指标配置（MA5/MA20/EMA26 + 成交量副图）。
    // 深拷贝后再存：lines 逐项浅拷贝、panes 逐条换新对象——MA_CFG_DEFAULT 同时是
    // state.detailMACfg 的初值来源，直接引用会让后续参数面板的写入污染默认值。
    // Store.set / setMAVisible / setPanes 由 saveMaCfg 一并完成
    if (el.maReset) el.maReset.addEventListener('click', () => {
      saveMaCfg(
        MA_CFG_DEFAULT.lines.map(l => Object.assign({}, l)),
        MA_CFG_DEFAULT.panes.map(p => ({ key: p.key, params: Object.assign({}, p.params) })),
      );
      renderMaMenu();
    });

    document.addEventListener('change', (e) => {
      // 副图勾选/取消（≤3 实例管理；上限由菜单禁用态表达，这里再兜一次底）
      const paneCb = e.target.closest('input[data-pane]');
      if (paneCb) {
        const key = paneCb.dataset.pane;
        const def = window.Panes && window.Panes.paneDef(key);
        const cur = maCfgPanes();
        const paneMax = (window.Panes && window.Panes.PANES_MAX) || 3;
        const exists = cur.some(p => p.key === key);
        if (!def || (paneCb.checked && (exists || cur.length >= paneMax)) || (!paneCb.checked && !exists)) {
          renderMaMenu();   // 状态对不上（脏键 / 重复 / 超限 / 重复取消）：回显真实清单，不静默吞
          return;
        }
        if (paneCb.checked) {
          // 新条目只带 def 默认参数（h 缺省由 sanitize 补 110）；同名旧条目已被
          // 上面的 some 拦住——取消勾选是整条移除，再勾回即全新条目
          const params = {};
          (def.params || []).forEach(p => { params[p.key] = p.def; });
          saveMaCfg(maCfgLines(), cur.concat([{ key, params }]));
        } else {
          saveMaCfg(maCfgLines(), cur.filter(p => p.key !== key));
        }
        renderMaMenu();
        return;
      }
      // 副图参数（RSI 周期 / MACD 快慢信号）：按 key 定位条目改 params，
      // 整条替换时 h 原样带回——改参数不能把已拖的高度重置回 110
      const pparam = e.target.closest('[data-paneparam]');
      if (pparam) {
        const [key, pkey] = pparam.dataset.paneparam.split(':');
        const cur = maCfgPanes();
        const entry = cur.find(p => p.key === key);
        if (!entry) { renderMaMenu(); return; }
        const params = Object.assign({}, entry.params);
        const def = window.Panes && window.Panes.paneDef(key);
        const pd = def && (def.params || []).find(x => x.key === pkey);
        let v = Math.round(+pparam.value);
        if (pd) v = Math.max(pd.min, Math.min(pd.max, v));
        params[pkey] = v;
        saveMaCfg(maCfgLines(), cur.map(p => p.key === key ? { key: p.key, params, h: p.h } : p));
        renderMaMenu();
        return;
      }
      const cb = e.target.closest('[data-maline]');
      if (cb) { applyMaLine(+cb.dataset.maline, { on: cb.checked }); return; }
      // 切换指标类型（MA / EMA / BOLL）：BOLL 占 3 个画线槽，槽位总数会变，
      // charts.js 的动态池会按需增删 series
      const mtype = e.target.closest('[data-matype]');
      if (mtype) { applyMaLine(+mtype.dataset.matype, { type: mtype.value }); return; }
      const num = e.target.closest('[data-man]');
      if (num) {
        const n = Math.max(2, Math.min(500, Math.round(+num.value || 5)));
        num.value = n;
        applyMaLine(+num.dataset.man, { n });
        return;
      }
      // 线宽（1/2/3 之外的值一律按 1 处理，与 charts.js slotStyles 同口径）
      const maw = e.target.closest('[data-maw]');
      if (maw) { applyMaLine(+maw.dataset.maw, { w: [1, 2, 3].includes(+maw.value) ? +maw.value : 1 }); }
    });
    // 删除一条主图指标（× 按钮）+ 取色色板（data-macolor）
    // 注：色板是 <i> 元素，不触发 change 事件，所以走 click 委托（方案里 change 分支的意图在此落地）
    document.addEventListener('click', (e) => {
      const del = e.target.closest('[data-madel]');
      if (del) { delMaLine(+del.dataset.madel); return; }
      // 副图上下重排与快速移除（首行无↑ / 末行无↓由菜单 disabled 表达）
      const pdel = e.target.closest('[data-panedel]');
      if (pdel) {
        const key = pdel.dataset.panedel;
        saveMaCfg(maCfgLines(), maCfgPanes().filter(p => p.key !== key));
        renderMaMenu();
        return;
      }
      const pup = e.target.closest('[data-paneup]');
      if (pup) { movePane(pup.dataset.paneup, -1); return; }
      const pdn = e.target.closest('[data-panedown]');
      if (pdn) { movePane(pdn.dataset.panedown, 1); return; }
      const sw = e.target.closest('[data-macolor]');
      if (sw) {
        const [li, k] = sw.dataset.macolor.split(':').map(Number);
        if (Number.isFinite(li) && Number.isFinite(k)) applyMaLine(li, { ci: k });
      }
    });

    // 席位档案返回：有本会话历史走浏览器后退（#tab= / #symbol= hash 会被还原），
    // 深链直达退回之前 tab：replaceState 替换当前条目，不再压入新历史（否则后退又弹回档案）
    if (el.actorBack) {
      el.actorBack.addEventListener('click', () => {
        if (state.pushed > 0) { history.back(); return; }
        const prev = state.prevView || 'all';
        leaveActor();
        if (!_lazyDone) { setView('market'); state.view = 'market'; state.tab = 'all'; syncNavDom(); }
        setTab(prev, { animate: false, push: false });
        try { history.replaceState(null, '', '#tab=' + (state.tab || prev)); } catch { /* file:// 忽略 */ }
      });
    }

    // K 线事件标记开关（全球事件 + 龙虎榜）
    if (el.evtToggle) {
      el.evtToggle.addEventListener('click', () => {
        state.chartEventsOn = !state.chartEventsOn;
        applyDetailEvents();
      });
    }

    // 画线工具（基础六件）：同 tool 再点退出（toggle），否则切换并同步图表模式
    document.querySelectorAll('[data-draw]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.drawTool = state.drawTool === btn.dataset.draw ? null : btn.dataset.draw;
        applyDrawTool();
      });
    });

    // 「隐藏全部画线」：取反并持久化（画线保留在 drawV1，再次点击显示）；
    // UI 与图表侧同步都收敛到 applyDrawTool
    if (el.drawHide) {
      el.drawHide.addEventListener('click', () => {
        state.drawHidden = !state.drawHidden;
        Store.set('drawHideV1', state.drawHidden);
        applyDrawTool();
      });
    }

    /* 移动端画线组折叠（ui-shell）：≤700px 时六件画线工具收进 #kDrawGroup，
       点「画线 ▾」才展开。桌面端按钮仍平铺、这个开关由 CSS 隐藏。
       六个 [data-draw] 始终在 DOM 里——键盘、aria 与 tokens/charts 测试都照常找得到。 */
    {
      const kMore = $('kToolbarMore');
      const kGroup = $('kDrawGroup');
      if (kMore && kGroup) {
        kMore.addEventListener('click', () => {
          const open = kGroup.classList.toggle('open');
          kMore.setAttribute('aria-expanded', String(open));
          kMore.textContent = open ? '画线 ▴' : '画线 ▾';
        });
      }
    }

    // 搜索
    el.searchInput.addEventListener('input', (e) => doSearch(e.target.value.trim()));
    el.searchInput.addEventListener('keydown', (e) => {
      if (state.tab === 'events' && state.eventsSub === 'news') return;
      const n = state.searchItems.length;
      if (e.key === 'ArrowDown' && n) {
        e.preventDefault();
        state.searchSel = (state.searchSel + 1) % n;
      } else if (e.key === 'ArrowUp' && n) {
        e.preventDefault();
        state.searchSel = (state.searchSel - 1 + n) % n;
      } else if (e.key === 'Enter') {
        // 250ms 防抖窗口内回车：state.searchItems 还是上一个词的结果，选了必错 → 先立即搜
        if (state.searchKw !== el.searchInput.value.trim()) { runSearch(el.searchInput.value.trim()); return; }
        pickSearch(state.searchSel >= 0 ? state.searchSel : 0);
        return;
      } else if (e.key === 'Escape') {
        hideSearch();
        // Esc 只关最上面那层：别让 document 上那个 Esc 分支顺手把铃铛下拉也关了
        e.stopPropagation();
        return;
      } else return;
      // 视觉选中态（.sel）保留，同时把选中状态写进 ARIA：
      // aria-activedescendant 指向当前项（焦点始终在输入框里），
      // aria-selected 标在选项上——读屏用户这才知道 ↑↓ 走到哪一条、回车会打开哪一个。
      el.searchResults.querySelectorAll('.sr-item').forEach((x, i) => {
        const on = i === state.searchSel;
        x.classList.toggle('sel', on);
        x.setAttribute('aria-selected', String(on));
      });
      if (state.searchSel >= 0) el.searchInput.setAttribute('aria-activedescendant', 'sr-opt-' + state.searchSel);
      else el.searchInput.removeAttribute('aria-activedescendant');
    });

    // 设置
    // S2：数据源健康度浮层——liveStat 原是纯显示 div，动态补齐可点语义
    //（role/tabindex/aria-haspopup/aria-expanded），键盘 Enter/Space 与鼠标等价。
    if (el.liveStat) {
      el.liveStat.setAttribute('role', 'button');
      el.liveStat.setAttribute('tabindex', '0');
      el.liveStat.setAttribute('aria-haspopup', 'dialog');
      el.liveStat.setAttribute('aria-expanded', 'false');
      el.liveStat.setAttribute('aria-controls', 'healthPanel');
      el.liveStat.addEventListener('click', toggleHealthPanel);
      el.liveStat.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
          e.preventDefault();
          toggleHealthPanel();
        }
      });
      // 点浮层外收起（对齐 alerts.js 的铃铛面板：点面板本体/触发器不收）
      document.addEventListener('click', (e) => {
        if (!healthPanel || healthPanel.hidden) return;
        if (e.target.closest && e.target.closest('#liveStat')) return;
        closeHealthPanel({ focus: false });   // 鼠标点外面：不抢焦点
      });
    }
    el.settingsBtn.addEventListener('click', openModal);
    const aiBtn = document.getElementById('aiCopilotBtn');
    if (aiBtn) aiBtn.addEventListener('click', () => { openAiDrawer(); });
    const detailAiBtn = document.getElementById('detailAiBtn');
    if (detailAiBtn) {
      detailAiBtn.addEventListener('click', () => {
        const t = state.detail;
        const prompt = t ? ('请结合当前 K 线与指标读数解读 ' + (t.name || t.code || t.symbol) + '（' + t.symbol + '）的盘面事实与风险点。') : '';
        openAiDrawer({ prompt, autoInterpret: true });
      });
    }
    if (el.detailGloss) {
      el.detailGloss.addEventListener('click', (e) => {
        if (!window.WikiDrawer || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
        const t = state.detail;
        if (!t) return;
        const href = el.detailGloss.getAttribute('href') || '';
        const tm = /#\/term\/([a-z0-9-]+)/i.exec(href);
        const ex = (window.Explain && typeof window.Explain.of === 'function') ? window.Explain.of(t) : null;
        const dispName = (el.detailName && el.detailName.textContent && el.detailName.textContent.trim() !== '—')
          ? el.detailName.textContent.trim()
          : (t.name || t.code || t.symbol);
        if (tm && typeof window.WikiDrawer.openTerm === 'function') {
          e.preventDefault();
          window.WikiDrawer.openTerm(tm[1].toLowerCase(), {
            title: dispName,
            lead: ex && ex.text ? ex.text : '',
            href,
            label: '在白话金融完整站打开 ↗',
          });
        } else if (typeof window.WikiDrawer.openNote === 'function') {
          e.preventDefault();
          window.WikiDrawer.openNote({
            title: dispName,
            lead: ex && ex.text ? ex.text : '当前标的的白话简介与常用指标速读。',
            href,
            label: '在白话金融完整站打开 ↗',
          });
        }
      });
    }
    el.settingsClose.addEventListener('click', closeModal);
    el.settingsModal.addEventListener('click', (e) => { if (e.target === el.settingsModal) closeModal(); });
    // Esc：只关最上面那一层。
    // 顺序：分享弹层 / 到价提醒弹层（各自有焦点陷阱，在捕获阶段就把 Esc 收走了）
    //      → 搜索下拉 → 铃铛下拉 → 设置弹层。
    // 之前这里只管设置弹层，铃铛下拉只能靠"点外面"关，键盘用户没辙。
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (el.alertModal && el.alertModal.classList.contains('active')) return;   // alerts.js 自己的陷阱处理
      if (el.searchResults.classList.contains('active')) { hideSearch(); return; }
      if (el.alertPanel && !el.alertPanel.hidden) {
        if (window.AlertCenter && window.AlertCenter.closePanel) window.AlertCenter.closePanel();
        return;
      }
      if (healthPanel && !healthPanel.hidden) { closeHealthPanel(); return; }   // S2：健康度浮层排在铃铛面板之后
      closeModal();
    });
    el.segUpdown.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      window.Store.settings.set({ updown: b.dataset.updown });
      onUpdownChanged();
    });
    el.segRefresh.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      window.Store.settings.set({ refresh: +b.dataset.refresh });
      applySettings();
      schedule('quotes', quotesTick, refreshMs);
      scheduleMood();   // 情绪页刷新间隔同步生效，否则要重开页面才变
      renderStatus();
    });
    el.segTheme.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || !b.dataset.theme) return;
      window.Store.settings.set({ theme: b.dataset.theme });   // 只有 nexus / daylight
      applySettings();
    });
    // 顶栏一键明暗模式切换
    if (el.themeToggle) {
      el.themeToggle.addEventListener('click', () => {
        if (window.AppNav && window.AppNav.toggleTheme) window.AppNav.toggleTheme();
      });
    }
    // 一键还原：模式/涨跌/刷新/降级/科普/板块顺序一起回出厂值（用户不用逐项找回来）
    if (el.settingsReset) {
      el.settingsReset.addEventListener('click', () => {
        window.Store.settings.set({ updown: 'red', refresh: 10, showDegraded: true, theme: DEFAULT_THEME, academy: true });
        window.Store.set('tabCfg', { order: [], hidden: window.TabScope ? window.TabScope.DEFAULT_HIDDEN.slice() : ['ussig'] });
        window.Store.set('homeLayoutV1', null);
        applySettings();
        applyTabCfg();
        if (window.HomeWidgets && typeof window.HomeWidgets.refreshConfig === 'function') window.HomeWidgets.refreshConfig();
        onUpdownChanged();
        if (state.view === 'detail' && state.detail) {
          syncDetailGloss(state.detail);
          mountDetailContext(state.detail);
        }
        schedule('quotes', quotesTick, refreshMs);
        scheduleMood();
        renderStatus();
        closeModal();   // 关掉弹层，让用户直接看到还原后的界面
      });
    }
    el.swDegraded.addEventListener('click', () => {
      const cur = window.Store.settings.get().showDegraded;
      window.Store.settings.set({ showDegraded: !cur });
      applySettings();
      if (state.view === 'market') renderCardWall(false);
      if (state.view === 'watch') renderWatchlist();
    });
    // 白话金融开关：顶栏入口、虚线解释、问号、Wiki 抽屉与详情页链接一起开关
    if (el.swAcademy) {
      el.swAcademy.addEventListener('click', () => {
        if (window.AcademyGate) {
          window.AcademyGate.toggle();
        } else {
          const cur = window.Store.settings.get().academy !== false;
          window.Store.settings.set({ academy: !cur });
          applySettings();
        }
        if (state.view === 'detail' && state.detail) {
          syncDetailGloss(state.detail);
          mountDetailContext(state.detail);
        }
      });
    }

    // 顶栏板块：显隐（复选框）与顺序（↑↓）
    if (el.tabCfg) {
      el.tabCfg.addEventListener('change', (e) => {
        const cb = e.target.closest('[data-tabcfg-hide]');
        if (!cb) return;
        const k = cb.dataset.tabcfgHide;
        const cur = tabCfg();
        const hidden = window.TabScope.toggleHidden(cur, k, CRYPTO_ON, OPTIONS_ON);
        saveTabCfg({ order: cur.order, hidden });
      });
      el.tabCfg.addEventListener('click', (e) => {
        const b = e.target.closest('[data-tabcfg-move]');
        if (!b) return;
        const k = b.dataset.tabcfgMove;
        const cur = tabCfg();
        const norm = window.TabScope.normalize(cur, CRYPTO_ON, OPTIONS_ON);
        const i = norm.order.indexOf(k);
        const j = i + (+b.dataset.dir);
        const map = NM();
        // 分组展示后，"和另一个一级的第一个子项换位"在界面上不可见——直接不响应
        if (!map || i < 0 || j < 0 || j >= norm.order.length) return;
        if (map.tabToPrimary(norm.order[j]) !== map.tabToPrimary(k)) return;
        const order = window.TabScope.move(norm.order, k, +b.dataset.dir);
        saveTabCfg({ order, hidden: cur.hidden });
      });
    }

    // 窗口尺寸变化 → 热力图重排 + 走势线重画（rAF 节流）
    // 走势线也要重画：hero 四条线走对齐模式（同一 x = 同一天），
    // 窗口变宽变窄后画布宽度变了，不重画的话四格的横坐标就不再对应同一天。
    let rz = 0;
    window.addEventListener('resize', () => {
      if (rz) return;
      rz = requestAnimationFrame(() => {
        rz = 0;
        if (state.heat && isOn(el.heatSection)) drawHeat();
        if (el.heroStrip) hydrateSparks(el.heroStrip);
      });
    });
  }

  /* ==================== 启动 ==================== */

  /* 开屏（splash）2026-09-15 整体移除：进度条 + 里程碑文案属于落地页语法，
     对数据终端只是把首屏数据推迟 0.6~2.6s。现在 .sk 骨架直接可见，行情到位即渲染。
     相关 DOM（#splash / #spFill / #spStatus）、CSS（.sp-* / .splash-on）与内联脚本同步删除。 */

  /* 「点开才可见」的面板装配：依赖懒加载包（bundle-lazy.js）里的模块。
     只有包到齐才执行一次；首次加载失败、重试成功后由 _onLazyReady 再次触发，
     所以一次随机网络失败不会让详情/基金/持仓/提醒/事件面板永久失效。 */
  function mountLazyPanels() {
    if (_lazyMounted || !_lazyDone) return;
    _lazyMounted = true;

    // 懒加载包到齐后立刻再同步一次白话金融开关（确保 AcademyGate 与 GlossTip 状态一致）
    if (window.AcademyGate) window.AcademyGate.apply(window.Store.settings.get().academy !== false);

    // 分享卡片（pmshare.js，懒加载）
    if (window.PMShare) {
      window.PMShare.mount({
        getEvent: (id) => (state.pmEvents || []).find(e => e.id === id) || null,
      });
    }

    // 产业链 163 只标的的空闲预取（依赖 data/industry-chains.js，故排在懒加载之后）
    const idle = window.requestIdleCallback || function (f) { return setTimeout(f, 1500); };
    idle(function () { loadChainQuotes().then(renderChains).catch(function () {}); });

    // 基金对比：把节点交给视图模块（它自己绑定控件、自己取数）。
    // 不在这里预取：这页一次要拉 6 条十几年长历史，进页面才拉（onEnter 首次触发）。
    if (window.CompareView) {
      window.CompareView.mount({
        wrap: el.cmpBar, input: el.cmpInput, results: el.cmpResults, add: el.cmpAdd,
        status: el.cmpStatus, retry: el.cmpRetry, presets: el.cmpPresets,
        chips: el.cmpChips, chipsSub: el.cmpChipsSub, sub: el.cmpSub,
        start: el.cmpStart, end: el.cmpEnd, quick: el.cmpQuick,
        log: el.cmpLog, normHint: el.cmpNormHint,
        chartBox: el.cmpChartBox, chart: el.cmpChart, legend: el.cmpLegend,
        metrics: el.cmpMetrics, metricsSub: el.cmpMetricsSub,
        yearly: el.cmpYearly, corr: el.cmpCorr, note: el.cmpNote,
      }, {
        openDetail,
        tencentOfSecid,
      });
    }

    // 基金画像与持仓子面板：自持 DOM，默认进入时自动载入 510300
    if (window.FundProfile) {
      window.FundProfile.mount(el.fundProfilePane, {
        openDetail,
        marketOfSecid: window.EastmoneySource.marketOfSecid,
        tencentOfSecid,
        openCompare: (code) => {
          setCmpMode('compare');
          if (el.cmpInput) el.cmpInput.value = code;
          if (el.cmpAdd) el.cmpAdd.click();
        },
      });
    }

    // 投资风格测评子面板：6 道题 → 品类清单（纯逻辑，无网络）。
    // 点推荐项直接进已有的基金画像面板看真实档案（档案/净值/排名/规模/持仓）。
    if (window.FundQuiz) {
      window.FundQuiz.mount(el.fundQuizPane, {
        openFund: (code) => {
          setCmpMode('profile');
          if (window.FundProfile) window.FundProfile.open(code);
        },
      });
    }

    // 情绪归因 & 宏观压力推演：零新增请求，读已算好的 state.breadth 与已轮询 state.quotes
    if (window.MacroLabView) {
      window.MacroLabView.mount({
        root: el.macroLab,
        getBreadth: () => state.breadth,
        getQuotes: () => state.quotes,
      });
    }

    // 宏观策略面板：零新增请求，读已轮询 universe 行情（含扩容后的国债期限点）
    if (window.MacroView) {
      window.MacroView.mount(el.macroStrategy, {
        getQuote: (sym) => state.quotes.get(sym) || state.watchQuotes.get(sym) || null,
        openDetail,
        targetFromSymbol,
      });
    }

    // 首页 12 栅格 DIY 小组件工作台（事件流指挥台 / 价格行为盘面 / 宏观全局 / 经典总览）
    if (window.HomeWidgets && window.HomeLayout) {
      window.HomeWidgets.mount(
        { bar: el.homeBar, board: el.homeBoard, diy: el.homeDiyCfg },
        {
          getLayout: () => window.Store.get('homeLayoutV1', null),
          saveLayout: (cfg) => window.Store.set('homeLayoutV1', cfg),
          getQuote: (sym) => state.quotes.get(sym) || state.watchQuotes.get(sym) || null,
          getGlobeQuote: (sym) => {
            if (!state.globeQuotes) return null;
            const sec = String(sym || '').replace(/^EM:/, '');
            return state.globeQuotes.get(sec) || state.globeQuotes.get(sym) || null;
          },
          getEvents: () => state.events || [],
          loadEvents: () => { if (window.EventsSource) loadEvents().catch(() => {}); },
          getNews: () => state.news || [],
          loadNews: () => { if (window.NewsSource) loadNews().catch(() => {}); },
          getNewsPrefs: () => window.Store.get('newsPrefsV1', null),
          saveNewsPrefs: (cfg) => {
            window.Store.set('newsPrefsV1', cfg);
            if (window.Bus) window.Bus.emit('newsPrefs', cfg);
          },
          cryptoOn: () => CRYPTO_ON,
          getPm: () => state.pmEvents || [],
          loadPm: () => { if (window.PmSource) loadPmMarkets().catch(() => {}); },
          getMarketItems: (mkt) => (state.heatItems && state.heatItems[mkt]) || [],
          loadMarketItems: (mkt) => {
            const fn = mkt === 'hk' ? ensureHKRows : mkt === 'us' ? ensureUSRows : loadHeatCN;
            return Promise.resolve(fn()).then(() => {
              if (window.HomeWidgets) window.HomeWidgets.patch();
            }).catch(() => {});
          },
          getWatchlist: () => (window.Store && window.Store.watchlist ? window.Store.watchlist.all() : []),
          klineFor: (t, period) => {
            if (!t) return Promise.resolve([]);
            const enriched = t.tencent || t.secid ? t : (targetFromHashSymbol(t.symbol) || t);
            if (enriched.market === 'crypto' && window.BinanceSource) {
              const iv = period === 'week' ? '1w' : period === 'm5' ? '5m' : '1d';
              return window.BinanceSource.getKline(enriched.binance || enriched.code || enriched.symbol, iv, 160);
            }
            return klineFor(enriched, period);
          },
          loadMapVendors,
          openDetail,
          setTab,
          openEventsSub: (sub) => {
            state.eventsSub = sub;
            setTab('events');
            const btn = document.querySelector(`[data-evsub="${sub}"]`);
            if (btn) btn.click();
          },
          openSettingsDiy: () => {
            if (el.settingsBtn) el.settingsBtn.click();
            setTimeout(() => {
              if (el.homeDiyCfg && el.homeDiyCfg.scrollIntoView) el.homeDiyCfg.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 60);
          },
          drawHeat,
          ensureSparks,
        }
      );
      if (state.tab === 'all') {
        syncZones();
        window.HomeWidgets.enterHome();
      }
    }

    // 持仓跟踪：本机记账 + 实时盈亏；行情走统一 getQuote（轮询全集 + 自选/持仓补抓）
    if (window.PortfolioView) {
      window.PortfolioView.mount(el.portRoot, {
        getQuote: (sym) => state.quotes.get(sym) || state.watchQuotes.get(sym) || null,
        openDetail,
        targetFromSymbol,
        search: window.EastmoneySource ? window.EastmoneySource.search : null,
        marketOfSecid: window.EastmoneySource.marketOfSecid,
        tencentOfSecid,
        // 记完账立刻补抓并原地重绘：不等下一个轮询 tick（否则新行要 -- 最长 10s）
        onHoldingsChanged: () => fetchWatchQuotes().then(() => {
          if (state.view === 'portfolio' && window.PortfolioView) window.PortfolioView.patch();
        }),
      });
    }

    // 到价提醒：节点与依赖交给视图模块（规则存 Store.alerts，tick 里判定）
    if (window.AlertCenter) {
      window.AlertCenter.mount({
        bell: el.alertBell, panel: el.alertPanel, badge: el.alertBadge,
        perm: el.alertPerm, list: el.alertList, hint: el.alertHint,
        modal: el.alertModal, target: el.alertModalTarget, dir: el.alertDir,
        price: el.alertPrice, note: el.alertNote,
        cancel: el.alertCancel, save: el.alertSave, detailBtn: el.alertDetailBtn,
        toastRoot: document.body,
      }, { findQuote, openDetail, targetFromSymbol, getDetail: () => state.detail });
    }

    // 全球事件 / 龙虎榜 / 13F：数据体积大（龙虎榜 ~470KB、13F ~57KB、事件 ~42KB），
    // 延后 2.5s 再后台预取，避免和首屏行情抢带宽（本地瀑布实测它们原本在 288ms 同时开跑）。
    // 对应 tab / 详情打开时另有按需加载兜底，不影响功能。
    setTimeout(function () {
      loadEvents().catch(() => { /* 无数据时 UI 显示"采集任务未运行" */ });
      loadLhb().catch(() => { /* 同上 */ });
      loadBrk().catch(() => { /* 13F 静态 JSON 不可用时资金页显示诚实空态 */ });
    }, 2500);
  }

  async function manualRefreshAll() {
    const btn = el.manualRefresh;
    if (btn) btn.classList.add('is-busy');
    try {
      if (window.EastmoneySource && typeof window.EastmoneySource.resetCircuit === 'function') {
        window.EastmoneySource.resetCircuit();
      }
      if (window.PROXY === '/proxy') {
        await fetch('/_desktop/clear-cache', { method: 'POST' }).catch(() => {});
      }
      const jobs = [quotesTick(), loadGlobe()];
      if (state.view === 'chain') jobs.push(loadChainQuotes().then(renderChains), loadBoards());
      if (state.tab === 'fxmacro') jobs.push(loadMacro());
      if (state.view === 'option' && OPTIONS_ON) jobs.push(loadOptionChain());
      if (state.view === 'events') {
        if (state.eventsSub === 'news') jobs.push(loadNews());
        else if (state.eventsSub === 'pm') jobs.push(loadPmMarkets());
        else jobs.push(loadEvents());
      }
      if (state.view === 'market' && state.tab === 'cn') jobs.push(loadHeatCN().then(() => { drawHeat(); return loadMood(); }), loadLhb());
      if (state.view === 'market' && state.tab === 'hk') jobs.push(loadSouthbound().then(renderSouthbound));
      if (state.view === 'ussig') window.Bus.emit('ussig:reload');
      if (state.view === 'detail' && state.detail) jobs.push(refreshDetailQuote(), loadDetailChart());
      await Promise.allSettled(jobs);
      renderStatus();
    } finally {
      if (btn) btn.classList.remove('is-busy');
    }
  }

  async function syncDesktopSnapshots() {
    const btn = el.syncSnapshotsBtn;
    const st = el.syncSnapshotsStatus;
    if (!btn) return;
    btn.disabled = true;
    if (st) st.textContent = '同步中…';
    try {
      const r = await fetch('/_desktop/refresh-snapshots', { method: 'POST' });
      const j = await r.json();
      const list = (j && j.results) || [];
      const okN = list.filter(x => x.ok).length;
      if (st) st.textContent = okN ? `已同步 ${okN}/${list.length} 份快照` : '同步失败（请检查网络/代理）';
      if (okN) {
        state.usSigMap = null;
        usSigInflight = null;
        ensureUsSigMap().catch(() => {});
        window.Bus.emit('ussig:reload');
        if (state.view === 'events') loadEvents().catch(() => {});
      }
    } catch {
      if (st) st.textContent = '当前环境不支持本地快照同步';
    } finally {
      btn.disabled = false;
    }
  }

  async function init() {
    // 桌面版（desktop.html）复用 bundle.js 的全局数据/图表内核，但不含完整站 DOM：直接早退避免报错
    if (!document.getElementById('cardWall') || !document.getElementById('tabs')) return;
    DOM_IDS.forEach(id => { el[id] = $(id); });
    if (el.manualRefresh) el.manualRefresh.addEventListener('click', manualRefreshAll);
    window.addEventListener('ofl:refresh', manualRefreshAll);
    // 本地/桌面代理模式下启用「刷新数据快照」行；纯静态托管自动隐藏
    if (el.syncSnapshotsBtn) {
      const row = el.syncSnapshotsBtn.closest('.setting-row');
      if (window.PROXY === '/proxy') {
        if (row) row.hidden = false;
        el.syncSnapshotsBtn.addEventListener('click', syncDesktopSnapshots);
      } else if (row) {
        row.hidden = true;
      }
    }
    if (window.OpenFinDesktop && window.OpenFinDesktop.isDesktop) {
      document.documentElement.classList.add('ofl-electron');
      const dtLink = document.querySelector('a.topbar-link[href="desktop.html"]');
      if (dtLink) { dtLink.textContent = '多栏看盘'; dtLink.title = '切换到多栏看盘工作台（Ctrl+Shift+2）'; }
    }
    // Wave 1：老数据迁移先行——us-signals 早期写入的裸 AAPL 自选在这里统一成
    // usAAPL（幂等去重）。必须赶在任何 watchlist 读取/渲染之前。
    try {
      const mig = window.U && window.U.migrateWatchlist ? window.U.migrateWatchlist(window.Store.watchlist.all()) : null;
      if (mig && mig.changed) window.Store.set('watchlist', mig.list);
    } catch (e) { /* 迁移失败不阻断启动，行为退回旧状 */ }
    bindHashNav();
    applySettings();
    // 顶栏板块按用户配置重排/隐藏：必须在 renderFromHash 之前——
    // 否则深链指向一个被隐藏的板块时，hash 解析完才发现那个 tab 根本不在顶栏里。
    applyTabCfg();
    watchShellMetrics();   // 顶栏真实高度（窄屏两行）写进 CSS 变量，二级条/跑马条读它
    // 全站 tablist 的 roving tabindex：同一时刻每个 tablist 里只有一个 tab 在 Tab 序里
    syncAllRovingTabs();
    initReveal();
    bindEvents();
    renderStatus();
    fetch('assets/logo-map.json')
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (!j) return;
        setLogoMap(j);
        if (state.heat && typeof state.heat.redraw === 'function') state.heat.redraw();
        if (state.view === 'detail' && state.detail && el.detailLogo) {
          const lhtml = logoImg(state.detail, 'detail-logo-img');
          el.detailLogo.innerHTML = lhtml;
          el.detailLogo.hidden = !lhtml;
        }
      })
      .catch(() => { /* 映射缺失时优雅无图标 */ });
    // 触屏/无悬停设备上"滚轮/右键"全是错词，且复位入口要默认可见
    //（否则触屏用户可能永远找不到复位）；坐标仍由 onViewportChange 维护
    const touchLike = window.matchMedia('(pointer: coarse), (hover: none)').matches;
    if (el.heatHint && touchLike) {
      el.heatHint.textContent = '单指拖动 · 双指缩放 · 长按查看 · 点「复位」回初始视图 · 也可切「表格视图」';
    }
    if (el.heatReset && touchLike) el.heatReset.hidden = false;

    /* v3.3 首屏提速①：缓存优先。
       老访客上一次的行情就在 localStorage 里，先把它们铺上去（带 cache 角标），
       网络那一轮回来再原地刷新——"打开就是空的、等两秒才出数"是最刺眼的那种慢。 */
    try {
      fillFromCache(TENCENT_SYMS);
      fillFromCache(window.EM_UNIVERSE.map(x => x.symbol));
      if (state.quotes.size) { renderTape(); renderHero(); renderCardWall(); }
    } catch (e) { /* 缓存坏了就退回骨架 */ }

    /* v3.3：hero 也要骨架。'all' 页的指数表已删，数据没到时首屏只剩标题 + 空框，
       看起来像"页面坏了"而不是"正在加载"。这里先把 4 格的位置占住。 */
    if (el.heroStrip && !el.heroStrip.children.length) {
      el.heroStrip.innerHTML = '<div class="hero-cell"><div class="sk sk-hero-a"></div><div class="sk sk-hero-b"></div><div class="sk sk-hero-c"></div></div>'.repeat(4);
    }

    // 首屏骨架：数据到达前先给结构（opacity 呼吸），不白屏
    el.cardWall.innerHTML = '<div class="section"><div class="card-grid">' +
      '<div class="sk sk-card"></div>'.repeat(8) + '</div></div>';

    /* v3.4 首屏提速⑤：懒加载包在这里就开始下载——和行情请求并行，
       等它到齐的位置在首屏渲染之后（见下面的 continuation）。
       _onLazyReady：加载成功即装配面板（涵盖首次失败后重试成功的路径）。 */
    _onLazyReady = mountLazyPanels;
    const lazyReady = loadLazyBundle();

    /* 分区栏与分享卡片都不依赖行情，必须排在 await fetchAllQuotes() 之前：
       行情源不通时这个 await 会一直挂着，挂在它后面的初始化永远跑不到，
       结果是"数据没来连分区都没有"——分层反倒成了数据加载的附属品。
       同样地，分享卡片只需要事件数据，取不到时安静返回即可。 */
    syncZones();
    /* 分享卡片（pmshare.js）已切到懒加载包，mount 挪到下面的 continuation 里。 */

    // 首屏只等行情（47 标的，数百毫秒级）；全市场热力图（56 页并发）走后台加载——
    // 它曾把首屏阻塞 1-3 秒，是"打开变慢"的主因。到位后补画热力图并计算市场宽度。
    /* v3.3 首屏提速②：全球指数条与热力图都在后台并发，不再排在行情 await 之后。 */
    void loadGlobe();
    const heatBg = loadHeatCN().then(() => {
      drawHeat();
      return loadMood();   // 市场宽度/情绪历史/加密宽度一并在后台算好
    }).catch(() => {});
    /* v3.3 首屏提速③：最多等 3.5s。
       原来直接 await fetchAllQuotes()，只要有一个源挂住（实测 10s 超时），
       整屏就一直是骨架。现在到点先渲染已到的数据，晚到的由后续轮询补上。 */
    await Promise.race([fetchAllQuotes(), new Promise(function (r) { setTimeout(r, 3500); })]);
    renderTape();
    renderHero();
    renderCardWall();
    // 「全部」是默认 tab，而 setTab 对"已在的 tab"会早退（首屏就是 all 时那个分支根本不跑），
    // 所以首屏专属的两块（我的自选 / 全球涨跌概览）与走势线必须在 init 里自己来一遍
    if (state.tab === 'all') {
      renderHomeWatch();
      ensureSparks();
    }
    // 数据到位后再算一次分区：此时自选块等才解开，可用分区可能变了
    syncZones();
    // 图例：色块颜色取自 treemap 的涨/跌色（跟皮肤、红绿模式走），要先画出来
    renderHeatLegend();
    renderStatus();
    drawHeat();
    void heatBg;

    // 新闻/研报不再启动即抓：首次进入对应 tab 时懒加载（setTab 分支），避免白跑请求
    // 首屏就把产业链渲染好，切到该 tab 时不会先看到空白
    /* v3.3 首屏提速④：产业链要拉 163 只标的，原来在首屏就和 47 只主标的抢带宽。
       改成空闲时预取（不抢首屏），进「洞察」tab 时若还没数据立刻补。 */
    if (CRYPTO_ON) loadHeatCrypto();

    /* ===== 首屏渲染完成：等懒加载包，再装配「点开才可见」的面板 =====
       走到这里用户已经看到行情了。详情图表 / 基金对比与画像 / 持仓 / 到价提醒 /
       事件与预测 / 产业链 / 科普层，它们的代码在 js/bundle-lazy.js 里，
       与行情请求并行下载，这里只等它到齐。 */
    try { await lazyReady; } catch (e) {
      console.warn('[OpenFinLens] 懒加载包首次加载未就绪，4s 后自动重试（面板模块随后补齐）', e);
    }
    mountLazyPanels();
    if (!_lazyDone) {
      /* 首访网络抖动：4s 后后台重试一次；再失败就等下一次交互（whenLazy / openDetail）重试 */
      setTimeout(function () { loadLazyBundle().catch(function () { /* 静默：守卫兜底 */ }); }, 4000);
    }
    startScheduler();
    // 自检区也走 setTimeout 链（禁令 3：不许用 setInterval）
    setTimeout(renderSelfTest, 1500);
    schedule('selftest', async () => { renderSelfTest(); }, 15000);

    // Wave 1（Gemini 创新 1：自选栏信号雷达）：异步懒拉 us-signals，命中信号的美股
    // 在自选行上挂轻量数据属性（样式 Wave 2 美化）。绝不阻塞首屏；10 分钟自刷新，
    // 数据到了且正看着自选页就重放一遍行。
    // us-signals.json 约 446KB：延后 2.5s 再拉（首屏行情优先）；进入美股信号 Tab/打开 ⌘K
    // 时会通过同一个去重加载口立刻发起，不会重复下载。
    setTimeout(function () {
      ensureUsSigMap().then(() => {
        if (state.view === 'watch') renderWatchlist(true);
      }).catch(() => { /* us-signals 未部署时自选保持无角标，不重试轰炸 */ });
    }, 2500);

    // 深链还原：带 #tab= / #symbol= 打开时直达对应视图（此时数据调度已起，详情会自行拉数）
    // 默认指标配置 MA_CFG_DEFAULT 定义在模块作用域（state 之前）——
    // 它同时是 state.detailMACfg 的初值，init 里只负责用 localStorage 的存量配置覆盖它。
    const storedCfg = window.Store.get('maCfg', null);
    if (storedCfg && Array.isArray(storedCfg.lines) && storedCfg.lines.length) {
      // 副图清单迁移（2026-11-01 单选 pane → ≤3 实例 panes）：读写两侧都过
      // sanitizePaneList——旧 localStorage 一次读取自动升级（pane 包一层 [pane]），
      // 脏键 / 超限 / 非法高度进不了 state，更进不了渲染
      const san = (window.Panes && typeof window.Panes.sanitizePaneList === 'function')
        ? window.Panes.sanitizePaneList
        : (x) => (Array.isArray(x) ? x : []);
      state.detailMACfg = {
        lines: storedCfg.lines,
        panes: Array.isArray(storedCfg.panes) ? san(storedCfg.panes)
          : (storedCfg.pane && storedCfg.pane.key) ? san([storedCfg.pane])
          : san(MA_CFG_DEFAULT.panes),
      };
    } else {
      // 默认配置深拷贝：MA_CFG_DEFAULT 同时是 state.detailMACfg 的初值来源，
      // 直接引用会让参数面板的写入污染默认值（maReset 注释同款理由）
      state.detailMACfg = {
        lines: MA_CFG_DEFAULT.lines.map(l => Object.assign({}, l)),
        panes: MA_CFG_DEFAULT.panes.map(p => ({ key: p.key, params: Object.assign({}, p.params) })),
      };
    }
    state.breadthHist = window.Store.get('breadthHist', []);
    if (location.hash && location.hash !== '#') renderFromHash();
  }

  // 「这是什么」悬停层要用的最小查询接口：只读元数据，不碰行情、不发请求
  function marketOfSecid(secid) {
    const s = String(secid || '');
    if (/^(1|0)\./.test(s)) {
      // A 股：这几个代码是指数，其余是个股
      if (/^(1\.000001|0\.399001|0\.399006|1\.000688)$/.test(s)) return 'index';
      return 'cn';
    }
    if (/^116\./.test(s)) return 'hk';
    if (/^(105|106|107)\./.test(s)) return 'us';
    if (/^100\./.test(s)) return 'index';
    if (/^(101|102|103)\./.test(s)) return 'commodity';
    if (/^171\./.test(s)) return 'macro';
    if (/^119\./.test(s)) return 'fx';
    return 'other';
  }

  window.OpenFinMeta = {
    of(symbol) {
      if (!symbol) return null;
      const q = state.quotes.get(symbol);
      if (q) {
        return { symbol, market: q.market || q.group || '', name: q.name || '', code: q.code || symbol };
      }
      // 全球指数卡片（日经/DAX/富时…）：存的是 'EM:100.N225' 形态，行情在 globeQuotes
      if (symbol.indexOf('EM:') === 0) {
        const g = state.globeQuotes && state.globeQuotes.get(symbol.slice(3));
        if (g) return { symbol, market: 'index', name: g.name || '', code: g.code || '' };
      }
      const mv = state.moversRows && state.moversRows.get(symbol);
      if (mv) {
        return { symbol, market: marketOfSecid(mv.secid), name: mv.name || '', code: mv.code || '' };
      }
      const m = LABELS.get(symbol);
      if (m) {
        return { symbol, market: m.market || m.group || '', name: m.name || m.label || '', code: m.code || symbol };
      }
      return null;
    },
    marketOfSecid,
  };

  /* ==================== 外壳命令入口（js/ui/command.js 消费） ====================
     UI v2 的 ⌘K 命令面板要「通过已有入口执行动作」，而不是自己重写一套状态机。
     这里只把导航/模式/刷新/快照这几件事的既有实现暴露成一个小而稳的接口：
       setTab(tab)          等价于点一下对应 tab（内部走 setTab，深链与别名规则一致）
       navToPrimary(p)      等价于点一级（回到该一级上次的子项）
       openIndicator(name)  打开指标菜单；给了 name 就顺手勾上那条
       setTheme / toggleTheme  两个模式之间切换（写 Store + applySettings，持久化）
       refresh()            立刻抓一轮行情（等同等到下一个轮询 tick）
       exportSnapshot()     导出 JSON 快照（设置/自选/情绪历史/当前视图）
       searchSymbols(kw)    复用页面已有的东财搜索（代码/中文名/拼音）
       openSymbol(item)     按搜索结果打开详情（复用 targetFromHashSymbol）
       getState()           当前 tab / 一级 / 模式，供面板显示与分组
     只暴露这些，不要在这里堆业务逻辑——否则命令面板会变成第二个 app.js。 */
  function openIndicator(name) {
    const menu = el.maMenu;
    if (!menu || !el.maToggle) return false;
    if (menu.hidden) el.maToggle.click();   // 复用真实入口：回显当前配置 + 切展开态
    const want = String(name || '').trim().toLowerCase();
    if (!want) return true;
    const pane = menu.querySelector('input[data-pane="' + want + '"]');
    if (pane) {
      if (!pane.checked) { pane.checked = true; pane.dispatchEvent(new Event('change', { bubbles: true })); }
      return true;
    }
    // MA 行没有 name 属性：按行内下拉的文字找（"MA5" / "RSI" / "MACD"…）
    const line = Array.prototype.slice.call(menu.querySelectorAll('[data-maline]')).find(cb => {
      const row = cb.closest('.ma-line-row');
      return !!row && row.textContent.toLowerCase().indexOf(want) >= 0;
    });
    if (line && !line.checked) { line.checked = true; line.dispatchEvent(new Event('change', { bubbles: true })); }
    return true;   // 名字不认识也至少把菜单打开了（不是静默失败）
  }

  function liveSnapshot(opts) {
    if (!window.ScreenSnapshot) return null;
    const map = NM();
    let macroLive = null;
    try {
      const mc = Cache && Cache.raw ? Cache.raw('macroCnUsV1') : null;
      if (mc && mc.val) macroLive = mc.val;
    } catch { macroLive = null; }
    return window.ScreenSnapshot.capture({
      tab: state.tab,
      primary: map ? map.tabToPrimary(state.tab) : 'market',
      view: state.view,
      zone: state.zone,
      eventsSub: state.eventsSub,
      theme: document.documentElement.dataset.theme || DEFAULT_THEME,
      updown: document.body.dataset.updown || 'red',
      quotes: state.quotes,
      breadth: state.breadth,
      detail: state.view === 'detail' ? state.detail : null,
      detailPeriod: state.detailPeriod,
      detailMACfg: state.detailMACfg,
      detailBars: state.detailBars,
      news: state.news,
      macroLive,
    }, opts);
  }

  function syncLiveView() {
    if (!window.ScreenSnapshot) return;
    const snap = liveSnapshot({ includeUser: true });
    if (snap) window.ScreenSnapshot.syncToLocal(snap);
    if (window.AiDrawer && window.AiDrawer.refreshContext) window.AiDrawer.refreshContext();
  }

  async function openAiDrawer(opts) {
    try { await lazyReady; } catch { /* 懒加载失败时按守卫降级 */ }
    if (!window.AiDrawer) return false;
    window.AiDrawer.open(opts || {});
    return true;
  }

  window.AppNav = {
    setTab(tab, opts) { if (typeof tab === 'string' && tab) setTab(tab, opts); return state.tab; },
    navToPrimary(p) { if (typeof p === 'string' && p) navToPrimary(p); return state.tab; },
    openIndicator(name) { return openIndicator(name); },
    getLiveSnapshot(opts) { return liveSnapshot(opts); },
    captureChartImage() {
      if (!window.ScreenSnapshot || state.view !== 'detail') return null;
      return window.ScreenSnapshot.captureChartImage(el.klineChart);
    },
    openAiDrawer(opts) { return openAiDrawer(opts); },
    setTheme(mode) {
      const t = THEMES.indexOf(mode) >= 0 ? mode : DEFAULT_THEME;
      window.Store.settings.set({ theme: t });
      applySettings();
      return t;
    },
    toggleTheme() {
      const cur = document.documentElement.dataset.theme === 'daylight' ? 'daylight' : 'nexus';
      return this.setTheme(cur === 'nexus' ? 'daylight' : 'nexus');
    },
    refresh() { quotesTick(); renderStatus(); return true; },
    exportSnapshot() {
      const map = NM();
      try {
        const snap = {
          app: 'OpenFinLens',
          exportedAt: new Date().toISOString(),
          mode: document.documentElement.dataset.theme || DEFAULT_THEME,
          updown: document.body.dataset.updown || 'red',
          tab: state.tab,
          primary: map ? map.tabToPrimary(state.tab) : null,
          hash: location.hash || '',
          settings: window.Store.settings.get(),
          tabCfg: tabCfg(),
          watchlist: window.Store.watchlist.all(),
          breadthHist: (state.breadthHist || []).slice(-30),
        };
        const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'openfinlens-snapshot-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        return true;
      } catch (e) { return false; }
    },
    searchSymbols(kw) {
      if (!kw || !window.EastmoneySource || !window.EastmoneySource.search) return Promise.resolve([]);
      return Promise.resolve(window.EastmoneySource.search(kw))
        .then(list => (Array.isArray(list) ? list : []))
        .catch(() => []);   // 离线/被墙：命令面板退回本地词典，不弹错
    },
    openSymbol(item) {
      if (!item) return false;
      const sym = item.symbol || (item.secid ? 'EM:' + item.secid : '');
      if (!sym) return false;
      const t = targetFromHashSymbol(sym);
      // 搜索结果的 name/code 比 hash 推断更准（EM:1.600519 推断出来只是数字）
      if (item.name) t.name = item.name;
      if (item.code) t.code = item.code;
      openDetail(t);
      return true;
    },
    getState() {
      const map = NM();
      return {
        tab: state.tab,
        primary: map ? map.tabToPrimary(state.tab) : null,
        theme: document.documentElement.dataset.theme || DEFAULT_THEME,
        refresh: window.Store.settings.get().refresh,
      };
    },
  };

  /* 跨面板事件入口：必须在任何 await/懒加载之前注册——美股信号表（us-signals.js 在
     主包内）可能先于首屏行情/懒加载包就绪就能点，晚注册会让点击直接掉进黑洞。 */
  window.Bus.on('symbol:open', function (t) { openDetail(t); });
  window.Bus.on('chart:event', renderChartEventCard);
  window.Bus.on('chart:event-hover', renderChartEventTip);
  window.Bus.on('newsPrefs', function () { renderNewsCfgPanel(); renderNews(); });
  window.Bus.on('watchlist', function () { if (state.news.length) renderNews(); });
  document.addEventListener('submit', function (e) {
    const tagForm = e.target.closest('[data-evncaddtag-form]');
    if (tagForm) {
      e.preventDefault();
      const inp = tagForm.querySelector('.nc-inp');
      const kw = inp ? inp.value.trim().slice(0, 20) : '';
      if (!kw) return;
      const p = getNewsPrefs();
      if (!p.customTags.some(x => x.toLowerCase() === kw.toLowerCase())) p.customTags.push(kw);
      p.mode = 'my';
      saveNewsPrefs(p);
      return;
    }
    const muteForm = e.target.closest('[data-evncaddmute-form]');
    if (muteForm) {
      e.preventDefault();
      const inp = muteForm.querySelector('.nc-inp');
      const kw = inp ? inp.value.trim().slice(0, 20) : '';
      if (!kw) return;
      const p = getNewsPrefs();
      if (!p.mutes.some(x => x.toLowerCase() === kw.toLowerCase())) p.mutes.push(kw);
      p.mode = 'my';
      saveNewsPrefs(p);
    }
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
