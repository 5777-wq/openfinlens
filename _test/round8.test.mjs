/* round8.test.mjs —— Round 8：详情页「资金流」页签（轻量快照 data/moneyflow.json + 五页签 + 懒加载/空闲预取）（纯离线） */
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

const collectMod = await import(pathToFileURL(path.join(ROOT, '_scripts/collect-moneyflow.mjs')).href);
const mfSnap = JSON.parse(read('mcp/moneyflow-snapshot.json'));
const viewRaw = read('data/moneyflow.json');
const view = JSON.parse(viewRaw);
const appJs = read('apps/terminal/js/app.js');
const panelsCss = read('apps/terminal/css/ui/03-panels.css');

await test('compactMoneyFlow：每只保留最近 10 日 × 7 白名单字段，缺失保持 null', () => {
  const out = collectMod.compactMoneyFlow(mfSnap);
  assert.equal(out.schemaVersion, 1);
  assert.equal(out.days, 10);
  assert.equal(Object.keys(out.symbols).length, 28);
  const mt = out.symbols.sh600519;
  assert.ok(typeof mt.name === 'string' && mt.name.includes('贵州茅'), '缺少中文名（快照可能带 XD 除权前缀）：' + mt.name);
  assert.equal(mt.rows.length, 10);
  const keys = ['date', 'close', 'changePct', 'mainNet', 'mainPct', 'superLargeNet', 'largeNet'];
  assert.deepEqual(Object.keys(mt.rows[0]).sort(), keys.slice().sort(), '字段白名单与 7 列对齐');
  const srcRows = mfSnap.symbols.sh600519.rows;
  assert.equal(mt.rows[0].date, srcRows[srcRows.length - 10].date, '取的是最近 10 日（升序）');
  assert.equal(mt.rows[9].date, srcRows[srcRows.length - 1].date);
  for (const r of mt.rows) for (const k of keys) if (k !== 'date') assert.ok(r[k] === null || typeof r[k] === 'number', k + ' 类型非法');
  // 缺失值保持 null（不补 0）
  const dirty = collectMod.compactMoneyFlow({ symbols: { sh600000: { name: 'X', code: '600000', rows: [{ date: '2026-12-18', close: null, mainNet: undefined, mainPct: NaN }] } } });
  assert.equal(dirty.symbols.sh600000.rows[0].close, null);
  assert.equal(dirty.symbols.sh600000.rows[0].mainNet, null);
  assert.equal(dirty.symbols.sh600000.rows[0].mainPct, null);
  assert.deepEqual(collectMod.compactMoneyFlow({}).symbols, {});
});

await test('data/moneyflow.json：与 compactMoneyFlow 一致、体积受控（20~80KB）、合规 note', () => {
  assert.ok(existsSync(path.join(ROOT, 'data/moneyflow.json')), '缺少 data/moneyflow.json');
  assert.deepEqual(view.symbols, collectMod.compactMoneyFlow(mfSnap).symbols, '落盘视图与 compactMoneyFlow(mcp 快照) 不一致');
  assert.equal(view.schemaVersion, 1);
  assert.ok(/不构成投资建议/.test(view.note || ''));
  assert.ok(/不代表真实交易者身份/.test(view.note || ''));
  const bytes = statSync(path.join(ROOT, 'data/moneyflow.json')).size;
  assert.ok(bytes > 20 * 1024 && bytes < 80 * 1024, '资金流视图体积异常：' + bytes);
});

await test('详情页资金流页签接线：第五页签 + ensureMoneyFlow + 7 列渲染 + 竞态守卫 + 空闲预取', () => {
  assert.ok(appJs.includes("fetch('data/moneyflow.json', { cache: 'no-store' })"), 'ensureMoneyFlow 未拉取轻量视图');
  assert.ok(appJs.includes('moneyFlowCache') && appJs.includes('moneyFlowPromise'), '资金流视图需缓存与在飞去重');
  assert.ok(appJs.includes("[['moneyflow', '资金流']]"), 'financialBlockHTML 需加入「资金流」页签');
  assert.ok(appJs.includes("concat(['moneyflow'])"), '资金流面板需加入 data-finpane 列表');
  const fn = appJs.slice(appJs.indexOf('function finMoneyFlowPaneHTML'), appJs.indexOf('function financialBlockHTML'));
  assert.ok(fn.includes('主力净流入合计') && fn.includes('净流入 '), '缺少汇总行（区间合计与正负天数）');
  assert.ok(fn.includes('超大单净流入') && fn.includes('大单净流入') && fn.includes('主力净占比'), '缺少 7 列科目');
  assert.ok(fn.includes("rows.slice().reverse()"), '逐日表应按日期倒序展示（最新在上）');
  assert.ok(/n \/ 1e8\)\.toFixed\(2\) \+ ' 亿'/.test(fn), '金额需折亿展示');
  const sw = appJs.slice(appJs.indexOf('async function switchFinTab'), appJs.indexOf('let finTabsBound'));
  assert.ok(sw.includes("which === 'moneyflow' ? await ensureMoneyFlow() : await ensureFinStatements()"), '页签需按口径选择资金流/三表快照');
  assert.ok(sw.includes('finMoneyFlowPaneHTML(key, data)'), '资金流页签需走 finMoneyFlowPaneHTML');
  assert.ok(sw.includes('state.detail !== t') && sw.includes('host.isConnected'), '资金流加载沿用切标的/离页竞态守卫');
  assert.ok(appJs.includes('void ensureFinStatements(); void ensureMoneyFlow();'), '空闲预取需同时覆盖三表与资金流');
  assert.ok(!/\bvolume\b/i.test(fn), '资金流渲染不得出现交易活跃度字段');
});

await test('样式契约：资金流 7 列表最小宽、窄屏五页签 3+2 铺满', () => {
  assert.ok(/\.fin-flow-table\s*\{\s*min-width:\s*640px;\s*\}/.test(panelsCss), '桌面资金流表需最小宽度 640px');
  assert.ok(/\.fin-flow-sum\s*\{[^}]*color:\s*var\(--text-secondary\)/.test(panelsCss), '汇总行需次级文字色');
  assert.ok(/\.fin-tabs \.pill\s*\{[^}]*flex:\s*1 1 calc\(33\.333% - var\(--sp-4\)\)/.test(panelsCss), '窄屏五页签需 3+2 两行铺满');
  assert.ok(/\.fin-flow-table\s*\{\s*min-width:\s*560px;\s*\}/.test(panelsCss), '窄屏资金流表最小宽 560px + 首列 sticky');
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
