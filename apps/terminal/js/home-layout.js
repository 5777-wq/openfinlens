/* js/home-layout.js —— 首页 DIY 小组件网格纯逻辑（无 DOM、无网络，可离线单测）
 * 支持 10 个独立小组件、4 套预设（事件流指挥台 / 价格行为盘面 / 宏观全局 / 经典总览）、
 * 宽度档位 4/6/8/12（12 栅格）、启用/隐藏（至少保留 1 个）、上下移/拖拽重排、JSON 导入导出。
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'homeLayoutV1';
  const COL_CHOICES = [4, 6, 8, 12];
  const COL_LABELS = { 4: '窄栏', 6: '半栏', 8: '宽栏', 12: '通栏' };

  const WIDGET_DEFS = [
    { id: 'worldmap', label: '全球局势大地图', cat: '事件流', desc: '叠加全球 7 大金融中心实时涨跌与热点事件脉冲', defaultCol: 8, minCol: 6, gloss: 'prediction-market' },
    { id: 'news', label: '7×24 实时快讯', cat: '事件流', desc: '金十/财联社/华尔街见闻/格隆汇/东财/新浪 7×24 极速多源聚合快讯', defaultCol: 4, minCol: 4 },
    { id: 'predictions', label: '预测市场概率', cat: '事件流', desc: 'Polymarket 热门事件隐含概率与 24h 变化', defaultCol: 6, minCol: 4, gloss: 'prediction-market' },
    { id: 'macro-pulse', label: '宏观脉搏与日历', cat: '宏观', desc: '中美月度 CPI/PMI/LPR/非农/利率、国债利差与发布日程', defaultCol: 6, minCol: 4, gloss: 'yield-curve' },
    { id: 'macro-stress', label: '宏观压力推演', cat: '宏观', desc: '6 因子冲击滑杆推演大类资产历史弹性', defaultCol: 6, minCol: 6, gloss: 'stress-test' },
    { id: 'quick-chart', label: '快速 K 线看盘', cat: '价格行为', desc: '首屏直看自选与核心指数日K/分时+均线，适合价格行为交易', defaultCol: 8, minCol: 6, gloss: 'moving-average' },
    { id: 'movers', label: '异动焦点榜', cat: '价格行为', desc: 'A股/港股/美股实时涨幅、跌幅与成交额 Top 榜', defaultCol: 6, minCol: 4 },
    { id: 'watchlist', label: '我的自选', cat: '盘面', desc: '跨市场自选卡片与迷你走势线', defaultCol: 6, minCol: 4 },
    { id: 'heatmap', label: '市场热力图', cat: '盘面', desc: '带公司 Logo 的 A股/港股/美股/加密 Treemap', defaultCol: 12, minCol: 6 },
    { id: 'indices', label: '全球核心指数', cat: '盘面', desc: '4 大关键指数 + 6 大全球主要指数卡片', defaultCol: 12, minCol: 6 },
  ];

  const DEF_BY_ID = Object.create(null);
  WIDGET_DEFS.forEach((d) => { DEF_BY_ID[d.id] = d; });

  const PRESETS = [
    {
      key: 'panorama',
      label: '全景一眼',
      desc: '全球核心指数 + 全市场热力图首屏直达，大地图与精简快讯随后',
      items: [
        { id: 'indices', on: true, col: 12 },
        { id: 'heatmap', on: true, col: 12 },
        { id: 'worldmap', on: true, col: 8 },
        { id: 'news', on: true, col: 4 },
        { id: 'watchlist', on: true, col: 6 },
        { id: 'movers', on: true, col: 6 },
        { id: 'predictions', on: false, col: 6 },
        { id: 'macro-pulse', on: false, col: 6 },
        { id: 'quick-chart', on: false, col: 8 },
        { id: 'macro-stress', on: false, col: 6 },
      ],
    },
    {
      key: 'event-flow',
      label: '事件流指挥台',
      desc: '大地图 + 实时快讯 + 预测概率 + 宏观脉搏 + 自选 + 异动焦点',
      items: [
        { id: 'worldmap', on: true, col: 8 },
        { id: 'news', on: true, col: 4 },
        { id: 'predictions', on: true, col: 6 },
        { id: 'macro-pulse', on: true, col: 6 },
        { id: 'watchlist', on: true, col: 6 },
        { id: 'movers', on: true, col: 6 },
        { id: 'quick-chart', on: false, col: 8 },
        { id: 'macro-stress', on: false, col: 6 },
        { id: 'heatmap', on: false, col: 12 },
        { id: 'indices', on: false, col: 12 },
      ],
    },
    {
      key: 'price-action',
      label: '价格行为盘面',
      desc: '快速 K 线 + 自选 + 异动榜 + 核心指数 + 热力图',
      items: [
        { id: 'quick-chart', on: true, col: 8 },
        { id: 'watchlist', on: true, col: 4 },
        { id: 'movers', on: true, col: 6 },
        { id: 'indices', on: true, col: 6 },
        { id: 'heatmap', on: true, col: 12 },
        { id: 'news', on: false, col: 4 },
        { id: 'worldmap', on: false, col: 8 },
        { id: 'predictions', on: false, col: 6 },
        { id: 'macro-pulse', on: false, col: 6 },
        { id: 'macro-stress', on: false, col: 6 },
      ],
    },
    {
      key: 'macro-fund',
      label: '宏观全局',
      desc: '宏观脉搏 + 预测概率 + 大地图 + 实时快讯 + 核心指数',
      items: [
        { id: 'macro-pulse', on: true, col: 6 },
        { id: 'predictions', on: true, col: 6 },
        { id: 'worldmap', on: true, col: 8 },
        { id: 'news', on: true, col: 4 },
        { id: 'indices', on: true, col: 12 },
        { id: 'macro-stress', on: false, col: 6 },
        { id: 'watchlist', on: false, col: 6 },
        { id: 'quick-chart', on: false, col: 8 },
        { id: 'movers', on: false, col: 6 },
        { id: 'heatmap', on: false, col: 12 },
      ],
    },
  ];

  const DEFAULT_PRESET = 'panorama';

  function presetByKey(key) {
    const k = key === 'classic' ? 'panorama' : key;
    return PRESETS.find((p) => p.key === k) || null;
  }

  function defOf(id) {
    return DEF_BY_ID[id] || null;
  }

  function clampCol(id, col) {
    const def = DEF_BY_ID[id];
    const min = def ? def.minCol : 4;
    const raw = Number(col);
    let pick = def ? def.defaultCol : 6;
    if (COL_CHOICES.indexOf(raw) >= 0) pick = raw;
    else if (Number.isFinite(raw) && raw > 0) {
      let best = COL_CHOICES[0];
      let bestD = Infinity;
      COL_CHOICES.forEach((c) => {
        const d = Math.abs(c - raw);
        if (d < bestD) { bestD = d; best = c; }
      });
      pick = best;
    }
    return pick < min ? min : pick;
  }

  function cloneConfig(cfg) {
    return {
      preset: cfg.preset,
      items: cfg.items.map((it) => ({ id: it.id, on: !!it.on, col: it.col })),
    };
  }

  function presetConfig(key) {
    const p = presetByKey(key) || PRESETS[0];
    return {
      preset: p.key,
      items: p.items.map((it) => ({ id: it.id, on: !!it.on, col: clampCol(it.id, it.col) })),
    };
  }

  function normalize(raw) {
    if (!raw || typeof raw !== 'object') return presetConfig(DEFAULT_PRESET);
    const presetKey = (raw.preset === 'custom' || presetByKey(raw.preset)) ? raw.preset : DEFAULT_PRESET;
    if (!Array.isArray(raw.items) || !raw.items.length) {
      return presetKey === 'custom' ? presetConfig(DEFAULT_PRESET) : presetConfig(presetKey);
    }
    const seen = new Set();
    const items = [];
    raw.items.forEach((it) => {
      if (!it || typeof it !== 'object') return;
      const id = String(it.id || '').trim();
      if (!DEF_BY_ID[id] || seen.has(id)) return;
      seen.add(id);
      items.push({ id, on: !!it.on, col: clampCol(id, it.col) });
    });
    WIDGET_DEFS.forEach((d) => {
      if (!seen.has(d.id)) items.push({ id: d.id, on: false, col: d.defaultCol });
    });
    if (!items.some((x) => x.on)) {
      return presetConfig(DEFAULT_PRESET);
    }
    return { preset: presetKey, items };
  }

  function toggle(cfg, id) {
    const cur = normalize(cfg);
    const hit = cur.items.find((x) => x.id === id);
    if (!hit) return cur;
    if (hit.on && cur.items.filter((x) => x.on).length <= 1) return cur;
    const out = cloneConfig(cur);
    const t = out.items.find((x) => x.id === id);
    t.on = !t.on;
    out.preset = 'custom';
    return out;
  }

  function setCol(cfg, id, col) {
    const cur = normalize(cfg);
    const hit = cur.items.find((x) => x.id === id);
    if (!hit) return cur;
    const out = cloneConfig(cur);
    const t = out.items.find((x) => x.id === id);
    t.col = clampCol(id, col);
    out.preset = 'custom';
    return out;
  }

  function move(cfg, id, dir, opts) {
    const cur = normalize(cfg);
    const idx = cur.items.findIndex((x) => x.id === id);
    if (idx < 0) return cur;
    const step = dir < 0 ? -1 : 1;
    let nextIdx = -1;
    if (opts && opts.visibleOnly) {
      for (let j = idx + step; j >= 0 && j < cur.items.length; j += step) {
        if (cur.items[j] && cur.items[j].on) { nextIdx = j; break; }
      }
    } else {
      const cand = idx + step;
      if (cand >= 0 && cand < cur.items.length) nextIdx = cand;
    }
    if (nextIdx < 0) return cur;
    const out = cloneConfig(cur);
    const tmp = out.items[idx];
    out.items[idx] = out.items[nextIdx];
    out.items[nextIdx] = tmp;
    out.preset = 'custom';
    return out;
  }

  function reorder(cfg, fromId, toId) {
    const cur = normalize(cfg);
    if (!fromId || !toId || fromId === toId) return cur;
    const fromIdx = cur.items.findIndex((x) => x.id === fromId);
    const toIdx = cur.items.findIndex((x) => x.id === toId);
    if (fromIdx < 0 || toIdx < 0) return cur;
    const out = cloneConfig(cur);
    const [moved] = out.items.splice(fromIdx, 1);
    out.items.splice(toIdx, 0, moved);
    out.preset = 'custom';
    return out;
  }

  function parseImport(jsonStr) {
    if (typeof jsonStr !== 'string' || !jsonStr.trim()) return null;
    try {
      const parsed = JSON.parse(jsonStr);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) return null;
      const validCount = parsed.items.filter((x) => x && DEF_BY_ID[x.id]).length;
      if (!validCount) return null;
      return normalize(parsed);
    } catch {
      return null;
    }
  }

  function exportJson(cfg) {
    return JSON.stringify(normalize(cfg), null, 2);
  }

  function labelOfPreset(key) {
    if (key === 'custom') return '自定义 DIY';
    const p = presetByKey(key);
    return p ? p.label : '自定义 DIY';
  }

  const API = {
    STORAGE_KEY,
    WIDGET_DEFS,
    COL_CHOICES,
    COL_LABELS,
    PRESETS,
    DEFAULT_PRESET,
    presetByKey,
    defOf,
    clampCol,
    presetConfig,
    normalize,
    toggle,
    setCol,
    move,
    reorder,
    parseImport,
    exportJson,
    labelOfPreset,
  };

  global.HomeLayout = API;
})(typeof window !== 'undefined' ? window : globalThis);
