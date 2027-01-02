/* tools.mjs —— MCP 工具定义与实现（零依赖）
 *
 * 每个工具都遵循同一返回形状：
 *   { ok: true, meta: {...}, count, ...业务字段 }
 * 失败时由 callTool 统一转成 MCP 的 isError 语义，绝不把异常栈丢给客户端。
 *
 * 设计取向（给 Agent 用）：
 *   - 参数尽量少，常用路径一个必填参数即可（search_symbols / get_klines / get_fund_profile）；
 *   - 所有列表都带 count，所有响应都带 meta（asof / stale / source / note），让 Agent 能判断可信度；
 *   - 实时抓取失败自动回退静态快照，并在 meta.stale 与 via 里诚实标注。
 */

import {
  readEnvelope, slimMeta, universeSymbols,
  searchSymbols, resolveSymbol,
} from './api-store.mjs';
import {
  fetchQuotes, fetchKlines, fetchFundProfile, fetchFinancials, staticFinancials,
  fetchMoneyFlow, staticMoneyFlow, fetchAnnouncements, staticAnnouncements,
  selectAnnouncements, fetchValuation, staticValuation, fetchEarningsCalendar,
  staticEarningsSymbol, staticEarningsCalendar, cnFlowTarget,
  fetchNews, applyNewsFilter, fetchMacroLive, loadUsSignals, searchGlossary, readUserRecords, readLiveView, loadAltIndices,
  searchLiveSymbols, resolveLiveSymbol,
  loadLocalEventsEnvelope, loadLocalPredictionEnvelope, loadLocalInstitutionsEnvelope,
} from './live-sources.mjs';

const CN_NUM = {
  type: 'integer',
  description: '返回条数上限',
};

const LIMIT = (def, max = 200) => ({
  type: 'integer',
  minimum: 1,
  maximum: max,
  default: def,
  description: '返回条数上限，默认 ' + def + '，最大 ' + max,
});

const LIVE = {
  type: 'boolean',
  default: true,
  description: '是否优先实时抓取公开接口；false 时只读 api/v1 静态快照',
};

const stringArray = {
  type: 'array',
  items: { type: 'string' },
  description: '标的列表，可写标准代码（sh600519）、纯代码（600519）、中文名（贵州茅台）或拼音首字母（gzmt）',
};

/* ---------------- 小工具 ---------------- */

function asInt(v, def, min, max) {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error('参数必须是数字：' + v);
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function asBool(v, def) {
  if (v === undefined || v === null || v === '') return def;
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === 1 || v === '1') return true;
  if (v === 'false' || v === 0 || v === '0') return false;
  return def;
}

function asStr(v) {
  if (v === undefined || v === null) return '';
  return String(v).trim();
}

function asList(v) {
  if (v === undefined || v === null) return [];
  if (Array.isArray(v)) return v.map((x) => String(x || '').trim()).filter(Boolean);
  const s = String(v).trim();
  if (!s) return [];
  return s.split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean);
}

function iso(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Date.parse(String(v));
  if (!Number.isFinite(n)) return null;
  return new Date(n).toISOString();
}

function nowIso() {
  return new Date().toISOString();
}

function lastTimeOf(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const t = rows[rows.length - 1].time;
  if (typeof t === 'number') return new Date(t * 1000).toISOString();
  return t ? String(t) : null;
}

function matchMarket(entry, market) {
  if (!market) return true;
  return String(entry.market || '').toLowerCase() === String(market).toLowerCase();
}

const STATIC_STALE_AGE_MIN = {
  'events.global': 180,
  'prediction.markets': 120,
  'institutions.holdings': 14400,
};

function envelopeStale(env) {
  if (!env || !env.meta) return true;
  if (env.meta.stale === true) return true;
  const mins = STATIC_STALE_AGE_MIN[env.meta.dataset];
  if (!mins) return false;
  const t = Date.parse(env.meta.asof || '');
  return !Number.isFinite(t) || (Date.now() - t) > mins * 60000;
}

function metaOf(env, extra = {}) {
  return { ...slimMeta(env.meta), stale: envelopeStale(env), ...extra };
}

/* 静态标的库优先（精确 + 受控中文简称）后，仅在允许联网时用东方财富实时搜索补充美股（新上市/长尾代码）；
   live=false、离线或搜索失败时保持原有静态结果且零网络请求。 */
async function resolveSymbolForTool(raw, ctx, { allowLive = true } = {}) {
  const local = resolveSymbol(raw);
  if (local) return local;
  if (!allowLive || !raw || !ctx || ctx.offline) return null;
  try {
    return await resolveLiveSymbol(raw, { timeoutMs: Math.min(8000, ctx.timeoutMs || 12000) });
  } catch (e) {
    process.stderr.write('[openfinlens-mcp] 实时标的解析失败（' + raw + '）：' + (e && e.message ? e.message : String(e)) + '\n');
    return null;
  }
}

/* ---------------- 工具实现 ---------------- */

const DEFAULT_QUOTE_SYMBOLS = [
  'sh000001', 'sz399001', 'sz399006', 'hkHSI', 'hkHSTECH',
  'usDJI', 'usIXIC', 'usINX', 'usAAPL', 'usNVDA', 'usTSLA',
  'sh600519', 'hk00700', 'BTCUSDT', 'EM:101.GC00Y', 'EM:171.US10Y',
];

async function tListDatasets(args) {
  const env = readEnvelope('api/v1/index.json');
  const keyword = asStr(args.keyword).toLowerCase();
  const staleOnly = asBool(args.stale_only, false);
  let rows = Array.isArray(env.data.datasets) ? env.data.datasets : [];
  if (staleOnly) rows = rows.filter((d) => d.stale === true);
  if (keyword) {
    rows = rows.filter((d) =>
      [d.id, d.title, d.description, d.path].some((v) => String(v || '').toLowerCase().includes(keyword)));
  }
  return {
    ok: true,
    meta: metaOf(env),
    count: rows.length,
    datasets: rows.map((d) => ({
      id: d.id, title: d.title, path: d.path, kind: d.kind,
      asof: d.asof, stale: d.stale, count: d.count !== undefined ? d.count : null,
      updatedAt: d.updatedAt, description: d.description,
    })),
  };
}

async function tGetManifest(args) {
  const env = readEnvelope('api/v1/manifest.json');
  const datasets = Array.isArray(env.data.datasets) ? env.data.datasets : [];
  const id = asStr(args.dataset);
  if (id) {
    const hit = datasets.find((d) => d.id === id) ||
      datasets.find((d) => d.id.toLowerCase().includes(id.toLowerCase()));
    if (!hit) throw new Error('清单里没有这个数据集：' + id);
    return { ok: true, meta: metaOf(env), dataset: hit };
  }
  return {
    ok: true,
    meta: metaOf(env),
    version: env.data.version,
    base: env.data.base,
    count: datasets.length,
    datasets: datasets.map((d) => ({
      id: d.id, title: d.title, path: d.path, kind: d.kind,
      asof: d.asof, stale: d.stale, count: d.count !== undefined ? d.count : null,
      fieldCount: Array.isArray(d.fields) ? d.fields.length : 0,
      description: d.description,
    })),
    usage: '需要字段定义与样例时再调用 get_manifest({dataset:"<id>"})',
  };
}

async function tGetHealth() {
  const env = readEnvelope('api/v1/health.json');
  return { ok: true, meta: metaOf(env), ...env.data };
}

async function tSearchSymbols(args, ctx) {
  const query = asStr(args.query);
  if (!query) throw new Error('query 不能为空，例如 "茅台" / "gzmt" / "600519" / "AAPL"');
  const limit = asInt(args.limit, 10, 1, 50);
  const market = asStr(args.market);
  let matches = searchSymbols(query, 50);
  let source = 'static';
  let liveSearchError = null;
  if (ctx && !ctx.offline) {
    try {
      const live = await searchLiveSymbols(query, { timeoutMs: Math.min(8000, ctx.timeoutMs || 12000), limit: 10 });
      if (live.length) {
        source = 'static+live';
        const rawQuery = query.trim().toLowerCase();
        const q = rawQuery.replace(/^em:/, '').replace(/^us(?=[a-z])/, '');
        const merged = new Map();
        for (const m of matches) merged.set(m.symbol, { ...m });
        live.forEach((e, i) => {
          const score = 1000 - Math.min(i, 40);
          const existing = merged.get(e.symbol);
          if (existing) existing.score = Math.max(existing.score, score);
          else merged.set(e.symbol, { ...e, score });
        });
        let list = [...merged.values()].sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
        const liveExact = live.some((e) => {
          const code = String(e.code || '').toLowerCase();
          const name = String(e.name || '').toLowerCase();
          const sym = String(e.symbol || '').toLowerCase();
          return code === q || name === q || sym === rawQuery
            || (Array.isArray(e.aliases) && e.aliases.some((a) => String(a).toLowerCase() === q));
        });
        if (liveExact) {
          // 实时接口已有精确命中时，丢弃静态库里的弱子串候选（如 ANT 误配 PALANTIR）
          const strong = list.filter((m) => {
            const sym = String(m.symbol || '').toLowerCase();
            const code = String(m.code || '').toLowerCase();
            const name = String(m.name || '').toLowerCase();
            return sym === 'us' + q || code === q || name === q || sym === rawQuery
              || (Array.isArray(m.aliases) && m.aliases.some((a) => String(a).toLowerCase() === q));
          });
          if (strong.length) list = strong;
        }
        matches = list;
      }
    } catch (e) {
      liveSearchError = e && e.message ? e.message : String(e);
    }
  }
  if (market) matches = matches.filter((m) => matchMarket(m, market));
  matches = matches.slice(0, limit);
  const out = {
    ok: true,
    query,
    count: matches.length,
    matches,
    source,
    note: matches.length
      ? 'symbol 字段就是其它工具的标准入参；命中分数越高越可信。'
      : '没有匹配。可以换用代码、中文全名或拼音首字母再试。',
  };
  if (liveSearchError) out.liveSearchError = liveSearchError;
  return out;
}

async function tGetQuotes(args, ctx) {
  const offline = ctx.offline;
  const liveAllowed = !offline && asBool(args.live, true);
  const market = asStr(args.market);
  let wanted = asList(args.symbols);

  if (!wanted.length) {
    if (market) {
      wanted = universeSymbols()
        .filter((s) => matchMarket(s, market))
        .map((s) => s.symbol)
        .slice(0, asInt(args.limit, 40, 1, 200));
    } else {
      wanted = DEFAULT_QUOTE_SYMBOLS.slice();
    }
  }

  const resolved = [];
  const unknown = [];
  const resolvedPairs = await Promise.all(wanted.map(async (raw) => ({ raw, hit: await resolveSymbolForTool(raw, ctx, { allowLive: liveAllowed }) })));
  for (const { raw, hit } of resolvedPairs) {
    if (hit) resolved.push(hit);
    else unknown.push(raw);
  }
  if (!resolved.length) {
    throw new Error('没有识别出任何标的：' + wanted.join('、') + '。先用 search_symbols 确认代码。');
  }

  const limit = asInt(args.limit, 40, 1, 200);
  const target = [];
  const seen = new Set();
  for (const entry of resolved) {
    if (seen.has(entry.symbol)) continue;
    seen.add(entry.symbol);
    target.push(entry);
    if (target.length >= limit) break;
  }

  let live = { quotes: [], errors: [], via: 'offline' };
  if (liveAllowed) {
    try {
      live = await fetchQuotes(target.map((t) => t.symbol), { offline: false, timeoutMs: ctx.timeoutMs });
    } catch (e) {
      live = { quotes: [], errors: [{ source: 'network', message: String(e && e.message || e) }], via: 'fail' };
    }
  }

  const liveMap = new Map();
  for (const q of live.quotes || []) if (!liveMap.has(q.symbol)) liveMap.set(q.symbol, q);

  let staticEnv = null;
  let staticMap = new Map();
  if (liveMap.size < target.length) {
    try {
      staticEnv = readEnvelope('api/v1/quotes/latest.json');
      const rows = staticEnv.data && Array.isArray(staticEnv.data.quotes) ? staticEnv.data.quotes : [];
      staticMap = new Map(rows.map((q) => [q.symbol, q]));
    } catch {
      // 静态快照缺失不该拖垮已经拿到的实时行情
      staticEnv = null;
      staticMap = new Map();
    }
  }

  const quotes = [];
  let via = liveMap.size ? 'live' : 'static';
  let usedStatic = 0;
  const staticSymbols = [];
  for (const entry of target) {
    const liveRow = liveMap.get(entry.symbol);
    if (liveRow) {
      quotes.push({ ...liveRow, market: entry.market, kind: entry.kind, via: 'live', stale: false });
      continue;
    }
    const staticRow = staticMap.get(entry.symbol);
    if (staticRow) {
      usedStatic++;
      staticSymbols.push(entry.symbol);
      quotes.push({ ...staticRow, market: entry.market, kind: entry.kind, via: 'static', stale: true });
    }
  }
  if (!staticEnv) {
    try { staticEnv = readEnvelope('api/v1/quotes/latest.json'); } catch { staticEnv = null; }
  }
  if (liveMap.size && usedStatic) via = 'mixed';
  if (!quotes.length) {
    throw new Error('实时与静态快照都没有这批标的的行情：' + target.map((t) => t.symbol).join('、'));
  }

  const asofList = quotes.map((q) => q.quoteAt || q.updatedAt).filter((v) => Number.isFinite(v));
  const asof = asofList.length ? new Date(Math.max(...asofList)).toISOString() : (staticEnv ? staticEnv.meta.asof : null);
  // 只要有任何一行来自 api/v1 静态快照，就必须标 stale=true（冻结快照自身的 meta.stale 是构建时口径，不能代表现在）
  const stale = via !== 'live';
  const staticAsOf = staticEnv && staticEnv.meta ? staticEnv.meta.asof : null;
  const notes = [];
  if (via === 'static') {
    notes.push('实时抓取不可用，已回退 api/v1 静态快照' + (staticAsOf ? '（快照 asof ' + staticAsOf + '）' : '') + '；行级 via=static、stale=true。');
  }
  if (via === 'mixed') {
    notes.push('部分标的实时抓取失败，已用 api/v1 静态快照补齐：' + staticSymbols.join('、')
      + (staticAsOf ? '（快照 asof ' + staticAsOf + '）' : '') + '；这些行 via=static、stale=true。');
  }
  if (offline) notes.push('服务运行在离线模式，只读静态快照。');
  if (unknown.length) notes.push('未识别标的：' + unknown.join('、'));
  const staticSource = staticEnv && staticEnv.meta ? staticEnv.meta.source : '实时抓取不可用';
  const liveSource = '公开行情接口（腾讯 / 东方财富 / 币安）';

  return {
    ok: true,
    meta: {
      dataset: 'quotes.latest',
      asof,
      generatedAt: nowIso(),
      source: via === 'live' ? liveSource : (via === 'mixed' ? liveSource + ' + api/v1 静态快照补齐' : staticSource),
      stale,
      license: staticEnv ? staticEnv.meta.license : '',
      note: notes.join(' '),
    },
    via,
    count: quotes.length,
    requested: target.length,
    quotes,
    errors: live.errors || [],
  };
}

async function tGetKlines(args, ctx) {
  const rawSymbol = asStr(args.symbol);
  if (!rawSymbol) throw new Error('symbol 不能为空，例如 sh600519 / 600519 / 贵州茅台 / AAPL');
  const liveAllowed = !ctx.offline && asBool(args.live, true);
  const entry = await resolveSymbolForTool(rawSymbol, ctx, { allowLive: liveAllowed });
  if (!entry) throw new Error('无法识别标的：' + rawSymbol + '，请先用 search_symbols 查询。');
  // EM: 前缀的海外指数/外汇/商品/利率（如 EM:101.GC00Y）也是合法 K 线标的
  if (!/^(?:EM:[A-Za-z0-9.]{2,24}|[A-Za-z0-9.]{2,16})$/.test(entry.symbol)) throw new Error('标的代码格式不合法：' + entry.symbol);

  const period = asStr(args.period) || 'day';
  if (!['day', 'week', 'month'].includes(period)) throw new Error('period 只支持 day / week / month');
  const limit = asInt(args.limit, 120, 1, 400);

  let rows = [];
  let via = 'static';
  let error = null;
  if (liveAllowed) {
    try {
      const live = await fetchKlines(entry.symbol, period, limit, { offline: false, timeoutMs: ctx.timeoutMs });
      rows = live.rows || [];
      if (rows.length) via = 'live:' + (live.via || 'unknown');
      if (live.error) error = live.error;
    } catch (e) {
      error = String(e && e.message || e);
    }
  }

  let staticEnv = null;
  if (rows.length < 1) {
    const rel = 'api/v1/klines/' + entry.symbol + '.json';
    try {
      staticEnv = readEnvelope(rel);
      const block = staticEnv.data && staticEnv.data.periods && staticEnv.data.periods[period];
      const staticRows = block && Array.isArray(block.rows) ? block.rows : [];
      rows = staticRows.slice(-limit);
      via = 'static';
      if (block && block.stale) error = error || '静态快照标记为 stale';
    } catch (e) {
      throw new Error('实时 K 线取不到，且没有该标的的静态快照：' + entry.symbol + '（' + (error || e.message) + '）');
    }
  }
  if (!rows.length) throw new Error('该标的在 ' + period + ' 周期没有可用 K 线数据。');
  rows = rows.slice(-limit);

  if (!staticEnv) {
    try { staticEnv = readEnvelope('api/v1/klines/' + entry.symbol + '.json'); } catch { staticEnv = readEnvelope('api/v1/markets/klines.json'); }
  }
  const asof = lastTimeOf(rows);
  // 静态快照一律视为 stale（即使冻结文件自身 meta.stale 仍是构建时口径）
  const stale = via === 'static';
  return {
    ok: true,
    meta: {
      dataset: 'klines.symbol',
      asof,
      generatedAt: nowIso(),
      source: via.startsWith('live') ? '公开行情接口（腾讯 / 东方财富 / 币安）' : (staticEnv.meta.source || '静态快照'),
      stale,
      license: staticEnv.meta.license || '',
      note: via.startsWith('live')
        ? 'K 线只含时间与开高低收' + (error ? '；部分周期实时抓取异常：' + error : '')
        : '实时抓取不可用，已回退静态快照' + (asof ? '（截至 ' + asof + '）' : '') + '。',
    },
    symbol: entry.symbol,
    name: entry.name,
    market: entry.market,
    period,
    count: rows.length,
    via,
    rows,
  };
}

async function tGetEvents(args, ctx) {
  const env = (!ctx || ctx.offline)
    ? readEnvelope('api/v1/events/global.json')
    : (loadLocalEventsEnvelope() || readEnvelope('api/v1/events/global.json'));
  const category = asStr(args.category).toLowerCase();
  const country = asStr(args.country);
  const keyword = asStr(args.keyword).toLowerCase();
  const sinceRaw = asStr(args.since);
  const since = sinceRaw
    ? (/^\d+$/.test(sinceRaw) ? Number(sinceRaw) : Date.parse(sinceRaw))
    : null;
  if (sinceRaw && !Number.isFinite(since)) throw new Error('since 需要 ISO 时间或毫秒时间戳');
  const limit = asInt(args.limit, 50, 1, 200);

  let items = Array.isArray(env.data.events) ? env.data.events : [];
  if (category) items = items.filter((e) => String(e.category || '').toLowerCase() === category);
  if (country) items = items.filter((e) => String(e.country || '').includes(country));
  if (keyword) {
    items = items.filter((e) => [e.title, e.country, e.category, ...(e.relatedSymbols || [])]
      .some((v) => String(v || '').toLowerCase().includes(keyword)));
  }
  if (Number.isFinite(since)) {
    items = items.filter((e) => {
      const t = Date.parse(e.publishedAt);
      return Number.isFinite(t) && t >= since;
    });
  }
  items = items.slice(0, limit);
  return {
    ok: true,
    meta: metaOf(env),
    via: env.via || 'static',
    count: items.length,
    filters: { category: category || null, country: country || null, since: sinceRaw || null, keyword: keyword || null },
    events: items,
    note: 'severity 是本项目把上游 importance 映射出的 0-100 口径，不是上游原始字段；坐标为关键词地理定位，精度为国家/地区级。',
  };
}

async function tGetPredictionMarkets(args, ctx) {
  const env = (!ctx || ctx.offline)
    ? readEnvelope('api/v1/prediction/markets.json')
    : (loadLocalPredictionEnvelope() || readEnvelope('api/v1/prediction/markets.json'));
  const category = asStr(args.category).toLowerCase();
  const keyword = asStr(args.keyword).toLowerCase();
  const minP = asInt(args.min_percent, 0, 0, 100) / 100;
  const limit = asInt(args.limit, 20, 1, 100);

  let items = Array.isArray(env.data.events) ? env.data.events : [];
  if (category) items = items.filter((e) => String(e.category || '').toLowerCase() === category);
  if (keyword) {
    items = items.filter((e) => {
      const hay = [e.title, e.titleZh, e.category, ...(e.outcomes || []).map((o) => o.label + ' ' + (o.labelZh || ''))];
      return hay.some((v) => String(v || '').toLowerCase().includes(keyword));
    });
  }
  if (minP > 0) {
    items = items.filter((e) => (e.outcomes || []).some((o) => Number(o.probability) >= minP));
  }
  items = items.slice(0, limit).map((e) => ({
    ...e,
    outcomes: (e.outcomes || [])
      .slice()
      .sort((a, b) => Number(b.probability) - Number(a.probability))
      .slice(0, 8),
  }));
  return {
    ok: true,
    meta: metaOf(env),
    via: env.via || 'static',
    count: items.length,
    filters: { category: category || null, keyword: keyword || null, min_percent: Number.isFinite(minP) ? Math.round(minP * 100) : 0 },
    events: items,
    note: 'probability 是公开市场报价隐含的 0-1 事件概率，只读、仅供参考，不构成预测或投资建议；不含平台标识与链接。',
  };
}

function quarterMatch(reportDate, quarter) {
  const q = String(quarter || '').trim();
  if (!q) return true;
  const d = String(reportDate || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(q)) return d.startsWith(q);
  const m = /^(\d{4})[Qq]([1-4])$/.exec(q);
  if (m) {
    const month = ['03-31', '06-30', '09-30', '12-31'][Number(m[2]) - 1];
    return d === m[1] + '-' + month;
  }
  return d.includes(q);
}

async function tGetInstitutionHoldings(args, ctx) {
  const env = (!ctx || ctx.offline)
    ? readEnvelope('api/v1/institutions/holdings.json')
    : (loadLocalInstitutionsEnvelope() || readEnvelope('api/v1/institutions/holdings.json'));
  const kind = (asStr(args.kind) || '13f').toLowerCase();
  const institution = asStr(args.institution).toLowerCase();
  const quarter = asStr(args.quarter);
  const limit = asInt(args.limit, 50, 1, 200);
  const data = env.data || {};

  if (kind === 'etf') {
    const etf = data.etf || {};
    let funds = Array.isArray(etf.funds) ? etf.funds : [];
    if (institution) {
      funds = funds.filter((f) => [f.key, f.ticker, f.zh, f.name]
        .some((v) => String(v || '').toLowerCase().includes(institution)));
    }
    funds = funds.map((f) => ({ ...f, holdings: (f.holdings || []).slice(0, limit) }));
    return {
      ok: true,
      meta: metaOf(env),
      via: env.via || 'static',
      kind, count: funds.length,
      etf: { asOf: etf.asOf, published: etf.published, lagDays: etf.lagDays, funds, overlap: etf.overlap },
      note: 'ETF 持仓是发行方公开的全量持仓（规则化因子产品），不是基金经理主观判断。',
    };
  }

  if (kind === 'fund') {
    const fh = data.fundHoldings || {};
    const out = {
      reportDate: fh.reportDate,
      reportDateName: fh.reportDateName,
      lagDays: fh.lagDays,
      fundsReporting: fh.fundsReporting,
      topAdd: (Array.isArray(fh.topAdd) ? fh.topAdd : []).slice(0, limit),
      topTrim: (Array.isArray(fh.topTrim) ? fh.topTrim : []).slice(0, limit),
    };
    return {
      ok: true,
      meta: metaOf(env),
      via: env.via || 'static',
      kind, count: out.topAdd.length + out.topTrim.length,
      fundHoldings: out,
      note: '这是基金合计持仓（含 ETF/指数基金），被动申赎也会体现为加仓/减仓，不能读成主动基金经理的单边判断。',
    };
  }

  let institutions = Array.isArray(data.institutions) ? data.institutions : [];
  if (institution) {
    institutions = institutions.filter((x) => [x.slug, x.name, x.cik]
      .some((v) => String(v || '').toLowerCase().includes(institution)));
  }
  if (quarter) institutions = institutions.filter((x) => quarterMatch(x.reportDate, quarter));
  institutions = institutions.slice(0, 20).map((x) => ({
    ...x,
    holdings: (x.holdings || []).slice(0, limit),
    exits: (x.exits || []).slice(0, limit),
  }));
  return {
    ok: true,
    meta: metaOf(env),
    via: env.via || 'static',
    kind: '13f',
    count: institutions.length,
    filters: { institution: institution || null, quarter: quarter || null },
    institutions,
    note: '13F 为季度披露的美股多头持仓，含看涨/看跌期权；报告期末到提交日有滞后，lagDays 已单列。',
  };
}

function pickPoints(points, from, to, limit) {
  let rows = Array.isArray(points) ? points : [];
  if (from) rows = rows.filter((p) => String(p.date) >= String(from));
  if (to) rows = rows.filter((p) => String(p.date) <= String(to));
  if (limit && rows.length > limit) rows = rows.slice(-limit);
  return rows;
}

async function tGetMacroSeries(args) {
  const env = readEnvelope('api/v1/macro/series.json');
  const id = asStr(args.series_id);
  const country = asStr(args.country).toLowerCase();
  const indicator = asStr(args.indicator).toLowerCase();
  const from = asStr(args.from);
  const to = asStr(args.to);
  const limit = asInt(args.limit, 120, 1, 500);
  let series = Array.isArray(env.data.series) ? env.data.series : [];

  if (id) series = series.filter((s) => String(s.id).toLowerCase() === id.toLowerCase() || String(s.id).toLowerCase().includes(id.toLowerCase()));
  if (country) {
    series = series.filter((s) => [s.country, s.iso, s.name]
      .some((v) => String(v || '').toLowerCase().includes(country)));
  }
  if (indicator) series = series.filter((s) => String(s.indicator || '').toLowerCase() === indicator);

  series = series.slice(0, 50).map((s) => ({
    ...s,
    points: pickPoints(s.points, from, to, limit),
  }));
  return {
    ok: true,
    meta: metaOf(env),
    count: series.length,
    filters: { series_id: id || null, country: country || null, indicator: indicator || null, from: from || null, to: to || null },
    series,
    catalog: env.data.catalog || null,
    note: '世界银行指标为年度数据，最新非空年份为准；FRED 序列因前端不内置访问密钥默认未启用，只给出口径说明。',
  };
}

async function tGetFundProfile(args, ctx) {
  const code = asStr(args.code);
  if (!code) throw new Error('code 不能为空，例如 005827');
  const got = await fetchFundProfile(code, { offline: ctx.offline, timeoutMs: ctx.timeoutMs });
  const p = got.profile || {};
  const netWorth = (p.netWorth || []).slice(-60).map((row) => ({
    date: new Date(row.t).toISOString(),
    value: row.v,
    returnPct: row.r,
  }));
  const asof = netWorth.length ? netWorth[netWorth.length - 1].date : null;
  return {
    ok: true,
    meta: {
      dataset: 'fund.profile',
      asof,
      generatedAt: new Date(got.fetchedAt).toISOString(),
      source: '天天基金公开披露（pingzhongdata / fundmobapi）',
      stale: false,
      license: '公开披露的基金历史数据，仅用于信息展示；不构成投资建议。',
      note: '净值序列只返回最近 60 个点；其它卡片字段缺失表示上游未披露。',
    },
    fund: {
      name: p.name,
      code: p.code,
      rates: { old: p.rateOld, now: p.rateNew, minBuy: p.minBuy },
      returns: p.returns,
      position: p.position,
      rank: p.rank,
      scale: p.scale,
      holders: p.holders,
      allocation: p.alloc,
      performance: p.perfEval,
      managers: p.managers,
      netWorth,
      topStocks: (got.stocks || []).slice(0, 10),
    },
    note: '基金画像来自公开披露，历史业绩不代表未来；本站只展示统计事实，不给出操作建议。',
  };
}

async function tGetFinancials(args, ctx) {
  const rawSymbol = asStr(args.symbol);
  if (!rawSymbol) throw new Error('symbol 不能为空，例如 sh600519 / 600519 / 贵州茅台');
  const statement = asStr(args.statement) || 'indicators';
  if (!['indicators', 'income', 'balance', 'cashflow'].includes(statement)) {
    throw new Error('statement 只支持 indicators / income / balance / cashflow');
  }
  const periods = asInt(args.periods, 4, 1, statement === 'indicators' ? 12 : 8);
  // 先尝试解析宇宙里的中文名/别名；不在宇宙里的 6 位代码交给财报代码归一
  const entry = resolveSymbol(rawSymbol);
  const target = entry && entry.market === 'cn' ? entry.symbol : rawSymbol;

  let got = null;
  let liveErr = '';
  if (!ctx.offline) {
    try {
      got = await fetchFinancials(target, { statement, periods, timeoutMs: ctx.timeoutMs });
    } catch (e) {
      liveErr = String(e && e.message || e);
    }
  } else {
    liveErr = '离线模式：跳过实时抓取';
  }
  let fromStatic = false;
  if (!got) {
    const st = staticFinancials(target, statement, periods);
    if (st) {
      got = st;
      fromStatic = true;
    } else {
      throw new Error((liveErr || '实时财报接口不可用') + '；且该标的/报表没有静态快照（离线快照仅覆盖 universe 内部分 A 股）');
    }
  }
  const latest = got.rows[0] || {};
  const statementLabel = { indicators: '主要指标', income: '利润表', balance: '资产负债表', cashflow: '现金流量表' }[statement];
  return {
    ok: true,
    meta: {
      dataset: 'financials.' + statement,
      asof: latest.reportDate || null,
      generatedAt: fromStatic && got.generatedAt ? got.generatedAt : new Date(got.fetchedAt || Date.now()).toISOString(),
      source: fromStatic
        ? 'OpenFinLens 财报静态快照（东方财富公开披露离线副本）'
        : '东方财富公开财务数据接口（F10 主要指标 / 数据中心三大报表）',
      stale: fromStatic,
      license: '公开披露的定期报告数据，仅用于信息展示；不构成投资建议。',
      note: '目前仅覆盖 A 股（sh/sz/bj）；货币金额单位为人民币元，比率/同比为百分比（如 24.47 表示 24.47%），每股指标为元；缺失值为 null。' +
        (fromStatic ? ' 实时接口不可用' + (liveErr ? '（' + liveErr + '）' : '') + '，已回退静态快照。' : ''),
    },
    symbol: got.symbol,
    code: got.code,
    name: got.name || (entry && entry.name) || '',
    statement,
    statementLabel,
    count: got.rows.length,
    via: fromStatic ? 'static' : 'live:eastmoney',
    rows: got.rows,
  };
}

/* ---------------- 个股一页纸事实简报（组合现有工具，不新增外部数据源） ---------------- */

function roundTo(v, digits) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const p = Math.pow(10, digits);
  return Math.round(n * p) / p;
}

/* 日 K 事实统计：区间涨跌 / 最大回撤 / 年化波动 / 区间高低（只读时间与 OHLC）。 */
function klineFacts(rows) {
  const clean = (Array.isArray(rows) ? rows : [])
    .filter((r) => r && r.time !== undefined && r.time !== null && Number.isFinite(Number(r.close)))
    .map((r) => ({ time: String(r.time), high: Number(r.high), low: Number(r.low), close: Number(r.close) }))
    .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  if (clean.length < 2) return null;
  const closes = clean.map((r) => r.close);
  let peak = closes[0];
  let maxDD = 0;
  for (const c of closes) {
    if (c > peak) peak = c;
    if (peak > 0) maxDD = Math.max(maxDD, (peak - c) / peak * 100);
  }
  const rets = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i - 1] > 0) rets.push(closes[i] / closes[i - 1] - 1);
  }
  const mean = rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : 0;
  const variance = rets.length > 1
    ? rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (rets.length - 1)
    : 0;
  const highs = clean.map((r) => (Number.isFinite(r.high) ? r.high : r.close));
  const lows = clean.map((r) => (Number.isFinite(r.low) ? r.low : r.close));
  const first = closes[0];
  const last = closes[closes.length - 1];
  return {
    count: clean.length,
    from: clean[0].time,
    to: clean[clean.length - 1].time,
    lastClose: roundTo(last, 4),
    returnPct: roundTo((last / first - 1) * 100, 2),
    maxDrawdownPct: roundTo(maxDD, 2),
    high: roundTo(Math.max(...highs), 4),
    low: roundTo(Math.min(...lows), 4),
    volatilityAnnualPct: roundTo(Math.sqrt(Math.max(0, variance)) * Math.sqrt(252) * 100, 2),
  };
}

async function tGetStockBrief(args, ctx) {
  const rawSymbol = asStr(args.symbol);
  if (!rawSymbol) throw new Error('symbol 不能为空，例如 sh600519 / 600519 / 贵州茅台 / AAPL');
  const liveAllowed = !ctx.offline && asBool(args.live, true);
  const entry = await resolveSymbolForTool(rawSymbol, ctx, { allowLive: liveAllowed });
  if (!entry) throw new Error('无法识别标的：' + rawSymbol + '，请先用 search_symbols 查询。');
  const days = asInt(args.days, 60, 20, 250);
  const errors = [];
  const staleParts = [];

  let quote = null;
  let quoteVia = null;
  let quoteStale = false;
  try {
    const qr = await tGetQuotes({ symbols: [entry.symbol], live: true }, ctx);
    const q0 = qr && Array.isArray(qr.quotes) ? qr.quotes[0] : null;
    if (q0) {
      quoteVia = qr.via || null;
      quoteStale = qr.meta ? qr.meta.stale === true : false;
      if (quoteStale) staleParts.push('quote');
      quote = {
        symbol: q0.symbol, name: q0.name || '', market: q0.market || entry.market, price: q0.price,
        prevClose: q0.prevClose ?? null, open: q0.open ?? null, high: q0.high ?? null, low: q0.low ?? null,
        change: q0.change ?? null, changePct: q0.changePct ?? null,
        quoteAt: q0.quoteAt ?? null, updatedAt: q0.updatedAt ?? null,
      };
    } else {
      errors.push('quote: 无行情');
    }
  } catch (e) { errors.push('quote: ' + (e && e.message || e)); }

  let kline = null;
  let klineVia = null;
  let klineStale = false;
  try {
    const kr = await tGetKlines({ symbol: entry.symbol, period: 'day', limit: days, live: true }, ctx);
    klineVia = kr.via || null;
    klineStale = kr.meta ? kr.meta.stale === true : false;
    if (klineStale) staleParts.push('kline');
    const facts = klineFacts(kr.rows);
    if (facts) kline = { period: 'day', ...facts };
    else errors.push('kline: 日K 不足 2 根，无法计算区间统计');
  } catch (e) { errors.push('kline: ' + (e && e.message || e)); }

  let financials = null;
  if (entry.market === 'cn') {
    try {
      const fr = await tGetFinancials({ symbol: entry.symbol, statement: 'indicators', periods: 1 }, ctx);
      const r0 = fr && Array.isArray(fr.rows) ? fr.rows[0] : null;
      const finStale = !!(fr && fr.meta && fr.meta.stale);
      if (finStale) staleParts.push('financials');
      if (r0) {
        financials = {
          reportDate: r0.reportDate || null,
          reportName: r0.reportName || '',
          revenue: r0.revenue ?? null, revenueYoY: r0.revenueYoY ?? null,
          netProfit: r0.netProfit ?? null, netProfitYoY: r0.netProfitYoY ?? null,
          deductedNetProfit: r0.deductedNetProfit ?? null,
          roe: r0.roe ?? null, grossMargin: r0.grossMargin ?? null, netMargin: r0.netMargin ?? null,
          debtRatio: r0.debtRatio ?? null, eps: r0.eps ?? null, bps: r0.bps ?? null,
          operatingCashflowPerShare: r0.operatingCashflowPerShare ?? null,
          via: fr.via || null, stale: finStale,
        };
      }
    } catch (e) { errors.push('financials: ' + (e && e.message || e)); }
  }

  let valuation = null;
  if (entry.market === 'cn') {
    try {
      const vr = await tGetValuation({ symbol: entry.symbol }, ctx);
      const valStale = !!(vr && vr.meta && vr.meta.stale);
      if (valStale) staleParts.push('valuation');
      valuation = {
        totalMarketCap: vr.totalMarketCap, floatMarketCap: vr.floatMarketCap,
        totalMarketCapYi: vr.totalMarketCapYi, floatMarketCapYi: vr.floatMarketCapYi,
        peDynamic: vr.peDynamic, peStatic: vr.peStatic, peTtm: vr.peTtm, pb: vr.pb,
        turnoverPct: vr.turnoverPct, roe: vr.roe,
        via: vr.via || null, stale: valStale,
      };
    } catch (e) { errors.push('valuation: ' + (e && e.message || e)); }
  }

  let announcements = null;
  let earnings = null;
  if (entry.market === 'cn') {
    try {
      const ar = await tGetAnnouncements({ symbol: entry.symbol, limit: 5 }, ctx);
      const annStale = !!(ar && ar.meta && ar.meta.stale);
      if (annStale) staleParts.push('announcements');
      announcements = {
        count: ar.rows.length,
        latestDate: ar.summary ? ar.summary.latestDate : null,
        rows: ar.rows.map((r) => ({ noticeDate: r.noticeDate, title: r.title, type: r.type })),
        via: ar.via || null, stale: annStale,
      };
    } catch (e) { errors.push('announcements: ' + (e && e.message || e)); }
    try {
      const er = await tGetEarningsCalendar({ symbol: entry.symbol, limit: 4 }, ctx);
      const earnStale = !!(er && er.meta && er.meta.stale);
      if (earnStale) staleParts.push('earnings');
      earnings = {
        latestReportDate: er.summary ? er.summary.latestReportDate : null,
        latestReportName: er.summary ? er.summary.latestReportName : '',
        rows: er.rows.map((r) => ({ reportDate: r.reportDate, reportName: r.reportName, appointDate: r.appointDate, actualPublishDate: r.actualPublishDate, published: r.published })),
        via: er.via || null, stale: earnStale,
      };
    } catch (e) { errors.push('earnings: ' + (e && e.message || e)); }
  }

  let events = [];
  let eventsAsOf = null;
  let eventsStale = false;
  try {
    const env = (!ctx || ctx.offline)
      ? readEnvelope('api/v1/events/global.json')
      : (loadLocalEventsEnvelope() || readEnvelope('api/v1/events/global.json'));
    eventsAsOf = env.meta ? env.meta.asof : null;
    eventsStale = envelopeStale(env);
    if (eventsStale) staleParts.push('events');
    const nm = entry.name || '';
    events = (Array.isArray(env.data.events) ? env.data.events : [])
      .filter((e) => {
        if (!e) return false;
        const rel = Array.isArray(e.relatedSymbols) ? e.relatedSymbols : [];
        return rel.includes(entry.symbol) || (nm.length >= 2 && String(e.title || '').includes(nm));
      })
      .slice(0, 5)
      .map((e) => ({
        id: e.id, title: e.title, category: e.category || 'other',
        publishedAt: e.publishedAt || null, severity: e.severity ?? null, source: e.source || null,
      }));
  } catch (e) { errors.push('events: ' + (e && e.message || e)); }

  if (!quote && !kline && !financials && !valuation && !announcements && !earnings && !events.length) {
    throw new Error('该标的没有任何可用数据：' + entry.symbol + (errors.length ? '（' + errors.join('；') + '）' : ''));
  }
  const asof = (quote && quote.quoteAt ? iso(quote.quoteAt) : null)
    || (kline ? kline.to : null) || (financials && financials.reportDate) || eventsAsOf || null;
  const stale = staleParts.length > 0 || errors.length > 0;
  return {
    ok: true,
    meta: {
      dataset: 'stock.brief',
      asof,
      generatedAt: nowIso(),
      source: '组合：get_quotes + get_klines + get_financials + get_valuation + get_announcements + get_earnings_calendar + api/v1/events/global.json',
      stale,
      license: '公开行情、K 线与财报披露的客观摘要，仅用于信息展示与研究；不构成投资建议。',
      note: '一页纸事实摘要：行情 + 近 ' + days + ' 个交易日 K 线统计 + A 股最新一期主要指标 + A 股估值快照（市值 / PE 动·静·TTM / PB / 换手率 / ROE）+ 最近 5 条公告（披露日期/标题/分类）+ 最近 4 期财报披露安排（预约/实际披露日）+ 相关全球事件（最多 5 条）。各分项自带 via/stale；缺失为 null，不补造，不判断贵贱。'
        + (staleParts.length ? ' 滞后分项：' + staleParts.join('、') + '。' : '')
        + (errors.length ? ' 部分分项不可用：' + errors.join('；') + '。' : ''),
    },
    symbol: entry.symbol,
    name: (quote && quote.name) || entry.name || entry.symbol,
    market: entry.market || '',
    code: entry.code || '',
    quote: quote ? { ...quote, via: quoteVia, stale: quoteStale } : null,
    kline: kline ? { ...kline, via: klineVia, stale: klineStale } : null,
    financials,
    valuation,
    announcements,
    earnings,
    events,
    errors,
  };
}

/* ---------------- 个股资金流（A 股，东财公开资金流日线；实时失败/离线回退静态快照） ---------------- */
function moneyFlowFacts(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const sum = (k) => roundTo(rows.reduce((s, r) => s + (typeof r[k] === 'number' ? r[k] : 0), 0), 2);
  const mainNetSum = sum('mainNet');
  const latest = rows[rows.length - 1];
  const positives = rows.filter((r) => typeof r.mainNet === 'number' && r.mainNet > 0).length;
  let maxIn = null, maxOut = null;
  rows.forEach((r) => {
    if (typeof r.mainNet !== 'number') return;
    if (!maxIn || r.mainNet > maxIn.mainNet) maxIn = { date: r.date, mainNet: r.mainNet };
    if (!maxOut || r.mainNet < maxOut.mainNet) maxOut = { date: r.date, mainNet: r.mainNet };
  });
  return {
    days: rows.length,
    latestDate: latest.date,
    latestMainNet: latest.mainNet, latestMainPct: latest.mainPct,
    mainNetSum,
    mainNetSumYi: roundTo(mainNetSum / 1e8, 2),
    superLargeNetSum: sum('superLargeNet'), largeNetSum: sum('largeNet'),
    mediumNetSum: sum('mediumNet'), smallNetSum: sum('smallNet'),
    positiveDays: positives, negativeDays: rows.length - positives,
    maxInflowDay: maxIn, maxOutflowDay: maxOut,
  };
}

async function tGetMoneyFlow(args, ctx) {
  const rawSymbol = asStr(args.symbol);
  if (!rawSymbol) throw new Error('symbol 不能为空，例如 sh600519 / 600519 / 贵州茅台');
  const entry = resolveSymbol(rawSymbol);
  const target = entry && entry.market === 'cn' ? entry.symbol : rawSymbol;
  if (!cnFlowTarget(target)) throw new Error('get_money_flow 目前只支持 A 股（sh/sz/bj + 6 位数字，或中文名 / 拼音首字母）');
  const days = asInt(args.days, 20, 5, 120);
  let got = null;
  let liveErr = '';
  const liveAllowed = !ctx.offline && asBool(args.live, true);
  if (liveAllowed) {
    try {
      got = await fetchMoneyFlow(target, { timeoutMs: ctx.timeoutMs });
    } catch (e) {
      liveErr = String(e && e.message || e);
      if (liveErr.includes('只支持 A 股')) throw new Error(liveErr);
    }
  } else {
    liveErr = ctx.offline ? '离线模式：跳过实时抓取' : 'live=false：跳过实时抓取';
  }
  let fromStatic = false;
  if (!got) {
    const st = staticMoneyFlow(target, days);
    if (st) { got = st; fromStatic = true; }
    else throw new Error((liveErr || '实时资金流接口不可用') + '；且该标的没有资金流静态快照（离线快照仅覆盖 universe 内部分 A 股）');
  }
  const rows = got.rows.slice(-days);
  const facts = moneyFlowFacts(rows);
  return {
    ok: true,
    meta: {
      dataset: 'money.flow',
      asof: facts ? facts.latestDate : null,
      generatedAt: nowIso(),
      source: fromStatic
        ? 'OpenFinLens 资金流静态快照（东方财富公开个股资金流离线副本）'
        : '东方财富公开个股资金流接口（日线）',
      stale: fromStatic,
      license: '公开行情资金流向统计，仅用于信息展示与研究；不构成投资建议。',
      note: 'A 股个股资金流日线（最近 ' + days + ' 个交易日，按日期升序）：主力/超大单/大单/中单/小单净流入（金额单位：元，正=净流入、负=净流出）与净占比（百分比）；summary 给出区间合计、正负天数与极值日。资金流按成交单金额分类统计，不代表真实交易者身份，不构成投资建议。'
        + (fromStatic ? ' 实时接口不可用' + (liveErr ? '（' + liveErr + '）' : '') + '，已回退静态快照。' : (liveErr ? ' 实时抓取异常：' + liveErr : '')),
    },
    symbol: got.symbol,
    code: got.code,
    name: got.name || (entry && entry.name) || '',
    market: 'cn',
    via: fromStatic ? 'static' : 'live:eastmoney',
    days,
    count: rows.length,
    summary: facts,
    rows,
  };
}

/* ---------------- A 股公告检索（东财公开公告接口；实时失败/离线回退静态快照） ---------------- */
function announcementsFacts(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const byType = {};
  for (const r of rows) {
    const k = (r && r.type) || '未分类';
    byType[k] = (byType[k] || 0) + 1;
  }
  const latest = rows[0];
  return {
    count: rows.length,
    latestDate: latest.noticeDate,
    latestTitle: latest.title,
    earliestDate: rows[rows.length - 1].noticeDate,
    typeCount: Object.keys(byType).length,
    byType,
  };
}

function validIsoDay(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

async function tGetAnnouncements(args, ctx) {
  const rawSymbol = asStr(args.symbol);
  if (!rawSymbol) throw new Error('symbol 不能为空，例如 sh600519 / 600519 / 贵州茅台');
  const entry = resolveSymbol(rawSymbol);
  const target = entry && entry.market === 'cn' ? entry.symbol : rawSymbol;
  if (!cnFlowTarget(target)) throw new Error('get_announcements 目前只支持 A 股（sh/sz/bj + 6 位数字，或中文名 / 拼音首字母）');
  const limit = asInt(args.limit, 10, 1, 20);
  const sinceRaw = asStr(args.since);
  if (sinceRaw && !validIsoDay(sinceRaw)) throw new Error('since 需为 YYYY-MM-DD 日期（例如 2026-01-01）');
  const since = sinceRaw || null;
  let got = null;
  let liveErr = '';
  const liveAllowed = !ctx.offline && asBool(args.live, true);
  if (liveAllowed) {
    try {
      // 带 since 时先多取一窗（最多 20 条）再过滤：否则 limit 条里恰好没有满足 since 的会漏掉更早但仍符合的公告
      got = await fetchAnnouncements(target, { limit: since ? Math.max(limit, 20) : limit, timeoutMs: ctx.timeoutMs });
    } catch (e) {
      liveErr = String(e && e.message || e);
      if (liveErr.includes('只支持 A 股')) throw new Error(liveErr);
    }
  } else {
    liveErr = ctx.offline ? '离线模式：跳过实时抓取' : 'live=false：跳过实时抓取';
  }
  let fromStatic = false;
  if (!got) {
    const st = staticAnnouncements(target, limit, since);
    if (st) { got = st; fromStatic = true; }
    else throw new Error((liveErr || '实时公告接口不可用') + '；且该标的没有公告静态快照（离线快照仅覆盖 universe 内部分 A 股）');
  }
  const rows = selectAnnouncements(got.rows, since, limit);
  const facts = announcementsFacts(rows);
  return {
    ok: true,
    meta: {
      dataset: 'announcements.stock',
      asof: facts ? facts.latestDate : null,
      generatedAt: nowIso(),
      source: fromStatic
        ? 'OpenFinLens 公告静态快照（东方财富公开公告索引离线副本）'
        : '东方财富公开公告接口（A 股公告标题索引）',
      stale: fromStatic,
      license: '公开披露公告索引（标题/日期/分类），仅用于信息展示与研究；不构成投资建议。',
      note: 'A 股公告检索（最近最多 ' + limit + ' 条，按披露日期倒序）：仅返回披露日期、标题与公告分类；不收录正文与链接'
        + (since ? '；since=' + since + ' 在抓取窗口内先过滤再按 limit 截取（实时窗口最多 20 条，静态快照仅最近 10 条）' : '')
        + '。公告标题为原始披露文本的事实性摘录，不构成投资建议。'
        + (fromStatic ? ' 实时接口不可用' + (liveErr ? '（' + liveErr + '）' : '') + '，已回退静态快照。' : (liveErr ? ' 实时抓取异常：' + liveErr : '')),
    },
    symbol: got.symbol,
    code: got.code,
    name: got.name || (entry && entry.name) || '',
    market: 'cn',
    via: fromStatic ? 'static' : 'live:eastmoney',
    limit,
    since,
    count: rows.length,
    summary: facts,
    rows,
  };
}

/* ---------------- A 股估值快照（东财公开行情接口）；实时失败/离线回退静态快照 ---------------- */
const VALUATION_KEYS = ['price', 'totalMarketCap', 'floatMarketCap', 'peDynamic', 'peStatic', 'peTtm', 'pb', 'turnoverPct', 'roe', 'revenueYoY', 'netProfitYoY', 'grossMargin', 'netMargin', 'debtRatio'];

async function tGetValuation(args, ctx) {
  const rawSymbol = asStr(args.symbol);
  if (!rawSymbol) throw new Error('symbol 不能为空，例如 sh600519 / 600519 / 贵州茅台');
  const entry = resolveSymbol(rawSymbol);
  const target = entry && entry.market === 'cn' ? entry.symbol : rawSymbol;
  if (!cnFlowTarget(target)) throw new Error('get_valuation 目前只支持 A 股（sh/sz/bj + 6 位数字，或中文名 / 拼音首字母）');
  let got = null;
  let liveErr = '';
  const liveAllowed = !ctx.offline && asBool(args.live, true);
  if (liveAllowed) {
    try {
      got = await fetchValuation(target, { timeoutMs: ctx.timeoutMs });
    } catch (e) {
      liveErr = String(e && e.message || e);
      if (liveErr.includes('只支持 A 股')) throw new Error(liveErr);
    }
  } else {
    liveErr = ctx.offline ? '离线模式：跳过实时抓取' : 'live=false：跳过实时抓取';
  }
  let fromStatic = false;
  if (!got) {
    const st = staticValuation(target);
    if (st) { got = st; fromStatic = true; }
    else throw new Error((liveErr || '实时估值接口不可用') + '；且该标的没有估值静态快照（离线快照仅覆盖 universe 内部分 A 股）');
  }
  const metrics = {};
  for (const k of VALUATION_KEYS) metrics[k] = got[k] === undefined ? null : got[k];
  const yi = (v) => (typeof v === 'number' && Number.isFinite(v)) ? roundTo(v / 1e8, 2) : null;
  return {
    ok: true,
    meta: {
      dataset: 'valuation.stock',
      asof: fromStatic ? (got.generatedAt || null) : nowIso(),
      generatedAt: nowIso(),
      source: fromStatic
        ? 'OpenFinLens 估值静态快照（东方财富公开行情接口离线副本）'
        : '东方财富公开行情接口（push2 stock/get 估值字段）',
      stale: fromStatic,
      license: '公开行情与财务估值指标，仅用于信息展示与研究；不构成投资建议。',
      note: 'A 股个股估值快照：总/流通市值（元，另给 *Yi 亿元）、市盈率（peDynamic 最新报告期年化 / peStatic 最近年报 / peTtm 最近四个季度）、市净率、换手率、ROE、毛利率/净利率/资产负债率、营收/净利同比（百分比）。亏损股的市盈率可能为负数或 null，缺失值为 null（不补 0）；估值倍数仅为公开行情事实转述，不判断贵贱，不构成投资建议。'
        + (fromStatic ? ' 实时接口不可用' + (liveErr ? '（' + liveErr + '）' : '') + '，已回退静态快照。' : (liveErr ? ' 实时抓取异常：' + liveErr : '')),
    },
    symbol: got.symbol,
    code: got.code || (entry && entry.code) || '',
    name: got.name || (entry && entry.name) || '',
    market: 'cn',
    via: fromStatic ? 'static' : 'live:eastmoney',
    totalMarketCapYi: yi(got.totalMarketCap),
    floatMarketCapYi: yi(got.floatMarketCap),
    ...metrics,
  };
}

/* ---------------- A 股财报预约披露日历（东财数据中心公开接口；实时失败/离线回退静态快照） ---------------- */
function earningsFacts(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const published = rows.filter((r) => r.published).length;
  const upcoming = rows.filter((r) => !r.published && r.appointDate).map((r) => r.appointDate).sort();
  const latestReport = rows.slice().sort((a, b) => (a.reportDate < b.reportDate ? 1 : a.reportDate > b.reportDate ? -1 : 0))[0];
  return {
    count: rows.length,
    publishedCount: published,
    unpublishedCount: rows.length - published,
    latestReportDate: latestReport ? latestReport.reportDate : null,
    latestReportName: latestReport ? latestReport.reportName : '',
    nextAppointDate: upcoming.length ? upcoming[0] : null,
  };
}

function plusDays(day, n) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

async function tGetEarningsCalendar(args, ctx) {
  const rawSymbol = asStr(args.symbol);
  let targetSymbol = '';
  let entry = null;
  if (rawSymbol) {
    entry = resolveSymbol(rawSymbol);
    targetSymbol = entry && entry.market === 'cn' ? entry.symbol : rawSymbol;
    if (!cnFlowTarget(targetSymbol)) throw new Error('get_earnings_calendar 的 symbol 仅支持 A 股（sh/sz/bj + 6 位数字，或中文名 / 拼音首字母）');
  }
  const fromRaw = asStr(args.from);
  const toRaw = asStr(args.to);
  if (fromRaw && !validIsoDay(fromRaw)) throw new Error('from 需为 YYYY-MM-DD 日期（例如 2026-01-01）');
  if (toRaw && !validIsoDay(toRaw)) throw new Error('to 需为 YYYY-MM-DD 日期（例如 2026-12-31）');
  if (fromRaw && toRaw && fromRaw > toRaw) throw new Error('from 不能晚于 to');
  if (!targetSymbol && !fromRaw && !toRaw) {
    // 不传参 = 未来 90 天全市场预约披露
  }
  const limit = asInt(args.limit, 10, 1, 50);
  const hasRange = !!(fromRaw || toRaw);
  const mode = targetSymbol && !hasRange ? 'symbol' : 'calendar';
  const today = nowIso().slice(0, 10);
  let from = null;
  let to = null;
  if (mode === 'calendar') {
    from = fromRaw || today;
    to = toRaw || plusDays(from, 90);
    if (from > to) throw new Error('from 不能晚于 to');
  }
  let got = null;
  let liveErr = '';
  const liveAllowed = !ctx.offline && asBool(args.live, true);
  if (liveAllowed) {
    try {
      got = mode === 'symbol'
        ? await fetchEarningsCalendar({ symbol: targetSymbol, limit, timeoutMs: ctx.timeoutMs })
        : await fetchEarningsCalendar({ symbol: targetSymbol || null, from, to, limit, timeoutMs: ctx.timeoutMs });
    } catch (e) {
      liveErr = String(e && e.message || e);
      if (liveErr.includes('仅支持 A 股')) throw new Error(liveErr);
    }
  } else {
    liveErr = ctx.offline ? '离线模式：跳过实时抓取' : 'live=false：跳过实时抓取';
  }
  let fromStatic = false;
  if (!got) {
    fromStatic = true;
    if (targetSymbol) {
      const st = staticEarningsSymbol(targetSymbol, mode === 'symbol' ? limit : 20);
      if (!st) throw new Error((liveErr || '实时财报日历接口不可用') + '；且该标的没有财报日历静态快照（离线快照仅覆盖 universe 内部分 A 股）');
      got = st;
    } else {
      got = staticEarningsCalendar(from, to, limit);
    }
  }
  let rows = Array.isArray(got.rows) ? got.rows.slice() : [];
  if (targetSymbol && hasRange) rows = rows.filter((r) => r.appointDate && r.appointDate >= from && r.appointDate <= to);
  rows = rows.slice(0, limit);
  const facts = earningsFacts(rows);
  const target = targetSymbol ? cnFlowTarget(targetSymbol) : null;
  return {
    ok: true,
    meta: {
      dataset: 'earnings.calendar',
      asof: facts ? (facts.latestReportDate || facts.nextAppointDate || null) : null,
      generatedAt: nowIso(),
      source: fromStatic
        ? 'OpenFinLens 财报日历静态快照（东方财富数据中心 RPT_PUBLIC_BS_APPOIN 离线副本）'
        : '东方财富数据中心公开接口（RPT_PUBLIC_BS_APPOIN 预约披露时间）',
      stale: fromStatic,
      license: '公开披露时间安排（预约 / 实际披露日），仅用于信息展示与研究；不构成投资建议。',
      note: 'A 股财报预约披露日历：' + (mode === 'symbol'
        ? '个股最近报告期按报告期倒序'
        : '按预约披露日升序（窗口 ' + from + ' ~ ' + to + '）')
        + '，返回报告期、报告名、预约披露日、首次预约日、实际披露日与是否已披露（以实际披露日存在为准）。预约日为交易所披露安排，实际披露可能提前或延后，以公司公告为准；不构成投资建议。'
        + (fromStatic ? ' 实时接口不可用' + (liveErr ? '（' + liveErr + '）' : '') + '，已回退静态快照。' : (liveErr ? ' 实时抓取异常：' + liveErr : '')),
    },
    mode,
    symbol: targetSymbol || null,
    code: target ? target.code : '',
    name: (entry && entry.name) || (rows[0] && rows[0].name) || '',
    via: fromStatic ? 'static' : 'live:eastmoney',
    from: mode === 'calendar' ? from : null,
    to: mode === 'calendar' ? to : null,
    count: rows.length,
    summary: facts,
    rows,
  };
}

/* ---------------- 工具 18~22：6 源快讯 / 实时宏观+压力推演 / 美股信号 / 白话金融 / 本机用户记录 ---------------- */

async function tGetNews(args, ctx) {
  const limit = asInt(args.limit, 30, 1, 120);
  const liveAllowed = !ctx.offline && asBool(args.live, true);
  const useMyPrefs = asBool(args.use_my_prefs, false);
  const recordsPath = asStr(args.records_path);

  let sources = asList(args.sources);
  let tags = asList(args.tags);
  let customTags = asList(args.custom_tags);
  let mutes = asList(args.mutes);
  let onlyImportant = asBool(args.only_important, false);
  let watchlist = [];
  let prefsAppliedFrom = null;

  if (useMyPrefs) {
    const rec = readUserRecords({ section: 'all', recordsPath });
    if (rec && rec.records) {
      if (Array.isArray(rec.records.watchlist)) watchlist = rec.records.watchlist;
      const np = rec.records.newsPrefs;
      if (np && typeof np === 'object') {
        if (!sources.length && Array.isArray(np.sources)) sources = np.sources.slice();
        if (!tags.length && Array.isArray(np.tags)) tags = np.tags.slice();
        if (!customTags.length && Array.isArray(np.customTags)) customTags = np.customTags.slice();
        if (!mutes.length && Array.isArray(np.mutes)) mutes = np.mutes.slice();
        if (args.only_important === undefined && np.onlyImportant) onlyImportant = true;
      }
      prefsAppliedFrom = rec.found ? rec.sourcePath : null;
    }
  }

  const keyword = asStr(args.keyword);
  const filterOpts = { sources, tags, customTags, mutes, onlyImportant, keyword, watchlist, limit, timeoutMs: ctx.timeoutMs };

  let result = null;
  let via = 'static';
  let stale = true;
  let sourceLabel = 'api/v1/events/global.json 静态事件快照';
  let asof = null;
  let errors = [];
  const notes = [];

  if (liveAllowed) {
    try {
      const live = await fetchNews({ ...filterOpts, offline: false });
      if (live && live.totalFetched > 0) {
        result = live;
        via = 'live';
        stale = false;
        sourceLabel = '6 源 7×24 极速财经快讯（金十 / 财联社 / 华尔街见闻 / 格隆汇 / 东财7×24 / 新浪7×24）';
        errors = live.errors || [];
        const times = (live.items || []).map((x) => x.time).filter((v) => Number.isFinite(v));
        asof = times.length ? new Date(Math.max(...times)).toISOString() : nowIso();
      } else {
        errors = (live && live.errors) || [{ source: 'news', message: '实时快讯返回空结果' }];
      }
    } catch (e) {
      errors = [{ source: 'news', message: String(e && e.message || e) }];
    }
  } else {
    notes.push(ctx.offline ? '离线模式，已回退静态全球事件快照。' : 'live=false，已回退静态全球事件快照。');
  }

  if (!result) {
    const env = readEnvelope('api/v1/events/global.json');
    const rawEvents = env.data && Array.isArray(env.data.events) ? env.data.events : [];
    const adapted = rawEvents.map((ev) => ({
      id: ev.id,
      title: ev.title,
      summary: '',
      url: ev.sourceUrl || '',
      time: ev.publishedAt ? Date.parse(ev.publishedAt) : NaN,
      source: ev.source || '全球事件',
      feed: 'events',
      feedLabel: ev.source || '事件',
      important: ev.importance === 'high',
    }));
    const fb = applyNewsFilter(adapted, filterOpts);
    result = { ...fb, totalFetched: adapted.length, sourceStatus: { events: adapted.length }, errors };
    via = 'static';
    stale = true;
    asof = env.meta.asof;
    if (liveAllowed) notes.push('实时快讯不可用，已回退 api/v1/events/global.json 静态快照。');
  }

  if (useMyPrefs) {
    notes.push(prefsAppliedFrom ? '已读取用户本机新闻流偏好与自选股。' : 'use_my_prefs=true，但本机未找到 user-records.json，按显式参数/默认规则返回。');
  }
  if (result.filteredBrandCount > 0) {
    notes.push('按合规口径剔除 ' + result.filteredBrandCount + ' 条含第三方预测平台品牌字样的快讯。');
  }
  notes.push('仅展示客观快讯与语义标签，不构成投资建议。');

  return {
    ok: true,
    meta: {
      dataset: 'news.wire',
      asof,
      generatedAt: nowIso(),
      source: sourceLabel,
      stale,
      license: '公开快讯聚合，仅用于信息展示与研究；不构成投资建议。',
      note: notes.join(' '),
    },
    via,
    useMyPrefs,
    prefsSource: prefsAppliedFrom,
    totalFetched: result.totalFetched,
    totalAfterDedupe: result.totalAfterDedupe,
    totalMatched: result.totalMatched,
    filteredBrandCount: result.filteredBrandCount || 0,
    sourceStatus: result.sourceStatus || {},
    appliedPrefs: result.appliedPrefs,
    availableTags: result.availableTags,
    presets: result.presets,
    count: result.items.length,
    items: result.items,
    errors: result.errors || errors,
  };
}

async function tGetMacroLive(args, ctx) {
  const country = asStr(args.country) || 'all';
  if (!['all', 'cn', 'us'].includes(country)) throw new Error('country 只支持 all / cn / us');
  const includeCalendar = asBool(args.include_calendar, true);
  const stressPreset = asStr(args.stress_preset);
  const shocks = args.shocks && typeof args.shocks === 'object' && !Array.isArray(args.shocks) ? args.shocks : null;
  const liveAllowed = !ctx.offline && asBool(args.live, true);

  const live = await fetchMacroLive({
    country,
    includeCalendar,
    stressPreset,
    shocks,
    offline: !liveAllowed,
    timeoutMs: ctx.timeoutMs,
  });

  let via = live.via;
  let stale = via !== 'live:eastmoney';
  let asof = live.updatedAt ? new Date(live.updatedAt).toISOString() : null;
  let staticFallback = null;
  const notes = [];

  if (stale) {
    try {
      const env = readEnvelope('api/v1/macro/series.json');
      const rows = env.data && Array.isArray(env.data.series) ? env.data.series : [];
      const pickIso = country === 'cn' ? ['CN'] : (country === 'us' ? ['US'] : ['CN', 'US']);
      const matched = rows.filter((s) => pickIso.includes(String(s.iso || '').toUpperCase()));
      staticFallback = matched.map((s) => {
        const pts = Array.isArray(s.points) ? s.points : [];
        const latest = pts.length ? pts[pts.length - 1] : null;
        return { id: s.id, name: s.name, country: s.country, iso: s.iso, indicator: s.indicator, unit: s.unit, freq: s.freq, latest };
      });
      via = 'static';
      asof = env.meta.asof;
      notes.push((live.error || '实时宏观接口不可用') + '，已回退世界银行年度快照。');
    } catch {
      notes.push(live.error || '实时宏观接口不可用且无静态快照。');
    }
  }
  notes.push('宏观压力推演基于示例经验弹性，始终可离线运行；仅用于理解传导方向与相对敏感度，非预测、不构成投资建议。');

  return {
    ok: true,
    meta: {
      dataset: 'macro.live',
      asof,
      generatedAt: nowIso(),
      source: via === 'live:eastmoney'
        ? '东方财富数据中心（中美月度宏观 + 美国经济日历）+ MacroLab 六因子压力推演'
        : '世界银行年度宏观快照（回退）+ MacroLab 六因子压力推演',
      stale,
      license: '公开宏观统计与教学性压力推演；不构成投资建议。',
      note: notes.join(' '),
    },
    via,
    country,
    cn: live.cn,
    us: live.us,
    calendar: includeCalendar ? live.calendar : [],
    staticFallback,
    stress: live.stress,
    availablePresets: live.availablePresets,
    stressFactors: live.stressFactors,
    stressDisclaimer: live.stressDisclaimer,
    error: live.error,
  };
}

async function tGetUsSignals(args, ctx) {
  const filter = asStr(args.filter) || 'all';
  if (!['all', 'ob', 'os', 'obr', 'osr', 'wob', 'wos', 'watch'].includes(filter)) {
    throw new Error('filter 只支持 all / ob / os / obr / osr / wob / wos / watch');
  }
  const symbol = asStr(args.symbol);
  const limit = asInt(args.limit, 50, 1, 200);
  const liveAllowed = !ctx.offline && asBool(args.live, true);

  const res = await loadUsSignals({ filter, symbol, limit, offline: !liveAllowed, timeoutMs: ctx.timeoutMs });
  if (!res.found) {
    return {
      ok: true,
      meta: {
        dataset: 'us.signals',
        asof: null,
        generatedAt: nowIso(),
        source: '本机 us-signals.json 缓存 / GitHub data 分支',
        stale: true,
        license: '公开技术指标计算结果，仅用于事实陈述；不构成投资建议。',
        note: liveAllowed
          ? '本机与远端均未找到 us-signals.json 快照。'
          : '本机未找到 us-signals.json 快照且当前处于离线模式。',
      },
      found: false,
      via: 'empty',
      filter,
      symbol: res.symbol || symbol || null,
      symbolMatched: res.symbolMatched,
      searchedPaths: res.searchedPaths || [],
      count: 0,
      total: 0,
      spmo: null,
      items: [],
    };
  }

  return {
    ok: true,
    meta: {
      dataset: 'us.signals',
      asof: (res.marketClock && res.marketClock.marketDate) || null,
      generatedAt: nowIso(),
      source: res.via === 'local' ? '本机 us-signals.json 快照' : 'GitHub data 分支 us-signals.json',
      stale: res.via === 'local',
      license: '公开技术指标计算结果，仅用于事实陈述；不构成投资建议。',
      note: '美股日/周线 RSI6/14 与 Vegas 三通道扫描结果（含 SPMO 标签）；只报技术指标事实，不构成买卖建议。'
        + (res.symbol && res.symbolMatched === false ? ' 快照中未命中请求的 symbol（未用其它标的替代）。' : '')
        + (res.symbol && res.symbolMatched === true && filter !== 'all' && res.count === 0 ? ' 快照中已命中 ' + res.symbol + '，但当前不满足 filter=' + filter + ' 条件。' : ''),
    },
    found: true,
    via: res.via,
    sourcePath: res.sourcePath,
    filter,
    symbol: res.symbol || symbol || null,
    symbolMatched: res.symbolMatched,
    marketClock: res.marketClock,
    summary: res.summary,
    spmo: res.spmo,
    total: res.total,
    count: res.count,
    items: res.items,
  };
}

async function tSearchGlossary(args) {
  const id = asStr(args.id);
  const query = asStr(args.query);
  const category = asStr(args.category);
  const limit = asInt(args.limit, 15, 1, 100);
  const res = searchGlossary({ id, query, category, limit });
  return {
    ok: true,
    meta: {
      dataset: 'academy.glossary',
      asof: res.generatedAt,
      generatedAt: nowIso(),
      source: 'OpenFinLens 白话金融百科全书（apps/academy/data/content/glossary.json，本地离线）',
      stale: false,
      license: '科普解释文本，仅用于知识查阅；不构成投资建议。',
      note: '共收录 ' + res.totalTerms + ' 条四段式金融术语（一句话说清 / 生活比喻 / 真实数字 / 常见坑）。',
    },
    totalTerms: res.totalTerms,
    categories: res.categories,
    id: id || null,
    query: query || null,
    category: category || null,
    count: res.count,
    matches: res.matches,
  };
}

async function tGetUserRecords(args) {
  const section = asStr(args.section) || 'all';
  const recordsPath = asStr(args.records_path);
  const res = readUserRecords({ section, recordsPath });
  const asof = res.asof || (res.records && (res.records.syncedAt || res.records.updatedAt)) || null;
  return {
    ok: true,
    meta: {
      dataset: 'user.records',
      asof,
      generatedAt: nowIso(),
      source: res.sourcePath ? ('本机同步记录 ' + res.sourcePath) : '本机用户记录（未检测到 user-records.json）',
      stale: !res.found,
      license: '仅读取本机用户工作台记录（只读，不上传任何外部服务器）；不构成投资建议。',
      note: res.note,
    },
    ...res,
  };
}

async function tGetLiveView(args) {
  const liveViewPath = asStr(args.live_view_path);
  const res = readLiveView({ liveViewPath });
  const asof = (res.view && (res.view.asof || res.view.capturedAt || res.view.syncedAt)) || null;
  return {
    ok: true,
    meta: {
      dataset: 'live.view',
      asof,
      generatedAt: nowIso(),
      source: res.sourcePath ? ('本机实时盘面快照 ' + res.sourcePath) : '本机实时盘面快照（未检测到 live-view.json）',
      stale: !res.found || !res.isFresh,
      license: '仅读取本机终端当前显示快照（只读，不上传外部服务器）；不构成投资建议。',
      note: res.note,
    },
    ...res,
  };
}

async function tGetAltIndices(args, ctx) {
  const category = asStr(args.category) || 'all';
  const validCats = new Set(['all', 'geopolitics', 'sentiment', 'recession', 'real_economy']);
  if (!validCats.has(category)) {
    throw new Error('category 只支持 all / geopolitics / sentiment / recession / real_economy');
  }
  const includeCrypto = asBool(args.include_crypto, true);
  const live = asBool(args.live, true);
  const res = await loadAltIndices({
    category,
    includeCrypto,
    live,
    offline: !!(ctx && ctx.offline),
    timeoutMs: (ctx && ctx.timeoutMs) || 10000,
  });
  return {
    ok: true,
    meta: {
      dataset: 'alt.indices',
      asof: res.asof || null,
      generatedAt: nowIso(),
      source: res.via === 'live'
        ? 'GitHub data 分支 alt-indices.json（FRED / CNN / Alternative.me / Deribit / Wikimedia / The Economist / PizzINT 探针）'
        : (res.sourcePath ? ('本地快照 ' + res.sourcePath) : '另类与领先风向标（暂无快照）'),
      stale: !res.found || res.stale === true,
      license: '公开免密钥另类/情绪/宏观代理指标，仅用于信息展示与统计研究；存在噪声与滞后，不构成投资建议。',
      note: res.note,
    },
    ...res,
  };
}

/* ---------------- 工具清单（顺序即 tools/list 返回顺序） ---------------- */

export const TOOLS = [
  {
    name: 'list_datasets',
    description: '列出 OpenFinLens 数据 API 的全部数据集，附各自的更新时间（asof）、是否滞后（stale）与条数。Agent 应先调用它确认有哪些数据可用。',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '按数据集 id/标题/路径做关键词过滤，可省略' },
        stale_only: { type: 'boolean', default: false, description: '只列出 stale=true 的滞后数据集' },
      },
      additionalProperties: false,
    },
    handler: tListDatasets,
  },
  {
    name: 'get_manifest',
    description: '读取机器可读清单：每个数据集的 id、路径、字段定义（名称/类型/单位/说明）、样例与数据截止时间。不传 dataset 时返回摘要；传 dataset 时返回该数据集完整定义。',
    inputSchema: {
      type: 'object',
      properties: {
        dataset: { type: 'string', description: '数据集 id，例如 quotes.latest、events.global、prediction.markets；省略则返回全部摘要' },
      },
      additionalProperties: false,
    },
    handler: tGetManifest,
  },
  {
    name: 'get_health',
    description: '链路自检：返回每个数据集最近一次构建时间、条数、耗时与 stale 状态，用于判断 API 是否新鲜、是否降级。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: tGetHealth,
  },
  {
    name: 'search_symbols',
    description: '标的模糊搜索：支持中文名、拼音首字母、标准代码、纯数字代码与常见别名；联网时自动补充东方财富实时美股搜索（含静态标的库未收录的新上市/长尾美股）。返回的 symbol 可直接作为 get_quotes / get_klines 的入参。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索词，例如 贵州茅台 / gzmt / 600519 / AAPL / 比特币' },
        market: { type: 'string', enum: ['cn', 'hk', 'us', 'global', 'crypto', 'fx', 'commodity', 'macro'], description: '限定市场，可省略' },
        limit: { ...CN_NUM, minimum: 1, maximum: 50, default: 10 },
      },
      required: ['query'],
      additionalProperties: false,
    },
    handler: tSearchSymbols,
  },
  {
    name: 'get_quotes',
    description: '获取行情快照。优先实时抓取腾讯/东方财富/币安公开接口（与页面同一套 URL 与解析口径），失败或离线时回退 api/v1 静态快照，并在 via 与 meta.stale 里如实标注。',
    inputSchema: {
      type: 'object',
      properties: {
        symbols: stringArray,
        market: { type: 'string', enum: ['cn', 'hk', 'us', 'global', 'crypto', 'fx', 'commodity', 'macro'], description: '不传 symbols 时按市场返回该市场全部标的，可省略' },
        limit: LIMIT(40, 200),
        live: LIVE,
      },
      additionalProperties: false,
    },
    handler: tGetQuotes,
  },
  {
    name: 'get_klines',
    description: '获取日/周/月 K 线（时间 + 开盘/最高/最低/收盘）。实时抓取失败时回退 api/v1/klines 静态快照；结果只含价格序列。',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: '标的，例如 sh600519 / 600519 / 贵州茅台 / AAPL / BTCUSDT' },
        period: { type: 'string', enum: ['day', 'week', 'month'], default: 'day', description: 'K 线周期，默认日线' },
        limit: LIMIT(120, 400),
        live: LIVE,
      },
      required: ['symbol'],
      additionalProperties: false,
    },
    handler: tGetKlines,
  },
  {
    name: 'get_events',
    description: '查询全球事件（来自 data/events/global-events.json）：可按分类、国家、起始时间和关键词过滤，每条含分类、国家、重要性映射出的 0-100 严重度与关联标的。',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: '分类：central_bank / macro / trade / conflict / geopolitics 等' },
        country: { type: 'string', description: '国家或地区中文名，例如 美国 / 中国 / 欧元区' },
        since: { type: 'string', description: '起始时间，ISO 字符串或毫秒时间戳' },
        keyword: { type: 'string', description: '标题/分类/关联标的中的关键词' },
        limit: LIMIT(50, 200),
      },
      additionalProperties: false,
    },
    handler: tGetEvents,
  },
  {
    name: 'get_prediction_markets',
    description: '查询预测市场概率（事件 + 档位两层）：可按类别、关键词、最低概率过滤。probability 为 0-1 的隐含概率，只读、不构成预测或投资建议。',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: '事件类别，例如 election / geopolitics / crypto / economy' },
        keyword: { type: 'string', description: '事件标题或档位名称中的关键词' },
        min_percent: { type: 'integer', minimum: 0, maximum: 100, default: 0, description: '只保留存在概率不低于该百分数档位的事件' },
        limit: LIMIT(20, 100),
      },
      additionalProperties: false,
    },
    handler: tGetPredictionMarkets,
  },
  {
    name: 'get_institution_holdings',
    description: '查询机构持仓：kind=13f 返回 SEC 13F 机构季度持仓；kind=etf 返回规则化因子 ETF 全量持仓；kind=fund 返回基金合计持仓的加仓/减仓榜。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['13f', 'etf', 'fund'], default: '13f', description: '持仓口径，默认 13f' },
        institution: { type: 'string', description: '机构名/代号（如 berkshire / 伯克希尔）或 ETF 代码（如 SPMO）' },
        quarter: { type: 'string', description: '报告期，支持 2026-06-30 或 2026Q2' },
        limit: LIMIT(50, 200),
      },
      additionalProperties: false,
    },
    handler: tGetInstitutionHoldings,
  },
  {
    name: 'get_macro_series',
    description: '查询宏观序列（世界银行年度指标，附 FRED 口径目录）：可按 series_id、国家、指标与年份区间过滤。',
    inputSchema: {
      type: 'object',
      properties: {
        series_id: { type: 'string', description: '序列 id，例如 WB:US:gdp、WB:CN:cpi' },
        country: { type: 'string', description: '国家中文名或 ISO2 代码，例如 美国 / US' },
        indicator: { type: 'string', enum: ['gdp', 'growth', 'cpi', 'unemp', 'debt', 'cab'], description: '指标键名' },
        from: { type: 'string', description: '起始年份，例如 2015' },
        to: { type: 'string', description: '结束年份，例如 2025' },
        limit: LIMIT(120, 500),
      },
      additionalProperties: false,
    },
    handler: tGetMacroSeries,
  },
  {
    name: 'get_fund_profile',
    description: '查询公募基金画像（代码入参）：名称、费率、近 1 年/6 月/3 月/1 月收益、净值走势、规模、持有人结构、资产配置、经理与重仓股。数据来自公开披露。',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: '5~6 位数字基金代码，例如 005827' },
      },
      required: ['code'],
      additionalProperties: false,
    },
    handler: tGetFundProfile,
  },
  {
    name: 'get_financials',
    description: '查询 A 股财报（按报告期倒序）：statement=indicators 返回主要财务指标（营收/净利/ROE/毛利率/负债率/EPS 等）；income 返回利润表核心科目；balance 返回资产负债表核心科目；cashflow 返回现金流量表核心科目。支持 A 股（sh/sz/bj 或中文名）；实时失败/离线模式自动回退静态快照。',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'A 股标的：sh600519 / 600519 / 贵州茅台 / gzmt' },
        statement: { type: 'string', enum: ['indicators', 'income', 'balance', 'cashflow'], default: 'indicators', description: '报表口径：主要指标 / 利润表 / 资产负债表 / 现金流量表' },
        periods: { type: 'integer', minimum: 1, maximum: 12, default: 4, description: '返回期数上限，默认 4；indicators 最多 12 期，income/balance/cashflow 最多 8 期（超出按 8 期截断）' },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
    handler: tGetFinancials,
  },
  {
    name: 'get_stock_brief',
    description: '个股一页纸事实简报（研究模板）：一次返回行情快照、近 N 个交易日 K 线统计（区间涨跌/最大回撤/年化波动/区间高低）、A 股最新一期财报主要指标、A 股估值快照（市值 / PE 动·静·TTM / PB / 换手率 / ROE）、最近 5 条公告、最近 4 期财报披露安排与相关全球事件；各分项标注 via/stale，缺失为 null。',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: '标的：sh600519 / 600519 / 贵州茅台 / gzmt / AAPL / BTC' },
        days: { type: 'integer', minimum: 20, maximum: 250, default: 60, description: 'K 线统计窗口（交易日数），默认 60，范围 20~250' },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
    handler: tGetStockBrief,
  },
  {
    name: 'get_money_flow',
    description: '查询 A 股个股资金流日线（最近 N 个交易日，默认 20，范围 5~120）：主力/超大单/大单/中单/小单净流入（元）与净占比（%），并给出区间合计、正负天数与极值日；实时失败或离线自动回退静态快照。',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'A 股标的：sh600519 / 600519 / 贵州茅台 / gzmt' },
        days: { type: 'integer', minimum: 5, maximum: 120, default: 20, description: '返回最近多少个交易日，默认 20，范围 5~120' },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
    handler: tGetMoneyFlow,
  },
  {
    name: 'get_announcements',
    description: '检索 A 股上市公司公告（最近 N 条，默认 10，范围 1~20，按披露日期倒序）：披露日期、标题与公告分类，可按起始日期过滤；实时失败或离线自动回退静态快照。',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'A 股标的：sh600519 / 600519 / 贵州茅台 / gzmt' },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 10, description: '返回条数上限，默认 10，范围 1~20' },
        since: { type: 'string', description: '可选，只保留披露日期 >= since 的公告（YYYY-MM-DD）' },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
    handler: tGetAnnouncements,
  },
  {
    name: 'get_valuation',
    description: '查询 A 股个股估值快照：总/流通市值、市盈率（动态/静态/TTM）、市净率、换手率、ROE、毛利率/净利率/资产负债率、营收/净利同比；实时失败或离线自动回退静态快照。',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'A 股标的：sh600519 / 600519 / 贵州茅台 / gzmt' },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
    handler: tGetValuation,
  },
  {
    name: 'get_earnings_calendar',
    description: 'A 股财报预约披露日历：按个股查最近报告期的预约/实际披露安排，或按日期窗口（from/to，默认今天起 90 天）查全市场预约披露（按预约披露日升序）；实时失败或离线自动回退静态快照。',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: '可选，A 股标的：sh600519 / 600519 / 贵州茅台 / gzmt；省略则按日期窗口查全市场预约披露' },
        from: { type: 'string', description: '可选，预约披露日起始 YYYY-MM-DD（与 symbol 同用时按该范围过滤）' },
        to: { type: 'string', description: '可选，预约披露日结束 YYYY-MM-DD' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 10, description: '返回条数上限，默认 10，范围 1~50' },
      },
      additionalProperties: false,
    },
    handler: tGetEarningsCalendar,
  },
  {
    name: 'get_news',
    description: '获取 6 源 7×24 极速财经快讯（金十/财联社/华尔街见闻/格隆汇/东财7×24/新浪7×24），支持来源/语义标签/自定义关键词/屏蔽词/重要程度过滤；设 use_my_prefs=true 时自动读取用户在终端保存的「我的新闻流」偏好与自选股。离线或实时失败自动回退 api/v1/events/global.json。',
    inputSchema: {
      type: 'object',
      properties: {
        sources: { type: 'array', items: { type: 'string' }, description: '来源过滤：jin10 / cls / wscn / gelonghui / em / sina' },
        tags: { type: 'array', items: { type: 'string' }, description: '内置语义标签过滤：watch / macro / geo / ai / semicon / commodity / fxrate / usbig / earnings / nev / robot / storage / pharma / defense / xinchuang / crypto' },
        custom_tags: { type: 'array', items: { type: 'string' }, description: '自定义关键词标签列表' },
        mutes: { type: 'array', items: { type: 'string' }, description: '屏蔽词列表' },
        only_important: { type: 'boolean', default: false, description: '仅保留重要/加粗快讯' },
        keyword: { type: 'string', description: '标题或摘要关键词过滤' },
        use_my_prefs: { type: 'boolean', default: false, description: '自动读取本机 user-records.json 中保存的「我的新闻流」偏好与自选股' },
        records_path: { type: 'string', description: '可选，显式指定 user-records.json 路径（配合 use_my_prefs）' },
        limit: LIMIT(30, 120),
        live: LIVE,
      },
      additionalProperties: false,
    },
    handler: tGetNews,
  },
  {
    name: 'get_macro_live',
    description: '获取中美月度高频宏观指标（中国 CPI/PPI/PMI/LPR/M2/GDP；美国联邦基金目标利率/CPI/核心CPI/非农/失业率/ISM PMI）、未来美国重要宏观公布日历，以及六因子宏观压力推演（支持预设场景或自定义冲击）。离线或实时失败时宏观指标回退世界银行年度快照，压力推演始终可离线运行。',
    inputSchema: {
      type: 'object',
      properties: {
        country: { type: 'string', enum: ['all', 'cn', 'us'], default: 'all', description: '筛选国家：all / cn / us' },
        include_calendar: { type: 'boolean', default: true, description: '是否附带未来美国重要宏观公布日历' },
        stress_preset: { type: 'string', enum: ['', 'neutral', 'hike', 'oilshock', 'riskoff', 'cnweak'], default: '', description: '压力推演预设场景 id，空串则不运行预设' },
        shocks: {
          type: 'object',
          description: '自定义六因子冲击（传入时优先于 stress_preset）',
          properties: {
            rate: { type: 'number', description: '美债10Y收益率冲击（bp，-100~100）' },
            oil: { type: 'number', description: 'WTI原油冲击（%，-30~30）' },
            dxy: { type: 'number', description: '美元指数冲击（%，-5~5）' },
            jpy: { type: 'number', description: '美元/日元冲击（%，-5~5）' },
            cnh: { type: 'number', description: '美元/离岸人民币冲击（%，-3~3）' },
            copper: { type: 'number', description: 'COMEX铜冲击（%，-15~15）' },
          },
          additionalProperties: false,
        },
        live: LIVE,
      },
      additionalProperties: false,
    },
    handler: tGetMacroLive,
  },
  {
    name: 'get_us_signals',
    description: '查询美股技术信号扫描结果（日线 RSI6/RSI14、周线 RSI6、Vegas 三通道位置/突破与 SPMO 动量标签）：优先读取本机最新缓存（.data-local 或桌面端 data-cache），联网模式下本机缺失时可拉取远端 data 分支快照；只报技术指标事实，不构成买卖建议。',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', enum: ['all', 'ob', 'os', 'obr', 'osr', 'wob', 'wos', 'watch'], default: 'all', description: '筛选条件：all / ob / os / obr / osr / wob / wos / watch' },
        symbol: { type: 'string', description: '可选，按美股代码或名称过滤（如 NVDA / AAPL / SPMO）' },
        limit: LIMIT(50, 200),
        live: LIVE,
      },
      additionalProperties: false,
    },
    handler: tGetUsSignals,
  },
  {
    name: 'search_glossary',
    description: '离线检索 OpenFinLens「白话金融」百科全书（306 条金融术语，含四段式解释：一句话说清 / 生活比喻 / 真实数字 / 常见坑，以及关联标的与分类）：支持按 id 精确查询、关键词模糊搜索或按分类浏览。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '精确术语 id 或名称（例如 cpi / pe-ratio / 应收账款）' },
        query: { type: 'string', description: '模糊搜索关键词（支持中英文）' },
        category: { type: 'string', description: '按分类浏览（例如 basic / asset / data / macro / fund / risk / tech）' },
        limit: LIMIT(15, 100),
      },
      additionalProperties: false,
    },
    handler: tSearchGlossary,
  },
  {
    name: 'get_user_records',
    description: '读取 OpenFinLens 本机全部用户与工作台记录（自选股 watchlist、持仓 portfolio、资产曲线快照 portSnaps、到价提醒 alerts、个人设置 settings、定制新闻流偏好 newsPrefs、首页 DIY 布局 homeLayout、市场情绪历史 breadthHist、顶栏板块配置 tabScope、K 线画线 drawings、桌面端窗口状态 windowState，以及本机快照清单 snapshotInventory），供外部 Agent 一次性掌握用户完整上下文。只读。',
    inputSchema: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          enum: ['all', 'watchlist', 'portfolio', 'portSnaps', 'alerts', 'settings', 'newsPrefs', 'homeLayout', 'breadthHist', 'tabScope', 'drawings', 'windowState', 'inventory'],
          default: 'all',
          description: '只返回指定记录分段；默认 all 返回全部',
        },
        records_path: { type: 'string', description: '可选，显式指定 user-records.json 路径' },
      },
      additionalProperties: false,
    },
    handler: tGetUserRecords,
  },
  {
    name: 'get_live_view',
    description: '读取 OpenFinLens 终端此刻正在查看的实时盘面视野快照（当前板块/标的/周期/活跃指标/压缩K线摘要/市场广度与情绪归因/当前筛选快讯/自选概况），让外部 Agent 直接「看见」用户软件屏幕并给出事实解读。只读。',
    inputSchema: {
      type: 'object',
      properties: {
        live_view_path: { type: 'string', description: '可选，显式指定 live-view.json 路径' },
      },
      additionalProperties: false,
    },
    handler: tGetLiveView,
  },
  {
    name: 'get_alt_indices',
    description: '查询另类、地缘、情绪、衰退信用与实物周期领先风向标：含五角大楼披萨指数（PizzINT，上游不可用时如实标 unavailable 不伪造分数）、美国政策不确定性 EPU、维基百科热点关注度 30 日脉冲、CNN 美股恐慌贪婪（含 7 项子指标）、加密恐慌贪婪、VIX/OVX/GVZ/BTC DVOL、萨姆规则、美联储平滑衰退概率、高收益债/投资级/CCC 信用利差 OAS、圣路易斯金融压力 STLFSI4/芝加哥金融条件 NFCI、10 年盈亏平衡通胀预期、密歇根消费者信心、巴菲特指标 Z.1、美联储隔夜逆回购、Cass 货运指数与巨无霸购买力平价指数。只读事实与代理指标局限，不构成投资建议。',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: ['all', 'geopolitics', 'sentiment', 'recession', 'real_economy'], default: 'all', description: '筛选维度：all / geopolitics / sentiment / recession / real_economy' },
        include_crypto: { type: 'boolean', default: true, description: '是否包含加密指标（加密恐慌贪婪、BTC DVOL）' },
        live: LIVE,
      },
      additionalProperties: false,
    },
    handler: tGetAltIndices,
  },
];

/* ---------------- 调用入口 ---------------- */

export function failureResult(message, code = 'TOOL_ERROR') {
  return {
    content: [{
      type: 'text',
      text: JSON.stringify({ ok: false, error: { code, message: String(message || '未知错误') } }, null, 2),
    }],
    isError: true,
  };
}

export function successResult(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
  };
}

export async function callTool(name, args, ctx = {}) {
  const def = TOOLS.find((t) => t.name === name);
  if (!def) return failureResult('未知工具：' + name + '。可用工具见 tools/list。', 'UNKNOWN_TOOL');
  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  try {
    const payload = await def.handler(safeArgs, {
      offline: !!ctx.offline,
      timeoutMs: ctx.timeoutMs || 12000,
    });
    return successResult(payload);
  } catch (e) {
    return failureResult(e && e.message ? e.message : String(e));
  }
}
