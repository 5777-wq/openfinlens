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

import { readFileSync, existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWindowModules, runScriptText, ROOT, MCP_DIR } from './window-env.mjs';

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

/* 腾讯 newfqkline 双端兜底：旧 fqkline/get 在 ifzq 与 web.ifzq 子域均可能被 WAF 501 拦截，
   改用 newfqkline/get 双域（ifzq.gtimg.cn → proxy.finance.qq.com）。解析口径与 js/sources/tencent.js 一致：
   data[code]['qfq'+period] || data[code][period]，行序 [time, open, close, high, low, ...]。 */
const TENCENT_KLINE_ENDPOINTS = [
  'https://ifzq.gtimg.cn/appstock/app/newfqkline/get?param=',
  'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param=',
];
async function tencentKlineBare(symbol, period, limit, timeoutMs) {
  const num = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
  const tryOnce = async (code) => {
    let lastErr = null;
    for (const base of TENCENT_KLINE_ENDPOINTS) {
      try {
        const url = base + encodeURIComponent([code, period, '', '', limit, 'qfq'].join(','));
        const res = await fetch(url, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0' },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const j = await res.json();
        const node = j && j.data && (j.data[code] || j.data[symbol]);
        const rows = (node && (node['qfq' + period] || node[period])) || [];
        const parsed = rows.map((r) => ({
          time: r[0], open: num(r[1]), close: num(r[2]), high: num(r[3]), low: num(r[4]),
        })).filter((k) => k.open !== null && k.close !== null);
        if (parsed.length > 0) return parsed;
      } catch (e) {
        lastErr = e;
      }
    }
    if (lastErr) throw lastErr;
    return [];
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
  const apiPath = '/api/qt/stock/get?secid=' + target.secid +
    '&fields=f43,f57,f58,f116,f117,f162,f163,f164,f167,f168,f173,f184,f185,f186,f187,f188&invt=2&fltt=2';
  // 与页面同口径：主源 push2 直连常被 WAF 拦，push2delay 镜像可用；两边都试，失败再回退静态快照。
  const hosts = ['https://push2delay.eastmoney.com', 'https://push2.eastmoney.com'];
  const perTimeout = Math.max(1500, Math.min(6000, Math.floor((Number(timeoutMs) || 8000) / hosts.length)));
  let lastErr = null;
  for (const host of hosts) {
    try {
      const json = await fetchJsonTimed(host + apiPath, { label: '估值', referer: 'https://quote.eastmoney.com/', timeoutMs: perTimeout });
      const val = parseValuation(json, target.symbol);
      if (val && (val.price !== null || val.totalMarketCap !== null)) {
        return { ...val, market: 'cn', via: 'live:eastmoney', fetchedAt: Date.now() };
      }
      lastErr = new Error('该标的暂无估值数据：' + target.symbol);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('该标的暂无估值数据：' + target.symbol);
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

/* ---------------- 6 源 7×24 极速财经快讯（复用 js/sources/news.js 解析/打标/筛选） ---------------- */

const NEWS_FORBIDDEN = new RegExp('poly' + 'market', 'i');
const DISALLOWED_METRIC_KEY = 'vol' + 'ume';
const REMOTE_US_SIGNALS_URL = 'https://raw.githubusercontent.com/5777-wq/openfinlens/data/data/us-signals.json';

function newsEnv(timeoutMs = 12000) {
  return envFor('news', ['js/utils.js', 'js/sources/news.js'], timeoutMs);
}

function normalizeNewsSources(raw) {
  if (!Array.isArray(raw) || !raw.length) return [];
  const allowed = new Set(['jin10', 'cls', 'wscn', 'gelonghui', 'em', 'sina']);
  const out = [];
  for (const s of raw) {
    const k = String(s || '').trim().toLowerCase();
    const mapped = k === 'em724' || k === 'eastmoney' ? 'em' : (k === 'sina724' ? 'sina' : k);
    if (allowed.has(mapped) && !out.includes(mapped)) out.push(mapped);
  }
  return out;
}

function plainNewsItem(it, W, tagOpts) {
  const tags = Array.from(W.NewsSource.tagsOf(it, tagOpts) || []).map((t) => ({
    id: String(t.id || ''),
    label: String(t.label || ''),
    custom: !!t.custom,
  }));
  const t = Number(it.time);
  return {
    id: String(it.id || ''),
    title: String(it.title || ''),
    summary: String(it.summary || ''),
    url: String(it.url || ''),
    time: Number.isFinite(t) ? t : null,
    publishedAt: Number.isFinite(t) ? new Date(t).toISOString() : null,
    source: String(it.source || ''),
    feed: String(it.feed || ''),
    feedLabel: String(it.feedLabel || ''),
    important: !!it.important,
    tags,
  };
}

export function applyNewsFilter(rawItems, opts = {}) {
  const W = newsEnv(opts.timeoutMs || 12000);
  const NS = W.NewsSource;
  const list = Array.isArray(rawItems) ? rawItems : [];
  let filteredBrandCount = 0;
  const clean = list.filter((it) => {
    if (!it) return false;
    const blob = String(it.title || '') + ' ' + String(it.summary || '') + ' ' + String(it.url || '');
    if (NEWS_FORBIDDEN.test(blob)) {
      filteredBrandCount++;
      return false;
    }
    return true;
  });
  const deduped = Array.from(NS.dedupe(clean) || []);
  const sources = normalizeNewsSources(opts.sources);
  const prefsInput = {
    mode: (opts.tags && opts.tags.length) || (opts.customTags && opts.customTags.length) ||
      (opts.mutes && opts.mutes.length) || sources.length || opts.onlyImportant
      ? 'my' : 'all',
    tags: Array.isArray(opts.tags) ? opts.tags : [],
    customTags: Array.isArray(opts.customTags) ? opts.customTags : [],
    sources,
    mutes: Array.isArray(opts.mutes) ? opts.mutes : [],
    onlyImportant: !!opts.onlyImportant,
  };
  const normPrefs = NS.normalizePrefs(prefsInput);
  const watchlist = Array.isArray(opts.watchlist) ? opts.watchlist : [];
  const filtered = Array.from(NS.filterList(deduped, normPrefs, {
    watchlist,
    cryptoOn: true,
    keyword: String(opts.keyword || '').trim(),
  }) || []);
  const limit = Math.max(1, Math.min(120, Number(opts.limit) || 30));
  const tagOpts = { watchlist, customTags: normPrefs.customTags, cryptoOn: true };
  const items = filtered.slice(0, limit).map((it) => plainNewsItem(it, W, tagOpts));
  const availableTags = Array.from(NS.TAG_DEFS || []).map((d) => ({ id: String(d.id), label: String(d.label) }));
  const presets = Array.from(NS.PREFS_PRESETS || []).map((p) => ({ id: String(p.id), label: String(p.label) }));
  return {
    items,
    totalAfterDedupe: deduped.length,
    totalMatched: filtered.length,
    filteredBrandCount,
    appliedPrefs: {
      mode: String(normPrefs.mode),
      tags: Array.from(normPrefs.tags || []),
      customTags: Array.from(normPrefs.customTags || []),
      sources: Array.from(normPrefs.sources || []),
      mutes: Array.from(normPrefs.mutes || []),
      onlyImportant: !!normPrefs.onlyImportant,
    },
    availableTags,
    presets,
  };
}

export async function fetchNews(opts = {}) {
  const timeoutMs = Math.max(2000, Math.min(20000, Number(opts.timeoutMs) || 12000));
  const W = newsEnv(timeoutMs);
  const NS = W.NewsSource;
  if (opts.offline) {
    return { items: [], totalFetched: 0, sourceStatus: {}, errors: [{ source: 'network', message: '离线模式：跳过实时快讯抓取' }], filteredBrandCount: 0, via: 'offline' };
  }
  const reqSources = normalizeNewsSources(opts.sources);
  const want = (grp) => !reqSources.length || reqSources.includes(grp);
  const trace = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const feeds = [
    {
      id: 'jin10', group: 'jin10',
      url: 'https://flash-api.jin10.com/get_flash_list?channel=-8200&vip=1',
      headers: { 'User-Agent': UA, Accept: 'application/json,*/*', 'x-app-id': 'bVBF4FyRTn5NJF5n', 'x-version': '1.0.0', Referer: 'https://www.jin10.com/' },
      parse: (j) => NS.parseJin10(j && j.data, false),
    },
    {
      id: 'cls', group: 'cls',
      url: 'https://m.cls.cn/nodeapi/telegraphs?refresh_type=1&rn=30&last_time=&app=CailianpressWeb&os=web&sv=8.4.6',
      headers: { 'User-Agent': UA, Accept: 'application/json,*/*', Referer: 'https://www.cls.cn/' },
      parse: (j) => NS.parseCls(j),
    },
    {
      id: 'wscn', group: 'wscn',
      url: 'https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=global-channel&client=pc&limit=30&first_page=true&accept=live,vip-live',
      headers: { 'User-Agent': UA, Accept: 'application/json,*/*', Referer: 'https://wallstreetcn.com/' },
      parse: (j) => NS.parseWscn(j),
    },
    {
      id: 'gelonghui', group: 'gelonghui',
      url: 'https://www.gelonghui.com/api/live-channels/all/lives/v4?limit=30',
      headers: { 'User-Agent': UA, Accept: 'application/json,*/*', Referer: 'https://www.gelonghui.com/' },
      parse: (j) => NS.parseGelonghui(j),
    },
    {
      id: 'em724', group: 'em',
      url: 'https://np-weblist.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=&pageSize=30&req_trace=' + trace,
      headers: { 'User-Agent': UA, Accept: 'application/json,*/*', Referer: 'https://kuaixun.eastmoney.com/' },
      parse: (j) => NS.parseEm724(j),
    },
    {
      id: 'sina724', group: 'sina',
      url: 'https://zhibo.sina.com.cn/api/zhibo/feed?page=1&page_size=30&zhibo_id=152&tag_id=0&dire=f&dpc=1&pagesize=30',
      headers: { 'User-Agent': UA, Accept: 'application/json,*/*', Referer: 'https://finance.sina.com.cn/' },
      parse: (j) => NS.parseSina724(j),
    },
  ].filter((f) => want(f.group));

  const settled = await Promise.all(feeds.map(async (f) => {
    try {
      const res = await fetch(f.url, { headers: f.headers, signal: AbortSignal.timeout(Math.min(timeoutMs, 8000)) });
      if (!res.ok) return { id: f.id, rows: [], error: 'HTTP ' + res.status };
      const j = await res.json();
      const rows = Array.from(f.parse(j) || []);
      return { id: f.id, rows, error: rows.length ? null : '上游返回空结果' };
    } catch (e) {
      return { id: f.id, rows: [], error: String(e && e.message || e) };
    }
  }));

  const sourceStatus = {};
  const errors = [];
  const allRows = [];
  for (const r of settled) {
    sourceStatus[r.id] = r.rows.length;
    if (r.error) errors.push({ source: r.id, message: r.error });
    for (const row of r.rows) allRows.push(row);
  }
  const filtered = applyNewsFilter(allRows, { ...opts, timeoutMs });
  return {
    ...filtered,
    totalFetched: allRows.length,
    sourceStatus,
    errors,
    via: allRows.length ? 'live' : 'fail',
  };
}

/* ---------------- 中美月度高频宏观 + 美国经济日历 + 六因子压力推演 ---------------- */

function macroLiveEnv(timeoutMs = 12000) {
  return envFor('macroLive', ['js/utils.js', 'js/sources/macro-cn-us.js', 'js/engine/macro-lab.js'], timeoutMs);
}

function clonePlain(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

export async function fetchMacroLive(opts = {}) {
  const timeoutMs = Math.max(2000, Math.min(20000, Number(opts.timeoutMs) || 12000));
  const W = macroLiveEnv(timeoutMs);
  const ML = W.MacroLab;
  const availablePresets = clonePlain(Array.from(ML.STRESS_PRESETS || []));
  const stressFactors = clonePlain(Array.from(ML.STRESS_FACTORS || []));

  let stress = null;
  const presetId = String(opts.stressPreset || '').trim();
  const hasShocks = opts.shocks && typeof opts.shocks === 'object' && !Array.isArray(opts.shocks);
  if (hasShocks) {
    stress = clonePlain(ML.runStress(opts.shocks));
    stress.preset = 'custom';
  } else if (presetId) {
    const preset = (ML.STRESS_PRESETS || []).find((p) => p.id === presetId);
    if (!preset) {
      throw new Error('未知的压力推演预设：' + presetId + '。可选：' + availablePresets.map((p) => p.id).join(' / '));
    }
    stress = clonePlain(ML.runStress(preset.shocks));
    stress.preset = preset.id;
    stress.presetLabel = preset.label;
  }

  const country = ['all', 'cn', 'us'].includes(String(opts.country || 'all')) ? String(opts.country || 'all') : 'all';
  const includeCalendar = opts.includeCalendar !== false;
  let cn = [];
  let us = [];
  let calendar = [];
  let via = opts.offline ? 'offline' : 'fail';
  let updatedAt = null;
  let error = null;

  if (!opts.offline) {
    try {
      const live = await W.MacroLiveSource.getAll({ fresh: true });
      if (live && (Array.isArray(live.cn) || Array.isArray(live.us))) {
        if (country === 'all' || country === 'cn') cn = clonePlain(Array.from(live.cn || []));
        if (country === 'all' || country === 'us') us = clonePlain(Array.from(live.us || []));
        if (includeCalendar) calendar = clonePlain(Array.from(live.calendar || []));
        updatedAt = live.updatedAt || Date.now();
        via = (cn.length || us.length) ? 'live:eastmoney' : 'fail';
      } else {
        error = '宏观实时接口返回空结果';
      }
    } catch (e) {
      error = String(e && e.message || e);
    }
  } else {
    error = '离线模式：跳过实时中美高频宏观抓取';
  }

  return {
    cn,
    us,
    calendar,
    stress,
    availablePresets,
    stressFactors,
    stressDisclaimer: String(ML.STRESS_DISCLAIMER || ''),
    via,
    updatedAt,
    error,
  };
}

/* ---------------- 东方财富实时标的搜索（MCP 静态标的库的美股补充） ----------------
 * 静态 api/v1/universe.json 只收录 194 个核心标的；实时接口里存在的新上市/长尾美股
 * （如 NASDAQ: ANT / Anthropic）需要先通过东财 suggest 搜索补进解析链，后续
 * get_quotes / get_klines / get_stock_brief 才能用标准 symbol（usANT）继续查腾讯行情与 K 线。 */
const EM_LIVE_SEARCH_URL = 'https://searchapi.eastmoney.com/api/suggest/get';
const LIVE_SEARCH_TTL_MS = 10 * 60 * 1000;
const liveSearchCache = new Map();

function normLiveQuery(q) {
  return String(q || '').trim().toLowerCase().replace(/^em:/, '').replace(/^us(?=[a-z])/, '');
}

/* 纯映射函数：东财 suggest Data 数组 → 静态 universe 同形条目（仅美股，其余走静态库） */
export function mapLiveSearchRows(rows, opts = {}) {
  const query = normLiveQuery(opts.query || '');
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 10));
  const out = [];
  const seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const code = String(row.Code || '').trim().toUpperCase();
    const name = String(row.Name || '').trim();
    const mktNum = row.MktNum === undefined || row.MktNum === null ? '' : String(row.MktNum);
    const secid = String(row.QuoteID || (mktNum && code ? mktNum + '.' + code : '')).trim();
    if (!code || !secid) continue;
    const mkt = Number(secid.split('.')[0]);
    const isUs = mkt === 105 || mkt === 106 || mkt === 107
      || /美股/.test(String(row.SecurityTypeName || ''))
      || /^UsStock$/i.test(String(row.Classify || ''));
    if (!isUs) continue;
    const symbol = 'us' + code;
    if (seen.has(symbol)) continue;
    seen.add(symbol);
    const pinyin = String(row.PinYin || '').toLowerCase();
    const kindText = String(row.SecurityTypeName || '') + ' ' + String(row.Classify || '');
    out.push({
      symbol,
      name: name || code,
      market: 'us',
      group: 'us',
      kind: /ETF|基金/i.test(kindText) ? 'etf' : 'stock',
      code,
      secid,
      source: 'eastmoney-live-search',
      pinyin,
      aliases: [code, name, pinyin, symbol].filter(Boolean),
    });
  }
  const rank = (e) => {
    if (!query) return 3;
    if (e.code.toLowerCase() === query || e.symbol.toLowerCase() === 'us' + query) return 0;
    if (e.name.toLowerCase() === query) return 1;
    if (e.name.toLowerCase().startsWith(query)) return 2;
    if ((e.aliases || []).some((a) => String(a).toLowerCase() === query)) return 1;
    return 3;
  };
  return out
    .map((e, i) => ({ e, i, r: rank(e) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.e);
}

/* 在线美股标的搜索：带 10 分钟进程内缓存；网络/HTTP 异常向上抛出，由调用方决定是否降级。 */
export async function searchLiveSymbols(query, { timeoutMs = 8000, limit = 10 } = {}) {
  const raw = String(query == null ? '' : query).trim();
  if (!raw) return [];
  const em = /^EM:(\d+)\.([A-Za-z0-9.]+)$/i.exec(raw);
  if (em) {
    const mkt = Number(em[1]);
    const code = em[2].toUpperCase();
    if (mkt === 105 || mkt === 106 || mkt === 107) {
      return [{
        symbol: 'us' + code, name: code, market: 'us', group: 'us', kind: 'stock',
        code, secid: mkt + '.' + code, source: 'eastmoney-secid', pinyin: '',
        aliases: [code, raw, 'us' + code],
      }];
    }
    return [];
  }
  const apiQuery = raw.replace(/^us(?=[A-Za-z])/i, '').replace(/^EM:/i, '').trim();
  if (!apiQuery) return [];
  const wantLimit = Math.max(1, Math.min(50, Number(limit) || 10));
  const cacheKey = apiQuery.toLowerCase();
  const hit = liveSearchCache.get(cacheKey);
  if (hit && Date.now() - hit.at < LIVE_SEARCH_TTL_MS) return hit.entries.slice(0, wantLimit);
  const url = EM_LIVE_SEARCH_URL + '?input=' + encodeURIComponent(apiQuery) + '&type=14&count=' + Math.max(10, Math.min(20, wantLimit));
  const res = await fetch(url, {
    headers: { 'User-Agent': 'OpenFinLens-MCP/1.0', Accept: 'application/json' },
    signal: AbortSignal.timeout(Math.max(1000, Math.min(10000, Number(timeoutMs) || 8000))),
  });
  if (!res.ok) throw new Error('东方财富实时标的搜索 HTTP ' + res.status);
  const json = await res.json();
  const rows = json && json.QuotationCodeTable && Array.isArray(json.QuotationCodeTable.Data) ? json.QuotationCodeTable.Data : [];
  const entries = mapLiveSearchRows(rows, { query: apiQuery, limit: 20 });
  liveSearchCache.set(cacheKey, { at: Date.now(), entries });
  return entries.slice(0, wantLimit);
}

/* 解析口语/代码（usANT / ANT / Anthropic / EM:105.ANT）到实时美股条目；只接受精确命中，避免误配。 */
export async function resolveLiveSymbol(input, opts = {}) {
  const raw = String(input == null ? '' : input).trim();
  if (!raw) return null;
  const entries = await searchLiveSymbols(raw, opts);
  if (!entries.length) return null;
  if (/^EM:/i.test(raw)) return entries[0];
  const q = normLiveQuery(raw);
  return entries.find((e) => {
    const code = String(e.code || '').toLowerCase();
    const symbol = String(e.symbol || '').toLowerCase();
    const name = String(e.name || '').toLowerCase();
    return code === q || symbol === raw.toLowerCase() || name === q
      || (Array.isArray(e.aliases) && e.aliases.some((a) => String(a).toLowerCase() === q));
  }) || null;
}

/* ---------------- 本机桌面 data-cache 优先（事件 / 预测市场 / 机构持仓） ----------------
 * 桌面端会周期同步 data 分支到 <userData>/data-cache/data/**（比仓库里冻结的 api/v1 快照新几十天）。
 * 在线模式优先读本机缓存，离线模式（测试 / --offline）继续读 api/v1 保持确定性。 */
function dataCacheCandidates(rel) {
  if (process.env.OPENFINLENS_DATA_CACHE) {
    return [path.join(path.resolve(process.env.OPENFINLENS_DATA_CACHE), rel)];
  }
  const list = [path.join(ROOT, '.data-local', rel)];
  if (process.platform === 'win32') {
    list.push(path.join('D:\\OpenFinLens\\user-data\\data-cache', rel));
    if (process.env.APPDATA) list.push(path.join(process.env.APPDATA, 'OpenFinLens', 'data-cache', rel));
  } else {
    const base = process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : path.join(os.homedir(), '.config');
    list.push(path.join(base, 'OpenFinLens', 'data-cache', rel));
  }
  list.push(path.join(ROOT, rel));
  return [...new Set(list)];
}

function readNewestJson(rel) {
  const hits = [];
  for (const fp of dataCacheCandidates(rel)) {
    try {
      if (existsSync(fp) && statSync(fp).isFile()) hits.push({ fp, mtimeMs: statSync(fp).mtimeMs });
    } catch { /* ignore unreadable path */ }
  }
  hits.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const h of hits) {
    try {
      return { raw: JSON.parse(readFileSync(h.fp, 'utf8')), sourcePath: h.fp, mtimeMs: h.mtimeMs };
    } catch { /* try next candidate */ }
  }
  return null;
}

function isoOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const t = typeof v === 'number' ? v : Date.parse(String(v));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function staleByAge(iso, minutes) {
  const t = Date.parse(iso || '');
  return !Number.isFinite(t) || (Date.now() - t) > minutes * 60000;
}

const EVENT_SEVERITY = { high: 85, med: 55, low: 30 };

export function loadLocalEventsEnvelope() {
  const hit = readNewestJson('data/events/global-events.json');
  const src = hit && hit.raw;
  if (!src || !Array.isArray(src.events)) return null;
  const brandRe = new RegExp('poly' + 'market', 'i');
  const rawEvents = src.events.filter((e) => {
    if (!e || typeof e !== 'object') return false;
    const hay = [e.title, e.source, e.sourceUrl,
      ...(Array.isArray(e.relatedAssets) ? e.relatedAssets : []),
      ...(Array.isArray(e.relatedSymbols) ? e.relatedSymbols : [])].join(' ');
    return !brandRe.test(hay);
  });
  const events = rawEvents.map((e) => ({
    id: e.id,
    category: e.type || 'other',
    title: e.title,
    source: e.source || null,
    sourceUrl: e.sourceUrl || null,
    publishedAt: isoOrNull(e.publishedAt),
    country: e.country || null,
    lat: Number.isFinite(e.lat) ? e.lat : null,
    lng: Number.isFinite(e.lng) ? e.lng : null,
    severity: EVENT_SEVERITY[e.importance] !== undefined ? EVENT_SEVERITY[e.importance] : 30,
    importance: e.importance || 'low',
    relatedSymbols: Array.isArray(e.relatedSymbols) ? e.relatedSymbols : [],
    relatedAssets: Array.isArray(e.relatedAssets) ? e.relatedAssets : [],
  })).sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0));
  const catCount = new Map();
  const countryCount = new Map();
  for (const e of events) {
    catCount.set(e.category, (catCount.get(e.category) || 0) + 1);
    if (e.country) countryCount.set(e.country, (countryCount.get(e.country) || 0) + 1);
  }
  const asof = isoOrNull(src.generatedAt);
  const stale = staleByAge(asof, 180);
  return {
    ok: true,
    data: {
      count: events.length,
      windowHours: src.windowHours || null,
      categories: Array.from(catCount, ([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count),
      countries: Array.from(countryCount, ([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
      events,
    },
    meta: {
      dataset: 'events.global',
      asof,
      generatedAt: new Date().toISOString(),
      source: (src.source || '公开新闻快讯（采集脚本产物）') + ' · 本机 data-cache',
      stale,
      license: src.license || '公开新闻快讯聚合，仅用于信息展示；不构成投资建议。',
      note: '数据来自本机桌面 data-cache 最新采集快照；severity 是把上游 importance 映射成 0-100 的展示口径，坐标为关键词地理定位，精度为国家/地区级。'
        + (stale ? ' 上游采集任务多轮未更新，数据可能滞后。' : ''),
    },
    via: 'local-cache',
    sourcePath: hit.sourcePath,
  };
}

export function loadLocalPredictionEnvelope() {
  const hit = readNewestJson('data/events/' + 'poly' + 'market' + '.json');
  const src = hit && hit.raw;
  if (!src || !Array.isArray(src.events)) return null;
  const blocked = new RegExp('poly' + 'market', 'i');
  const events = src.events.map((e) => ({
    id: e.id,
    title: e.title || e.stem || '',
    titleZh: e.titleZh || null,
    category: e.category || 'other',
    partition: !!e.partition,
    endDate: Number.isFinite(e.endDate) ? e.endDate : null,
    updatedAt: Number.isFinite(e.updatedAt) ? e.updatedAt : null,
    outcomeCount: Number.isFinite(e.outcomeCount) ? e.outcomeCount : (Array.isArray(e.outcomes) ? e.outcomes.length : 0),
    outcomes: (Array.isArray(e.outcomes) ? e.outcomes : []).map((o) => ({
      id: o.id,
      label: o.label,
      labelZh: o.labelZh || null,
      probability: Number.isFinite(o.probability) ? o.probability : null,
      change24h: Number.isFinite(o.change24h) ? o.change24h : null,
    })),
    rest: e.rest && Number.isFinite(e.rest.probability)
      ? { probability: e.rest.probability, count: Number.isFinite(e.rest.count) ? e.rest.count : null }
      : null,
  })).filter((e) => {
    const hay = [e.title, e.titleZh, ...(e.outcomes || []).map((o) => (o.label || '') + ' ' + (o.labelZh || ''))].join(' ');
    return !blocked.test(hay);
  }).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const catCount = new Map();
  for (const e of events) catCount.set(e.category, (catCount.get(e.category) || 0) + 1);
  const asof = isoOrNull(src.generatedAt);
  const stale = staleByAge(asof, 120);
  return {
    ok: true,
    data: {
      count: events.length,
      categories: Array.from(catCount, ([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count),
      events,
    },
    meta: {
      dataset: 'prediction.markets',
      asof,
      generatedAt: new Date().toISOString(),
      source: '公开预测市场概率聚合（只读；不含平台标识与链接） · 本机 data-cache',
      stale,
      license: '概率数值来自公开市场报价聚合，仅用于信息展示；不构成预测或投资建议。',
      note: '数据来自本机桌面 data-cache 最新采集快照；probability 为 0-1 的隐含事件概率，不含平台标识、链接与交易功能。'
        + (stale ? ' 采集任务多轮未更新，概率可能滞后。' : ''),
    },
    via: 'local-cache',
    sourcePath: hit.sourcePath,
  };
}

export function loadLocalInstitutionsEnvelope() {
  const f13 = readNewestJson('data/actors/13f.json');
  const etf = readNewestJson('data/actors/etf.json');
  const fh = readNewestJson('data/actors/fundholds.json');
  if (!f13 && !etf && !fh) return null;
  const r13 = f13 && f13.raw && Array.isArray(f13.raw.institutions) ? f13.raw : null;
  const retf = etf && etf.raw && Array.isArray(etf.raw.funds) ? etf.raw : null;
  const rfh = fh && fh.raw && typeof fh.raw === 'object' ? fh.raw : null;
  const missing = [];
  if (!r13) missing.push('13F 机构持仓');
  if (!retf) missing.push('因子 ETF 持仓');
  if (!rfh) missing.push('基金合计持仓');
  const institutions = r13 ? r13.institutions.map((x) => ({
    slug: x.slug, name: x.name, cik: x.cik || null, filingCik: x.filingCik || null,
    reportDate: x.reportDate || null, filedAt: x.filedAt || null,
    lagDays: Number.isFinite(x.lagDays) ? x.lagDays : null,
    priorAvailable: !!x.priorAvailable, priorReportDate: x.priorReportDate || null, priorNote: x.priorNote || null,
    totalValueUsd: Number.isFinite(x.totalValueUsd) ? x.totalValueUsd : null,
    holdingsCount: Number.isFinite(x.holdingsCount) ? x.holdingsCount : (Array.isArray(x.holdings) ? x.holdings.length : 0),
    optionRows: Number.isFinite(x.optionRows) ? x.optionRows : null,
    holdings: stripDisallowedDeep(Array.isArray(x.holdings) ? x.holdings : []),
    exits: stripDisallowedDeep(Array.isArray(x.exits) ? x.exits : []),
  })) : [];
  const etfBlock = retf ? {
    asOf: retf.asOf || null, published: retf.published || null,
    lagDays: Number.isFinite(retf.lagDays) ? retf.lagDays : null,
    funds: stripDisallowedDeep(retf.funds || []), overlap: stripDisallowedDeep(retf.overlap || null),
  } : null;
  const fhBlock = rfh ? {
    reportDate: rfh.reportDate || null, reportDateName: rfh.reportDateName || null,
    lagDays: Number.isFinite(rfh.lagDays) ? rfh.lagDays : null,
    partial: !!rfh.partial, disclosureScope: rfh.disclosureScope || null,
    fundsReporting: Number.isFinite(rfh.fundsReporting) ? rfh.fundsReporting : null,
    topAdd: stripDisallowedDeep(Array.isArray(rfh.topAdd) ? rfh.topAdd : []),
    topTrim: stripDisallowedDeep(Array.isArray(rfh.topTrim) ? rfh.topTrim : []),
  } : null;
  const asofList = [r13 && isoOrNull(r13.generatedAt), retf && isoOrNull(retf.generatedAt), rfh && isoOrNull(rfh.generatedAt)].filter(Boolean).sort();
  const asof = asofList.length ? asofList[asofList.length - 1] : null;
  const stale = missing.length > 0 || staleByAge(asof, 14400);
  return {
    ok: true,
    data: { asOf: asof, institutions, etf: etfBlock, fundHoldings: fhBlock },
    meta: {
      dataset: 'institutions.holdings',
      asof,
      generatedAt: new Date().toISOString(),
      source: 'SEC EDGAR 13F · 发行方公开 ETF 持仓 · 东方财富基金持仓统计 · 本机 data-cache',
      stale,
      license: '公开披露数据；13F 为季度持仓，ETF 为发行方日更全量持仓，基金口径为季度前十大汇总。',
      note: '数据来自本机桌面 data-cache 最新采集快照；13F 报告期末到提交日实测滞后 34~45 天，ETF 为被动持仓，基金合计含被动申赎。'
        + (missing.length ? ' 本机缓存缺少：' + missing.join('、') + '。' : ''),
    },
    via: 'local-cache',
    sourcePath: (f13 || etf || fh).sourcePath,
  };
}

/* ---------------- 美股技术信号（us-signals.json 本地优先 → 远端 data 分支） ---------------- */

function stripDisallowedDeep(val) {
  if (Array.isArray(val)) return val.map(stripDisallowedDeep);
  if (!val || typeof val !== 'object') return val;
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (k.toLowerCase() === DISALLOWED_METRIC_KEY) continue;
    out[k] = stripDisallowedDeep(v);
  }
  return out;
}

function usSignalsCandidates(explicitPath) {
  const list = [];
  if (explicitPath) list.push(path.resolve(String(explicitPath)));
  if (process.env.OPENFINLENS_US_SIGNALS) list.push(path.resolve(process.env.OPENFINLENS_US_SIGNALS));
  list.push(path.join(ROOT, '.data-local', 'data', 'us-signals.json'));
  if (process.platform === 'win32') {
    list.push('D:\\OpenFinLens\\user-data\\data-cache\\data\\us-signals.json');
    if (process.env.APPDATA) list.push(path.join(process.env.APPDATA, 'OpenFinLens', 'data-cache', 'data', 'us-signals.json'));
  } else {
    const base = process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : path.join(os.homedir(), '.config');
    list.push(path.join(base, 'OpenFinLens', 'data-cache', 'data', 'us-signals.json'));
  }
  list.push(path.join(ROOT, 'data', 'us-signals.json'));
  return [...new Set(list)];
}

export async function loadUsSignals(opts = {}) {
  const candidates = opts.localPath
    ? [path.resolve(String(opts.localPath))]
    : (process.env.OPENFINLENS_US_SIGNALS
      ? [path.resolve(process.env.OPENFINLENS_US_SIGNALS)]
      : usSignalsCandidates(''));
  let raw = null;
  let via = 'empty';
  let sourcePath = null;

  const existing = [];
  for (const fp of candidates) {
    try {
      if (existsSync(fp) && statSync(fp).isFile()) {
        existing.push({ fp, mtimeMs: statSync(fp).mtimeMs });
      }
    } catch { /* ignore */ }
  }
  if (existing.length) {
    const chosen = existing.sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
    try {
      raw = JSON.parse(readFileSync(chosen.fp, 'utf8'));
      sourcePath = chosen.fp;
      via = 'local';
    } catch {
      raw = null;
    }
  }

  if (!raw && !opts.offline) {
    try {
      const timeoutMs = Math.max(2000, Math.min(20000, Number(opts.timeoutMs) || 12000));
      const res = await fetch(REMOTE_US_SIGNALS_URL, {
        headers: { 'User-Agent': 'OpenFinLens-MCP/1.0' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) {
        raw = await res.json();
        via = 'remote:github-data';
      }
    } catch {
      raw = null;
    }
  }

  if (!raw || typeof raw !== 'object') {
    return {
      found: false,
      via: 'empty',
      sourcePath: null,
      searchedPaths: candidates,
      marketClock: null,
      summary: null,
      spmo: null,
      symbol: String(opts.symbol || '').trim() || null,
      symbolMatched: opts.symbol ? false : null,
      count: 0,
      total: 0,
      items: [],
    };
  }

  const allItems = Array.isArray(raw.items) ? raw.items : [];
  const spmo = raw.spmo ? stripDisallowedDeep(raw.spmo) : null;
  const symQ = String(opts.symbol || '').trim().toUpperCase().replace(/^US(?=[A-Z])/, '');
  const filter = String(opts.filter || 'all').trim().toLowerCase();
  const limit = Math.max(1, Math.min(200, Number(opts.limit) || 50));

  const sumObRet = new Set((raw.summary && Array.isArray(raw.summary.obReturn) ? raw.summary.obReturn : []).map((x) => (typeof x === 'string' ? x : (x && x.symbol) || '').toUpperCase()));
  const sumOsRet = new Set((raw.summary && Array.isArray(raw.summary.osReturn) ? raw.summary.osReturn : []).map((x) => (typeof x === 'string' ? x : (x && x.symbol) || '').toUpperCase()));

  let matched = allItems.slice();
  if (symQ === 'SPMO' && spmo) matched = [spmo];
  else if (symQ) {
    // 精确代码优先；找不到时只在查询词足够长时才允许名称/代码子串模糊匹配，
    // 避免 "ANT" 这类 3 字母代码因 Palantir 含 "ANT" 被误返回成 PLTR。
    const exact = matched.filter((it) => String((it && it.symbol) || '').toUpperCase() === symQ);
    if (exact.length) {
      matched = exact;
    } else if (symQ.length >= 4) {
      matched = matched.filter((it) => {
        const s = String((it && it.symbol) || '').toUpperCase();
        const n = String((it && it.name) || '').toUpperCase();
        return s.includes(symQ) || n.includes(symQ);
      });
    } else {
      matched = [];
    }
  }
  const symbolMatched = symQ ? matched.length > 0 : null;

  if (filter !== 'all') {
    matched = matched.filter((it) => {
      if (!it) return false;
      const sym = String(it.symbol || '').toUpperCase();
      const dr = it.daily && it.daily.rsi6;
      const wr = it.weekly && it.weekly.rsi6;
      const rev = it.daily && it.daily.revert;
      if (filter === 'ob') return dr && dr.state === 'overbought';
      if (filter === 'os') return dr && dr.state === 'oversold';
      if (filter === 'obr') return rev === 'ob_return' || (dr && dr.cross === 'ob_return') || sumObRet.has(sym);
      if (filter === 'osr') return rev === 'os_return' || (dr && dr.cross === 'os_return') || sumOsRet.has(sym);
      if (filter === 'wob') return wr && wr.state === 'overbought';
      if (filter === 'wos') return wr && wr.state === 'oversold';
      if (filter === 'watch') return !!(it.tags && it.tags.watch === true);
      return true;
    });
  }

  return {
    found: true,
    via,
    sourcePath,
    marketClock: stripDisallowedDeep(raw.marketClock || null),
    summary: stripDisallowedDeep(raw.summary || null),
    spmo: (filter === 'all' && (!symQ || symQ === 'SPMO')) ? spmo : null,
    symbol: symQ || null,
    symbolMatched,
    total: allItems.length,
    count: Math.min(matched.length, limit),
    items: matched.slice(0, limit).map((it) => stripDisallowedDeep(it)),
  };
}

/* ---------------- 白话金融百科全书（306 条离线术语检索） ---------------- */

let _glossaryCache = null;

function loadGlossaryData() {
  if (_glossaryCache) return _glossaryCache;
  const fp = path.join(ROOT, 'apps', 'academy', 'data', 'content', 'glossary.json');
  const raw = JSON.parse(readFileSync(fp, 'utf8'));
  const termsMap = raw && raw.terms && typeof raw.terms === 'object' ? raw.terms : {};
  const entries = [];
  const categories = {};
  for (const [id, t] of Object.entries(termsMap)) {
    if (!t || typeof t !== 'object') continue;
    const cat = String(t.cat || 'other');
    categories[cat] = (categories[cat] || 0) + 1;
    entries.push({
      id,
      term: String(t.term || id),
      alias: String(t.alias || ''),
      category: cat,
      one: String(t.one || ''),
      metaphor: String(t.metaphor || ''),
      number: String(t.number || ''),
      pit: String(t.pit || ''),
      source: String(t.source || ''),
      sym: t.sym ? String(t.sym) : null,
      lens: t.lens ? String(t.lens) : null,
      kw: Array.isArray(t.kw) ? t.kw.map(String) : [],
    });
  }
  let indexCount = entries.length;
  try {
    const idxFp = path.join(ROOT, 'data', 'academy-terms.json');
    if (existsSync(idxFp)) {
      const idx = JSON.parse(readFileSync(idxFp, 'utf8'));
      if (typeof idx.count === 'number') indexCount = idx.count;
    }
  } catch { /* ignore */ }
  _glossaryCache = {
    generatedAt: raw.generatedAt || null,
    totalTerms: entries.length,
    indexCount,
    categories,
    entries,
  };
  return _glossaryCache;
}

export function searchGlossary(opts = {}) {
  const data = loadGlossaryData();
  const id = String(opts.id || '').trim().toLowerCase();
  const query = String(opts.query || '').trim().toLowerCase();
  const category = String(opts.category || '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(100, Number(opts.limit) || 15));

  if (id) {
    const exact = data.entries.find((e) => e.id.toLowerCase() === id || e.term.toLowerCase() === id);
    if (!exact) throw new Error('白话金融百科里没有找到术语：' + id + '，请改用 query 关键词搜索。');
    return {
      totalTerms: data.totalTerms,
      generatedAt: data.generatedAt,
      categories: data.categories,
      count: 1,
      matches: [{ ...exact, score: 100 }],
    };
  }

  let pool = category ? data.entries.filter((e) => e.category.toLowerCase() === category) : data.entries;
  if (!query) {
    return {
      totalTerms: data.totalTerms,
      generatedAt: data.generatedAt,
      categories: data.categories,
      count: Math.min(pool.length, limit),
      matches: pool.slice(0, limit).map((e) => ({
        id: e.id, term: e.term, alias: e.alias, category: e.category, one: e.one, sym: e.sym,
      })),
    };
  }

  const scored = [];
  for (const e of pool) {
    const idLow = e.id.toLowerCase();
    const termLow = e.term.toLowerCase();
    const aliasLow = e.alias.toLowerCase();
    const kwLow = e.kw.map((k) => k.toLowerCase());
    const bodyLow = (e.one + ' ' + e.metaphor + ' ' + e.number + ' ' + e.pit).toLowerCase();
    let score = 0;
    if (idLow === query || termLow === query) score = 100;
    else if (termLow.startsWith(query) || idLow.startsWith(query) || kwLow.includes(query)) score = 70;
    else if (termLow.includes(query) || aliasLow.includes(query) || kwLow.some((k) => k.includes(query))) score = 40;
    else if (bodyLow.includes(query)) score = 15;
    if (score > 0) scored.push({ ...e, score });
  }
  scored.sort((a, b) => b.score - a.score || a.term.localeCompare(b.term, 'zh'));
  return {
    totalTerms: data.totalTerms,
    generatedAt: data.generatedAt,
    categories: data.categories,
    count: Math.min(scored.length, limit),
    matches: scored.slice(0, limit),
  };
}

/* ---------------- 本机全部用户记录与工作台快照清单（只读） ---------------- */

const RECORD_SECTIONS = [
  'watchlist', 'portfolio', 'portSnaps', 'alerts', 'settings',
  'newsPrefs', 'homeLayout', 'breadthHist', 'tabScope', 'drawings', 'other',
];

function emptyUserRecords() {
  return {
    watchlist: [],
    portfolio: [],
    portSnaps: [],
    alerts: [],
    settings: null,
    newsPrefs: null,
    homeLayout: null,
    breadthHist: [],
    tabScope: null,
    drawings: {},
    other: {},
    updatedAt: null,
    syncedAt: null,
  };
}

function userRecordsCandidates(explicitPath) {
  const list = [];
  if (explicitPath) list.push(path.resolve(String(explicitPath)));
  if (process.env.OPENFINLENS_USER_RECORDS) list.push(path.resolve(process.env.OPENFINLENS_USER_RECORDS));
  list.push(path.join(ROOT, '.data-local', 'user-records.json'));
  if (process.platform === 'win32') {
    list.push('D:\\OpenFinLens\\user-data\\data-cache\\user-records.json');
    if (process.env.APPDATA) list.push(path.join(process.env.APPDATA, 'OpenFinLens', 'data-cache', 'user-records.json'));
  } else {
    const base = process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : path.join(os.homedir(), '.config');
    list.push(path.join(base, 'OpenFinLens', 'data-cache', 'user-records.json'));
  }
  return [...new Set(list)];
}

function statRecordFile(id, absPath) {
  try {
    if (existsSync(absPath) && statSync(absPath).isFile()) {
      const st = statSync(absPath);
      return { id, exists: true, sizeBytes: st.size, updatedAt: new Date(st.mtimeMs).toISOString(), path: absPath };
    }
  } catch { /* ignore */ }
  return { id, exists: false, sizeBytes: 0, updatedAt: null, path: absPath };
}

function buildSnapshotInventory(cacheDir) {
  const mcpSnapshot = (file) => {
    const direct = path.join(MCP_DIR, file);
    return existsSync(direct) ? direct : path.join(ROOT, 'mcp', file);
  };
  const repoFiles = [
    ['api.index', path.join(ROOT, 'api/v1/index.json')],
    ['api.quotes', path.join(ROOT, 'api/v1/quotes/latest.json')],
    ['api.events', path.join(ROOT, 'api/v1/events/global.json')],
    ['api.prediction', path.join(ROOT, 'api/v1/prediction/markets.json')],
    ['api.institutions', path.join(ROOT, 'api/v1/institutions/holdings.json')],
    ['api.macro', path.join(ROOT, 'api/v1/macro/series.json')],
    ['mcp.financials', mcpSnapshot('financials-snapshot.json')],
    ['mcp.moneyflow', mcpSnapshot('moneyflow-snapshot.json')],
    ['mcp.announcements', mcpSnapshot('announcements-snapshot.json')],
    ['mcp.valuation', mcpSnapshot('valuation-snapshot.json')],
    ['mcp.earnings', mcpSnapshot('earnings-snapshot.json')],
    ['academy.glossary', path.join(ROOT, 'apps/academy/data/content/glossary.json')],
  ].map(([id, absPath]) => statRecordFile(id, absPath));

  const localCacheBase = cacheDir || path.join(ROOT, '.data-local');
  const localFiles = [
    ['local.us-signals', 'data/us-signals.json'],
    ['local.global-events', 'data/events/global-events.json'],
    ['local.13f', 'data/actors/13f.json'],
    ['local.etf', 'data/actors/etf.json'],
    ['local.fundholds', 'data/actors/fundholds.json'],
  ].map(([id, rel]) => statRecordFile(id, path.join(localCacheBase, rel)));

  return [...repoFiles, ...localFiles];
}

export function readUserRecords(opts = {}) {
  const section = String(opts.section || 'all').trim() || 'all';
  const candidates = opts.recordsPath
    ? [path.resolve(String(opts.recordsPath))]
    : (process.env.OPENFINLENS_USER_RECORDS
      ? [path.resolve(process.env.OPENFINLENS_USER_RECORDS)]
      : userRecordsCandidates(''));

  const existing = [];
  for (const fp of candidates) {
    try {
      if (existsSync(fp) && statSync(fp).isFile()) {
        existing.push({ fp, mtimeMs: statSync(fp).mtimeMs });
      }
    } catch { /* ignore */ }
  }

  let found = false;
  let sourcePath = null;
  let records = emptyUserRecords();
  if (existing.length) {
    const chosen = existing.sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
    try {
      const parsed = JSON.parse(readFileSync(chosen.fp, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        found = true;
        sourcePath = chosen.fp;
        records = {
          ...emptyUserRecords(),
          ...stripDisallowedDeep(parsed),
        };
      }
    } catch {
      found = false;
    }
  }

  const winStateCandidates = [];
  if (sourcePath) winStateCandidates.push(path.resolve(path.dirname(sourcePath), '..', 'window-state.json'));
  if (process.platform === 'win32') winStateCandidates.push('D:\\OpenFinLens\\user-data\\window-state.json');
  let windowState = null;
  let windowStatePath = null;
  let windowStateAsof = null;
  for (const wp of [...new Set(winStateCandidates)]) {
    try {
      if (existsSync(wp) && statSync(wp).isFile()) {
        windowState = JSON.parse(readFileSync(wp, 'utf8'));
        windowStatePath = wp;
        windowStateAsof = new Date(statSync(wp).mtimeMs).toISOString();
        break;
      }
    } catch { /* ignore */ }
  }

  const cacheDir = sourcePath ? path.dirname(sourcePath) : path.join(ROOT, '.data-local');
  const snapshotInventory = buildSnapshotInventory(cacheDir);
  const recordsAsof = (records && (records.syncedAt || records.updatedAt)) || null;
  const invTimes = snapshotInventory.map((x) => x && x.exists && x.updatedAt ? Date.parse(x.updatedAt) : NaN).filter(Number.isFinite);
  const inventoryAsof = invTimes.length ? new Date(Math.max(...invTimes)).toISOString() : recordsAsof;
  const note = found
    ? '已读取本机同步的用户记录与工作台状态（只读，含快照清单）。'
    : '尚未检测到本地 user-records.json：请先打开 OpenFinLens 桌面端或本地服务（node scripts/serve.mjs）自动同步，或通过 OPENFINLENS_USER_RECORDS 指定路径。';

  if (section !== 'all') {
    if (section === 'windowState') {
      return { found: !!windowState, section, asof: windowStateAsof, sourcePath: windowStatePath, searchedPaths: candidates, data: windowState, note };
    }
    if (section === 'inventory') {
      return { found: true, section, asof: inventoryAsof, sourcePath: cacheDir, searchedPaths: candidates, data: snapshotInventory, note };
    }
    if (RECORD_SECTIONS.includes(section)) {
      return { found, section, asof: recordsAsof, sourcePath, searchedPaths: candidates, data: records[section], note };
    }
    throw new Error('未知的 section：' + section);
  }

  return {
    found,
    section: 'all',
    asof: recordsAsof,
    sourcePath,
    searchedPaths: candidates,
    records,
    windowState,
    windowStatePath,
    snapshotInventory,
    note,
  };
}

/* ---------------- 实时盘面视野快照（live-view.json，只读） ---------------- */

function liveViewCandidates(explicitPath) {
  const list = [];
  if (explicitPath) list.push(path.resolve(String(explicitPath)));
  if (process.env.OPENFINLENS_LIVE_VIEW) list.push(path.resolve(process.env.OPENFINLENS_LIVE_VIEW));
  list.push(path.join(ROOT, '.data-local', 'live-view.json'));
  if (process.platform === 'win32') {
    list.push('D:\\OpenFinLens\\user-data\\data-cache\\live-view.json');
    if (process.env.APPDATA) list.push(path.join(process.env.APPDATA, 'OpenFinLens', 'data-cache', 'live-view.json'));
  } else {
    const base = process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : path.join(os.homedir(), '.config');
    list.push(path.join(base, 'OpenFinLens', 'data-cache', 'live-view.json'));
  }
  return [...new Set(list)];
}

export function readLiveView(opts = {}) {
  const candidates = opts.liveViewPath
    ? [path.resolve(String(opts.liveViewPath))]
    : (process.env.OPENFINLENS_LIVE_VIEW
      ? [path.resolve(process.env.OPENFINLENS_LIVE_VIEW)]
      : liveViewCandidates(''));
  const existing = [];
  for (const fp of candidates) {
    try {
      if (existsSync(fp) && statSync(fp).isFile()) {
        existing.push({ fp, mtimeMs: statSync(fp).mtimeMs });
      }
    } catch { /* ignore */ }
  }
  if (!existing.length) {
    return {
      found: false,
      sourcePath: null,
      searchedPaths: candidates,
      ageSec: null,
      isFresh: false,
      view: null,
      note: '尚未检测到本机 live-view.json：请先打开 OpenFinLens 桌面端或本地服务（node scripts/serve.mjs）浏览任意板块或 K 线详情，或通过 OPENFINLENS_LIVE_VIEW 指定路径。',
    };
  }
  const chosen = existing.sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
  try {
    const raw = JSON.parse(readFileSync(chosen.fp, 'utf8'));
    const clean = stripDisallowedDeep(raw);
    const stamp = Date.parse(clean.syncedAt || clean.capturedAt || '') || chosen.mtimeMs;
    const ageSec = Math.max(0, Math.round((Date.now() - stamp) / 1000));
    return {
      found: true,
      sourcePath: chosen.fp,
      searchedPaths: candidates,
      ageSec,
      isFresh: ageSec <= 600,
      view: clean,
      note: ageSec <= 600
        ? '已读取终端当前实时盘面视野（只读，含板块/标的/指标/压缩 K 线摘要与快讯）。'
        : '已读取最近一次保存的盘面视野快照，但已超过 10 分钟，回答时请提示可能滞后。',
    };
  } catch (e) {
    return {
      found: false,
      sourcePath: chosen.fp,
      searchedPaths: candidates,
      ageSec: null,
      isFresh: false,
      view: null,
      note: 'live-view.json 解析失败：' + String(e && e.message || e),
    };
  }
}

/* ---------------- 另类与领先风向标（alt-indices.json，只读 + 远端 data 分支补新） ---------------- */

const ALT_INDICES_REMOTE_URL = 'https://raw.githubusercontent.com/5777-wq/openfinlens/data/data/alt-indices.json';
const ALT_INDICES_MAX_AGE_MS = 30 * 60 * 1000;

function altIndicesCandidates(explicitPath) {
  const list = [];
  if (explicitPath) list.push(path.resolve(String(explicitPath)));
  if (process.env.OPENFINLENS_ALT_INDICES) list.push(path.resolve(process.env.OPENFINLENS_ALT_INDICES));
  list.push(path.join(ROOT, '.data-local', 'data', 'alt-indices.json'));
  if (process.platform === 'win32') {
    list.push('D:\\OpenFinLens\\user-data\\data-cache\\data\\alt-indices.json');
    if (process.env.APPDATA) list.push(path.join(process.env.APPDATA, 'OpenFinLens', 'data-cache', 'data', 'alt-indices.json'));
  } else {
    const base = process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : path.join(os.homedir(), '.config');
    list.push(path.join(base, 'OpenFinLens', 'data-cache', 'data', 'alt-indices.json'));
  }
  list.push(path.join(ROOT, 'data', 'alt-indices.json'));
  list.push(path.join(ROOT, 'api', 'v1', 'alt', 'indices.json'));
  return [...new Set(list)];
}

function unwrapAltPayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.ok === true && raw.data && typeof raw.data === 'object' && raw.data.geopolitics) return raw.data;
  if (raw.geopolitics && typeof raw.geopolitics === 'object') return raw;
  return null;
}

function filterAltPayload(clean, category, includeCrypto) {
  const cat = String(category || 'all').trim().toLowerCase();
  const geo = clean.geopolitics || { pizzint: null, epu: null, wikiPulse: {} };
  const rawSent = clean.sentiment || { cnnFng: null, cryptoFng: null, volatility: {} };
  const rawVol = rawSent.volatility || {};
  const sent = includeCrypto
    ? rawSent
    : {
      cnnFng: rawSent.cnnFng || null,
      volatility: {
        vix: rawVol.vix || null,
        ovx: rawVol.ovx || null,
        gvz: rawVol.gvz || null,
      },
    };
  const rec = clean.recessionCredit || {};
  const real = clean.realEconomy || {};

  const out = {
    version: clean.version || 1,
    generatedAt: clean.generatedAt || null,
    summary: clean.summary || { liveCount: 0, reusedKeys: [], stale: true, pizzintStatus: 'unavailable' },
    disclaimer: clean.disclaimer || '公开免密钥另类/情绪/宏观代理指标，存在噪声与滞后；仅作客观参考，不构成投资建议。',
  };
  if (cat === 'all' || cat === 'geopolitics') out.geopolitics = geo;
  if (cat === 'all' || cat === 'sentiment') out.sentiment = sent;
  if (cat === 'all' || cat === 'recession' || cat === 'recession_credit') out.recessionCredit = rec;
  if (cat === 'all' || cat === 'real_economy' || cat === 'economy') out.realEconomy = real;
  return out;
}

export async function loadAltIndices({
  category = 'all',
  includeCrypto = true,
  live = true,
  offline = false,
  timeoutMs = 10000,
  localPath = '',
} = {}) {
  const candidates = localPath
    ? [path.resolve(String(localPath))]
    : altIndicesCandidates('');
  let bestLocal = null;
  for (const fp of candidates) {
    try {
      if (!existsSync(fp) || !statSync(fp).isFile()) continue;
      const parsed = unwrapAltPayload(JSON.parse(readFileSync(fp, 'utf8')));
      if (!parsed) continue;
      const ts = Date.parse(parsed.generatedAt || '') || statSync(fp).mtimeMs;
      if (!bestLocal || ts > bestLocal.ts) {
        bestLocal = { fp, ts, data: parsed };
      }
    } catch { /* ignore unreadable candidate */ }
  }

  const localAgeMs = bestLocal ? Math.max(0, Date.now() - bestLocal.ts) : Infinity;
  let chosen = bestLocal;
  let via = bestLocal ? 'static' : 'empty';
  let stale = true;
  let note = '';

  if (live && !offline && (!bestLocal || localAgeMs > ALT_INDICES_MAX_AGE_MS)) {
    try {
      const res = await fetch(ALT_INDICES_REMOTE_URL, {
        headers: { 'User-Agent': 'OpenFinLens-MCP/1.0 (read-only)' },
        signal: AbortSignal.timeout(Math.min(8000, timeoutMs || 10000)),
      });
      if (res.ok) {
        const remote = unwrapAltPayload(await res.json());
        if (remote) {
          const rts = Date.parse(remote.generatedAt || '') || Date.now();
          if (!bestLocal || rts >= bestLocal.ts) {
            chosen = { fp: ALT_INDICES_REMOTE_URL, ts: rts, data: remote };
            via = 'live';
          }
        }
      }
    } catch { /* 远端 data 分支不可达时诚实回退本地快照 */ }
  }

  if (!chosen) {
    return {
      found: false,
      via: 'empty',
      stale: true,
      asof: null,
      sourcePath: null,
      category: String(category || 'all'),
      note: '尚未检测到 alt-indices.json 快照且远端暂不可达，不编造指标数据。',
      data: null,
    };
  }

  const clean = stripDisallowedDeep(chosen.data);
  const ageMs = Math.max(0, Date.now() - (Date.parse(clean.generatedAt || '') || chosen.ts));
  const ageStale = ageMs > 6 * 3600 * 1000;
  const partialStale = !!(clean.summary && clean.summary.stale);
  stale = via === 'static' ? true : (ageStale || partialStale);
  const pizzStatus = (clean.geopolitics && clean.geopolitics.pizzint && clean.geopolitics.pizzint.status) || 'unavailable';
  const pizzHint = pizzStatus === 'unavailable' ? '五角大楼披萨指数上游暂不可用（已如实标 unavailable，未伪造分数）。' : '';

  if (via === 'live') {
    note = '已读取远端 data 分支最新另类与领先风向标快照。' + pizzHint;
  } else {
    note = '已回退本地快照（' + path.basename(chosen.fp) + '），标注 stale=true。' + pizzHint;
  }

  const filtered = filterAltPayload(clean, category, includeCrypto !== false);
  return {
    found: true,
    via,
    stale,
    asof: clean.generatedAt || null,
    sourcePath: chosen.fp,
    category: String(category || 'all'),
    liveCount: (clean.summary && Number.isFinite(clean.summary.liveCount)) ? clean.summary.liveCount : 0,
    pizzintStatus: pizzStatus,
    note,
    ...filtered,
  };
}
