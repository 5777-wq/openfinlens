/* round15.test.mjs —— Round 15：MCP 第 17 个工具 get_earnings_calendar（A 股财报预约披露日历 + 静态快照回退）（纯离线） */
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
const snap = JSON.parse(read('mcp/earnings-snapshot.json'));
const collectSrc = read('_scripts/collect-earnings.mjs');
await import(pathToFileURL(path.join(ROOT, '_scripts/collect-earnings.mjs')).href);

await test('parseEarningsRows：字段映射 / 去重 / 非法日期剔除 / 已披露以实际披露日为准', () => {
  const json = { result: { data: [
    { SECURITY_CODE: '600519', SECURITY_NAME_ABBR: '贵州茅台', REPORT_DATE: '2026-09-30 00:00:00', REPORT_TYPE_NAME: '2026年 三季报', APPOINT_PUBLISH_DATE: '2026-10-31 00:00:00', FIRST_APPOINT_DATE: '2026-10-31 00:00:00', ACTUAL_PUBLISH_DATE: '2026-10-31 00:00:00', IS_PUBLISH: '1', RESIDUAL_DAYS: null },
    { SECURITY_CODE: '600519', SECURITY_NAME_ABBR: '贵州茅台', REPORT_DATE: '2026-09-30 00:00:00', REPORT_TYPE_NAME: '2026年 三季报', APPOINT_PUBLISH_DATE: '2026-10-31 00:00:00', ACTUAL_PUBLISH_DATE: '2026-10-31 00:00:00' },
    { SECURITY_CODE: '688613', SECURITY_NAME_ABBR: '奥精医疗', REPORT_DATE: '2026-09-30', REPORT_TYPE_NAME: '2026年 三季报', APPOINT_PUBLISH_DATE: '2026-12-31 00:00:00', FIRST_APPOINT_DATE: '2026-10-31 00:00:00', ACTUAL_PUBLISH_DATE: null, IS_PUBLISH: '0', RESIDUAL_DAYS: 12 },
    { SECURITY_CODE: '600000', SECURITY_NAME_ABBR: '浦发银行', REPORT_DATE: '2026-13-99', APPOINT_PUBLISH_DATE: '2026-10-31' },
    { REPORT_DATE: '2026-09-30', APPOINT_PUBLISH_DATE: '2026-10-31' },
  ] } };
  const rows = liveSrc.parseEarningsRows(json);
  assert.equal(rows.length, 2, '应去重并剔除非法日期/无代码行');
  assert.deepEqual(Object.keys(rows[0]).sort(), ['actualPublishDate', 'appointDate', 'code', 'firstAppointDate', 'name', 'published', 'reportDate', 'reportName', 'residualDays']);
  assert.equal(rows[0].reportName, '2026年三季报', '报告名应去空格');
  assert.equal(rows[0].appointDate, '2026-10-31');
  assert.equal(rows[0].published, true);
  const up = rows[1];
  assert.equal(up.code, '688613');
  assert.equal(up.published, false, '未披露应以实际披露日为空判定（不看 IS_PUBLISH）');
  assert.equal(up.actualPublishDate, null);
  assert.equal(up.residualDays, 12);
  assert.equal(up.firstAppointDate, '2026-10-31');
  assert.deepEqual(liveSrc.parseEarningsRows(null), []);
  assert.deepEqual(liveSrc.parseEarningsRows({ result: { data: [] } }), []);
});

await test('mcp/earnings-snapshot.json：28 只 A 股 × 最近 8 期、报告期倒序、published 自洽、体积受控', () => {
  assert.ok(existsSync(path.join(ROOT, 'mcp/earnings-snapshot.json')), '缺少财报日历快照');
  assert.ok(snap.generatedAt && !isNaN(Date.parse(snap.generatedAt)), 'generatedAt 非法');
  assert.equal(snap.periods, 8);
  const syms = Object.keys(snap.symbols);
  assert.equal(syms.length, 28);
  const keys = ['code', 'name', 'reportDate', 'reportName', 'appointDate', 'firstAppointDate', 'actualPublishDate', 'published', 'residualDays'];
  for (const sym of syms) {
    assert.match(sym, /^(sh|sz|bj)\d{6}$/);
    const e = snap.symbols[sym];
    assert.ok(e && typeof e.name === 'string' && e.name.length > 0, sym + ' 缺中文名');
    assert.equal(e.code, sym.slice(2));
    assert.ok(Array.isArray(e.rows) && e.rows.length > 0 && e.rows.length <= 8, sym + ' 行数非法');
    let prev = '9999-99-99';
    for (const r of e.rows) {
      assert.deepEqual(Object.keys(r).sort(), keys.slice().sort(), sym + ' 字段白名单不符');
      assert.match(r.reportDate, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(r.reportDate <= prev, sym + ' 报告期未倒序');
      prev = r.reportDate;
      assert.ok(r.appointDate === null || /^\d{4}-\d{2}-\d{2}$/.test(r.appointDate), sym + ' appointDate 非法');
      assert.equal(r.published, r.actualPublishDate !== null, sym + ' published 与实际披露日不一致');
      assert.ok(r.residualDays === null || typeof r.residualDays === 'number', sym + ' residualDays 类型非法');
    }
  }
  const bytes = statSync(path.join(ROOT, 'mcp/earnings-snapshot.json')).size;
  assert.ok(bytes > 20 * 1024 && bytes < 90 * 1024, '财报日历快照体积异常：' + bytes);
});

await test('staticEarningsSymbol / staticEarningsCalendar：截断、区间过滤、升序、未知与非 A 股 null', () => {
  const a = liveSrc.staticEarningsSymbol('sh600519', 3);
  assert.equal(a.via, 'static');
  assert.equal(a.symbol, 'sh600519');
  assert.equal(a.rows.length, 3);
  assert.deepEqual(a.rows, snap.symbols.sh600519.rows.slice(0, 3));
  assert.equal(liveSrc.staticEarningsSymbol('sh600000', 3), null);
  assert.equal(liveSrc.staticEarningsSymbol('AAPL', 3), null);
  assert.equal(liveSrc.staticEarningsSymbol('sh600519', 999).rows.length, 8, '上限收敛到快照行数');
  const cal = liveSrc.staticEarningsCalendar('2026-04-01', '2026-05-01', 10);
  assert.ok(cal.rows.length >= 1);
  assert.ok(cal.rows.every((r) => r.appointDate >= '2026-04-01' && r.appointDate <= '2026-05-01'), '预约披露日应落在窗口内');
  for (let i = 1; i < cal.rows.length; i++) {
    const p = cal.rows[i - 1], c = cal.rows[i];
    assert.ok(p.appointDate < c.appointDate || (p.appointDate === c.appointDate && p.code <= c.code), '窗口结果应按预约披露日升序');
  }
  assert.equal(liveSrc.staticEarningsCalendar('2030-01-01', '2030-01-31', 5).rows.length, 0);
});

await test('MCP get_earnings_calendar：离线个股模式 + 区间模式 + symbol 叠加区间，summary 自洽', async () => {
  assert.equal(toolsMod.TOOLS.length, 22);
  const def = toolsMod.TOOLS.find((t) => t.name === 'get_earnings_calendar');
  assert.ok(def && (!def.inputSchema.required || def.inputSchema.required.length === 0), 'symbol 应为可选');
  assert.equal(def.inputSchema.properties.limit.minimum, 1);
  assert.equal(def.inputSchema.properties.limit.maximum, 50);
  assert.equal(def.inputSchema.properties.limit.default, 10);
  const res = await toolsMod.callTool('get_earnings_calendar', { symbol: '贵州茅台', limit: 4 }, { offline: true });
  assert.ok(!res.isError, res.content[0].text.slice(0, 200));
  const j = JSON.parse(res.content[0].text);
  assert.equal(j.ok, true);
  assert.equal(j.mode, 'symbol');
  assert.equal(j.via, 'static');
  assert.equal(j.meta.stale, true);
  assert.equal(j.meta.dataset, 'earnings.calendar');
  assert.equal(j.symbol, 'sh600519');
  assert.equal(j.code, '600519');
  assert.equal(j.count, 4);
  assert.equal(j.rows[0].reportDate, '2026-09-30');
  assert.equal(j.rows[0].reportName, '2026年三季报');
  assert.equal(j.rows[0].appointDate, '2026-10-31');
  assert.equal(j.rows[0].published, true);
  assert.equal(j.summary.count, 4);
  assert.equal(j.summary.publishedCount, 4);
  assert.equal(j.summary.latestReportDate, '2026-09-30');
  assert.equal(j.summary.latestReportName, '2026年三季报');
  assert.equal(j.summary.nextAppointDate, null);
  const r2 = JSON.parse((await toolsMod.callTool('get_earnings_calendar', { from: '2026-04-01', to: '2026-05-01', limit: 5 }, { offline: true })).content[0].text);
  assert.equal(r2.mode, 'calendar');
  assert.equal(r2.from, '2026-04-01');
  assert.equal(r2.to, '2026-05-01');
  assert.ok(r2.count >= 1 && r2.count <= 5);
  assert.ok(r2.rows.every((r) => r.appointDate >= '2026-04-01' && r.appointDate <= '2026-05-01'));
  assert.equal(r2.summary.count, r2.count);
  const r3 = JSON.parse((await toolsMod.callTool('get_earnings_calendar', { symbol: 'sh600519', from: '2026-01-01', to: '2026-06-30', limit: 10 }, { offline: true })).content[0].text);
  assert.equal(r3.mode, 'calendar');
  assert.equal(r3.count, 2, '茅台 2026 上半年预约披露：一季报 04-25 + 2025 年报 04-17');
  assert.ok(r3.rows.every((r) => r.appointDate >= '2026-01-01' && r.appointDate <= '2026-06-30'));
  assert.ok(!/\bvolume\b/i.test(res.content[0].text), '财报日历结果不得出现交易活跃度字段');
  assert.ok(/不构成投资建议/.test(j.meta.license + j.meta.note));
});

await test('MCP get_earnings_calendar：非 A 股 / 坏日期 / from>to / 无快照标的给出可读错误', async () => {
  const aapl = await toolsMod.callTool('get_earnings_calendar', { symbol: 'AAPL' }, { offline: true });
  assert.equal(aapl.isError, true);
  assert.ok(aapl.content[0].text.includes('仅支持 A 股'));
  const bad = await toolsMod.callTool('get_earnings_calendar', { from: '2026/01/01' }, { offline: true });
  assert.equal(bad.isError, true);
  assert.ok(bad.content[0].text.includes('YYYY-MM-DD'));
  const rev = await toolsMod.callTool('get_earnings_calendar', { from: '2026-06-01', to: '2026-05-01' }, { offline: true });
  assert.equal(rev.isError, true);
  assert.ok(rev.content[0].text.includes('from 不能晚于 to'));
  const none = await toolsMod.callTool('get_earnings_calendar', { symbol: 'sh600000' }, { offline: true });
  assert.equal(none.isError, true);
  assert.ok(none.content[0].text.includes('静态快照'));
  const big = JSON.parse((await toolsMod.callTool('get_earnings_calendar', { symbol: 'sh600519', limit: 999 }, { offline: true })).content[0].text);
  assert.ok(big.count <= 8, 'limit 收敛后不应超过快照行数');
});

await test('契约同步：22 工具文档 / Skill / AGENTS / 包清单 / 采集脚本复用骨架', () => {
  const docs = read('docs/API.md');
  const readme = read('mcp/README.md');
  const skill = read('skills/openfinlens/SKILL.md');
  const agents = read('AGENTS.md');
  assert.ok(docs.includes('| `get_earnings_calendar` |') && docs.includes('earnings calendar（get_earnings_calendar）'));
  assert.ok(readme.includes('22 个工具') && readme.includes('`get_earnings_calendar`'));
  assert.ok(skill.includes('## MCP tools (22)') && skill.includes('### Earnings calendar (`get_earnings_calendar`)'));
  assert.ok(agents.includes('当前 MCP 工具 22 个') && agents.includes('get_earnings_calendar'));
  assert.ok(read('README.md').includes('22 个 MCP 工具'));
  assert.ok(read('docs/ARCHITECTURE.md').includes('22 个工具'));
  assert.ok(read('docs/TV-ROADMAP.md').includes('22 个工具'));
  const pkg = JSON.parse(read('mcp/package.json'));
  assert.ok(pkg.files.includes('earnings-snapshot.json'), 'mcp/package.json 未收录财报日历快照');
  assert.ok(collectSrc.includes('collectUniverse') && collectSrc.includes('fetchEarningsCalendar') && collectSrc.includes('earnings-snapshot.json'));
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
