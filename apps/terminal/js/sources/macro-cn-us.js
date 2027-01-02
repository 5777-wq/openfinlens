/* js/sources/macro-cn-us.js —— 中美月度高频宏观与美国经济日历数据源
 * 全部走已实测 CORS=*、免密钥的东方财富 datacenter.eastmoney.com 公开接口：
 *   中国：RPT_ECONOMY_CPI / RPT_ECONOMY_PPI / RPT_ECONOMY_PMI / RPTA_WEB_RATE /
 *         RPT_ECONOMY_CURRENCY_SUPPLY / RPT_ECONOMY_GDP
 *   美国：RPT_ECONOMICVALUE_USA（联邦基金利率目标区间 / CPI / 核心CPI / 非农 / 失业率 / ISM PMI + 未公布日历）
 * 缓存 12h，单序列失败诚实置 null，绝不造假数。
 */
(function (global) {
  'use strict';

  const BASE = 'https://datacenter.eastmoney.com/securities/api/data/v1/get';
  const CACHE_KEY = 'macroCnUsV1';
  const CACHE_TTL = 12 * 3600 * 1000;

  let memCache = null;
  let inflight = null;

  const num = (v) => {
    if (v === null || v === undefined || v === '' || v === '--') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  const shortDate = (s) => {
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(s || ''));
    return m ? m[1] : String(s || '').trim();
  };

  const shortMonth = (s) => {
    const t = String(s || '').trim();
    const m1 = /(\d{4})年(\d{1,2})月/.exec(t);
    if (m1) return m1[1].slice(2) + '-' + m1[2].padStart(2, '0');
    const m2 = /^(\d{4})-(\d{2})/.exec(t);
    if (m2) return m2[1].slice(2) + '-' + m2[2];
    return t.slice(0, 10);
  };

  const US_TRACK = [
    { id: 'EMG00358536', label: '联邦基金目标下限', unit: '%', gloss: 'monetary-policy', short: '美联储利率下限' },
    { id: 'EMG00342250', label: '联邦基金目标上限', unit: '%', gloss: 'monetary-policy', short: '美联储利率上限' },
    { id: 'EMG00000733', label: '美国 CPI 同比', unit: '%', gloss: 'cpi', short: '美国 CPI' },
    { id: 'EMG00000746', label: '美国核心 CPI', unit: '%', gloss: 'core-cpi', short: '美国核心 CPI' },
    { id: 'EMG00152118', label: '美国非农就业', unit: '千人', gloss: 'unemployment-rate', short: '美国非农就业' },
    { id: 'EMG00001039', label: '美国失业率', unit: '%', gloss: 'unemployment-rate', short: '美国失业率' },
    { id: 'EMG00002790', label: '美国 ISM 制造业 PMI', unit: '', gloss: 'pmi', short: '美国 ISM PMI' },
  ];
  const US_MAP = Object.create(null);
  US_TRACK.forEach((d) => { US_MAP[d.id] = d; });

  function reqRows(query) {
    const url = BASE + '?' + query;
    const req = (global.U && typeof global.U.request === 'function')
      ? global.U.request(url, { timeout: 10000 })
      : fetch(url).then((r) => (r.ok ? r.json() : null));
    return req.then((j) => (j && j.result && Array.isArray(j.result.data) ? j.result.data : []));
  }

  /* ---- 纯解析器（可离线单测） ---- */
  function seriesOf(rows, valKey, labelKey) {
    return (Array.isArray(rows) ? rows : [])
      .map((r) => {
        const v = num(r && r[valKey]);
        return v === null ? null : { date: shortMonth(r[labelKey] || r.REPORT_DATE || r.TRADE_DATE), v };
      })
      .filter(Boolean)
      .reverse();
  }

  function parseCnPayload(parts) {
    const p = parts || {};
    const cpiRows = Array.isArray(p.cpi) ? p.cpi : [];
    const ppiRows = Array.isArray(p.ppi) ? p.ppi : [];
    const pmiRows = Array.isArray(p.pmi) ? p.pmi : [];
    const lprRows = Array.isArray(p.lpr) ? p.lpr : [];
    const m2Rows = Array.isArray(p.m2) ? p.m2 : [];
    const gdpRows = Array.isArray(p.gdp) ? p.gdp : [];

    const out = [];
    const pushItem = (id, label, gloss, rows, valKey, unit, dateKey, fmt) => {
      const r0 = rows[0];
      const r1 = rows[1];
      const v = r0 ? num(r0[valKey]) : null;
      if (v === null) return;
      const prev = r1 ? num(r1[valKey]) : null;
      out.push({
        id, region: 'cn', label, gloss,
        value: v,
        text: fmt ? fmt(v, r0) : (v.toFixed(unit === '%' ? 1 : 1) + unit),
        prev: prev,
        unit,
        period: shortMonth(r0[dateKey] || r0.REPORT_DATE || r0.TRADE_DATE),
        series: seriesOf(rows, valKey, dateKey),
      });
    };

    pushItem('cn-cpi', '中国 CPI 同比', 'cpi', cpiRows, 'NATIONAL_SAME', '%', 'TIME');
    pushItem('cn-ppi', '中国 PPI 同比', 'ppi', ppiRows, 'BASE_SAME', '%', 'TIME');
    pushItem('cn-pmi', '中国制造业 PMI', 'pmi', pmiRows, 'MAKE_INDEX', '', 'TIME', (v) => v.toFixed(1));
    if (lprRows[0] && num(lprRows[0].LPR1Y) !== null) {
      const v1 = num(lprRows[0].LPR1Y);
      const v5 = num(lprRows[0].LPR5Y);
      out.push({
        id: 'cn-lpr', region: 'cn', label: '中国 LPR (1Y/5Y)', gloss: 'lpr',
        value: v1,
        text: v1.toFixed(2) + '% / ' + (v5 !== null ? v5.toFixed(2) + '%' : '--'),
        prev: lprRows[1] ? num(lprRows[1].LPR1Y) : null,
        unit: '%',
        period: shortDate(lprRows[0].TRADE_DATE),
        series: seriesOf(lprRows, 'LPR1Y', 'TRADE_DATE'),
      });
    }
    pushItem('cn-m2', '中国 M2 同比', 'm2', m2Rows, 'BASIC_CURRENCY_SAME', '%', 'TIME');
    pushItem('cn-gdp', '中国 GDP 同比', 'gdp', gdpRows, 'SUM_SAME', '%', 'TIME');
    return out;
  }

  function parseUsPayload(rows, todayOverride) {
    const list = Array.isArray(rows) ? rows : [];
    const todayIso = (typeof todayOverride === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(todayOverride))
      ? todayOverride
      : new Date().toISOString().slice(0, 10);
    const latestById = Object.create(null);
    const prevById = Object.create(null);
    const nextById = Object.create(null);

    list.forEach((r) => {
      if (!r || !r.INDICATOR_ID || !US_MAP[r.INDICATOR_ID]) return;
      const id = r.INDICATOR_ID;
      const v = num(r.VALUE);
      const pub = shortDate(r.PUBLISH_DATE);
      if (v === null) {
        if (pub && pub >= todayIso && (!nextById[id] || pub < nextById[id].publishDate)) {
          nextById[id] = {
            id,
            label: US_MAP[id].short,
            gloss: US_MAP[id].gloss,
            publishDate: pub,
            period: shortMonth(r.REPORT_DATE_CH || r.REPORT_DATE),
            prev: num(r.PRE_VALUE),
            unit: US_MAP[id].unit,
          };
        }
        return;
      }
      if (!latestById[id]) {
        latestById[id] = { v, prev: num(r.PRE_VALUE), period: shortMonth(r.REPORT_DATE_CH || r.REPORT_DATE), pub };
      } else if (!prevById[id]) {
        prevById[id] = v;
        if (latestById[id].prev === null) latestById[id].prev = v;
      }
    });

    const items = [];
    const lo = latestById.EMG00358536;
    const hi = latestById.EMG00342250;
    if (lo && hi) {
      items.push({
        id: 'us-fed', region: 'us', label: '美联储目标利率', gloss: 'monetary-policy',
        value: hi.v,
        text: lo.v.toFixed(2) + '%–' + hi.v.toFixed(2) + '%',
        prev: hi.prev,
        unit: '%',
        period: hi.period,
        series: [],
      });
    } else if (hi || lo) {
      const f = hi || lo;
      items.push({
        id: 'us-fed', region: 'us', label: '美联储目标利率', gloss: 'monetary-policy',
        value: f.v,
        text: f.v.toFixed(2) + '%',
        prev: f.prev,
        unit: '%',
        period: f.period,
        series: [],
      });
    }

    ['EMG00000733', 'EMG00000746', 'EMG00152118', 'EMG00001039', 'EMG00002790'].forEach((id) => {
      const hit = latestById[id];
      const def = US_MAP[id];
      if (!hit || !def) return;
      const text = def.unit === '千人'
        ? (hit.v > 0 ? '+' : '') + Math.round(hit.v) + '千'
        : hit.v.toFixed(1) + def.unit;
      items.push({
        id, region: 'us', label: def.label, gloss: def.gloss,
        value: hit.v,
        text,
        prev: hit.prev,
        unit: def.unit,
        period: hit.period,
        series: [],
      });
    });

    const calendar = Object.values(nextById)
      .filter((c) => c.id !== 'EMG00358536') // 目标区间上下限同日公布，保留一条即可
      .map((c) => (c.id === 'EMG00342250' ? Object.assign({}, c, { label: 'FOMC 联邦基金利率决议' }) : c))
      .sort((a, b) => a.publishDate.localeCompare(b.publishDate))
      .slice(0, 8);

    return { items, calendar };
  }

  function getCache() {
    return (global.U && global.U.Cache) || global.Cache || null;
  }

  function readStoreCache() {
    try {
      const cApi = getCache();
      if (cApi && typeof cApi.raw === 'function') {
        const c = cApi.raw(CACHE_KEY);
        if (c && c.val && Array.isArray(c.val.cn)) return c;
      }
    } catch { /* ignore */ }
    return null;
  }

  function writeStoreCache(val) {
    try {
      const cApi = getCache();
      if (cApi && typeof cApi.set === 'function') cApi.set(CACHE_KEY, val);
    } catch { /* ignore */ }
  }

  async function fetchFresh() {
    const q = (reportName, cols, pageSize, sortCol) =>
      `reportName=${reportName}&columns=${cols}&pageSize=${pageSize}&sortColumns=${sortCol}&sortTypes=-1`;

    const [cpi, ppi, pmi, lpr, m2, gdp, us] = await Promise.allSettled([
      reqRows(q('RPT_ECONOMY_CPI', 'REPORT_DATE,TIME,NATIONAL_SAME,NATIONAL_SEQUENTIAL', 12, 'REPORT_DATE')),
      reqRows(q('RPT_ECONOMY_PPI', 'REPORT_DATE,TIME,BASE,BASE_SAME', 12, 'REPORT_DATE')),
      reqRows(q('RPT_ECONOMY_PMI', 'REPORT_DATE,TIME,MAKE_INDEX,NMAKE_INDEX', 12, 'REPORT_DATE')),
      reqRows(q('RPTA_WEB_RATE', 'TRADE_DATE,LPR1Y,LPR5Y', 12, 'TRADE_DATE')),
      reqRows(q('RPT_ECONOMY_CURRENCY_SUPPLY', 'REPORT_DATE,TIME,BASIC_CURRENCY_SAME,CURRENCY_SAME', 12, 'REPORT_DATE')),
      reqRows(q('RPT_ECONOMY_GDP', 'REPORT_DATE,TIME,SUM_SAME', 6, 'REPORT_DATE')),
      reqRows(q('RPT_ECONOMICVALUE_USA', 'REPORT_DATE,PUBLISH_DATE,REPORT_DATE_CH,INDICATOR_ID,INDICATOR_NAME,VALUE,PRE_VALUE', 160, 'REPORT_DATE')),
    ]);

    const val = (r) => (r.status === 'fulfilled' && Array.isArray(r.value) ? r.value : []);
    const cn = parseCnPayload({
      cpi: val(cpi), ppi: val(ppi), pmi: val(pmi),
      lpr: val(lpr), m2: val(m2), gdp: val(gdp),
    });
    const usParsed = parseUsPayload(val(us));
    if (!cn.length && !usParsed.items.length) return null;

    const payload = {
      cn,
      us: usParsed.items,
      calendar: usParsed.calendar,
      updatedAt: Date.now(),
      via: 'live',
    };
    memCache = { at: Date.now(), val: payload };
    writeStoreCache(payload);
    if (global.SourceState && typeof global.SourceState.ok === 'function') global.SourceState.ok('macro');
    return payload;
  }

  async function getAll(opts) {
    const fresh = !!(opts && opts.fresh);
    if (!fresh && memCache && Date.now() - memCache.at < CACHE_TTL) return memCache.val;
    if (!fresh) {
      const c = readStoreCache();
      if (c && Date.now() - c.at < CACHE_TTL) {
        memCache = c;
        return Object.assign({}, c.val, { via: 'cache' });
      }
    }
    if (!inflight) {
      inflight = fetchFresh()
        .then((res) => {
          inflight = null;
          if (res) return res;
          const stale = readStoreCache();
          return stale ? Object.assign({}, stale.val, { via: 'cache' }) : null;
        })
        .catch(() => {
          inflight = null;
          const stale = readStoreCache();
          return stale ? Object.assign({}, stale.val, { via: 'cache' }) : null;
        });
    }
    return inflight;
  }

  const API = {
    getAll,
    parseCnPayload,
    parseUsPayload,
    US_TRACK,
  };

  global.MacroLiveSource = API;
})(typeof window !== 'undefined' ? window : globalThis);
