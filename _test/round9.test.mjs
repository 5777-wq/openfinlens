/* round9.test.mjs —— Round 9：MCP 第 15 个工具 get_announcements（A 股公告检索 + 静态快照离线回退）（纯离线） */
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + (e && e.message || e)); }
}

const liveSrc = await import(pathToFileURL(path.join(ROOT, 'mcp/lib/live-sources.mjs')).href);
const toolsMod = await import(pathToFileURL(path.join(ROOT, 'mcp/lib/tools.mjs')).href);
const snap = JSON.parse(read('mcp/announcements-snapshot.json'));
const collectSrc = read('_scripts/collect-announcements.mjs');
// 采集脚本只有直接 node 运行时才跑 main（isMain 守卫）：这里 import 一次不应触发网络或 process.exit
await import(pathToFileURL(path.join(ROOT, '_scripts/collect-announcements.mjs')).href);

await test('parseAnnouncements：字段映射/去证券简称前缀/去重/倒序/脏行剔除/limit 收敛', () => {
  const json = { data: { list: [
    { title_ch: '贵州茅台:贵州茅台关于2026年中期利润分配的公告', notice_date: '2026-12-10 00:00:00', columns: [{ column_name: '分配预案' }] },
    { title_ch: '贵州茅台:贵州茅台2026年第三季度报告', notice_date: '2026-10-31 00:00:00', columns: [{ column_name: '季度报告' }] },
    { title_ch: '贵州茅台:贵州茅台2026年第三季度报告', notice_date: '2026-10-31 00:00:00', columns: [{ column_name: '季度报告' }] },
    { title_ch: '', notice_date: '2026-10-30' },
    { title_ch: '坏日期公告', notice_date: '2026-13-99' },
    { title: '无前缀标题', display_time: '2026-09-01 12:00:00' },
    { title_ch: '关于公司2026年：限制性股票激励计划', notice_date: '2026-08-02 00:00:00' },
    { title_ch: '短：提示', notice_date: '2026-08-01 00:00:00' },
    { title_ch: '这是一个超过八个字的非简称前缀：后面是正文', notice_date: '2026-07-30 00:00:00' },
  ] } };
  const rows = liveSrc.parseAnnouncements(json, 10);
  assert.deepEqual(rows.map((r) => r.noticeDate), ['2026-12-10', '2026-10-31', '2026-09-01', '2026-08-02', '2026-08-01', '2026-07-30']);
  assert.equal(rows[0].title, '贵州茅台关于2026年中期利润分配的公告');
  assert.equal(rows[0].type, '分配预案');
  assert.equal(rows[1].title, '贵州茅台2026年第三季度报告');
  assert.equal(rows[2].title, '无前缀标题');
  assert.equal(rows[2].type, '');
  // 冒号前不像证券简称（含「关于」/不足 2 字/超 8 字）时不剥离，原样保留标题
  assert.equal(rows[3].title, '关于公司2026年：限制性股票激励计划');
  assert.equal(rows[4].title, '短：提示');
  assert.equal(rows[5].title, '这是一个超过八个字的非简称前缀：后面是正文');
  assert.equal(liveSrc.parseAnnouncements(json, 1).length, 1);
  assert.equal(liveSrc.parseAnnouncements(json, 999).length, 6);
  assert.deepEqual(liveSrc.parseAnnouncements(null), []);
  assert.deepEqual(liveSrc.parseAnnouncements({ data: { list: [] } }), []);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['noticeDate', 'title', 'type']);
});

await test('selectAnnouncements：先 since 过滤再按 limit 截取（不因先截 limit 漏数据）', () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ noticeDate: '2026-01-' + String(25 - i).padStart(2, '0'), title: 'T' + i, type: '' }));
  const five = liveSrc.selectAnnouncements(rows, '2026-01-05', 5);
  assert.equal(five.length, 5);
  assert.equal(five[0].noticeDate, '2026-01-25');
  assert.ok(five.every((r) => r.noticeDate >= '2026-01-05'));
  assert.equal(liveSrc.selectAnnouncements(rows, '2026-01-05', 99).length, 21);
  assert.equal(liveSrc.selectAnnouncements(rows, null, 3).length, 3);
  assert.equal(liveSrc.selectAnnouncements(rows, '2027-01-01', 3).length, 0);
  assert.deepEqual(liveSrc.selectAnnouncements(null, null, 3), []);
});

await test('mcp/announcements-snapshot.json：28 只 A 股 × 最近 10 条、日期倒序、字段合法、体积受控', () => {
  assert.ok(existsSync(path.join(ROOT, 'mcp/announcements-snapshot.json')), '缺少公告快照');
  assert.ok(snap.generatedAt && !isNaN(Date.parse(snap.generatedAt)), 'generatedAt 非法');
  assert.equal(snap.limit, 10);
  const syms = Object.keys(snap.symbols);
  assert.equal(syms.length, 28);
  for (const sym of syms) {
    assert.match(sym, /^(sh|sz|bj)\d{6}$/);
    const e = snap.symbols[sym];
    assert.ok(e && typeof e.name === 'string' && e.name.length > 0, sym + ' 缺中文名');
    assert.ok(Array.isArray(e.rows) && e.rows.length > 0 && e.rows.length <= 10, sym + ' 行数非法');
    let prev = '9999-99-99';
    const seen = new Set();
    for (const r of e.rows) {
      assert.deepEqual(Object.keys(r).sort(), ['noticeDate', 'title', 'type'], sym + ' 字段白名单不符');
      assert.match(r.noticeDate, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(r.noticeDate <= prev, sym + ' 日期未倒序');
      prev = r.noticeDate;
      assert.ok(typeof r.title === 'string' && r.title.trim().length >= 4, sym + ' 标题为空');
      assert.ok(typeof r.type === 'string', sym + ' type 类型非法');
      const k = r.noticeDate + '|' + r.title;
      assert.ok(!seen.has(k), sym + ' 存在重复公告');
      seen.add(k);
    }
  }
  const bytes = statSync(path.join(ROOT, 'mcp/announcements-snapshot.json')).size;
  assert.ok(bytes > 15 * 1024 && bytes < 120 * 1024, '公告快照体积异常：' + bytes);
});

await test('staticAnnouncements：limit 截断 / since 过滤 / 未知与非 A 股返回 null', () => {
  const a = liveSrc.staticAnnouncements('sh600519', 3);
  assert.equal(a.via, 'static');
  assert.equal(a.symbol, 'sh600519');
  assert.equal(a.rows.length, 3);
  assert.deepEqual(a.rows, snap.symbols.sh600519.rows.slice(0, 3));
  const all = liveSrc.staticAnnouncements('sh600519', 10);
  const cutoff = all.rows[4].noticeDate;
  const filt = liveSrc.staticAnnouncements('sh600519', 10, cutoff);
  assert.ok(filt.rows.every((r) => r.noticeDate >= cutoff));
  assert.equal(filt.rows.length, all.rows.filter((r) => r.noticeDate >= cutoff).length);
  assert.equal(liveSrc.staticAnnouncements('sh600000', 5), null);
  assert.equal(liveSrc.staticAnnouncements('AAPL', 5), null);
  assert.equal(liveSrc.staticAnnouncements('sh600519', 999).rows.length, 10);
});

await test('MCP get_announcements：离线回退静态快照 + summary 自洽 + 合规口径', async () => {
  assert.equal(toolsMod.TOOLS.length, 17);
  const toolsSrc = read('mcp/lib/tools.mjs');
  assert.ok(toolsSrc.includes('since ? Math.max(limit, 20) : limit'), '带 since 时实时需扩大抓取窗口');
  assert.ok(toolsSrc.includes('selectAnnouncements(got.rows, since, limit)'), '过滤截取应走 selectAnnouncements（先过滤后 limit）');
  const def = toolsMod.TOOLS.find((t) => t.name === 'get_announcements');
  assert.ok(def && def.inputSchema.required.includes('symbol'));
  assert.equal(def.inputSchema.properties.limit.minimum, 1);
  assert.equal(def.inputSchema.properties.limit.maximum, 20);
  assert.equal(def.inputSchema.properties.limit.default, 10);
  assert.ok(def.inputSchema.properties.since && def.inputSchema.properties.since.type === 'string');
  const res = await toolsMod.callTool('get_announcements', { symbol: '贵州茅台', limit: 4 }, { offline: true });
  assert.ok(!res.isError, res.content[0].text.slice(0, 200));
  const j = JSON.parse(res.content[0].text);
  assert.equal(j.ok, true);
  assert.equal(j.symbol, 'sh600519');
  assert.equal(j.market, 'cn');
  assert.equal(j.via, 'static');
  assert.equal(j.meta.stale, true);
  assert.equal(j.meta.dataset, 'announcements.stock');
  assert.equal(j.count, 4);
  assert.equal(j.rows.length, 4);
  assert.deepEqual(j.rows, snap.symbols.sh600519.rows.slice(0, 4));
  assert.equal(j.summary.count, 4);
  assert.equal(j.summary.latestDate, j.rows[0].noticeDate);
  assert.equal(j.summary.latestTitle, j.rows[0].title);
  assert.equal(j.summary.earliestDate, j.rows[3].noticeDate);
  assert.equal(Object.values(j.summary.byType).reduce((x, y) => x + y, 0), 4);
  assert.ok(!/\bvolume\b/i.test(res.content[0].text), '公告结果不得出现交易活跃度字段');
  assert.ok(/不构成投资建议/.test(j.meta.license + j.meta.note));
  const since = j.rows[2].noticeDate;
  const f = JSON.parse((await toolsMod.callTool('get_announcements', { symbol: 'sh600519', limit: 10, since }, { offline: true })).content[0].text);
  assert.equal(f.since, since);
  assert.ok(f.count >= 1 && f.rows.every((r) => r.noticeDate >= since));
  const big = JSON.parse((await toolsMod.callTool('get_announcements', { symbol: 'sh600519', limit: 999 }, { offline: true })).content[0].text);
  assert.equal(big.count, 10);
});

await test('MCP get_announcements：非 A 股 / 缺参 / 坏 since / 无快照标的给出可读错误', async () => {
  const aapl = await toolsMod.callTool('get_announcements', { symbol: 'AAPL' }, { offline: true });
  assert.equal(aapl.isError, true);
  assert.ok(aapl.content[0].text.includes('只支持 A 股'));
  const miss = await toolsMod.callTool('get_announcements', {}, { offline: true });
  assert.equal(miss.isError, true);
  assert.ok(miss.content[0].text.includes('symbol'));
  const bad = await toolsMod.callTool('get_announcements', { symbol: 'sh600519', since: '2026/01/01' }, { offline: true });
  assert.equal(bad.isError, true);
  assert.ok(bad.content[0].text.includes('YYYY-MM-DD'));
  const none = await toolsMod.callTool('get_announcements', { symbol: 'sh600000' }, { offline: true });
  assert.equal(none.isError, true);
  assert.ok(none.content[0].text.includes('静态快照'));
});

await test('契约同步：15 工具文档 / Skill / AGENTS / 包清单 / 采集脚本', () => {
  const docs = read('docs/API.md');
  const readme = read('mcp/README.md');
  const skill = read('skills/openfinlens/SKILL.md');
  const agents = read('AGENTS.md');
  assert.ok(docs.includes('| `get_announcements` |') && docs.includes('announcement search（get_announcements）'));
  assert.ok(readme.includes('17 个工具') && readme.includes('`get_announcements`'));
  assert.ok(skill.includes('## MCP tools (17)') && skill.includes('### Announcements (`get_announcements`)'));
  assert.ok(agents.includes('当前 MCP 工具 17 个') && agents.includes('get_announcements'));
  assert.ok(read('README.md').includes('17 个 MCP 工具'));
  assert.ok(read('docs/ARCHITECTURE.md').includes('17 个工具'));
  assert.ok(read('docs/TV-ROADMAP.md').includes('17 个工具'));
  const pkg = JSON.parse(read('mcp/package.json'));
  assert.ok(pkg.files.includes('announcements-snapshot.json'), 'mcp/package.json 未收录公告快照');
  assert.ok(collectSrc.includes('fetchAnnouncements') && collectSrc.includes('announcements-snapshot.json'));
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
