#!/usr/bin/env node
/* collect-financials.mjs —— 生成 OpenFinLens 财报静态快照（mcp/financials-snapshot.json）
 * 并压缩出前端按需读取的 data/financials.json（最新一期主要指标 + 近 4 期摘要）。
 *
 * 覆盖 api/v1/universe.json 中全部 A 股（market=cn）：主要指标 + 利润表 + 资产负债表 + 现金流量表，
 * 各取最近 4 期。实时接口优先；单个失败重试一次后记空；整轮无任何数据时保留既有快照不覆盖；
 * 部分失败时用上一轮快照逐条补齐（mergedFromPrevious 如实计数）。
 * 离线时 MCP get_financials 读 mcp 快照，终端详情页财报摘要读 data 轻量快照。
 *
 * 用法：node _scripts/collect-financials.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchFinancials, FINANCIAL_STATEMENTS as STATEMENTS } from '../mcp/lib/live-sources.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SNAP_OUT = path.join(ROOT, 'mcp', 'financials-snapshot.json');
const VIEW_OUT = path.join(ROOT, 'data', 'financials.json');
const PERIODS = 4;
const CONCURRENCY = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 压缩成前端可消费的轻量快照：只留最新一期主要指标 + 近 4 期关键同比；
   字段缺失一律 null；不重算、不补值。纯函数，可被单测直接调用。 */
export function compactFinancials(snapshot) {
  const src = (snapshot && snapshot.symbols) || {};
  const symbols = {};
  const pickLatest = (r) => ({
    reportDate: r.reportDate || null,
    reportName: r.reportName || '',
    revenue: r.revenue ?? null,
    revenueYoY: r.revenueYoY ?? null,
    netProfit: r.netProfit ?? null,
    netProfitYoY: r.netProfitYoY ?? null,
    deductedNetProfit: r.deductedNetProfit ?? null,
    deductedNetProfitYoY: r.deductedNetProfitYoY ?? null,
    roe: r.roe ?? null,
    grossMargin: r.grossMargin ?? null,
    netMargin: r.netMargin ?? null,
    debtRatio: r.debtRatio ?? null,
    eps: r.eps ?? null,
    bps: r.bps ?? null,
    operatingCashflowPerShare: r.operatingCashflowPerShare ?? null,
  });
  for (const sym of Object.keys(src)) {
    const entry = src[sym] || {};
    const rows = Array.isArray(entry.indicators) ? entry.indicators.filter((r) => r && r.reportDate) : [];
    if (!rows.length) continue;
    symbols[sym] = {
      name: entry.name || '',
      code: entry.code || '',
      latest: pickLatest(rows[0]),
      history: rows.slice(0, PERIODS).map((r) => ({
        reportDate: r.reportDate || null,
        reportName: r.reportName || '',
        revenue: r.revenue ?? null,
        revenueYoY: r.revenueYoY ?? null,
        netProfit: r.netProfit ?? null,
        netProfitYoY: r.netProfitYoY ?? null,
        roe: r.roe ?? null,
      })),
    };
  }
  return {
    schemaVersion: 1,
    generatedAt: (snapshot && snapshot.generatedAt) || null,
    source: (snapshot && snapshot.source) || '',
    note: 'A 股主要财务指标静态快照（由 mcp/financials-snapshot.json 压缩生成）；金额单位为元，比率/同比为百分比，缺失值为 null。仅陈述公开披露事实，不构成投资建议。',
    symbols,
  };
}

async function fetchOne(symbol, statement) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return (await fetchFinancials(symbol, { statement, periods: PERIODS, timeoutMs: 15000 })).rows;
    } catch (e) {
      if (attempt === 1) console.warn('  ! ' + symbol + ' ' + statement + ' 失败：' + (e && e.message || e));
      else await sleep(700);
    }
  }
  return [];
}

async function collectSymbol(sym) {
  const entry = { name: sym.name || '', code: sym.code || '' };
  for (const st of STATEMENTS) entry[st] = await fetchOne(sym.symbol, st);
  return entry;
}

async function main() {
  const uni = JSON.parse(readFileSync(path.join(ROOT, 'api', 'v1', 'universe.json'), 'utf8'));
  const symbols = ((uni.data && uni.data.symbols) || [])
    .filter((x) => x && x.market === 'cn' && x.kind === 'stock' && /^(sh|sz|bj)\d{6}$/i.test(x.symbol || ''));
  console.log('需要采集的 A 股：' + symbols.length + ' 只（' + STATEMENTS.length + ' 类数据 × ' + PERIODS + ' 期）');

  let prev = null;
  try { prev = JSON.parse(readFileSync(SNAP_OUT, 'utf8')); } catch { /* 首次运行无旧快照 */ }
  const prevSyms = (prev && prev.symbols) || {};
  const snapshot = {
    generatedAt: new Date().toISOString(),
    source: '东方财富公开财务数据接口（F10 主要指标 + 数据中心三大报表）',
    universeCount: symbols.length,
    statementPeriods: PERIODS,
    mergedFromPrevious: 0,
    symbols: {},
  };
  let cursor = 0, done = 0, freshRows = 0;
  async function worker() {
    while (cursor < symbols.length) {
      const sym = symbols[cursor++];
      const entry = await collectSymbol(sym);
      snapshot.symbols[sym.symbol] = entry;
      freshRows += STATEMENTS.reduce((n, st) => n + entry[st].length, 0);
      done++;
      console.log('[' + done + '/' + symbols.length + '] ' + sym.symbol + ' ' + (sym.name || '') + '  ' +
        STATEMENTS.map((st) => st + ':' + entry[st].length).join(' '));
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  if (!freshRows) {
    console.error('本轮未获取到任何财报数据（接口不可达？）；保留既有快照，不覆盖 ' + SNAP_OUT);
    process.exit(1);
  }

  // 部分失败：用上一轮快照逐条补齐（不伪造、不丢已有数据），补齐条数如实记录
  const ordered = {};
  for (const sym of symbols) {
    const cur = snapshot.symbols[sym.symbol];
    const old = prevSyms[sym.symbol];
    if (old) {
      for (const st of STATEMENTS) {
        if (!cur[st].length && Array.isArray(old[st]) && old[st].length) {
          cur[st] = old[st];
          snapshot.mergedFromPrevious++;
        }
      }
    }
    ordered[sym.symbol] = cur;
  }
  snapshot.symbols = ordered;

  const compact = compactFinancials(snapshot);
  mkdirSync(path.dirname(VIEW_OUT), { recursive: true });
  writeFileSync(SNAP_OUT, JSON.stringify(snapshot) + '\n', 'utf8');
  writeFileSync(VIEW_OUT, JSON.stringify(compact) + '\n', 'utf8');
  const complete = symbols.filter((s) => STATEMENTS.every((st) => snapshot.symbols[s.symbol][st].length > 0)).length;
  console.log('已写出 mcp/financials-snapshot.json · ' + Buffer.byteLength(JSON.stringify(snapshot)) + ' bytes · 四类齐全 ' + complete + '/' + symbols.length +
    (snapshot.mergedFromPrevious ? ' · 沿用上轮 ' + snapshot.mergedFromPrevious + ' 条' : ''));
  console.log('已写出 data/financials.json · ' + Buffer.byteLength(JSON.stringify(compact)) + ' bytes · ' + Object.keys(compact.symbols).length + ' 只 A 股');
}

const SELF = fileURLToPath(import.meta.url);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF);
if (isMain) {
  main().catch((e) => { console.error('[collect-financials] 失败：' + (e && e.stack ? e.stack : e)); process.exit(1); });
}
