/* round16.test.mjs —— Round 16：get_stock_brief 补全公告与财报披露安排分项（复用 get_announcements / get_earnings_calendar）（纯离线） */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + (e && e.message || e)); }
}

const toolsMod = await import(pathToFileURL(path.join(ROOT, 'mcp/lib/tools.mjs')).href);
const annSnap = JSON.parse(read('mcp/announcements-snapshot.json'));
const earnSnap = JSON.parse(read('mcp/earnings-snapshot.json'));

await test('A 股 brief 公告分项：最近 5 条、字段白名单、与公告快照一致、via=static/stale', async () => {
  const res = await toolsMod.callTool('get_stock_brief', { symbol: 'sh600519', days: 60 }, { offline: true });
  assert.ok(!res.isError, res.content[0].text.slice(0, 200));
  const j = JSON.parse(res.content[0].text);
  const a = j.announcements;
  assert.ok(a, '缺少 announcements 分项');
  assert.equal(a.via, 'static');
  assert.equal(a.stale, true);
  assert.equal(a.count, 5);
  assert.equal(a.latestDate, '2026-12-12');
  assert.equal(a.rows.length, 5);
  assert.deepEqual(a.rows.map((r) => r.noticeDate), annSnap.symbols.sh600519.rows.slice(0, 5).map((r) => r.noticeDate));
  assert.deepEqual(a.rows[0], { noticeDate: '2026-12-12', title: '贵州茅台2026年中期权益分派实施公告', type: '分配方案实施' });
  for (const r of a.rows) assert.deepEqual(Object.keys(r).sort(), ['noticeDate', 'title', 'type']);
});

await test('A 股 brief 财报披露安排分项：最近 4 期、与财报日历快照一致', async () => {
  const res = await toolsMod.callTool('get_stock_brief', { symbol: 'sh600519', days: 60 }, { offline: true });
  const j = JSON.parse(res.content[0].text);
  const e = j.earnings;
  assert.ok(e, '缺少 earnings 分项');
  assert.equal(e.via, 'static');
  assert.equal(e.stale, true);
  assert.equal(e.latestReportName, '2026年三季报');
  assert.equal(e.latestReportDate, '2026-09-30');
  assert.equal(e.rows.length, 4);
  assert.deepEqual(e.rows[0], { reportDate: '2026-09-30', reportName: '2026年三季报', appointDate: '2026-10-31', actualPublishDate: '2026-10-31', published: true });
  for (const r of e.rows) assert.deepEqual(Object.keys(r).sort(), ['actualPublishDate', 'appointDate', 'published', 'reportDate', 'reportName']);
  assert.deepEqual(e.rows.map((r) => r.reportDate), earnSnap.symbols.sh600519.rows.slice(0, 4).map((r) => r.reportDate));
});

await test('非 A 股：公告/披露安排/估值均为 null、errors 为空；文本合规', async () => {
  const res = await toolsMod.callTool('get_stock_brief', { symbol: 'AAPL', days: 60 }, { offline: true });
  assert.ok(!res.isError, res.content[0].text.slice(0, 200));
  const j = JSON.parse(res.content[0].text);
  assert.equal(j.valuation, null);
  assert.equal(j.announcements, null);
  assert.equal(j.earnings, null);
  assert.deepEqual(j.errors, []);
  assert.ok(!/\bvolume\b/i.test(res.content[0].text));
  assert.ok(/公告/.test(j.meta.note) && /披露安排/.test(j.meta.note) && /不构成投资建议/.test(j.meta.license + j.meta.note));
});

await test('契约同步：工具描述与文档出现公告/披露安排分项说明', async () => {
  const docs = read('docs/API.md');
  const skill = read('skills/openfinlens/SKILL.md');
  const readme = read('mcp/README.md');
  const agents = read('AGENTS.md');
  const tools = read('mcp/lib/tools.mjs');
  assert.ok(docs.includes('`announcements`') && docs.includes('`earnings`'), 'API.md stock brief 参数细节缺公告/披露安排字段');
  assert.ok(tools.includes('最近 5 条公告、最近 4 期财报披露安排'), 'tools.mjs 工具描述未更新');
  assert.ok(skill.includes('up to 5 recent `announcements`') && skill.includes('up to 4 `earnings`'));
  assert.ok(readme.includes('最近 5 条公告 + 最近 4 期披露安排'));
  assert.ok(agents.includes('最近公告+财报披露安排+相关事件'));
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
