#!/usr/bin/env node
/* collect-valuation.mjs —— 生成 A 股估值静态快照（mcp/valuation-snapshot.json）
 * 覆盖 api/v1/universe.json 中全部 A 股（market=cn, kind=stock），各取总/流通市值、市盈率（动态/静态/TTM）、
 * 市净率、换手率、ROE、毛利率/净利率/资产负债率、营收/净利同比。抓取/重试/旧快照合并走 _scripts/lib/collect-universe.mjs。
 * 离线时 MCP get_valuation 读该快照（via=static、meta.stale=true）。
 * 用法：node _scripts/collect-valuation.mjs
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchValuation } from '../mcp/lib/live-sources.mjs';
import { collectUniverse } from './lib/collect-universe.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEW_OUT = path.join(ROOT, 'data', 'valuation.json');
const FIELDS = ['price', 'totalMarketCap', 'floatMarketCap', 'peDynamic', 'peStatic', 'peTtm', 'pb', 'turnoverPct', 'roe', 'revenueYoY', 'netProfitYoY', 'grossMargin', 'netMargin', 'debtRatio'];
const VIEW_FIELDS = ['totalMarketCap', 'floatMarketCap', 'peDynamic', 'peStatic', 'peTtm', 'pb', 'turnoverPct', 'roe'];

/* 压缩成终端详情页「估值快照」区块用的轻量视图：每只 A 股 8 个估值展示字段 + name/code，
   非有限值一律归一 null（不补 0，亏损股负 PE 原样保留）。纯函数，可被单测直接调用。 */
export function compactValuation(snapshot) {
  const src = (snapshot && snapshot.symbols) || {};
  const symbols = {};
  const num = (v) => (typeof v === 'number' && Number.isFinite(v)) ? v : null;
  for (const sym of Object.keys(src)) {
    const e = src[sym] || {};
    const row = { name: e.name || '', code: e.code || '' };
    for (const k of VIEW_FIELDS) row[k] = num(e[k]);
    symbols[sym] = row;
  }
  return {
    schemaVersion: 1,
    generatedAt: (snapshot && snapshot.generatedAt) || null,
    source: (snapshot && snapshot.source) || '',
    note: 'A 股估值静态视图（由 mcp/valuation-snapshot.json 压缩生成，覆盖 universe 内 28 只 A 股）；字段为公开行情接口事实转述（总/流通市值单位元，PE 动·静·TTM，市净率，换手率，ROE 百分比），缺失值为 null，亏损股 PE 为负数时原样保留。仅用于信息展示与研究，不构成投资建议。',
    symbols,
  };
}

async function main() {
  const { snapshot, empty } = await collectUniverse({
    root: ROOT,
    outFile: 'mcp/valuation-snapshot.json',
    label: '估值',
    source: '东方财富公开行情接口（push2 stock/get：市值 / PE 动·静·TTM / PB / 换手率 / ROE / 毛利率 / 净利率 / 负债率 / 营收净利同比）',
    fetchOne: (symbol) => fetchValuation(symbol, { timeoutMs: 15000 }),
    isFresh: (got) => !!(got && (got.price !== null || got.totalMarketCap !== null)),
    entryOf: (sym, got) => {
      const out = { name: sym.name || got.name || '', code: got.code || sym.code || '' };   // universe 中文名优先（不带 XD/XR 除权前缀）
      for (const k of FIELDS) out[k] = got[k] === undefined ? null : got[k];
      return out;
    },
  });
  if (empty) {
    console.error('本轮未获取到任何估值数据（接口不可达？）；保留既有快照，不覆盖 mcp/valuation-snapshot.json');
    process.exit(1);
  }
  const view = compactValuation(snapshot);
  writeFileSync(VIEW_OUT, JSON.stringify(view) + '\n', 'utf8');
  console.log('已写出 mcp/valuation-snapshot.json · ' + Buffer.byteLength(JSON.stringify(snapshot)) + ' bytes · ' +
    Object.keys(snapshot.symbols).length + ' 只 A 股' +
    (snapshot.mergedFromPrevious ? ' · 沿用上轮 ' + snapshot.mergedFromPrevious + ' 只' : ''));
  console.log('已写出 data/valuation.json · ' + Buffer.byteLength(JSON.stringify(view)) + ' bytes · ' +
    Object.keys(view.symbols).length + ' 只 A 股');
}

const SELF = fileURLToPath(import.meta.url);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF);
if (isMain) {
  main().catch((e) => { console.error('[collect-valuation] 失败：' + (e && e.stack ? e.stack : e)); process.exit(1); });
}
