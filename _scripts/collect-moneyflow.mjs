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
const PERIODS = 20;
const CONCURRENCY = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  writeFileSync(SNAP_OUT, JSON.stringify(snapshot) + '\n', 'utf8');
  console.log('已写出 mcp/moneyflow-snapshot.json · ' + Buffer.byteLength(JSON.stringify(snapshot)) + ' bytes · ' +
    Object.keys(snapshot.symbols).length + ' 只 A 股' +
    (snapshot.mergedFromPrevious ? ' · 沿用上轮 ' + snapshot.mergedFromPrevious + ' 只' : ''));
}

main().catch((e) => { console.error('[collect-moneyflow] 失败：' + (e && e.stack ? e.stack : e)); process.exit(1); });
