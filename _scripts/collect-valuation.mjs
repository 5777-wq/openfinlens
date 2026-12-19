#!/usr/bin/env node
/* collect-valuation.mjs —— 生成 A 股估值静态快照（mcp/valuation-snapshot.json）
 * 覆盖 api/v1/universe.json 中全部 A 股（market=cn, kind=stock），各取总/流通市值、市盈率（动态/静态/TTM）、
 * 市净率、换手率、ROE、毛利率/净利率/资产负债率、营收/净利同比。抓取/重试/旧快照合并走 _scripts/lib/collect-universe.mjs。
 * 离线时 MCP get_valuation 读该快照（via=static、meta.stale=true）。
 * 用法：node _scripts/collect-valuation.mjs
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchValuation } from '../mcp/lib/live-sources.mjs';
import { collectUniverse } from './lib/collect-universe.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIELDS = ['price', 'totalMarketCap', 'floatMarketCap', 'peDynamic', 'peStatic', 'peTtm', 'pb', 'turnoverPct', 'roe', 'revenueYoY', 'netProfitYoY', 'grossMargin', 'netMargin', 'debtRatio'];

async function main() {
  const { snapshot, empty } = await collectUniverse({
    root: ROOT,
    outFile: 'mcp/valuation-snapshot.json',
    label: '估值',
    source: '东方财富公开行情接口（push2 stock/get：市值 / PE 动·静·TTM / PB / 换手率 / ROE / 毛利率 / 净利率 / 负债率 / 营收净利同比）',
    fetchOne: (symbol) => fetchValuation(symbol, { timeoutMs: 15000 }),
    isFresh: (got) => !!(got && (got.price !== null || got.totalMarketCap !== null)),
    entryOf: (sym, got) => {
      const out = { name: got.name || sym.name || '', code: got.code || sym.code || '' };
      for (const k of FIELDS) out[k] = got[k] === undefined ? null : got[k];
      return out;
    },
  });
  if (empty) {
    console.error('本轮未获取到任何估值数据（接口不可达？）；保留既有快照，不覆盖 mcp/valuation-snapshot.json');
    process.exit(1);
  }
  console.log('已写出 mcp/valuation-snapshot.json · ' + Buffer.byteLength(JSON.stringify(snapshot)) + ' bytes · ' +
    Object.keys(snapshot.symbols).length + ' 只 A 股' +
    (snapshot.mergedFromPrevious ? ' · 沿用上轮 ' + snapshot.mergedFromPrevious + ' 只' : ''));
}

const SELF = fileURLToPath(import.meta.url);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF);
if (isMain) {
  main().catch((e) => { console.error('[collect-valuation] 失败：' + (e && e.stack ? e.stack : e)); process.exit(1); });
}
