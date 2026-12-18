#!/usr/bin/env node
/* collect-financials.mjs —— 生成 OpenFinLens MCP 财报静态快照（mcp/financials-snapshot.json）
 *
 * 覆盖 api/v1/universe.json 中全部 A 股（market=cn）：主要指标 + 利润表 + 资产负债表 + 现金流量表，
 * 各取最近 4 期。实时接口优先；抓取失败会重试一次并记录缺失，不伪造数据。
 * 离线时 MCP get_financials 自动读取本快照回退（via=static）。
 *
 * 用法：node _scripts/collect-financials.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchFinancials } from '../mcp/lib/live-sources.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'mcp', 'financials-snapshot.json');
const STATEMENTS = ['indicators', 'income', 'balance', 'cashflow'];
const PERIODS = 4;
const CONCURRENCY = 4;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchOne(symbol, statement) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const got = await fetchFinancials(symbol, { statement, periods: PERIODS, timeoutMs: 15000 });
      return got.rows;
    } catch (e) {
      if (attempt === 1) {
        console.warn('  ! ' + symbol + ' ' + statement + ' 失败：' + (e && e.message || e));
        return [];
      }
      await sleep(700);
    }
  }
  return [];
}

async function collectSymbol(sym) {
  const entry = { name: '', code: '', indicators: [], income: [], balance: [], cashflow: [] };
  for (const st of STATEMENTS) {
    const rows = await fetchOne(sym.symbol, st);
    entry[st] = rows;
    if (!entry.name) {
      entry.name = (rows[0] && rows[0].reportName ? '' : '') || sym.name || '';
      entry.code = (rows[0] && rows[0].code) || sym.code || '';
    }
  }
  // 用实时结果里的名称优先（若上游返回 SECURITY_NAME_ABBR）；否则退回 universe 名称
  if (sym.name) entry.name = sym.name;
  if (sym.code) entry.code = sym.code;
  return entry;
}

const uni = JSON.parse(readFileSync(path.join(ROOT, 'api', 'v1', 'universe.json'), 'utf8'));
const symbols = ((uni.data && uni.data.symbols) || []).filter((x) => x && x.market === 'cn' && x.kind === 'stock' && /^(sh|sz|bj)\d{6}$/i.test(x.symbol || ''));
console.log('需要采集的 A 股：' + symbols.length + ' 只（' + STATEMENTS.length + ' 类数据 × ' + PERIODS + ' 期）');

const snapshot = {
  generatedAt: new Date().toISOString(),
  source: '东方财富公开财务数据接口（F10 主要指标 + 数据中心三大报表）',
  universeCount: symbols.length,
  statementPeriods: PERIODS,
  symbols: {},
};
let cursor = 0;
let done = 0;
async function worker() {
  while (cursor < symbols.length) {
    const sym = symbols[cursor++];
    const entry = await collectSymbol(sym);
    snapshot.symbols[sym.symbol] = entry;
    done++;
    const counts = STATEMENTS.map((st) => st + ':' + entry[st].length).join(' ');
    console.log('[' + done + '/' + symbols.length + '] ' + sym.symbol + ' ' + (sym.name || '') + '  ' + counts);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

// 稳定键顺序，便于 diff
const ordered = {};
for (const sym of symbols) ordered[sym.symbol] = snapshot.symbols[sym.symbol];
snapshot.symbols = ordered;
writeFileSync(OUT, JSON.stringify(snapshot) + '\n', 'utf8');
const bytes = Buffer.byteLength(JSON.stringify(snapshot));
const complete = symbols.filter((s) => STATEMENTS.every((st) => snapshot.symbols[s.symbol][st].length > 0)).length;
console.log('已写出 mcp/financials-snapshot.json · ' + bytes + ' bytes · 四类齐全 ' + complete + '/' + symbols.length);
