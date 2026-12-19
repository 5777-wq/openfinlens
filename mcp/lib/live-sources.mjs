/* live-sources.mjs —— 实时数据入口（零依赖，仅用 Node 内置能力）
 *
 * 职责：把 js/sources/*.js 的公开方法与解析口径原样复用给 MCP server 与构建脚本。
 *   - 行情：腾讯（A股/港股/美股/全球指数）→ 东财（外汇/商品/国债收益率）→ 币安（加密）
 *   - K 线：腾讯（日/周/月）、东财（secid 兜底）、币安（加密）
 *   - 基金画像：天天基金 pingzhongdata（公开脚本）+ fundmobapi 重仓股
 *
 * 三个原则：
 *   1. 不复制解析代码：全部走 js/sources/ 里的适配器；
 *   2. 网络失败不抛栈给调用方：返回 { rows/quotes, errors }，由上层决定降级；
 *   3. 输出只保留展示口径需要的字段——价格与涨跌，不含交易活跃度字段。
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadWindowModules, runScriptText } from './window-env.mjs';

const BASE_SCRIPTS = ['js/utils.js', 'js/data/universe.js'];
const QUOTE_SCRIPTS = [...BASE_SCRIPTS, 'js/sources/tencent.js', 'js/sources/eastmoney.js', 'js/sources/binance.js'];

const cache = new Map();

function envFor(key, files, timeoutMs) {
  const hit = cache.get(key);
  if (hit && hit.timeoutMs === timeoutMs) return hit.ctx;
  const ctx = loadWindowModules(files, { timeoutMs });
  cache.set(key, { ctx, timeoutMs });
  return ctx;
}

/* 标的表：与页面共用 js/data/universe.js（8 大品类常量表） */
export function loadUniverse() {
  if (!cache.has('universe')) {
    const ctx = loadWindowModules(BASE_SCRIPTS);
    cache.set('universe', {
      timeoutMs: 0,
      ctx,
      data: {
        tencent: Array.from(ctx.TENCENT_UNIVERSE || []),
        em: Array.from(ctx.EM_UNIVERSE || []),
        globalIndex: Array.from(ctx.GLOBAL_INDEX || []),
        cryptoUniverse: Array.from(ctx.CRYPTO_UNIVERSE || []),
        cryptoFeatured: Array.from(ctx.CRYPTO_FEATURED || []),
        groupMeta: Array.from(ctx.GROUP_META || []),
      },
    });
  }
  return cache.get('universe').data;
}

/* 世界银行指标与国家的常量表（构建宏观序列时复用，避免另抄一份代码） */
export function loadWorldBankMeta() {
  if (!cache.has('worldbankMeta')) {
    const ctx = loadWindowModules([...BASE_SCRIPTS, 'js/sources/worldbank.js']);
    cache.set('worldbankMeta', {
      timeoutMs: 0,
      ctx,
      data: {
        indicators: { ...ctx.WorldBankSource.INDICATORS },
        countries: Array.from(ctx.WorldBankSource.COUNTRIES || []),
      },
    });
  }
  return cache.get('worldbankMeta').data;
}

export function sources(timeoutMs = 12000) {
  return envFor('sources', QUOTE_SCRIPTS, timeoutMs);
}

/* 输出字段白名单：只保留价格/涨跌口径，交易活跃度字段一律不进入 API */
const QUOTE_KEYS = [
  'symbol', 'name', 'code', 'market',
  'price', 'prevClose', 'open', 'high', 'low',
  'change', 'changePct', 'quoteAt', 'updatedAt', 'source',
];

function cleanQuote(q) {
  const out = {};
  for (const k of QUOTE_KEYS) {
    if (q[k] !== undefined) out[k] = q[k];
  }
  out.quoteAt = Number.isFinite(q.quoteAt) ? q.quoteAt : null;
  out.updatedAt = Number.isFinite(q.updatedAt) ? q.updatedAt : null;
  return out;
}

function splitSymbols(list) {
  const tencent = [];
  const em = [];
  const crypto = [];
  for (const raw of list) {
    const s = String(raw || '').trim();
    if (!s) continue;
    if (/^EM:/i.test(s)) em.push(s.slice(3));
    // 币安交易对（BTCUSDT / ETHUSDT），也接受 BTC-USDT 写法
    else if (/^[A-Za-z0-9]{2,12}-?USDT$/i.test(s)) crypto.push(s.toUpperCase().replace('-', ''));
    else tencent.push(s);
  }
  return { tencent, em, crypto };
}

/* 批量行情：三路并发，任何一路失败只记录错误，不影响其它源。
   返回 { quotes, errors, via }；via = live / fail / offline / empty */
export async function fetchQuotes(symbols, { offline = false, timeoutMs = 12000 } = {}) {
  const list = (Array.isArray(symbols) ? symbols : []).map(String).filter(Boolean);
  if (offline) {
    return { quotes: [], errors: [{ source: 'network', message: '离线模式：跳过实时行情抓取' }], via: 'offline' };
  }
  if (!list.length) return { quotes: [], errors: [], via: 'empty' };

  const { tencent, em, crypto } = splitSymbols(list);
  const W = sources(timeoutMs);
  const jobs = [];

  if (tencent.length) {
    jobs.push(
      W.TencentSource.getQuotes(tencent)
        .then((rows) => ({ source: 'tencent', rows }))
        .catch((e) => ({ source: 'tencent', error: String(e && e.message || e) }))
    );
  }
  if (em.length) {
    jobs.push(
      W.EastmoneySource.getQuotes(em)
        .then((rows) => ({ source: 'eastmoney', rows }))
        .catch((e) => ({ source: 'eastmoney', error: String(e && e.message || e) }))
    );
  }
  if (crypto.length) {
    jobs.push(
      W.BinanceSource.getQuotes(crypto)
        .then((rows) => ({ source: 'binance', rows }))
        .catch((e) => ({ source: 'binance', error: String(e && e.message || e) }))
    );
  }

  const settled = await Promise.all(jobs);
  const quotes = [];
  const errors = [];
  for (const job of settled) {
    if (job.error) {
      errors.push({ source: job.source, message: job.error });
      continue;
    }
    for (const row of job.rows || []) {
      if (!row || !Number.isFinite(row.price)) continue;
      quotes.push(cleanQuote(row));
    }
    if (!job.rows || !job.rows.length) errors.push({ source: job.source, message: '上游返回空结果' });
  }
  return { quotes, errors, via: quotes.length ? 'live' : 'fail' };
}

const PERIODS = {
  day: { tencent: 'day', eastmoney: 101, binance: '1d' },
  week: { tencent: 'week', eastmoney: 102, binance: '1w' },
  month: { tencent: 'month', eastmoney: 103, binance: '1M' },
};

/* 东财 secid 映射：K 线兜底用。规则与 js/sources/history.js、FIELD-NOTES 的号段结论一致：
   A股 1.沪 / 0.深（含指数与场内基金号段）；港股 116.；美股个股 105.；美股指数与港股指数走 100.。 */
const HK_INDEX_SECID = { HSI: '100.HSI', HSTECH: '124.HSTECH', HSCEI: '124.HSCEI' };
const US_INDEX_SECID = { DJI: '100.DJIA', IXIC: '100.NDX', INX: '100.SPX', VIX: '100.VIX' };

function emSecidFor(symbol) {
  if (/^sh/i.test(symbol)) return '1.' + symbol.slice(2);
  if (/^(sz|bj)/i.test(symbol)) return '0.' + symbol.slice(2);
  const hkIdx = /^hk(HSI|HSTECH|HSCEI)$/i.exec(symbol);
  if (hkIdx) return HK_INDEX_SECID[hkIdx[1].toUpperCase()] || null;
  if (/^hk\d/i.test(symbol)) return '116.' + symbol.slice(2);
  const usIdx = /^us(DJI|IXIC|INX|VIX)$/i.exec(symbol);
  if (usIdx) return US_INDEX_SECID[usIdx[1].toUpperCase()] || null;
  if (/^us[A-Za-z]/i.test(symbol)) return '105.' + symbol.slice(2);
  return null;
}

/* 腾讯 fqkline 的裸域兜底：web.ifzq 子域被 WAF 挑战时（FIELD-NOTES 有记录），
   同一后端的 ifzq.gtimg.cn 仍可用。解析口径与 js/sources/tencent.js 的 getKline 完全一致：
   data[code]['qfq'+period] || data[code][period]，行序 [time, open, close, high, low, ...]。 */
async function tencentKlineBare(symbol, period, limit, timeoutMs) {
  const tryOnce = async (code) => {
    const url = 'https://ifzq.gtimg.cn/appstock/app/fqkline/get?param=' +
      encodeURIComponent([code, period, '', '', limit, 'qfq'].join(','));
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json();
    const node = j && j.data && (j.data[code] || j.data[symbol]);
    const rows = (node && (node['qfq' + period] || node[period])) || [];
    const num = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
    return rows.map((r) => ({
      time: r[0], open: num(r[1]), close: num(r[2]), high: num(r[3]), low: num(r[4]),
    })).filter((k) => k.open !== null && k.close !== null);
  };
  let rows = await tryOnce(symbol);
  // 美股裸代码只回 2 根脏数据，必须补交易所后缀（后缀取自 qt.gtimg.cn 的 f[2]，与 tencent.js 同法）
  if (rows.length < 5 && /^us/i.test(symbol)) {
    try {
      const r = await fetch('https://qt.gtimg.cn/q=' + symbol, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const buf = await r.arrayBuffer();
      const text = new TextDecoder('gbk').decode(buf);
      const m = /v_[A-Za-z0-9._]+="([^"]*)"/.exec(text);
      const full = m ? String(m[1].split('~')[2] || '').trim() : '';
      if (/\./.test(full)) {
        const retry = await tryOnce('us' + full);
        if (retry.length > rows.length) rows = retry;
      }
    } catch { /* 后缀拿不到就保留原结果 */ }
  }
  return rows;
}


/* 单标的 K 线。返回 { rows, via, error }，行只含 time/open/high/low/close。 */
export async function fetchKlines(symbol, period = 'day', limit = 160, { offline = false, timeoutMs = 12000 } = {}) {
  const spec = PERIODS[period];
  if (!spec) throw new Error('period 只支持 day / week / month');
  if (offline) return { rows: [], via: 'offline', error: '离线模式：跳过实时 K 线抓取' };
  const sym = String(symbol || '').trim();
  if (!sym) throw new Error('symbol 不能为空');
  const W = sources(timeoutMs);
  let rows = [];
  let via = null;
  let error = null;
  try {
    if (/^EM:/i.test(sym)) {
      via = 'eastmoney';
      rows = await W.EastmoneySource.getKline(sym.slice(3), spec.eastmoney, limit);
    } else if (/USDT$/i.test(sym)) {
      via = 'binance';
      rows = await W.BinanceSource.getKline(sym, spec.binance, limit);
    } else {
      via = 'tencent';
      try {
        rows = await W.TencentSource.getKline(sym, spec.tencent, limit);
      } catch (e) {
        error = String(e && e.message || e);
      }
      // web.ifzq 被 WAF 挑战时，用同一后端的裸域重试（解析口径一致）
      if (!rows.length) {
        try {
          rows = await tencentKlineBare(sym, spec.tencent, limit, timeoutMs);
          if (rows.length) via = 'tencent:ifzq';
        } catch (e) {
          error = error || String(e && e.message || e);
        }
      }
      // 腾讯全挂时用东财 push2his 兜底（secid 按号段/市场映射）
      if (!rows.length) {
        const secid = emSecidFor(sym);
        if (secid) {
          try {
            rows = await W.EastmoneySource.getKline(secid, spec.eastmoney, limit);
            if (rows.length) via = 'eastmoney';
          } catch (e) {
            error = error || String(e && e.message || e);
          }
        }
      }
    }
  } catch (e) {
    error = String(e && e.message || e);
  }
  const clean = (rows || [])
    .map((r) => ({ time: r.time, open: r.open, high: r.high, low: r.low, close: r.close }))
    .filter((r) => r.time !== null && r.time !== undefined && r.open !== null && r.close !== null);
  return { rows: clean, via, error };
}

/* 基金画像：pingzhongdata 是公开 JS（不是 JSON），在独立 vm 上下文里执行后读变量。
   解析交给 js/fundparse.js 的 normalizePingzhong，与页面完全同一套归一化。 */
const PZ_GLOBALS = [
  'fS_name', 'fS_code', 'fund_sourceRate', 'fund_Rate', 'fund_minsg',
  'syl_1n', 'syl_6y', 'syl_3y', 'syl_1y', 'stockCodes', 'Data_fundSharesPositions',
  'Data_netWorthTrend', 'Data_ACWorthTrend', 'Data_grandTotal', 'Data_rateInSimilarType',
  'Data_rateInSimilarPersent', 'Data_fluctuationScale', 'Data_holderStructure',
  'Data_assetAllocation', 'Data_performanceEvaluation', 'Data_currentFundManager',
  'Data_buySedemption',
];

export async function fetchFundProfile(rawCode, { offline = false, timeoutMs = 12000 } = {}) {
  const m = String(rawCode == null ? '' : rawCode).trim().match(/^(\d{5,6})$/);
  if (!m) throw new Error('基金代码必须是 5~6 位数字');
  if (offline) throw new Error('离线模式：基金画像没有静态快照，请在联网环境调用');
  const code = m[1];
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Math.max(3000, timeoutMs));
  let text;
  try {
    const res = await fetch('https://fund.eastmoney.com/pingzhongdata/' + code + '.js', {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; OpenFinLens-MCP/1.0)' },
      signal: ctl.signal,
    });
    if (!res.ok) throw new Error('基金档案接口 HTTP ' + res.status);
    text = await res.text();
  } catch (e) {
    throw new Error('基金档案不可达：' + String(e && e.message || e));
  } finally {
    clearTimeout(timer);
  }

  let profile = null;
  let got = {};
  try {
    const pzCtx = runScriptText(text, { timeoutMs });
    for (const k of PZ_GLOBALS) got[k] = pzCtx[k];
    const parseCtx = loadWindowModules(['js/fundparse.js'], { timeoutMs });
    profile = parseCtx.FundParse.normalizePingzhong(got);
    if (!profile) throw new Error('结构无法识别');
  } catch (e) {
    throw new Error('基金档案解析失败：' + String(e && e.message || e));
  }

  let stocks = null;
  try {
    const res = await fetch(
      'https://fundmobapi.eastmoney.com/FundMNewApi/FundMNInverstPosition?FCODE=' + code +
      '&deviceid=wap&plat=Wap&product=EFund&version=6.2.8',
      { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; OpenFinLens-MCP/1.0)' }, signal: AbortSignal.timeout(timeoutMs) }
    );
    if (res.ok) {
      const j = await res.json();
      const parseCtx = loadWindowModules(['js/fundparse.js'], { timeoutMs });
      stocks = parseCtx.FundParse.normalizeInverst(j && j.Datas);
    }
  } catch {
    stocks = null;
  }
  if (!stocks) {
    try {
      const parseCtx = loadWindowModules(['js/fundparse.js'], { timeoutMs });
      stocks = parseCtx.FundParse.parseStockCodes(got.stockCodes);
    } catch {
      stocks = null;
    }
  }

  return { profile, stocks: stocks || [], fetchedAt: Date.now() };
}

/* ---------------- A 股财务数据（主要指标 + 三大报表，公开接口） ----------------
   数据源：东方财富 F10 主要指标（ZYZBAjaxNew）+ 数据中心三大报表
   （RPT_F10_FINANCE_GINCOME / GBALANCE / GCASHFLOW），免密钥、只做字段归一。
   实时抓取在 tools.mjs 层负责失败/离线时回退 mcp/financials-snapshot.json；
   缺失字段一律 null，绝不伪造。 */

export const FINANCIAL_STATEMENTS = ['indicators', 'income', 'balance', 'cashflow'];

const FIN_REPORTS = {
  income: 'RPT_F10_FINANCE_GINCOME',
  balance: 'RPT_F10_FINANCE_GBALANCE',
  cashflow: 'RPT_F10_FINANCE_GCASHFLOW',
};

const FIN_FIELDS = {
  income: {
    totalRevenue: 'TOTAL_OPERATE_INCOME', totalRevenueYoY: 'TOTAL_OPERATE_INCOME_YOY',
    revenue: 'OPERATE_INCOME', revenueYoY: 'OPERATE_INCOME_YOY',
    totalOperatingCost: 'TOTAL_OPERATE_COST', totalOperatingCostYoY: 'TOTAL_OPERATE_COST_YOY',
    operatingCost: 'OPERATE_COST', operatingCostYoY: 'OPERATE_COST_YOY',
    taxesAndSurcharges: 'OPERATE_TAX_ADD',
    sellingExpense: 'SALE_EXPENSE', sellingExpenseYoY: 'SALE_EXPENSE_YOY',
    adminExpense: 'MANAGE_EXPENSE', adminExpenseYoY: 'MANAGE_EXPENSE_YOY',
    researchExpense: 'RESEARCH_EXPENSE', researchExpenseYoY: 'RESEARCH_EXPENSE_YOY',
    financeExpense: 'FINANCE_EXPENSE', financeExpenseYoY: 'FINANCE_EXPENSE_YOY',
    operatingProfit: 'OPERATE_PROFIT', operatingProfitYoY: 'OPERATE_PROFIT_YOY',
    totalProfit: 'TOTAL_PROFIT', totalProfitYoY: 'TOTAL_PROFIT_YOY',
    incomeTax: 'INCOME_TAX',
    netProfit: 'NETPROFIT', netProfitYoY: 'NETPROFIT_YOY',
    parentNetProfit: 'PARENT_NETPROFIT', parentNetProfitYoY: 'PARENT_NETPROFIT_YOY',
    minorityInterest: 'MINORITY_INTEREST',
    deductedNetProfit: 'DEDUCT_PARENT_NETPROFIT', deductedNetProfitYoY: 'DEDUCT_PARENT_NETPROFIT_YOY',
    basicEps: 'BASIC_EPS', dilutedEps: 'DILUTED_EPS',
  },
  balance: {
    totalAssets: 'TOTAL_ASSETS', totalLiabilities: 'TOTAL_LIABILITIES', totalEquity: 'TOTAL_EQUITY',
    parentEquity: 'TOTAL_PARENT_EQUITY', minorityEquity: 'MINORITY_EQUITY',
    currentAssets: 'TOTAL_CURRENT_ASSETS', currentLiabilities: 'TOTAL_CURRENT_LIAB',
    noncurrentAssets: 'TOTAL_NONCURRENT_ASSETS', noncurrentLiabilities: 'TOTAL_NONCURRENT_LIAB',
    cash: 'MONETARYFUNDS', accountsReceivable: 'ACCOUNTS_RECE', notesAndAccountsReceivable: 'NOTE_ACCOUNTS_RECE',
    inventory: 'INVENTORY', fixedAssets: 'FIXED_ASSET', constructionInProgress: 'CIP',
    intangibleAssets: 'INTANGIBLE_ASSET', goodwill: 'GOODWILL', longTermEquityInvest: 'LONG_EQUITY_INVEST',
    shortTermLoan: 'SHORT_LOAN', longTermLoan: 'LONG_LOAN', bondsPayable: 'BOND_PAYABLE',
    leaseLiabilities: 'LEASE_LIAB', contractLiabilities: 'CONTRACT_LIAB',
    accountsPayable: 'ACCOUNTS_PAYABLE', advanceReceipts: 'ADVANCE_RECEIVABLES',
    shareCapital: 'SHARE_CAPITAL', capitalReserve: 'CAPITAL_RESERVE', surplusReserve: 'SURPLUS_RESERVE',
  },
  cashflow: {
    salesCash: 'SALES_SERVICES',
    operatingInflow: 'TOTAL_OPERATE_INFLOW', operatingOutflow: 'TOTAL_OPERATE_OUTFLOW',
    operatingNetCash: 'NETCASH_OPERATE',
    investingInflow: 'TOTAL_INVEST_INFLOW', investingOutflow: 'TOTAL_INVEST_OUTFLOW', investingNetCash: 'NETCASH_INVEST',
    capex: 'CONSTRUCT_LONG_ASSET',
    financingInflow: 'TOTAL_FINANCE_INFLOW', financingOutflow: 'TOTAL_FINANCE_OUTFLOW', financingNetCash: 'NETCASH_FINANCE',
    debtRepayment: 'PAY_DEBT_CASH', dividendsAndInterestPaid: 'ASSIGN_DIVIDEND_PORFIT',
    fxEffect: 'RATE_CHANGE_EFFECT',
    cashNetIncrease: 'CCE_ADD', cashBegin: 'BEGIN_CCE', cashEnd: 'END_CCE',
  },
};

function finNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function finDate(v) {
  const s = String(v == null ? '' : v).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}
function finRowsOf(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.data)) return payload.data;
  if (payload && payload.result && Array.isArray(payload.result.data)) return payload.result.data;
  return [];
}
function finCap(periods, def, max) {
  const n = Math.trunc(Number(periods));
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.max(1, Math.min(max, n));
}
function finMeta(r) {
  return {
    reportDate: finDate(r.REPORT_DATE),
    reportName: r.REPORT_DATE_NAME || '',
    reportType: r.REPORT_TYPE || '',
    noticeDate: finDate(r.NOTICE_DATE),
    currency: r.CURRENCY || '',
  };
}

/* 把口语代码归一成 A 股财报接口需要的形态：{ symbol:'sh600519', prefix:'sh', code:'600519' }。
   只接受沪深京 A 股（sh/sz/bj + 6 位数字，或纯 6 位数字）；其它市场返回 null。 */
export function cnFinancialCode(input) {
  const raw = String(input == null ? '' : input).trim().toLowerCase();
  let m = /^(sh|sz|bj)(\d{6})$/.exec(raw);
  if (m) return { symbol: m[1] + m[2], prefix: m[1], code: m[2] };
  m = /^(\d{6})$/.exec(raw);
  if (!m) return null;
  const code = m[1];
  const prefix = /^6/.test(code) ? 'sh' : (/^[03]/.test(code) ? 'sz' : 'bj');
  return { symbol: prefix + code, prefix, code };
}

/* 财报归一公共骨架：过滤合法报告期 → 逐行映射 → 报告期倒序 → 截断 periods 期；
   返回值统一带 { name, code, rows }。指标/三表只在 mapRow 与 max 上不同。 */
function normalizeFinancialRows(payload, periods, def, maxCap, mapRow) {
  const src = finRowsOf(payload);
  const rows = src
    .filter((r) => r && typeof r === 'object' && finDate(r.REPORT_DATE))
    .map(mapRow)
    .filter((r) => r.reportDate)
    .sort((a, b) => (a.reportDate < b.reportDate ? 1 : a.reportDate > b.reportDate ? -1 : 0));
  const first = src.find((r) => r && typeof r === 'object');
  return {
    name: first && first.SECURITY_NAME_ABBR ? String(first.SECURITY_NAME_ABBR) : '',
    code: first && first.SECURITY_CODE ? String(first.SECURITY_CODE) : '',
    rows: rows.slice(0, finCap(periods, def, maxCap)),
  };
}

/* 解析 F10 主要指标返回：按报告期倒序取最近 periods 期（最多 12），字段只保留常用口径。 */
export function normalizeFinancialIndicators(payload, periods = 4) {
  return normalizeFinancialRows(payload, periods, 4, 12, (r) => Object.assign(finMeta(r), {
    eps: finNum(r.EPSJB),
    bps: finNum(r.BPS),
    roe: finNum(r.ROEJQ),
    roic: finNum(r.ROIC),
    grossMargin: finNum(r.XSMLL),
    netMargin: finNum(r.XSJLL),
    debtRatio: finNum(r.ZCFZL),
    revenue: finNum(r.TOTALOPERATEREVE),
    revenueYoY: finNum(r.TOTALOPERATEREVETZ),
    netProfit: finNum(r.PARENTNETPROFIT),
    netProfitYoY: finNum(r.PARENTNETPROFITTZ),
    deductedNetProfit: finNum(r.KCFJCXSYJLR),
    deductedNetProfitYoY: finNum(r.KCFJCXSYJLRTZ),
    operatingCashflowPerShare: finNum(r.MGJYXJJE),
  }));
}

/* 解析三大报表（利润表/资产负债表/现金流量表）：字段映射 + 常用派生（负债率/自由现金流）；
   payload 可以是数据中心响应 { result: { data: [...] } } 或直接数组（最多 8 期）。 */
export function normalizeFinancialStatement(payload, statement, periods = 4) {
  const fields = FIN_FIELDS[statement];
  if (!fields) return { name: '', code: '', rows: [] };
  const keys = Object.keys(fields);
  return normalizeFinancialRows(payload, periods, 4, 8, (r) => {
    const out = finMeta(r);
    keys.forEach((k) => { out[k] = finNum(r[fields[k]]); });
    if (statement === 'balance') {
      out.debtRatio = (out.totalAssets !== null && out.totalAssets > 0 && out.totalLiabilities !== null)
        ? Math.round((out.totalLiabilities / out.totalAssets) * 10000) / 100
        : null;
    }
    if (statement === 'cashflow') {
      out.freeCashFlow = (out.operatingNetCash !== null && out.capex !== null)
        ? out.operatingNetCash - out.capex
        : null;
    }
    return out;
  });
}

/* 带超时的 JSON 抓取（fetchFinancials / fetchMoneyFlow 共用）：统一 UA/Referer 与错误话术 */
async function fetchJsonTimed(url, { label = '数据', referer = 'https://data.eastmoney.com/', timeoutMs = 12000 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Math.max(3000, timeoutMs));
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; OpenFinLens-MCP/1.0)', 'Referer': referer },
      signal: ctl.signal,
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } catch (e) {
    throw new Error(label + '接口不可达：' + String(e && e.message || e));
  } finally {
    clearTimeout(timer);
  }
}

/* 实时抓取：statement=indicators 走 F10 主要指标；income/balance/cashflow 走数据中心报表。
   失败抛错（由 tools.mjs 决定回退静态快照或把错误抛给调用方）。 */
export async function fetchFinancials(rawSymbol, { statement = 'indicators', periods = 4, timeoutMs = 12000 } = {}) {
  const st = String(statement || 'indicators');
  if (!FINANCIAL_STATEMENTS.includes(st)) throw new Error('statement 只支持 indicators / income / balance / cashflow');
  const info = cnFinancialCode(rawSymbol);
  if (!info) throw new Error('get_financials 目前只支持 A 股（sh/sz/bj + 6 位数字，或纯 6 位数字）');
  const maxP = st === 'indicators' ? finCap(periods, 4, 12) : finCap(periods, 4, 8);
  const exch = info.prefix.toUpperCase();
  const url = st === 'indicators'
    ? 'https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/ZYZBAjaxNew?type=0&code=' + exch + info.code
    : 'https://datacenter.eastmoney.com/securities/api/data/v1/get?reportName=' + FIN_REPORTS[st] +
      '&columns=ALL&filter=' + encodeURIComponent('(SECUCODE="' + info.code + '.' + exch + '")') +
      '&pageNumber=1&pageSize=' + maxP + '&sortTypes=-1&sortColumns=REPORT_DATE';
  const json = await fetchJsonTimed(url, { label: '财务', timeoutMs });
  const parsed = st === 'indicators'
    ? normalizeFinancialIndicators(json, maxP)
    : normalizeFinancialStatement(json, st, maxP);
  if (!parsed.rows.length) throw new Error('该标的暂无公开财务数据（' + st + '）：' + info.symbol);
  return {
    symbol: info.symbol, code: info.code, name: parsed.name || '',
    statement: st, rows: parsed.rows, fetchedAt: Date.now(), via: 'live:eastmoney',
  };
}

/* ---------------- 财报静态快照（离线 / 实时失败回退） ---------------- */
let _finSnapshot = null;

/* 只缓存读取成功的结果：首次缺失/损坏不钉死 null，文件恢复/补装后下一次调用自动读到。 */
export function loadFinancialsSnapshot() {
  if (_finSnapshot) return _finSnapshot;
  try {
    const fp = fileURLToPath(new URL('../financials-snapshot.json', import.meta.url));
    _finSnapshot = JSON.parse(readFileSync(fp, 'utf8'));
  } catch {
    return null;
  }
  return _finSnapshot;
}

export function staticFinancials(rawSymbol, statement = 'indicators', periods = 4) {
  const st = String(statement || 'indicators');
  if (!FINANCIAL_STATEMENTS.includes(st)) return null;
  const info = cnFinancialCode(rawSymbol);
  if (!info) return null;
  const snap = loadFinancialsSnapshot();
  const entry = snap && snap.symbols && snap.symbols[info.symbol];
  if (!entry) return null;
  const max = st === 'indicators' ? finCap(periods, 4, 12) : finCap(periods, 4, 8);
  const rows = Array.isArray(entry[st]) ? entry[st].slice(0, max) : [];
  if (!rows.length) return null;
  return {
    symbol: info.symbol, code: info.code, name: entry.name || '',
    statement: st, rows, via: 'static', generatedAt: snap.generatedAt || null,
  };
}


/* ---------------- 个股资金流（主力 / 超大单 / 大单 / 中单 / 小单 净流入，日线） ----------------
   东方财富公开资金流接口 push2his（lmt=0 取最近约 120 个交易日）：
     f51 日期, f52 主力净流入, f53 小单净流入, f54 中单净流入, f55 大单净流入, f56 超大单净流入,
     f57..f61 各自净占比(%), f62 收盘价, f63 涨跌幅(%)。金额单位：元（正=净流入，负=净流出）。 */
export function parseMoneyFlowKlines(klines, name = '', code = '') {
  const rows = [];
  const numAt = (p, i) => {
    const raw = p[i];
    if (raw === '' || raw === undefined || raw === null) return null;
    const v = Number(raw);
    return isFinite(v) ? v : null;
  };
  for (const line of Array.isArray(klines) ? klines : []) {
    const p = String(line || '');
    if (!p) continue;
    const parts = p.split(',');
    if (parts.length < 13) continue;
    const date = String(parts[0] || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    // 真实日历校验：2026-13-99 这类格式合法但不存在的日期直接剔除（避免污染快照与日序）
    const dt = new Date(date + 'T00:00:00Z');
    if (isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== date) continue;
    rows.push({
      date,
      close: numAt(parts, 11), changePct: numAt(parts, 12),
      mainNet: numAt(parts, 1), mainPct: numAt(parts, 6),
      superLargeNet: numAt(parts, 5), superLargePct: numAt(parts, 10),
      largeNet: numAt(parts, 4), largePct: numAt(parts, 9),
      mediumNet: numAt(parts, 3), mediumPct: numAt(parts, 8),
      smallNet: numAt(parts, 2), smallPct: numAt(parts, 7),
    });
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { name, code, rows };
}

/* A 股资金流目标归一：sh/sz/bj + 6 位 → 东财 secid（沪市 1.，深市/北交所 0.）。非 A 股返回 null。 */
export function cnFlowTarget(rawSymbol) {
  const info = cnFinancialCode(rawSymbol);
  if (!info) return null;
  return { symbol: info.symbol, code: info.code, secid: (info.prefix === 'sh' ? '1.' : '0.') + info.code };
}

export async function fetchMoneyFlow(rawSymbol, { timeoutMs = 12000 } = {}) {
  const target = cnFlowTarget(rawSymbol);
  if (!target) throw new Error('get_money_flow 目前只支持 A 股（sh/sz/bj + 6 位数字，或纯 6 位数字）');
  const url = 'https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get?lmt=0&klt=101&secid=' + target.secid +
    '&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65';
  const json = await fetchJsonTimed(url, { label: '资金流', timeoutMs });
  const data = (json && json.data) || {};
  const parsed = parseMoneyFlowKlines(data.klines, data.name || '', String(data.code || target.code));
  if (!parsed.rows.length) throw new Error('该标的暂无公开资金流数据：' + target.symbol);
  return {
    symbol: target.symbol, code: parsed.code || target.code, name: parsed.name || '',
    rows: parsed.rows, fetchedAt: Date.now(), via: 'live:eastmoney',
  };
}

let _mfSnapshot = null;

/* 只缓存读取成功的结果：首次缺失/损坏不钉死 null，文件恢复后下一次调用自动读到。 */
export function loadMoneyFlowSnapshot() {
  if (_mfSnapshot) return _mfSnapshot;
  try {
    const fp = fileURLToPath(new URL('../moneyflow-snapshot.json', import.meta.url));
    _mfSnapshot = JSON.parse(readFileSync(fp, 'utf8'));
  } catch {
    return null;
  }
  return _mfSnapshot;
}

export function staticMoneyFlow(rawSymbol, days = 20) {
  const target = cnFlowTarget(rawSymbol);
  if (!target) return null;
  const snap = loadMoneyFlowSnapshot();
  const entry = snap && snap.symbols && snap.symbols[target.symbol];
  if (!entry || !Array.isArray(entry.rows) || !entry.rows.length) return null;
  const cap = Math.max(1, Math.min(120, Number(days) || 20));
  return {
    symbol: target.symbol, code: target.code, name: entry.name || '',
    rows: entry.rows.slice(-cap), via: 'static', generatedAt: snap.generatedAt || null,
  };
}


/* ---------------- A 股公告检索（东方财富公开公告接口，最近 N 条：标题 / 披露日期 / 分类） ----------------
   接口：np-anotice-stock.eastmoney.com/api/security/ann（ann_type=A，按披露时间倒序）。
   只保留客观字段（noticeDate / title / type），不收录链接、正文与任何交易向导。 */
export function parseAnnouncements(json, limit = 10) {
  const list = json && json.data && Array.isArray(json.data.list) ? json.data.list : (Array.isArray(json) ? json : []);
  const rows = [];
  const seen = new Set();
  for (const it of list) {
    if (!it) continue;
    const rawTitle = String(it.title_ch || it.title || '').replace(/\s+/g, ' ').trim();
    const dateRaw = String(it.notice_date || it.display_time || '').slice(0, 10);
    if (!rawTitle || !/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) continue;
    // 真实日历校验：2026-13-99 之类格式合法但日期不存在的脏行一律剔除（与 parseMoneyFlowKlines 同口径）
    const day = new Date(dateRaw + 'T00:00:00Z');
    if (isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== dateRaw) continue;
    // 「贵州茅台:贵州茅台2026年…」→ 仅当冒号前像证券简称（2~8 字、不含「关于/公告/报告/通知/批复/决议/说明/的/会」）才剥掉；
    // 普通标题里自带的冒号（如「关于…：…」）原样保留，不误伤。
    const pre = rawTitle.match(/^([^:：]{2,8})[:：]\s*(.+)$/);
    const title = pre && !/[关于公告报告通知批复决议说明的会]/.test(pre[1]) && pre[2].trim().length >= 2
      ? pre[2].trim() : rawTitle;
    const type = (Array.isArray(it.columns) && it.columns[0] && it.columns[0].column_name)
      ? String(it.columns[0].column_name) : '';
    const key = dateRaw + '|' + title;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ noticeDate: dateRaw, title, type });
  }
  rows.sort((a, b) => (a.noticeDate < b.noticeDate ? 1 : a.noticeDate > b.noticeDate ? -1 : 0));
  return rows.slice(0, Math.max(1, Math.min(30, Number(limit) || 10)));
}

export async function fetchAnnouncements(rawSymbol, { limit = 10, timeoutMs = 12000 } = {}) {
  const target = cnFlowTarget(rawSymbol);
  if (!target) throw new Error('get_announcements 目前只支持 A 股（sh/sz/bj + 6 位数字，或纯 6 位数字）');
  const pageSize = Math.max(10, Math.min(30, (Number(limit) || 10) * 2));
  const url = 'https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=' + pageSize +
    '&page_index=1&ann_type=A&client_source=web&stock_list=' + target.code + '&f_node=0&s_node=0';
  const json = await fetchJsonTimed(url, { label: '公告', referer: 'https://data.eastmoney.com/', timeoutMs });
  const rows = parseAnnouncements(json, limit);
  if (!rows.length) throw new Error('该标的暂无公开公告数据：' + target.symbol);
  const first = json && json.data && Array.isArray(json.data.list) && json.data.list[0];
  const name = first && Array.isArray(first.codes) && first.codes[0] ? String(first.codes[0].short_name || '') : '';
  return { symbol: target.symbol, code: target.code, name, rows, fetchedAt: Date.now(), via: 'live:eastmoney' };
}

let _annSnapshot = null;

export function loadAnnouncementsSnapshot() {
  if (_annSnapshot) return _annSnapshot;
  try {
    const fp = fileURLToPath(new URL('../announcements-snapshot.json', import.meta.url));
    _annSnapshot = JSON.parse(readFileSync(fp, 'utf8'));
  } catch {
    return null;
  }
  return _annSnapshot;
}

/* 先按 since 过滤、再按 limit 截取：顺序反了（先截 limit 再过滤）会漏掉窗口内更早但符合条件的公告。
export 以便单测与静态/实时两条路径共用同一口径。 */
export function selectAnnouncements(rows, since = null, limit = 10) {
  const cap = Math.max(1, Math.min(30, Number(limit) || 10));
  let out = Array.isArray(rows) ? rows.slice() : [];
  if (since) out = out.filter((r) => r && r.noticeDate >= since);
  return out.slice(0, cap);
}

export function staticAnnouncements(rawSymbol, limit = 10, since = null) {
  const target = cnFlowTarget(rawSymbol);
  if (!target) return null;
  const snap = loadAnnouncementsSnapshot();
  const entry = snap && snap.symbols && snap.symbols[target.symbol];
  if (!entry || !Array.isArray(entry.rows) || !entry.rows.length) return null;
  return {
    symbol: target.symbol, code: target.code, name: entry.name || '',
    rows: selectAnnouncements(entry.rows, since, limit),
    via: 'static', generatedAt: snap.generatedAt || null,
  };
}


/* ---------------- A 股估值快照（东财公开行情接口 push2 stock/get：市值 / PE 动·静·TTM / PB / 盈利指标） ----------------
   字段来自 push2.eastmoney.com/api/qt/stock/get（fltt=2 已是两位小数）。口径经 data/financials.json 反推核对
   （sh600519：f162 动态 22.05 = 前三季年化 859.6 亿 / f163 静态 23.03 = 2025 年报 823.2 亿 / f164 TTM 23.07 = 821.6 亿；
    sh601398 同样吻合）：f162 动态 PE（最新报告期年化）、f163 静态 PE（最近年报）、f164 PE(TTM，最近四个季度）、
   f167 市净率、f116/f117 总/流通市值（元）、f168 换手率、f173 ROE、f184/f185 营收/净利同比、f186/f187/f188 毛利率/净利率/负债率。 */
export function parseValuation(json, symbol = '') {
  const d = json && json.data;
  if (!d) return null;
  // 东财缺失用 '-' 或空串：一律归一 null（不补 0）；亏损股 PE 为负数时原样保留
  const num = (v) => {
    if (v === null || v === undefined || v === '' || v === '-') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  return {
    symbol,
    code: String(d.f57 || ''),
    name: String(d.f58 || ''),
    price: num(d.f43),
    totalMarketCap: num(d.f116),
    floatMarketCap: num(d.f117),
    peDynamic: num(d.f162),
    peStatic: num(d.f163),
    peTtm: num(d.f164),
    pb: num(d.f167),
    turnoverPct: num(d.f168),
    roe: num(d.f173),
    revenueYoY: num(d.f184),
    netProfitYoY: num(d.f185),
    grossMargin: num(d.f186),
    netMargin: num(d.f187),
    debtRatio: num(d.f188),
  };
}

export async function fetchValuation(rawSymbol, { timeoutMs = 12000 } = {}) {
  const target = cnFlowTarget(rawSymbol);
  if (!target) throw new Error('get_valuation 目前只支持 A 股（sh/sz/bj + 6 位数字，或纯 6 位数字）');
  const url = 'https://push2.eastmoney.com/api/qt/stock/get?secid=' + target.secid +
    '&fields=f43,f57,f58,f116,f117,f162,f163,f164,f167,f168,f173,f184,f185,f186,f187,f188&invt=2&fltt=2';
  const json = await fetchJsonTimed(url, { label: '估值', referer: 'https://quote.eastmoney.com/', timeoutMs });
  const val = parseValuation(json, target.symbol);
  if (!val || (val.price === null && val.totalMarketCap === null)) throw new Error('该标的暂无估值数据：' + target.symbol);
  return { ...val, market: 'cn', via: 'live:eastmoney', fetchedAt: Date.now() };
}

let _valSnapshot = null;

export function loadValuationSnapshot() {
  if (_valSnapshot) return _valSnapshot;
  try {
    const fp = fileURLToPath(new URL('../valuation-snapshot.json', import.meta.url));
    _valSnapshot = JSON.parse(readFileSync(fp, 'utf8'));
  } catch {
    return null;
  }
  return _valSnapshot;
}

export function staticValuation(rawSymbol) {
  const target = cnFlowTarget(rawSymbol);
  if (!target) return null;
  const snap = loadValuationSnapshot();
  const entry = snap && snap.symbols && snap.symbols[target.symbol];
  if (!entry) return null;
  return {
    ...entry,
    symbol: target.symbol,
    code: entry.code || target.code,
    via: 'static',
    generatedAt: snap.generatedAt || null,
  };
}


/* ---------------- A 股财报预约披露日历（东财数据中心 RPT_PUBLIC_BS_APPOIN 公开接口） ----------------
   每行：股票代码/简称、报告期（reportDate）、报告名称（2026年三季报）、预约披露日（appointDate）、
   首次预约日（firstAppointDate）、实际披露日（actualPublishDate，未披露为 null）、是否已披露（published）。
   是否已披露以「实际披露日存在」为唯一口径（东财 IS_PUBLISH 字段过滤不可靠，不采用）。 */
function earnDay(v) {
  if (!v) return null;
  const s = String(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  return (!isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s) ? s : null;
}

export function parseEarningsRows(json) {
  const list = json && json.result && Array.isArray(json.result.data) ? json.result.data : [];
  const rows = [];
  const seen = new Set();
  for (const it of list) {
    if (!it || !it.SECURITY_CODE) continue;
    const reportDate = earnDay(it.REPORT_DATE);
    if (!reportDate) continue;
    const code = String(it.SECURITY_CODE);
    const key = code + '|' + reportDate;
    if (seen.has(key)) continue;
    seen.add(key);
    const actualPublishDate = earnDay(it.ACTUAL_PUBLISH_DATE);
    rows.push({
      code,
      name: String(it.SECURITY_NAME_ABBR || ''),
      reportDate,
      reportName: String(it.REPORT_TYPE_NAME || '').replace(/\s+/g, ''),
      appointDate: earnDay(it.APPOINT_PUBLISH_DATE),
      firstAppointDate: earnDay(it.FIRST_APPOINT_DATE),
      actualPublishDate,
      published: !!actualPublishDate,
      residualDays: typeof it.RESIDUAL_DAYS === 'number' && Number.isFinite(it.RESIDUAL_DAYS) ? it.RESIDUAL_DAYS : null,
    });
  }
  return rows;
}

export async function fetchEarningsCalendar({ symbol = null, from = null, to = null, limit = 10, timeoutMs = 12000 } = {}) {
  const target = symbol ? cnFlowTarget(symbol) : null;
  if (symbol && !target) throw new Error('get_earnings_calendar 的 symbol 仅支持 A 股（sh/sz/bj + 6 位数字，或纯 6 位数字）');
  const conds = [];
  if (target) conds.push('(SECURITY_CODE="' + target.code + '")');
  if (from) conds.push("(APPOINT_PUBLISH_DATE>='" + from + "')");
  if (to) conds.push("(APPOINT_PUBLISH_DATE<='" + to + "')");
  const sortByReport = !!(target && !from && !to);
  const cap = Math.max(1, Math.min(50, Number(limit) || 10));
  const url = 'https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_PUBLIC_BS_APPOIN&columns=ALL&pageNumber=1&pageSize=' + cap +
    '&filter=' + encodeURIComponent(conds.join('')) +
    '&sortColumns=' + (sortByReport ? 'REPORT_DATE' : 'APPOINT_PUBLISH_DATE') + '&sortTypes=' + (sortByReport ? -1 : 1);
  const json = await fetchJsonTimed(url, { label: '财报日历', referer: 'https://data.eastmoney.com/', timeoutMs });
  return {
    rows: parseEarningsRows(json),
    via: 'live:eastmoney',
    symbol: target ? target.symbol : null,
    code: target ? target.code : null,
  };
}

let _earnSnapshot = null;

export function loadEarningsSnapshot() {
  if (_earnSnapshot) return _earnSnapshot;
  try {
    const fp = fileURLToPath(new URL('../earnings-snapshot.json', import.meta.url));
    _earnSnapshot = JSON.parse(readFileSync(fp, 'utf8'));
  } catch {
    return null;
  }
  return _earnSnapshot;
}

export function staticEarningsSymbol(rawSymbol, limit = 8) {
  const target = cnFlowTarget(rawSymbol);
  if (!target) return null;
  const snap = loadEarningsSnapshot();
  const entry = snap && snap.symbols && snap.symbols[target.symbol];
  if (!entry || !Array.isArray(entry.rows) || !entry.rows.length) return null;
  return {
    symbol: target.symbol, code: target.code, name: entry.name || '',
    rows: entry.rows.slice(0, Math.max(1, Math.min(20, Number(limit) || 8))),
    via: 'static', generatedAt: snap.generatedAt || null,
  };
}

export function staticEarningsCalendar(from = null, to = null, limit = 10) {
  const snap = loadEarningsSnapshot();
  const src = (snap && snap.symbols) || {};
  const rows = [];
  for (const sym of Object.keys(src)) {
    for (const r of ((src[sym] && src[sym].rows) || [])) {
      if (!r || !r.appointDate) continue;
      if (from && r.appointDate < from) continue;
      if (to && r.appointDate > to) continue;
      rows.push(r);
    }
  }
  rows.sort((a, b) => (a.appointDate < b.appointDate ? -1 : a.appointDate > b.appointDate ? 1
    : (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)));
  return {
    rows: rows.slice(0, Math.max(1, Math.min(50, Number(limit) || 10))),
    via: 'static', generatedAt: snap ? (snap.generatedAt || null) : null,
  };
}
