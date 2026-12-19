#!/usr/bin/env node
/* collect-announcements.mjs —— 生成 A 股公告静态快照（mcp/announcements-snapshot.json）与终端视图（data/announcements.json）
 * 覆盖 api/v1/universe.json 中全部 A 股（market=cn, kind=stock），各取最近 LIMIT=10 条公告
 * （披露日期 / 标题 / 分类）。抓取/重试/旧快照合并走 _scripts/lib/collect-universe.mjs。
 * 离线时 MCP get_announcements 读快照（via=static、meta.stale=true）；终端详情页读压缩视图（每只最近 VIEW_LIMIT=6 条）。
 * 只收录客观字段（noticeDate / title / type），不收录正文与链接。
 * 用法：node _scripts/collect-announcements.mjs
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchAnnouncements } from '../mcp/lib/live-sources.mjs';
import { collectUniverse } from './lib/collect-universe.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEW_OUT = path.join(ROOT, 'data', 'announcements.json');
const LIMIT = 10;
const VIEW_LIMIT = 6;

/* 压缩成终端详情页「最新公告」区块用的轻量视图：每只 A 股最近 VIEW_LIMIT 条公告，
   只留 3 个展示字段（noticeDate / title / type）；缺失归一成 null/空串，不补造。纯函数，可被单测直接调用。 */
export function compactAnnouncements(snapshot, limit = VIEW_LIMIT) {
  const cap = Math.max(1, Math.min(LIMIT, Number(limit) || VIEW_LIMIT));
  const src = (snapshot && snapshot.symbols) || {};
  const symbols = {};
  for (const sym of Object.keys(src)) {
    const entry = src[sym] || {};
    const rows = Array.isArray(entry.rows) ? entry.rows.slice(0, cap) : [];
    if (!rows.length) continue;
    symbols[sym] = {
      name: entry.name || '',
      code: entry.code || '',
      rows: rows.map((r) => ({
        noticeDate: r && typeof r.noticeDate === 'string' ? r.noticeDate : null,
        title: r && typeof r.title === 'string' ? r.title : '',
        type: r && typeof r.type === 'string' ? r.type : '',
      })),
    };
  }
  return {
    schemaVersion: 1,
    generatedAt: (snapshot && snapshot.generatedAt) || null,
    source: (snapshot && snapshot.source) || '',
    limit: cap,
    note: 'A 股公告静态视图（由 mcp/announcements-snapshot.json 压缩生成，每只最近 ' + cap + ' 条）；仅收录披露日期、标题与公告分类（事实性摘录，不含正文与链接），缺失值为 null。仅用于信息展示与研究，不构成投资建议。',
    symbols,
  };
}

async function main() {
  const { snapshot, empty } = await collectUniverse({
    root: ROOT,
    outFile: 'mcp/announcements-snapshot.json',
    label: '公告',
    extra: { limit: LIMIT },
    source: '东方财富公开公告接口（A 股公告标题索引，最近 ' + LIMIT + ' 条）',
    fetchOne: (symbol) => fetchAnnouncements(symbol, { limit: LIMIT, timeoutMs: 15000 }),
    entryOf: (sym, got) => ({
      name: got.name || sym.name || '',
      code: got.code || sym.code || '',
      rows: got.rows.slice(0, LIMIT),
    }),
  });
  if (empty) {
    console.error('本轮未获取到任何公告数据（接口不可达？）；保留既有快照，不覆盖 mcp/announcements-snapshot.json');
    process.exit(1);
  }
  const view = compactAnnouncements(snapshot);
  writeFileSync(VIEW_OUT, JSON.stringify(view) + '\n', 'utf8');
  console.log('已写出 mcp/announcements-snapshot.json · ' + Buffer.byteLength(JSON.stringify(snapshot)) + ' bytes · ' +
    Object.keys(snapshot.symbols).length + ' 只 A 股' +
    (snapshot.mergedFromPrevious ? ' · 沿用上轮 ' + snapshot.mergedFromPrevious + ' 只' : ''));
  console.log('已写出 data/announcements.json · ' + Buffer.byteLength(JSON.stringify(view)) + ' bytes · ' +
    Object.keys(view.symbols).length + ' 只 A 股 × 最多 ' + view.limit + ' 条');
}

const SELF = fileURLToPath(import.meta.url);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF);
if (isMain) {
  main().catch((e) => { console.error('[collect-announcements] 失败：' + (e && e.stack ? e.stack : e)); process.exit(1); });
}
