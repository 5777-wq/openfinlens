/* round10.test.mjs —— Round 10：详情页「最新公告」区块（data/announcements.json 轻量视图 + 懒加载）+ 采集脚本骨架抽取（纯离线） */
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

const collectAnn = await import(pathToFileURL(path.join(ROOT, '_scripts/collect-announcements.mjs')).href);
const collectMf = await import(pathToFileURL(path.join(ROOT, '_scripts/collect-moneyflow.mjs')).href);
const lib = await import(pathToFileURL(path.join(ROOT, '_scripts/lib/collect-universe.mjs')).href);
const annSnap = JSON.parse(read('mcp/announcements-snapshot.json'));
const view = JSON.parse(read('data/announcements.json'));
const appJs = read('apps/terminal/js/app.js');
const panelsCss = read('apps/terminal/css/ui/03-panels.css');

await test('compactAnnouncements：每只最近 6 条 × 3 白名单字段，脏值归一 null/空串', () => {
  const out = collectAnn.compactAnnouncements(annSnap);
  assert.equal(out.schemaVersion, 1);
  assert.equal(out.limit, 6);
  assert.equal(Object.keys(out.symbols).length, 28);
  const mt = out.symbols.sh600519;
  assert.equal(mt.name, '贵州茅台');
  assert.equal(mt.rows.length, 6);
  assert.deepEqual(Object.keys(mt.rows[0]).sort(), ['noticeDate', 'title', 'type']);
  assert.deepEqual(mt.rows, annSnap.symbols.sh600519.rows.slice(0, 6));
  const dirty = collectAnn.compactAnnouncements({ symbols: { sh600000: { name: 'X', code: '600000', rows: [{ noticeDate: 123, title: null, type: 5 }, { noticeDate: '2026-12-01', title: '正常标题', type: '其他' }] } } });
  assert.equal(dirty.symbols.sh600000.rows[0].noticeDate, null);
  assert.equal(dirty.symbols.sh600000.rows[0].title, '');
  assert.equal(dirty.symbols.sh600000.rows[0].type, '');
  assert.deepEqual(collectAnn.compactAnnouncements({}).symbols, {});
  assert.equal(collectAnn.compactAnnouncements({ symbols: { sh600000: { rows: [] } } }).symbols.sh600000, undefined, '空行标的不占键');
  assert.equal(collectAnn.compactAnnouncements(annSnap, 999).limit, 10, 'limit 收敛到快照上限 10');
});

await test('data/announcements.json：与 compactAnnouncements(mcp 快照) 一致、体积受控、合规 note', () => {
  assert.ok(existsSync(path.join(ROOT, 'data/announcements.json')), '缺少 data/announcements.json');
  assert.deepEqual(view.symbols, collectAnn.compactAnnouncements(annSnap).symbols, '落盘视图与 compactAnnouncements 不一致');
  assert.equal(view.schemaVersion, 1);
  assert.equal(view.limit, 6);
  assert.ok(/不构成投资建议/.test(view.note || ''));
  const bytes = statSync(path.join(ROOT, 'data/announcements.json')).size;
  assert.ok(bytes > 12 * 1024 && bytes < 60 * 1024, '公告视图体积异常：' + bytes);
});

await test('详情页公告区块接线：ensureAnnView + announcementBlockHTML + 两处骨架 + 竞态守卫 + 仅 A 股', () => {
  assert.ok(appJs.includes("fetch('data/announcements.json', { cache: 'no-store' })"), 'ensureAnnView 未拉取轻量视图');
  assert.ok(appJs.includes('annViewCache') && appJs.includes('annViewPromise'), '公告视图需缓存与在飞去重');
  const fn = appJs.slice(appJs.indexOf('function announcementBlockHTML'), appJs.indexOf('async function loadDetailAnnouncements'));
  assert.ok(fn.includes('最新公告 · 「') && fn.includes('公开披露标题索引 · 只陈述事实'), '公告区块标题/副标题缺失');
  assert.ok(fn.includes('ann-date') && fn.includes('ann-type') && fn.includes('ann-title'), '三列元素类名缺失');
  assert.equal(appJs.split('<div id="detailVal"></div><div id="detailAnn"></div>').length - 1, 2, '两处详情骨架（正常/日K不足）都要挂 #detailAnn（位于财报与估值之后）');
  const ld = appJs.slice(appJs.indexOf('async function loadDetailAnnouncements'), appJs.indexOf('async function loadDetailAnnouncements') + 1400);
  assert.ok(ld.includes('const key = finKeyOf(t)') && ld.includes('if (!key) return;'), '公告区块仅 A 股且复用 finKeyOf（EM 搜索直达）');
  assert.ok(ld.includes('state.detail !== t') && ld.includes('host.isConnected'), '需换标的/离页竞态守卫');
  assert.ok(appJs.includes('void loadDetailAnnouncements(t);'), '财报渲染流程需触达公告加载');
  assert.ok(appJs.includes('if (finKeyOf(target) && !annViewCache) void ensureAnnView();'), 'openDetail 需与报价/K线并行预取公告视图');
  assert.ok(!/\bvolume\b/i.test(fn), '公告区块不得出现交易活跃度字段');
});

await test('样式契约：公告区块桌面三列定宽 / 窄屏两行 grid-areas / 标题换行兜底', () => {
  assert.ok(/\.ann-block\s*\{\s*margin-top:\s*var\(--sp-24\);\s*\}/.test(panelsCss), '公告区块与上方财报区块间距 24');
  assert.ok(/\.ann-row\s*\{[^}]*grid-template-columns:\s*92px 104px minmax\(0, 1fr\)/.test(panelsCss), '桌面三列定宽（日期/分类/标题）');
  assert.ok(/\.ann-title\s*\{[^}]*text-wrap:\s*pretty;[^}]*overflow-wrap:\s*anywhere/.test(panelsCss), '标题需 pretty 换行 + 长串兜底');
  assert.ok(/\.ann-row\s*\{[^}]*grid-template-areas:\s*"date type"\s*"title title"/.test(panelsCss), '窄屏两行：日期+分类 / 标题独占');
  assert.ok(/\.ann-date\s*\{[^}]*grid-area:\s*date/.test(panelsCss) && /\.ann-title\s*\{[^}]*grid-area:\s*title/.test(panelsCss), '窄屏 grid-area 绑定缺失');
});

await test('精简：采集骨架抽取 _scripts/lib/collect-universe.mjs，两个采集脚本不再重复 fetchOne/worker', () => {
  assert.ok(existsSync(path.join(ROOT, '_scripts/lib/collect-universe.mjs')), '缺少共用采集骨架');
  assert.equal(typeof lib.collectUniverse, 'function');
  assert.equal(typeof lib.universeAShares, 'function');
  const shares = lib.universeAShares(path.join(ROOT, 'api/v1/universe.json'));
  assert.equal(shares.length, 28);
  for (const [name, src] of [['moneyflow', read('_scripts/collect-moneyflow.mjs')], ['announcements', read('_scripts/collect-announcements.mjs')]]) {
    assert.ok(src.includes("from './lib/collect-universe.mjs'"), name + ' 未复用采集骨架');
    assert.ok(!src.includes('async function fetchOne'), name + ' 仍保留重复 fetchOne');
    assert.ok(!src.includes('async function worker'), name + ' 仍保留重复 worker');
    assert.ok(src.includes('isMain'), name + ' 缺主流程守卫（import 不应触发采集）');
  }
  assert.equal(typeof collectMf.compactMoneyFlow, 'function');
  assert.equal(typeof collectAnn.compactAnnouncements, 'function');
});

await test('发版版本：20261218m / ofl-v20（index/desktop/sw 三处一致；Round 10–14 同一发版）', () => {
  for (const f of ['index.html', 'desktop.html']) {
    const h = read('apps/terminal/' + f);
    assert.ok(h.includes('20261218m'), f + ' 未 bump 到 20261218m');
    assert.ok(!h.includes('20261218l'), f + ' 仍有旧版本 l');
  }
  const sw = read('apps/terminal/sw.js');
  assert.ok(sw.includes("const CACHE = 'ofl-v20';") && sw.includes('20261218m'), 'sw.js 需 bump 到 ofl-v20 并注明 20261218m');
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
