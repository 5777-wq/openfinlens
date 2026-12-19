/* round6.test.mjs —— Round 6：详情页财报三表页签（静态三表快照 + 懒加载 + 并行预取）（纯离线） */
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

const collectMod = await import(pathToFileURL(path.join(ROOT, '_scripts/collect-financials.mjs')).href);
const snapshot = JSON.parse(read('mcp/financials-snapshot.json'));
const stmtsRaw = read('data/financials-statements.json');
const stmts = JSON.parse(stmtsRaw);
const appJs = read('apps/terminal/js/app.js');
const panelsCss = read('apps/terminal/css/ui/03-panels.css');

await test('compactStatements：三表白名单 13/12/8 科目、28 只 × 4 期、缺失保持 null 不补 0', () => {
  const L = collectMod.STATEMENT_LINES;
  assert.ok(L && L.income && L.balance && L.cashflow, '缺少 STATEMENT_LINES');
  assert.equal(L.income.length, 13);
  assert.equal(L.balance.length, 12);
  assert.equal(L.cashflow.length, 8);
  const out = collectMod.compactStatements(snapshot);
  assert.equal(out.schemaVersion, 1);
  const syms = Object.keys(out.symbols);
  assert.equal(syms.length, Object.keys(snapshot.symbols).length, '有快照的标的都应有三表视图');
  const mt = out.symbols['sh600519'];
  assert.ok(mt, '缺少贵州茅台三表');
  assert.equal(mt.periods.length, 4);
  for (const which of ['income', 'balance', 'cashflow']) {
    for (const [field] of L[which]) {
      assert.ok(field in mt.periods[0][which], which + ' 缺字段 ' + field);
    }
  }
  const v = mt.periods[0].income.totalRevenue;
  assert.equal(typeof v, 'number');
  assert.ok(v > 1e11 && v < 1e12, '营业总收入量级应为元：' + v);
  // 缺失值必须为 null（不补 0、不补假值）
  for (const s of Object.values(out.symbols)) for (const p of s.periods) for (const w of ['income', 'balance', 'cashflow']) {
    for (const val of Object.values(p[w] || {})) assert.ok(val === null || typeof val === 'number', '值只能是 number 或 null');
  }
  // 空快照 → 空表，不抛错
  const empty = collectMod.compactStatements({});
  assert.deepEqual(Object.keys(empty.symbols), []);
});

await test('data/financials-statements.json：落盘快照与生成函数一致、体积受控（< 160KB）', () => {
  assert.ok(existsSync(path.join(ROOT, 'data/financials-statements.json')), '缺少 data/financials-statements.json');
  const fresh = collectMod.compactStatements(snapshot);
  assert.deepEqual(stmts.symbols, fresh.symbols, '落盘文件与 compactStatements(snapshot) 不一致（需重新生成）');
  assert.equal(stmts.schemaVersion, 1);
  assert.ok(stmts.note && stmts.note.includes('不构成投资建议'), '缺少合规口径 note');
  const bytes = statSync(path.join(ROOT, 'data/financials-statements.json')).size;
  assert.ok(bytes < 160 * 1024, '三表快照过大：' + bytes + ' bytes');
  assert.ok(bytes > 20 * 1024, '三表快照过小，疑似丢数据：' + bytes);
});

await test('前后端三表白名单一一对应（字段 / 中文名 / 单位双向无漂移）', () => {
  const appBlock = appJs.slice(appJs.indexOf('const FIN_STMT_LINES = {'), appJs.indexOf('const FIN_STMT_TITLE'));
  const parsed = { income: [], balance: [], cashflow: [] };
  for (const which of ['income', 'balance', 'cashflow']) {
    const seg = appBlock.slice(appBlock.indexOf(which + ': ['), which === 'income' ? appBlock.indexOf('balance: [') : which === 'balance' ? appBlock.indexOf('cashflow: [') : appBlock.length);
    const re = /\['([A-Za-z0-9]+)', '([^']+)', '([a-z]+)'\]/g;
    let m;
    while ((m = re.exec(seg))) parsed[which].push([m[1], m[2], m[3]]);
  }
  for (const which of ['income', 'balance', 'cashflow']) {
    assert.deepEqual(parsed[which], collectMod.STATEMENT_LINES[which], which + ' 前端白名单与采集脚本不一致');
  }
  assert.ok(appJs.includes("income: '利润表'") && appJs.includes("balance: '资产负债表'") && appJs.includes("cashflow: '现金流量表'"));
});

await test('详情页三表页签接线：懒加载 + 竞态守卫 + 页面委托 + 并行预取', () => {
  assert.ok(appJs.includes("fetch('data/financials-statements.json'"), 'ensureFinStatements 未拉取三表快照');
  assert.ok(appJs.includes('finStmtsCache') && appJs.includes('finStmtsPromise'), '三表快照需内存缓存与在飞去重');
  assert.ok(appJs.includes("data-fintab=\"' + k"), 'financialBlockHTML 未渲染 data-fintab 页签');
  assert.ok(appJs.includes("data-finpane=\"' + k"), 'financialBlockHTML 未渲染 data-finpane 面板');
  assert.ok(appJs.includes("['kpi', '关键指标']"), '缺少默认「关键指标」页签');
  const sw = appJs.slice(appJs.indexOf('async function switchFinTab'), appJs.indexOf('let finTabsBound'));
  assert.ok(sw.includes('aria-selected'), '切换页签未同步 aria-selected');
  assert.ok(sw.includes("p.hidden = p.getAttribute('data-finpane') !== which"), '切换页签未同步面板显隐');
  assert.ok(sw.includes('state.detail !== t'), '三表加载缺少切标的竞态守卫');
  assert.ok(sw.includes('host.isConnected'), '三表加载缺少离开详情守卫');
  assert.ok(sw.includes("getAttribute('data-ready') === '1'"), '已加载的三表页签不应重复拉取');
  assert.ok(appJs.includes('aria-controls="finpane-'), '页签需 aria-controls 指向对应面板');
  assert.ok(appJs.includes('aria-labelledby="fintab-'), '面板需 aria-labelledby 回指页签');
  assert.ok(sw.includes("setAttribute('tabindex', on ? '0' : '-1')"), '页签需 roving tabindex');
  const bind = appJs.slice(appJs.indexOf('function bindFinTabs'), appJs.indexOf('async function loadDetailFinancials'));
  assert.ok(bind.includes("getElementById('view-detail')") && bind.includes("closest('[data-fintab]')"), '需在 #view-detail 上做页签事件委托');
  assert.ok(appJs.includes('bindFinTabs();'), 'loadDetailFinancials 未调用 bindFinTabs');
  assert.ok(appJs.includes('requestIdleCallback') && appJs.includes('void ensureFinStatements();'), '财报 KPI 渲染后需空闲预取三表快照（页签点击近即时）');
  const od = appJs.slice(appJs.indexOf('async function openDetail'), appJs.indexOf('async function refreshDetailQuote'));
  assert.ok(/if \(finKeyOf\(target\) && !finViewCache\) void ensureFinView\(\);/.test(od), 'openDetail 需在报价/K线并行前预取财报快照');
  // 搜索直达详情的 A 股目标 symbol 是 EM:<mkt>.<code> 形态：财报键必须能归一，否则搜「茅台」进详情看不到财报摘要
  const fk = appJs.slice(appJs.indexOf('function finKeyOf'), appJs.indexOf('async function loadDetailFinancials'));
  assert.ok(fk.includes('em:([01])'), 'finKeyOf 必须识别 EM:1.600519 / EM:0.000001');
  assert.ok(fk.includes("(m[1] === '1' ? 'sh' : 'sz')"), 'EM 市场码 1→sh / 0→sz 映射缺失');
  assert.ok(appJs.includes('const key = finKeyOf(t);'), 'loadDetailFinancials/switchFinTab 需用 finKeyOf');
  assert.ok(!/const key = String\(\(t && t\.symbol\) \|\| ''\)\.toLowerCase\(\);/.test(appJs), 'switchFinTab 仍用旧 symbol 直取（EM: 形态会失配）');
  assert.ok(od.indexOf('void ensureFinView()') < od.indexOf('await Promise.allSettled(['), '预取必须早于 Promise.allSettled');
});

await test('样式契约：页签方钮选中态 / 面板 hidden / 三表 sticky 首列与窄屏四等分', () => {
  assert.ok(/\.fin-tabs \.pill\s*\{[^}]*border:\s*1px solid var\(--border\)/.test(panelsCss), '页签缺描边按钮基线');
  assert.ok(/\.fin-tabs \.pill\.active\s*\{[^}]*border-color:\s*var\(--accent-signature\)/.test(panelsCss), '页签选中态需强调色描边');
  assert.ok(/\.fin-pane\[hidden\]\s*\{\s*display:\s*none;\s*\}/.test(panelsCss), '面板 hidden 必须显式 display:none');
  assert.ok(/\.fin-table\s*\{[^}]*border-collapse:\s*separate/.test(panelsCss), '三表 sticky 首列需要 separate 边框模型');
  assert.ok(/\.fin-table tbody th\s*\{[^}]*position:\s*sticky;\s*left:\s*0/.test(panelsCss), '三表首列需冻结');
  assert.ok(/\.fin-tabs \.pill\s*\{[^}]*flex:\s*1 1 calc\(33\.333% - var\(--sp-4\)\)/.test(panelsCss), '窄屏页签需 3+2 两行铺满（Round 8 五页签）');
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
