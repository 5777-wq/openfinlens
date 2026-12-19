#!/usr/bin/env node
/* collect-moneyflow.mjs —— 生成 A 股资金流静态快照（mcp/moneyflow-snapshot.json）
 * 覆盖 api/v1/universe.json 中全部 A 股（market=cn, kind=stock），各取最近 PERIODS=20 个交易日的
 * 主力/超大单/大单/中单/小单净流入（元）与净占比（%）。实时接口优先；单只失败重试一次；
 * 整轮无任何数据时保留既有快照不覆盖；部分失败用上一轮快照逐条补齐并记 mergedFromPrevious。
 * 离线时 MCP get_money_flow 读该快照（via=static、meta.stale=true）。
 * 用法：node _scripts/collect-moneyflow.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchMoneyFlow } from '../mcp/lib/live-sources.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SNAP_OUT = path.join(ROOT, 'mcp', 'moneyflow-snapshot.json');
const VIEW_OUT = path.join(ROOT, 'data', 'moneyflow.json');
const PERIODS = 20;
const VIEW_DAYS = 10;
const CONCURRENCY = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 压缩成终端详情页「资金流」页签用的轻量视图：每只 A 股最近 VIEW_DAYS=10 个交易日，
   只留 7 个展示字段（日期/收盘/涨跌幅/主力净流入与占比/超大单/大单），缺失一律 null。
   纯函数，可被单测直接调用。 */
export function compactMoneyFlow(snapshot, days = VIEW_DAYS) {
  const cap = Math.max(1, Math.min(PERIODS, Number(days) || VIEW_DAYS));
  const src = (snapshot && snapshot.symbols) || {};
  const symbols = {};
  // 非有限值（undefined/NaN/Infinity/非数字字符串）一律归一成 null：不补 0、不把 NaN 写进 JSON
  const num = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  for (const sym of Object.keys(src)) {
    const entry = src[sym] || {};
    const rows = Array.isArray(entry.rows) ? entry.rows.slice(-cap) : [];
    if (!rows.length) continue;
    symbols[sym] = {
      name: entry.name || '',
      code: entry.code || '',
      rows: rows.map((r) => ({
        date: r.date || null,
        close: num(r.close),
        changePct: num(r.changePct),
        mainNet: num(r.mainNet),
        mainPct: num(r.mainPct),
        superLargeNet: num(r.superLargeNet),
        largeNet: num(r.largeNet),
      })),
    };
  }
  return {
    schemaVersion: 1,
    generatedAt: (snapshot && snapshot.generatedAt) || null,
    source: (snapshot && snapshot.source) || '',
    days: cap,
    note: 'A 股个股资金流静态快照（由 mcp/moneyflow-snapshot.json 压缩生成，每只最近 ' + cap + ' 个交易日）；净流入单位人民币元（正=净流入），净占比为百分比，缺失值为 null。按成交单金额分类统计，不代表真实交易者身份；仅陈述事实，不构成投资建议。',
    symbols,
  };
}

async function fetchOne(symbol) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const got = await fetchMoneyFlow(symbol, { timeoutMs: 15000 });
      if (got && got.rows.length) return got;
    } catch (e) {
      if (attempt === 1) console.warn('  ! ' + symbol + ' 失败：' + (e && e.message || e));
      else await sleep(600);
    }
  }
  return null;
}

async function main() {
  const uni = JSON.parse(readFileSync(path.join(ROOT, 'api', 'v1', 'universe.json'), 'utf8'));
  const symbols = ((uni.data && uni.data.symbols) || [])
    .filter((x) => x && x.market === 'cn' && x.kind === 'stock' && /^(sh|sz|bj)\d{6}$/i.test(x.symbol || ''));
  console.log('需要采集资金流的 A 股：' + symbols.length + ' 只（每只最近 ' + PERIODS + ' 个交易日）');

  let prev = null;
  try { prev = JSON.parse(readFileSync(SNAP_OUT, 'utf8')); } catch { /* 首次运行无旧快照 */ }
  const prevSyms = (prev && prev.symbols) || {};
  const snapshot = {
    generatedAt: new Date().toISOString(),
    source: '东方财富公开个股资金流接口（日线，最近 ' + PERIODS + ' 个交易日）',
    universeCount: symbols.length,
    periods: PERIODS,
    mergedFromPrevious: 0,
    symbols: {},
  };
  let cursor = 0, done = 0, freshRows = 0;
  async function worker() {
    while (cursor < symbols.length) {
      const sym = symbols[cursor++];
      const got = await fetchOne(sym.symbol);
      const old = prevSyms[sym.symbol];
      if (got && got.rows.length) {
        snapshot.symbols[sym.symbol] = {
          name: got.name || sym.name || '',
          code: got.code || sym.code || '',
          rows: got.rows.slice(-PERIODS),
        };
        freshRows += got.rows.length;
      } else if (old && Array.isArray(old.rows) && old.rows.length) {
        snapshot.symbols[sym.symbol] = old;
        snapshot.mergedFromPrevious++;
      }
      done++;
      console.log('[' + done + '/' + symbols.length + '] ' + sym.symbol + ' ' + (sym.name || '') +
        ' rows=' + ((snapshot.symbols[sym.symbol] && snapshot.symbols[sym.symbol].rows.length) || 0));
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  if (!freshRows) {
    console.error('本轮未获取到任何资金流数据（接口不可达？）；保留既有快照，不覆盖 ' + SNAP_OUT);
    process.exit(1);
  }
  const view = compactMoneyFlow(snapshot);
  writeFileSync(SNAP_OUT, JSON.stringify(snapshot) + '\n', 'utf8');
  writeFileSync(VIEW_OUT, JSON.stringify(view) + '\n', 'utf8');
  console.log('已写出 mcp/moneyflow-snapshot.json · ' + Buffer.byteLength(JSON.stringify(snapshot)) + ' bytes · ' +
    Object.keys(snapshot.symbols).length + ' 只 A 股' +
    (snapshot.mergedFromPrevious ? ' · 沿用上轮 ' + snapshot.mergedFromPrevious + ' 只' : ''));
  console.log('已写出 data/moneyflow.json · ' + Buffer.byteLength(JSON.stringify(view)) + ' bytes · ' +
    Object.keys(view.symbols).length + ' 只 A 股 × ' + view.days + ' 日');
}

const SELF = fileURLToPath(import.meta.url);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF);
if (isMain) {
  main().catch((e) => { console.error('[collect-moneyflow] 失败：' + (e && e.stack ? e.stack : e)); process.exit(1); });
}
