#!/usr/bin/env node
/* collect-alt-indices.mjs —— 另类、地缘、情绪、衰退信用与实物周期领先风向标采集
 *
 * 设计原则（严格遵守 AGENTS.md §4 数据诚实与合规红线）：
 *   1. 零第三方依赖：只用 Node 内置模块（fs/path/url + 全局 fetch）。
 *   2. 绝不造假、绝不绕过付费/反爬：五角大楼披萨指数（PizzINT）直接探测公开端点，
 *      上游返回 402/5xx/超时时如实记录 status='unavailable' 与 httpStatus，不编造 DOUGHCON 分数。
 *   3. 全部其余数据源为实测免 Key HTTP 200 公开源：
 *      - CNN 美股恐慌与贪婪（含 7 项子指标）
 *      - Alternative.me 加密恐慌与贪婪（7 日）
 *      - Deribit BTC 隐含波动率 DVOL
 *      - FRED 免 Key CSV：萨姆规则 SAHMREALTIME / 平滑衰退概率 RECPROUSM156N /
 *        HY OAS BAMLH0A0HYM2 / IG OAS BAMLC0A0CM / CCC OAS BAMLH0A3HYC /
 *        圣路易斯金融压力 STLFSI4 / 芝加哥金融条件 NFCI / VIXCLS / OVXCLS / GVZCLS /
 *        10年通胀预期 T10YIE / 美国政策不确定性 USEPUINDXD / 密歇根消费者信心 UMCSENT /
 *        美联储隔夜逆回购 RRPONTSYD / Cass 货运 FRGSHPUSM649NCIS /
 *        巴菲特指标 Z.1（NCBEILQ027S ÷ (GDP × 1000) × 100）
 *      - Wikimedia 官方 Pageviews REST API（The_Pentagon / World_War_III / Recession 30d 脉冲）
 *      - The Economist 巨无霸购买力平价指数 CSV
 *   4. 单源失败保留旧快照对应分支并标 stale=true；全部失败时 exit 1 且不改写旧文件。
 *   5. 合规：产物中绝不出现 volume / liquidity 或预测平台品牌词键名。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_FILE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT_FILE), '..');
const OUT = process.env.OFL_ALT_OUT
  ? path.resolve(process.env.OFL_ALT_OUT)
  : path.join(ROOT, 'data', 'alt-indices.json');

const PIZZINT_URL = process.env.OFL_PIZZINT_URL || 'https://www.pizzint.watch/api/dashboard-data';
const CNN_FNG_URL = 'https://production.dataviz.cnn.io/index/fearandgreed/graphdata';
const CRYPTO_FNG_URL = 'https://api.alternative.me/fng/?limit=7';
const BIGMAC_URL = 'https://raw.githubusercontent.com/TheEconomist/big-mac-data/master/output-data/big-mac-full-index.csv';
const FRED_BASE = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=';
const WIKI_BASE = 'https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/';
const DERIBIT_DVOL_BASE = 'https://www.deribit.com/api/v2/public/get_volatility_index_data';

const UA = 'OpenFinLens/1.0 (+https://github.com/5777-wq/openfinlens; read-only public data)';
const TIMEOUT_MS = 20000;

const DISCLAIMER = '本数据集汇总公开免密钥的另类、情绪、信用与宏观代理指标，仅供客观信息展示与研究参考，存在噪声、样本偏差与发布滞后；不构成任何预测、买卖或投资建议。';

const FRED_SERIES = [
  { key: 'epu', id: 'USEPUINDXD', label: '美国经济政策不确定性指数', unit: '指数', tail: 30 },
  { key: 'vix', id: 'VIXCLS', label: 'CBOE VIX 恐慌指数', unit: '', tail: 30 },
  { key: 'ovx', id: 'OVXCLS', label: '原油波动率 OVX', unit: '', tail: 30 },
  { key: 'gvz', id: 'GVZCLS', label: '黄金波动率 GVZ', unit: '', tail: 30 },
  { key: 'sahm', id: 'SAHMREALTIME', label: '萨姆规则衰退指标', unit: 'pp', tail: 24 },
  { key: 'recessionProb', id: 'RECPROUSM156N', label: '美联储平滑衰退概率', unit: '%', tail: 24 },
  { key: 'hyOas', id: 'BAMLH0A0HYM2', label: '美国高收益债利差 HY OAS', unit: '%', tail: 30 },
  { key: 'igOas', id: 'BAMLC0A0CM', label: '美国投资级债利差 IG OAS', unit: '%', tail: 30 },
  { key: 'cccOas', id: 'BAMLH0A3HYC', label: '美国 CCC 高危债利差', unit: '%', tail: 30 },
  { key: 'stlfsi', id: 'STLFSI4', label: '圣路易斯金融压力指数', unit: 'σ', tail: 26 },
  { key: 'nfci', id: 'NFCI', label: '芝加哥金融条件指数', unit: 'σ', tail: 26 },
  { key: 'breakeven10y', id: 'T10YIE', label: '10年期盈亏平衡通胀预期', unit: '%', tail: 30 },
  { key: 'umcsent', id: 'UMCSENT', label: '密歇根消费者信心指数', unit: '指数', tail: 24 },
  { key: 'rrp', id: 'RRPONTSYD', label: '美联储隔夜逆回购余额', unit: '十亿美元', tail: 30 },
  { key: 'cassFreight', id: 'FRGSHPUSM649NCIS', label: 'Cass 北美货运出货量指数', unit: '指数', tail: 24 },
  { key: '_ncbe', id: 'NCBEILQ027S', label: '美国企业股权市值(Z.1)', unit: '百万美元', tail: 12 },
  { key: '_gdp', id: 'GDP', label: '美国名义 GDP', unit: '十亿美元', tail: 12 },
];

const WIKI_ARTICLES = [
  { key: 'pentagon', article: 'The_Pentagon', label: 'The Pentagon（五角大楼）' },
  { key: 'ww3', article: 'World_War_III', label: 'World War III（世界大战）' },
  { key: 'recession', article: 'Recession', label: 'Recession（经济衰退）' },
];

const BIGMAC_ISO_LIST = ['USA', 'CHN', 'JPN', 'EUZ', 'GBR', 'HKG', 'KOR'];
const BIGMAC_NAMES = {
  USA: '美国',
  CHN: '中国',
  JPN: '日本',
  EUZ: '欧元区',
  GBR: '英国',
  HKG: '中国香港',
  KOR: '韩国',
};

const CNN_SUB_DEFS = [
  { key: 'market_momentum_sp500', label: '标普 500 动量' },
  { key: 'stock_price_strength', label: '股价强弱（新高/新低）' },
  { key: 'stock_price_breadth', label: '市场宽度（McClellan）' },
  { key: 'put_call_options', label: '期权看跌/看涨比' },
  { key: 'market_volatility_vix', label: '市场波动率（VIX）' },
  { key: 'junk_bond_demand', label: '垃圾债需求（信用利差）' },
  { key: 'safe_haven_demand', label: '避险需求（股债回报差）' },
];

function num(v) {
  if (v === null || v === undefined || v === '' || v === '.') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function round(v, digits = 2) {
  if (!Number.isFinite(v)) return null;
  const m = Math.pow(10, digits);
  return Math.round(v * m) / m;
}

export function ratingZhOf(rating, score) {
  const r = String(rating || '').trim().toLowerCase();
  if (r.includes('extreme fear')) return '极度恐慌';
  if (r.includes('fear')) return '恐慌';
  if (r.includes('extreme greed')) return '极度贪婪';
  if (r.includes('greed')) return '贪婪';
  if (r.includes('neutral')) return '中性';
  if (Number.isFinite(score)) {
    if (score < 25) return '极度恐慌';
    if (score < 45) return '恐慌';
    if (score <= 55) return '中性';
    if (score <= 75) return '贪婪';
    return '极度贪婪';
  }
  return '未知';
}

/* ==================== 纯解析器（可离线单测） ==================== */

export function parsePizzintDashboard(payload, checkedAt = new Date().toISOString()) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (payload.error) return null;

  const doughconRaw = payload.doughcon ?? payload.defcon ?? payload.defcon_level ?? payload.level ?? null;
  const doughcon = num(doughconRaw);
  const indexScore = num(payload.index ?? payload.score ?? payload.pizzint_index ?? payload.overall_score);
  const activeSpikesRaw = payload.active_spikes ?? payload.activeSpikes ?? payload.spikes ?? null;
  const rawPlaces = Array.isArray(payload.places)
    ? payload.places
    : (Array.isArray(payload.venues)
      ? payload.venues
      : (Array.isArray(payload.locations)
        ? payload.locations
        : (Array.isArray(payload.data) ? payload.data : [])));

  const venues = rawPlaces
    .filter((v) => v && typeof v === 'object' && (v.name || v.title || v.place_name))
    .slice(0, 20)
    .map((v) => {
      const busyness = num(v.current_popularity ?? v.busyness ?? v.current ?? v.popularity);
      const usual = num(v.usual_popularity ?? v.usual ?? v.baseline);
      const ratio = (busyness !== null && usual !== null && usual > 0) ? round(busyness / usual, 2) : null;
      const isSpike = v.is_spike === true || v.spike === true || (ratio !== null && ratio >= 1.5);
      return {
        name: String(v.name || v.title || v.place_name).trim().slice(0, 80),
        busyness: busyness !== null ? round(busyness, 1) : null,
        usual: usual !== null ? round(usual, 1) : null,
        ratio,
        isSpike,
      };
    });

  if (doughcon === null && indexScore === null && !venues.length) return null;

  const activeSpikes = num(activeSpikesRaw) !== null
    ? Math.max(0, Math.trunc(Number(activeSpikesRaw)))
    : venues.filter((v) => v.isSpike).length;

  const tsRaw = payload.updated_at ?? payload.updatedAt ?? payload.timestamp ?? payload.asof ?? null;
  let asof = checkedAt;
  if (typeof tsRaw === 'number' && Number.isFinite(tsRaw)) {
    asof = new Date(tsRaw > 1e12 ? tsRaw : tsRaw * 1000).toISOString();
  } else if (typeof tsRaw === 'string' && tsRaw.trim()) {
    const parsed = Date.parse(tsRaw);
    if (Number.isFinite(parsed)) asof = new Date(parsed).toISOString();
  }

  return {
    status: 'live',
    httpStatus: 200,
    doughcon: doughcon !== null ? Math.max(1, Math.min(5, Math.round(doughcon))) : null,
    index: indexScore !== null ? round(indexScore, 1) : null,
    activeSpikes,
    venues,
    asof,
    checkedAt,
    stale: false,
    source: 'PizzINT (pizzint.watch)',
    note: '基于五角大楼周边披萨店公开客流/繁忙度与基准时段对比的 OSINT 代理指标；受天气、节假日与活动噪声影响，仅供观察，不代表官方预警。',
  };
}

export function unavailablePizzint(httpStatus, reason, checkedAt = new Date().toISOString()) {
  return {
    status: 'unavailable',
    httpStatus: Number.isFinite(httpStatus) ? httpStatus : null,
    doughcon: null,
    index: null,
    activeSpikes: null,
    venues: [],
    asof: null,
    checkedAt,
    stale: true,
    source: 'PizzINT (pizzint.watch)',
    reason: String(reason || '上游不可达'),
    note: '五角大楼披萨指数上游暂不可用（本采集器不伪造任何分数，亦不绕过付费或反爬限制）；待上游恢复 HTTP 200 后将自动接入。',
  };
}

export function parseCnnFearGreed(json) {
  const fg = json && json.fear_and_greed;
  if (!fg || num(fg.score) === null) return null;
  const score = round(num(fg.score), 1);
  const subs = [];
  for (const def of CNN_SUB_DEFS) {
    const node = json[def.key];
    const s = node ? num(node.score) : null;
    if (s === null) continue;
    subs.push({
      key: def.key,
      label: def.label,
      score: round(s, 1),
      rating: String(node.rating || '').trim().toLowerCase() || null,
      ratingZh: ratingZhOf(node.rating, s),
    });
  }
  const asofMs = fg.timestamp ? Date.parse(fg.timestamp) : NaN;
  const asof = Number.isFinite(asofMs) ? new Date(asofMs).toISOString() : null;
  return {
    score,
    rating: String(fg.rating || '').trim().toLowerCase() || null,
    ratingZh: ratingZhOf(fg.rating, score),
    previousClose: num(fg.previous_close) !== null ? round(num(fg.previous_close), 1) : null,
    previous1Week: num(fg.previous_1_week) !== null ? round(num(fg.previous_1_week), 1) : null,
    previous1Month: num(fg.previous_1_month) !== null ? round(num(fg.previous_1_month), 1) : null,
    previous1Year: num(fg.previous_1_year) !== null ? round(num(fg.previous_1_year), 1) : null,
    subIndicators: subs,
    asof,
    stale: false,
    source: 'CNN Fear & Greed Index',
  };
}

export function parseCryptoFearGreed(json) {
  const rows = json && Array.isArray(json.data) ? json.data : [];
  const valid = rows
    .map((r) => {
      const value = num(r && r.value);
      const ts = num(r && r.timestamp);
      if (value === null || ts === null) return null;
      const ms = ts > 1e12 ? ts : ts * 1000;
      return {
        date: new Date(ms).toISOString().slice(0, 10),
        tsIso: new Date(ms).toISOString(),
        value: Math.round(value),
        classification: String(r.value_classification || '').trim(),
      };
    })
    .filter(Boolean);
  if (!valid.length) return null;
  const latest = valid[0];
  const prev = valid[1] || null;
  return {
    score: latest.value,
    rating: latest.classification.toLowerCase(),
    ratingZh: ratingZhOf(latest.classification, latest.value),
    previousClose: prev ? prev.value : null,
    delta: prev ? latest.value - prev.value : null,
    history: valid.slice(0, 7).reverse().map((x) => ({ date: x.date, value: x.value })),
    asof: latest.tsIso,
    stale: false,
    source: 'Alternative.me Crypto Fear & Greed',
  };
}

export function parseFredCsv(csvText, tailLimit = 30) {
  const lines = String(csvText || '').trim().split(/\r?\n/);
  if (lines.length < 2) return null;
  const header = lines[0].toLowerCase();
  if (!header.includes('date') && !header.includes(',')) return null;
  const points = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const comma = line.indexOf(',');
    if (comma <= 0) continue;
    const date = line.slice(0, comma).trim();
    const valRaw = line.slice(comma + 1).trim();
    const value = num(valRaw);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || value === null) continue;
    points.push({ date, value });
  }
  if (!points.length) return null;
  const latest = points[points.length - 1];
  const prev = points.length >= 2 ? points[points.length - 2] : null;
  const tail = points.slice(-Math.max(2, tailLimit));
  const mean30 = tail.reduce((acc, p) => acc + p.value, 0) / tail.length;
  return {
    latest: { date: latest.date, value: round(latest.value, 4) },
    prev: prev ? { date: prev.date, value: round(prev.value, 4) } : null,
    delta: prev ? round(latest.value - prev.value, 4) : null,
    mean30: round(mean30, 4),
    series: tail.map((p) => ({ date: p.date, value: round(p.value, 4) })),
  };
}

export function computeBuffettFromFred(equitiesParsed, gdpParsed) {
  if (!equitiesParsed || !equitiesParsed.latest || !gdpParsed || !gdpParsed.latest) return null;
  const eqVal = num(equitiesParsed.latest.value); // NCBEILQ027S: millions of USD
  const gdpVal = num(gdpParsed.latest.value);     // GDP: billions of USD
  if (eqVal === null || gdpVal === null || gdpVal <= 0) return null;
  const ratioPct = (eqVal / (gdpVal * 1000)) * 100;
  let prevRatioPct = null;
  if (equitiesParsed.prev && gdpParsed.prev && gdpParsed.prev.value > 0) {
    prevRatioPct = (equitiesParsed.prev.value / (gdpParsed.prev.value * 1000)) * 100;
  }
  return {
    value: round(ratioPct, 1),
    prev: prevRatioPct !== null ? round(prevRatioPct, 1) : null,
    delta: prevRatioPct !== null ? round(ratioPct - prevRatioPct, 1) : null,
    unit: '%',
    equitiesDate: equitiesParsed.latest.date,
    gdpDate: gdpParsed.latest.date,
    asof: equitiesParsed.latest.date >= gdpParsed.latest.date ? equitiesParsed.latest.date : gdpParsed.latest.date,
    stale: false,
    source: 'FRED Z.1 (NCBEILQ027S / GDP)',
    note: '季度口径：美国非金融企业股权市值 ÷ 名义 GDP × 100（巴菲特指标经典代理）。',
  };
}

export function parseDeribitDvol(json) {
  const rows = json && json.result && Array.isArray(json.result.data) ? json.result.data : [];
  if (!rows.length) return null;
  const valid = rows
    .filter((r) => Array.isArray(r) && r.length >= 5 && num(r[0]) !== null && num(r[4]) !== null)
    .map((r) => ({ ts: Number(r[0]), value: Number(r[4]) }));
  if (!valid.length) return null;
  const latest = valid[valid.length - 1];
  const targetPrevTs = latest.ts - 24 * 3600 * 1000;
  let prev = valid[0];
  for (const row of valid) {
    if (Math.abs(row.ts - targetPrevTs) < Math.abs(prev.ts - targetPrevTs)) prev = row;
  }
  const delta = prev && prev !== latest ? round(latest.value - prev.value, 2) : null;
  return {
    value: round(latest.value, 2),
    prev24h: prev && prev !== latest ? round(prev.value, 2) : null,
    delta24h: delta,
    asof: new Date(latest.ts).toISOString(),
    stale: false,
    source: 'Deribit BTC DVOL',
    note: 'BTC 30 日隐含波动率年化读数（加密版 VIX）。',
  };
}

export function parseWikiPageviews(json, article, label) {
  const items = json && Array.isArray(json.items) ? json.items : [];
  const valid = items
    .map((it) => {
      const views = num(it && it.views);
      const rawTs = String((it && it.timestamp) || '');
      const m = /^(\d{4})(\d{2})(\d{2})/.exec(rawTs);
      if (!m || views === null || views < 0) return null;
      return { date: `${m[1]}-${m[2]}-${m[3]}`, views: Math.round(views) };
    })
    .filter(Boolean);
  if (valid.length < 3) return null;
  const latest = valid[valid.length - 1];
  const baseRows = valid.slice(0, -1).slice(-30);
  const mean = baseRows.reduce((acc, r) => acc + r.views, 0) / baseRows.length;
  const variance = baseRows.reduce((acc, r) => acc + Math.pow(r.views - mean, 2), 0) / baseRows.length;
  const std = Math.sqrt(variance);
  const ratio = mean > 0 ? latest.views / mean : 1;
  const zScore = std > 0 ? (latest.views - mean) / std : 0;
  let status = 'normal';
  if (ratio >= 2.0 || zScore >= 2.5) status = 'spike';
  else if (ratio >= 1.4 || zScore >= 1.5) status = 'elevated';
  return {
    article,
    label,
    latestDate: latest.date,
    views: latest.views,
    baseline30d: round(mean, 1),
    std30d: round(std, 1),
    ratio: round(ratio, 2),
    zScore: round(zScore, 2),
    status,
    series: valid.slice(-14),
    asof: latest.date,
    stale: false,
    source: 'Wikimedia Pageviews',
  };
}

export function parseBigMacCsv(csvText) {
  const lines = String(csvText || '').trim().split(/\r?\n/);
  if (lines.length < 2) return null;
  const cols = lines[0].split(',').map((c) => c.trim());
  const idx = (name) => cols.indexOf(name);
  const iDate = idx('date');
  const iIso = idx('iso_a3');
  const iCur = idx('currency_code');
  const iName = idx('name');
  const iLocal = idx('local_price');
  const iUsd = idx('dollar_price');
  const iRaw = idx('USD_raw');
  const iAdj = idx('USD_adjusted');
  if (iDate < 0 || iIso < 0 || iUsd < 0 || iRaw < 0) return null;

  let latestDate = '';
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const parts = line.split(',');
    const d = (parts[iDate] || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    if (d > latestDate) latestDate = d;
    rows.push(parts);
  }
  if (!latestDate) return null;

  const picked = [];
  for (const iso of BIGMAC_ISO_LIST) {
    const hit = rows.find((p) => p[iDate] === latestDate && p[iIso] === iso);
    if (!hit) continue;
    const dollarPrice = num(hit[iUsd]);
    const localPrice = iLocal >= 0 ? num(hit[iLocal]) : null;
    const rawPct = num(hit[iRaw]);
    const adjPct = iAdj >= 0 ? num(hit[iAdj]) : null;
    if (dollarPrice === null) continue;
    picked.push({
      iso,
      currencyCode: iCur >= 0 ? String(hit[iCur] || '').trim() : '',
      name: BIGMAC_NAMES[iso] || (iName >= 0 ? String(hit[iName] || '').trim() : iso),
      localPrice: localPrice !== null ? round(localPrice, 2) : null,
      dollarPrice: round(dollarPrice, 2),
      usdRawPct: rawPct !== null ? round(rawPct * 100, 1) : null,
      usdAdjustedPct: adjPct !== null ? round(adjPct * 100, 1) : null,
    });
  }
  if (!picked.length) return null;
  return {
    asof: latestDate,
    stale: false,
    items: picked,
    source: 'The Economist Big Mac Index',
    note: '半年期购买力平价（PPP）代理：正值表示相对美元高估，负值表示相对美元低估。',
  };
}

function wrapFred(def, parsed) {
  if (!parsed || !parsed.latest) return null;
  return {
    id: def.id,
    label: def.label,
    unit: def.unit,
    value: parsed.latest.value,
    prev: parsed.prev ? parsed.prev.value : null,
    delta: parsed.delta,
    mean30: parsed.mean30,
    asof: parsed.latest.date,
    series: parsed.series,
    stale: false,
    source: `FRED (${def.id})`,
  };
}

function markStaleNode(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(markStaleNode);
  return { ...node, stale: true };
}

export function mergeWithPrev(fresh, prev) {
  const p = (prev && typeof prev === 'object') ? prev : {};
  const reusedKeys = [];
  let liveCount = 0;

  const pick = (name, freshVal, prevVal) => {
    if (freshVal !== null && freshVal !== undefined) {
      liveCount++;
      return freshVal;
    }
    if (prevVal !== null && prevVal !== undefined) {
      reusedKeys.push(name);
      return markStaleNode(prevVal);
    }
    return null;
  };

  // PizzINT 特别处理：如果本次返回 unavailable 且旧快照为 live，则保留旧 live 并标 stale，
  // 同时附带本次探测状态；如果旧快照也非 live，则使用本次诚实的 unavailable 记录。
  const prevPizz = p.geopolitics && p.geopolitics.pizzint;
  const freshPizz = fresh.geopolitics && fresh.geopolitics.pizzint;
  let pizzint = freshPizz || null;
  if (freshPizz && freshPizz.status === 'live') {
    liveCount++;
  } else if (prevPizz && prevPizz.status === 'live') {
    reusedKeys.push('pizzint');
    pizzint = { ...prevPizz, stale: true, lastProbe: freshPizz || null };
  }

  const fg = fresh.geopolitics || {};
  const pg = p.geopolitics || {};
  const wikiPulse = {};
  for (const w of WIKI_ARTICLES) {
    const val = pick(`wiki.${w.key}`, fg.wikiPulse && fg.wikiPulse[w.key], pg.wikiPulse && pg.wikiPulse[w.key]);
    if (val) wikiPulse[w.key] = val;
  }

  const fs = fresh.sentiment || {};
  const ps = p.sentiment || {};
  const fv = fs.volatility || {};
  const pv = ps.volatility || {};

  const fr = fresh.recessionCredit || {};
  const pr = p.recessionCredit || {};

  const fe = fresh.realEconomy || {};
  const pe = p.realEconomy || {};

  const merged = {
    version: 1,
    generatedAt: fresh.generatedAt,
    disclaimer: DISCLAIMER,
    geopolitics: {
      pizzint,
      epu: pick('epu', fg.epu, pg.epu),
      wikiPulse,
    },
    sentiment: {
      cnnFng: pick('cnnFng', fs.cnnFng, ps.cnnFng),
      cryptoFng: pick('cryptoFng', fs.cryptoFng, ps.cryptoFng),
      volatility: {
        vix: pick('vix', fv.vix, pv.vix),
        ovx: pick('ovx', fv.ovx, pv.ovx),
        gvz: pick('gvz', fv.gvz, pv.gvz),
        btcDvol: pick('btcDvol', fv.btcDvol, pv.btcDvol),
      },
    },
    recessionCredit: {
      sahm: pick('sahm', fr.sahm, pr.sahm),
      recessionProb: pick('recessionProb', fr.recessionProb, pr.recessionProb),
      hyOas: pick('hyOas', fr.hyOas, pr.hyOas),
      igOas: pick('igOas', fr.igOas, pr.igOas),
      cccOas: pick('cccOas', fr.cccOas, pr.cccOas),
      stlfsi: pick('stlfsi', fr.stlfsi, pr.stlfsi),
      nfci: pick('nfci', fr.nfci, pr.nfci),
      breakeven10y: pick('breakeven10y', fr.breakeven10y, pr.breakeven10y),
      umcsent: pick('umcsent', fr.umcsent, pr.umcsent),
    },
    realEconomy: {
      buffett: pick('buffett', fe.buffett, pe.buffett),
      rrp: pick('rrp', fe.rrp, pe.rrp),
      cassFreight: pick('cassFreight', fe.cassFreight, pe.cassFreight),
      bigMac: pick('bigMac', fe.bigMac, pe.bigMac),
    },
    summary: {
      liveCount,
      reusedKeys,
      stale: reusedKeys.length > 0,
      pizzintStatus: pizzint ? pizzint.status : 'unavailable',
    },
  };

  return { merged, liveCount, reusedKeys };
}

/* ==================== 联网抓取 ==================== */

async function fetchText(url, headers = {}, timeoutMs = TIMEOUT_MS, retries = 1) {
  let lastErr = null;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'User-Agent': UA, ...headers },
      });
      const text = await res.text();
      return { ok: res.ok, status: res.status, text };
    } catch (e) {
      lastErr = e;
      if (i < retries) await new Promise((r) => setTimeout(r, 600));
    }
  }
  throw lastErr || new Error('fetch failed');
}

function wikiDateStamp(d) {
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

async function fetchAll() {
  const now = new Date();
  const checkedAt = now.toISOString();
  const startWiki = wikiDateStamp(new Date(now.getTime() - 40 * 86400000));
  const endWiki = wikiDateStamp(now);
  const dvolEnd = now.getTime();
  const dvolStart = dvolEnd - 48 * 3600 * 1000;

  const jobs = {
    pizzint: fetchText(PIZZINT_URL, { Accept: 'application/json', Referer: 'https://www.pizzint.watch/' }, 9000, 0)
      .then((r) => {
        if (!r.ok) return unavailablePizzint(r.status, `HTTP ${r.status}`);
        try {
          const parsed = parsePizzintDashboard(JSON.parse(r.text), checkedAt);
          return parsed || unavailablePizzint(r.status, '上游响应结构不可识别');
        } catch {
          return unavailablePizzint(r.status, '上游响应非合法 JSON');
        }
      })
      .catch((e) => unavailablePizzint(null, e && e.message ? e.message : String(e))),

    cnnFng: fetchText(CNN_FNG_URL, {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'application/json',
      Referer: 'https://www.cnn.com/',
    })
      .then((r) => (r.ok ? parseCnnFearGreed(JSON.parse(r.text)) : null))
      .catch(() => null),

    cryptoFng: fetchText(CRYPTO_FNG_URL, { Accept: 'application/json' })
      .then((r) => (r.ok ? parseCryptoFearGreed(JSON.parse(r.text)) : null))
      .catch(() => null),

    btcDvol: fetchText(
      `${DERIBIT_DVOL_BASE}?currency=BTC&resolution=3600&start_timestamp=${dvolStart}&end_timestamp=${dvolEnd}`,
      { Accept: 'application/json' },
    )
      .then((r) => (r.ok ? parseDeribitDvol(JSON.parse(r.text)) : null))
      .catch(() => null),

    bigMac: fetchText(BIGMAC_URL, { Accept: 'text/csv, text/plain, */*' })
      .then((r) => (r.ok ? parseBigMacCsv(r.text) : null))
      .catch(() => null),
  };

  for (const w of WIKI_ARTICLES) {
    const url = `${WIKI_BASE}${encodeURIComponent(w.article)}/daily/${startWiki}/${endWiki}`;
    jobs[`wiki_${w.key}`] = fetchText(url, { Accept: 'application/json' })
      .then((r) => (r.ok ? parseWikiPageviews(JSON.parse(r.text), w.article, w.label) : null))
      .catch(() => null);
  }

  for (const f of FRED_SERIES) {
    jobs[`fred_${f.key}`] = fetchText(`${FRED_BASE}${encodeURIComponent(f.id)}`, { Accept: 'text/csv, text/plain, */*' })
      .then((r) => (r.ok ? parseFredCsv(r.text, f.tail) : null))
      .catch(() => null);
  }

  const keys = Object.keys(jobs);
  const vals = await Promise.all(keys.map((k) => jobs[k]));
  const res = Object.create(null);
  keys.forEach((k, i) => { res[k] = vals[i]; });

  const fredWrapped = (key) => {
    const def = FRED_SERIES.find((d) => d.key === key);
    return def ? wrapFred(def, res[`fred_${key}`]) : null;
  };

  const wikiPulse = {};
  for (const w of WIKI_ARTICLES) {
    if (res[`wiki_${w.key}`]) wikiPulse[w.key] = res[`wiki_${w.key}`];
  }

  return {
    generatedAt: checkedAt,
    geopolitics: {
      pizzint: res.pizzint,
      epu: fredWrapped('epu'),
      wikiPulse,
    },
    sentiment: {
      cnnFng: res.cnnFng,
      cryptoFng: res.cryptoFng,
      volatility: {
        vix: fredWrapped('vix'),
        ovx: fredWrapped('ovx'),
        gvz: fredWrapped('gvz'),
        btcDvol: res.btcDvol,
      },
    },
    recessionCredit: {
      sahm: fredWrapped('sahm'),
      recessionProb: fredWrapped('recessionProb'),
      hyOas: fredWrapped('hyOas'),
      igOas: fredWrapped('igOas'),
      cccOas: fredWrapped('cccOas'),
      stlfsi: fredWrapped('stlfsi'),
      nfci: fredWrapped('nfci'),
      breakeven10y: fredWrapped('breakeven10y'),
      umcsent: fredWrapped('umcsent'),
    },
    realEconomy: {
      buffett: computeBuffettFromFred(res.fred__ncbe, res.fred__gdp),
      rrp: fredWrapped('rrp'),
      cassFreight: fredWrapped('cassFreight'),
      bigMac: res.bigMac,
    },
  };
}

function readPrev(filePath) {
  try { return JSON.parse(readFileSync(filePath, 'utf8')); } catch { return null; }
}

async function main() {
  const prev = readPrev(OUT);
  const fresh = await fetchAll();
  const { merged, liveCount, reusedKeys } = mergeWithPrev(fresh, prev);

  if (liveCount === 0) {
    console.error('[collect-alt-indices] 全部公开源抓取失败，保留旧快照并退出 1');
    process.exit(1);
  }

  mkdirSync(path.dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  console.log(
    `[collect-alt-indices] 已写入 ${path.relative(ROOT, OUT)}：` +
    `live=${liveCount}, reused=${reusedKeys.length}` +
    (reusedKeys.length ? ` (${reusedKeys.join(',')})` : '') +
    `, pizzint=${merged.summary.pizzintStatus}` +
    (merged.geopolitics.pizzint && merged.geopolitics.pizzint.httpStatus ? `(${merged.geopolitics.pizzint.httpStatus})` : ''),
  );
}

const normPath = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
if (process.argv[1] && normPath(process.argv[1]) === normPath(SCRIPT_FILE)) {
  main().catch((e) => {
    console.error('[collect-alt-indices] 失败：' + (e && e.stack ? e.stack : e));
    process.exit(1);
  });
}
