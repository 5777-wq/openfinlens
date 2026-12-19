#!/usr/bin/env node
/* collect-earnings.mjs —— 生成 A 股财报预约披露静态快照（mcp/earnings-snapshot.json）
 * 覆盖 api/v1/universe.json 中全部 A 股（market=cn, kind=stock），各取最近 LIMIT=8 个报告期的
 * 预约披露安排（报告期 / 报告名 / 预约披露日 / 首次预约日 / 实际披露日 / 是否已披露）。
 * 抓取/重试/旧快照合并走 _scripts/lib/collect-universe.mjs。
 * 离线时 MCP get_earnings_calendar 读该快照（via=static、meta.stale=true）。
 * 用法：node _scripts/collect-earnings.mjs
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchEarningsCalendar } from '../mcp/lib/live-sources.mjs';
import { collectUniverse } from './lib/collect-universe.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function main() {
  const { empty } = await collectUniverse({
    root: ROOT,
    outFile: 'mcp/earnings-snapshot.json',
    label: '财报日历',
    extra: { periods: 8 },
    source: '东方财富数据中心公开接口（RPT_PUBLIC_BS_APPOIN 预约披露时间，每只最近 8 个报告期）',
    fetchOne: (symbol) => fetchEarningsCalendar({ symbol, limit: 8, timeoutMs: 15000 }),
    entryOf: (sym, got) => ({
      name: sym.name || (got.rows[0] && got.rows[0].name) || '',
      code: sym.code || sym.symbol.slice(2),
      rows: got.rows.slice(0, 8),
    }),
  });
  if (empty) {
    console.error('本轮未获取到任何财报日历数据（接口不可达？）；保留既有快照，不覆盖 mcp/earnings-snapshot.json');
    process.exit(1);
  }
  const snapPath = path.join(ROOT, 'mcp', 'earnings-snapshot.json');
  console.log('已写出 mcp/earnings-snapshot.json（' + (await import('node:fs')).readFileSync(snapPath, 'utf8').length + ' chars）');
}

const SELF = fileURLToPath(import.meta.url);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF);
if (isMain) {
  main().catch((e) => { console.error('[collect-earnings] 失败：' + (e && e.stack ? e.stack : e)); process.exit(1); });
}
