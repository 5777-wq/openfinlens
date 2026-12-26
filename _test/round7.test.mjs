/* round7.test.mjs —— Round 7：MCP get_money_flow（A 股个股资金流日线 + 静态快照离线回退）（纯离线） */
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
const snap = JSON.parse(read('mcp/moneyflow-snapshot.json'));

await test('parseMoneyFlowKlines：字段映射/空值→null/脏行剔除/按日期升序', () => {
  const lines = [
    '2026-12-18,-137194160.0,-98481.0,137292640.0,-148344848.0,11150688.0,-2.72,-0.00,2.72,-2.94,0.22,1516.44,2.02,0.00,0.00',
    'bad-line,1,2,3',
    '2026-12-17,,,,,,,,,,,1510.00,-1.5',
    '2026-13-99,1,2,3,4,5,6,7,8,9,10,11,12',
  ];
  const out = liveSrc.parseMoneyFlowKlines(lines, '测试', '600000');
  assert.equal(out.name, '测试');
  assert.deepEqual(out.rows.map((r) => r.date), ['2026-12-17', '2026-12-18']);
  const r = out.rows[1];
  assert.equal(r.mainNet, -137194160);
  assert.equal(r.smallNet, -98481);
  assert.equal(r.mediumNet, 137292640);
  assert.equal(r.largeNet, -148344848);
  assert.equal(r.superLargeNet, 11150688);
  assert.equal(r.mainPct, -2.72);
  assert.equal(r.superLargePct, 0.22);
  assert.equal(r.close, 1516.44);
  assert.equal(r.changePct, 2.02);
  const empty = out.rows[0];
  assert.equal(empty.mainNet, null);
  assert.equal(empty.mainPct, null);
  assert.equal(empty.close, 1510);
  assert.equal(empty.changePct, -1.5);
  assert.deepEqual(liveSrc.parseMoneyFlowKlines(null).rows, []);
});

await test('cnFlowTarget：沪 1. / 深北 0. 的 secid 归一，非 A 股返回 null', () => {
  assert.equal(liveSrc.cnFlowTarget('sh600519').secid, '1.600519');
  assert.equal(liveSrc.cnFlowTarget('600519').symbol, 'sh600519');
  assert.equal(liveSrc.cnFlowTarget('sz000001').secid, '0.000001');
  assert.equal(liveSrc.cnFlowTarget('300750').symbol, 'sz300750');
  assert.equal(liveSrc.cnFlowTarget('bj430047').secid, '0.430047');
  assert.equal(liveSrc.cnFlowTarget('AAPL'), null);
  assert.equal(liveSrc.cnFlowTarget('BTCUSDT'), null);
});

await test('mcp/moneyflow-snapshot.json：28 只 A 股 × 20 交易日、日期升序、字段合法、体积受控', () => {
  assert.ok(existsSync(path.join(ROOT, 'mcp/moneyflow-snapshot.json')), '缺少资金流快照');
  assert.ok(snap.generatedAt && !isNaN(Date.parse(snap.generatedAt)), 'generatedAt 非法');
  assert.equal(snap.periods, 20);
  const syms = Object.keys(snap.symbols);
  assert.equal(syms.length, 28);
  const rowKeys = ['date', 'close', 'changePct', 'mainNet', 'mainPct', 'superLargeNet', 'superLargePct', 'largeNet', 'largePct', 'mediumNet', 'mediumPct', 'smallNet', 'smallPct'];
  for (const sym of syms) {
    assert.match(sym, /^(sh|sz|bj)\d{6}$/);
    const e = snap.symbols[sym];
    assert.ok(e && typeof e.name === 'string' && e.name.length > 0, sym + ' 缺中文名');
    assert.ok(Array.isArray(e.rows) && e.rows.length === 20, sym + ' 行数不是 20');
    let prev = '';
    for (const r of e.rows) {
      assert.match(r.date, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(r.date > prev, sym + ' 日期未升序/重复');
      prev = r.date;
      for (const k of rowKeys) assert.ok(k in r, sym + ' 缺字段 ' + k);
      for (const k of rowKeys) if (k !== 'date') assert.ok(r[k] === null || typeof r[k] === 'number', sym + '.' + k + ' 类型非法');
      if (typeof r.mainNet === 'number') assert.ok(Math.abs(r.mainNet) < 1e12, sym + ' 主力净流入量级异常');
    }
  }
  const bytes = statSync(path.join(ROOT, 'mcp/moneyflow-snapshot.json')).size;
  assert.ok(bytes > 50 * 1024 && bytes < 260 * 1024, '资金流快照体积异常：' + bytes);
});

await test('staticMoneyFlow：按 days 截尾、未知/非 A 股返回 null', () => {
  const a = liveSrc.staticMoneyFlow('sh600519', 5);
  assert.equal(a.via, 'static');
  assert.equal(a.rows.length, 5);
  assert.equal(a.rows[4].date, snap.symbols.sh600519.rows[19].date, '取到的应是最近 5 日');
  assert.equal(a.rows[0].date, snap.symbols.sh600519.rows[15].date);
  assert.equal(liveSrc.staticMoneyFlow('sh600519', 999).rows.length, 20);
  assert.equal(liveSrc.staticMoneyFlow('sh600000', 5), null);
  assert.equal(liveSrc.staticMoneyFlow('AAPL', 5), null);
});

await test('MCP get_money_flow：离线回退静态快照 + 区间汇总自洽 + 合规口径', async () => {
  assert.equal(toolsMod.TOOLS.length, 23);
  const def = toolsMod.TOOLS.find((t) => t.name === 'get_money_flow');
  assert.ok(def && def.inputSchema.required.includes('symbol'));
  assert.equal(def.inputSchema.properties.days.minimum, 5);
  assert.equal(def.inputSchema.properties.days.maximum, 120);
  const res = await toolsMod.callTool('get_money_flow', { symbol: '贵州茅台', days: 5 }, { offline: true });
  assert.ok(!res.isError, res.content[0].text.slice(0, 200));
  const j = JSON.parse(res.content[0].text);
  assert.equal(j.ok, true);
  assert.equal(j.symbol, 'sh600519');
  assert.equal(j.market, 'cn');
  assert.equal(j.via, 'static');
  assert.equal(j.meta.stale, true);
  assert.equal(j.meta.dataset, 'money.flow');
  assert.equal(j.days, 5);
  assert.equal(j.count, 5);
  assert.equal(j.rows.length, 5);
  const sum = Math.round(j.rows.reduce((s, r) => s + (typeof r.mainNet === 'number' ? r.mainNet : 0), 0) * 100) / 100;
  assert.equal(j.summary.mainNetSum, sum);
  assert.equal(j.summary.mainNetSumYi, Math.round(sum / 1e8 * 100) / 100);
  assert.equal(j.summary.positiveDays + j.summary.negativeDays, 5);
  assert.equal(j.summary.latestDate, j.rows[4].date);
  assert.ok(j.summary.maxInflowDay && j.summary.maxOutflowDay);
  assert.ok(!/\bvolume\b/i.test(res.content[0].text), '资金流结果不得出现 volume 字段');
  assert.ok(/不构成投资建议/.test(j.meta.license + j.meta.note));
});

await test('MCP get_money_flow：非 A 股/未知标的/缺参 给出可读错误', async () => {
  const aapl = await toolsMod.callTool('get_money_flow', { symbol: 'AAPL' }, { offline: true });
  assert.equal(aapl.isError, true);
  assert.ok(aapl.content[0].text.includes('只支持 A 股'), aapl.content[0].text.slice(0, 160));
  const miss = await toolsMod.callTool('get_money_flow', {}, { offline: true });
  assert.equal(miss.isError, true);
  assert.ok(miss.content[0].text.includes('symbol'));
  const unknown = await toolsMod.callTool('get_money_flow', { symbol: 'sh600000', days: 5 }, { offline: true });
  assert.equal(unknown.isError, true);
  assert.ok(unknown.content[0].text.includes('静态快照'));
});

await test('契约同步：23 工具文档 / 采集脚本 / MCP 包清单', () => {
  const docs = read('docs/API.md');
  const readme = read('mcp/README.md');
  const skill = read('skills/openfinlens/SKILL.md');
  const agents = read('AGENTS.md');
  assert.ok(docs.includes('| `get_money_flow` |') && docs.includes('money flow（get_money_flow）'));
  assert.ok(readme.includes('23 个工具') && readme.includes('`get_money_flow`'));
  assert.ok(skill.includes('## MCP tools (23)') && skill.includes('### Money flow (`get_money_flow`)'));
  assert.ok(agents.includes('当前 MCP 工具 23 个') && agents.includes('get_money_flow'));
  assert.ok(read('README.md').includes('23 个 MCP 工具'));
  const pkg = JSON.parse(read('mcp/package.json'));
  assert.ok(pkg.files.includes('moneyflow-snapshot.json'), 'mcp/package.json 未收录资金流快照');
  assert.ok(read('_scripts/collect-moneyflow.mjs').includes('fetchMoneyFlow'));
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
