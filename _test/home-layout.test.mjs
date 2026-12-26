#!/usr/bin/env node
/* home-layout.test.mjs —— 首页 DIY 小组件引擎 + 中美高频宏观解析 + 多实例地图 API（纯离线） */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', 'apps', 'terminal');
let pass = 0, fail = 0;
const test = (name, fn) => {
  try { fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + e.message); }
};

const ctx = vm.createContext({
  console, Math, Date, JSON, Number, String, Array, Object, Boolean, Set, Map,
  isNaN, parseInt, parseFloat, Infinity, isFinite, RegExp, encodeURIComponent,
  fetch: () => Promise.reject(new Error('offline')),
  matchMedia: () => ({ matches: false }),
});
ctx.window = ctx;
ctx.globalThis = ctx;
ctx.U = {
  escapeHTML: (s) => String(s == null ? '' : s),
  fetchJSONP: () => Promise.reject(new Error('offline')),
  request: () => Promise.reject(new Error('offline')),
  num: (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v)),
  Cache: { set() {}, raw: () => null },
};
ctx.SourceState = { ok() {}, fail() {}, get: () => null };
vm.runInContext(readFileSync(path.join(ROOT, 'js/home-layout.js'), 'utf8'), ctx, { filename: 'home-layout.js' });
vm.runInContext(readFileSync(path.join(ROOT, 'js/sources/macro-cn-us.js'), 'utf8'), ctx, { filename: 'macro-cn-us.js' });
vm.runInContext(readFileSync(path.join(ROOT, 'js/worldmap.js'), 'utf8'), ctx, { filename: 'worldmap.js' });
vm.runInContext(readFileSync(path.join(ROOT, 'js/sources/news.js'), 'utf8'), ctx, { filename: 'news.js' });

const HL = ctx.HomeLayout;
const ML = ctx.MacroLiveSource;
const WM = ctx.WorldMapView;
const NS = ctx.NewsSource;

test('HomeLayout：默认预设为事件流指挥台，且 4 套预设全部合法', () => {
  assert.equal(HL.DEFAULT_PRESET, 'event-flow');
  assert.equal(HL.PRESETS.length, 4);
  const defIds = new Set(HL.WIDGET_DEFS.map((d) => d.id));
  assert.equal(defIds.size, 10);
  for (const p of HL.PRESETS) {
    const n = HL.normalize(HL.presetConfig(p.key));
    assert.equal(n.preset, p.key);
    assert.equal(n.items.length, 10, p.key + ' 须涵盖全部 10 个小组件');
    assert.ok(n.items.some((x) => x.on), p.key + ' 至少开启 1 个小组件');
    n.items.forEach((it) => {
      assert.ok(defIds.has(it.id));
      assert.ok(HL.COL_CHOICES.includes(it.col));
      assert.ok(it.col >= HL.defOf(it.id).minCol);
    });
  }
});

test('HomeLayout：禁止隐藏最后一个启用的小组件', () => {
  let cfg = { preset: 'custom', items: HL.WIDGET_DEFS.map((d, i) => ({ id: d.id, on: i === 0, col: d.defaultCol })) };
  const after = HL.toggle(cfg, HL.WIDGET_DEFS[0].id);
  assert.equal(after.items[0].on, true, '最后一个启用项不可隐藏');
});

test('HomeLayout：setCol 尊重 minCol、move/reorder 调整顺序并标 custom', () => {
  const base = HL.presetConfig('event-flow');
  const clamped = HL.setCol(base, 'worldmap', 4);
  assert.equal(clamped.items.find((x) => x.id === 'worldmap').col, 6, 'worldmap 最小宽度为 6');
  assert.equal(clamped.preset, 'custom');

  const moved = HL.move(base, 'news', -1);
  assert.equal(moved.items[0].id, 'news');
  assert.equal(moved.items[1].id, 'worldmap');

  const drag = HL.reorder(base, 'macro-stress', 'worldmap');
  assert.equal(drag.items[0].id, 'macro-stress');
  assert.equal(drag.preset, 'custom');
});

test('HomeLayout：导入导出往返一致且拒绝脏 JSON', () => {
  const cfg = HL.presetConfig('price-action');
  const str = HL.exportJson(cfg);
  const back = HL.parseImport(str);
  assert.ok(back);
  assert.equal(back.preset, 'price-action');
  assert.deepEqual(back.items.map((x) => x.id), cfg.items.map((x) => x.id));
  assert.equal(HL.parseImport('{bad json'), null);
  assert.equal(HL.parseImport('{"items":[{"id":"nope","on":true}]}'), null);
  const allOff = HL.normalize({ preset: 'custom', items: [{ id: 'news', on: false, col: 4 }] });
  assert.ok(allOff.items.some((x) => x.on), '全关脏配置应回落默认预设');
});

test('MacroLiveSource：parseCnPayload 解析 6 项中国月度/季度指标', () => {
  const cn = ML.parseCnPayload({
    cpi: [{ TIME: '2026年11月份', NATIONAL_SAME: 0.6 }, { TIME: '2026年10月份', NATIONAL_SAME: 0.4 }],
    ppi: [{ TIME: '2026年11月份', BASE_SAME: -1.2 }],
    pmi: [{ TIME: '2026年11月份', MAKE_INDEX: 49.4 }],
    lpr: [{ TRADE_DATE: '2026-12-21 00:00:00', LPR1Y: 3.0, LPR5Y: 3.5 }],
    m2: [{ TIME: '2026年11月份', BASIC_CURRENCY_SAME: 7.1 }],
    gdp: [{ TIME: '2026年第1-3季度', SUM_SAME: 4.6 }],
  });
  assert.equal(cn.length, 6);
  assert.equal(cn.find((x) => x.id === 'cn-lpr').text, '3.00% / 3.50%');
  assert.equal(cn.find((x) => x.id === 'cn-cpi').prev, 0.4);
  assert.equal(cn.find((x) => x.id === 'cn-pmi').series.length, 1);
});

test('MacroLiveSource：parseUsPayload 组装目标利率区间与未公布日程', () => {
  const res = ML.parseUsPayload([
    { INDICATOR_ID: 'EMG00358536', REPORT_DATE_CH: '2026年12月', PUBLISH_DATE: '2026-12-10 00:00:00', VALUE: 4, PRE_VALUE: 3.75 },
    { INDICATOR_ID: 'EMG00342250', REPORT_DATE_CH: '2026年12月', PUBLISH_DATE: '2026-12-10 00:00:00', VALUE: 4.25, PRE_VALUE: 4 },
    { INDICATOR_ID: 'EMG00000733', REPORT_DATE_CH: '2026年11月', PUBLISH_DATE: '2026-12-10 00:00:00', VALUE: 2.7, PRE_VALUE: 2.6 },
    { INDICATOR_ID: 'EMG00152118', REPORT_DATE_CH: '2026年11月', PUBLISH_DATE: '2026-12-04 00:00:00', VALUE: 180, PRE_VALUE: 150 },
    { INDICATOR_ID: 'EMG00342250', REPORT_DATE_CH: '2027年01月', PUBLISH_DATE: '2027-01-28 00:00:00', VALUE: null, PRE_VALUE: 4.25 },
    { INDICATOR_ID: 'EMG00358536', REPORT_DATE_CH: '2027年01月', PUBLISH_DATE: '2027-01-28 00:00:00', VALUE: null, PRE_VALUE: 4 },
    { INDICATOR_ID: 'EMG00000733', REPORT_DATE_CH: '2026年12月', PUBLISH_DATE: '2027-01-13 00:00:00', VALUE: null, PRE_VALUE: 2.7 },
  ], '2026-12-26');
  assert.equal(res.items.find((x) => x.id === 'us-fed').text, '4.00%–4.25%');
  assert.equal(res.items.find((x) => x.id === 'EMG00152118').text, '+180千');
  assert.equal(res.calendar.length, 2, '上下限同日公布应合并为一条 FOMC 日程');
  assert.equal(res.calendar[0].publishDate, '2027-01-13');
  assert.equal(res.calendar[1].label, 'FOMC 联邦基金利率决议');
});

test('WorldMapView 支持 createInstance 多实例隔离与 setHubs / retheme API', () => {
  assert.equal(typeof WM.createInstance, 'function');
  assert.equal(typeof WM.setHubs, 'function');
  assert.equal(typeof WM.retheme, 'function');
  const i1 = WM.createInstance();
  const i2 = WM.createInstance();
  assert.notEqual(i1, i2);
  i1.setLayerVisible('hubs', false);
  assert.equal(i1.layerState().hubs, false);
  assert.equal(i2.layerState().hubs, true, '两个地图实例图层状态必须互不干扰');
});

test('WorldMapView.geo.selectVisibleHubs：窄屏仅显示 3 核心中心且归零偏移', () => {
  const hubs = [
    { label: '纽约', core: true, ox: 0, oy: -4 },
    { label: '伦敦', core: true, ox: -22, oy: -12 },
    { label: '法兰克福', ox: 34, oy: 18 },
    { label: '孟买', ox: 0, oy: 24 },
    { label: '上海', core: true, ox: -20, oy: -14 },
    { label: '香港', ox: -10, oy: 26 },
    { label: '东京', ox: 30, oy: -6 },
  ];
  assert.equal(WM.geo.selectVisibleHubs(hubs, 900).length, 7);
  const mobile = WM.geo.selectVisibleHubs(hubs, 356);
  assert.deepEqual(mobile.map((h) => h.label), ['纽约', '伦敦', '上海']);
  assert.ok(mobile.every((h) => h.ox === 0 && h.oy === 0));
});

test('NewsSource：六大极速源解析、重要标亮与跨源优先级去重', () => {
  const j10 = NS.parseJin10([
    { id: '1', type: 0, important: 1, time: '2026-12-26 14:30:00', data: { content: '<b>【央行释放流动性】</b>金十数据12月26日讯，正文内容' } },
    { id: '2', type: 0, important: 0, time: '2026-12-26 14:29:00', data: { content: 'English only flash', lock: false } },
    { id: '3', type: 0, important: 0, time: '2026-12-26 14:28:00', data: { content: 'VIP专享快讯，解锁直达', lock: true } },
  ], true);
  assert.equal(j10.length, 1);
  assert.equal(j10[0].title, '央行释放流动性');
  assert.equal(j10[0].important, true);
  assert.equal(j10[0].feedLabel, '金十');

  const cls = NS.parseCls({ data: { roll_data: [
    { id: 10, ctime: 1798267000, type: -1, is_ad: 0, level: 'A', title: '半导体板块走强', content: '【半导体板块走强】财联社电报正文' },
    { id: 11, ctime: 1798266900, type: -1, is_ad: 1, title: '广告', content: '广告' },
  ] } });
  assert.equal(cls.length, 1);
  assert.equal(cls[0].summary, '财联社电报正文');
  assert.equal(cls[0].important, true);

  const wscn = NS.parseWscn({ data: { items: [{ id: 20, display_time: 1798267000, score: 2, title: '见闻快讯', content_text: '见闻内容' }] } });
  assert.equal(wscn[0].important, true);
  assert.equal(wscn[0].feedLabel, '见闻');

  const glh = NS.parseGelonghui({ result: [{ id: 30, createTimestamp: 1798267000, level: 1, title: '格隆汇快讯', content: '内容' }] });
  assert.equal(glh[0].important, true);
  assert.equal(glh[0].feedLabel, '格隆汇');

  const em724 = NS.parseEm724({ data: { fastNewsList: [{ code: '40', showTime: '2026-12-26 14:30:00', title: '东财快讯', summary: '【东财快讯】东财正文' }] } });
  assert.equal(em724[0].summary, '东财正文');
  assert.equal(em724[0].feedLabel, '东财');

  const sina724 = NS.parseSina724({ result: { data: { feed: { list: [{ id: 50, create_time: '2026-12-26 14:30:00', rich_text: '【新浪直播】直播正文', tag: [{ name: '焦点' }] }] } } } });
  assert.equal(sina724[0].title, '新浪直播');
  assert.equal(sina724[0].important, true);

  const deduped = NS.dedupe([
    { id: 'em:1', title: '【央行释放流动性】', time: j10[0].time + 1000, feed: 'em724', feedLabel: '东财', important: false },
    j10[0],
  ]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].feed, 'jin10', '高优先级金十应保留');
  assert.equal(deduped[0].important, true);

  const aliasDeduped = NS.dedupe([
    { id: 'em:2', title: '英伟达开源新AI智能体 可将代码转化为可编辑的3D场景', time: j10[0].time + 1000, feed: 'em724', feedLabel: '东财', important: false },
    { id: 'jin10:2', title: 'Nvidia开源新AI智能体 可将代码转化为可编辑的3D场景', time: j10[0].time, feed: 'jin10', feedLabel: '金十', important: true },
  ]);
  assert.equal(aliasDeduped.length, 1, 'Nvidia 与 英伟达 同新闻应按别名归一去重');
  assert.equal(aliasDeduped[0].feed, 'jin10');
});

test('NewsSource：多标签识别、自选匹配、词边界、加密开关与个人新闻流过滤', () => {
  const wl = [{ symbol: 'usNVDA', code: 'NVDA', name: '英伟达' }];
  const it1 = { id: 'a1', feed: 'jin10', important: true, title: '美联储主席暗示降息，英伟达算力需求延续', summary: 'AI 服务器订单高增' };
  const it2 = { id: 'a2', feed: 'sina', important: false, title: '2026贺岁档总票房破16亿', summary: '天气寒潮不影响观影' };
  const it3 = { id: 'a3', feed: 'cls', important: false, title: 'TAIWAN 地区半导体产线跟踪', summary: '比特币高位震荡' };

  const t1 = NS.tagsOf(it1, { watchlist: wl, customTags: ['服务器'], cryptoOn: true });
  assert.ok(t1.some((x) => x.id === 'watch'), '应命中自选相关');
  assert.ok(t1.some((x) => x.id === 'macro'), '应命中宏观央行');
  assert.ok(t1.some((x) => x.id === 'ai'), '应命中AI算力');
  assert.ok(t1.some((x) => x.id === 'custom:服务器' && x.custom), '应命中自定义标签');

  const t3NoCrypto = NS.tagsOf(it3, { watchlist: wl, cryptoOn: false });
  assert.ok(!t3NoCrypto.some((x) => x.id === 'ai'), 'AI 不应误命中 TAIWAN');
  assert.ok(!t3NoCrypto.some((x) => x.id === 'crypto'), 'cryptoOn=false 时不出加密标签');
  assert.ok(t3NoCrypto.some((x) => x.id === 'semicon'), '应命中半导体');

  const dirty = NS.normalizePrefs({ mode: 'my', tags: ['macro', 'nope'], customTags: ['服务器', ' 服务器 ', ''], sources: ['jin10', 'bad'], mutes: ['票房'], onlyImportant: 1 });
  assert.deepEqual([...dirty.tags], ['macro']);
  assert.deepEqual([...dirty.customTags], ['服务器']);
  assert.deepEqual([...dirty.sources], ['jin10']);
  assert.equal(dirty.onlyImportant, true);
  assert.equal(NS.hasActiveMyRules(dirty), true);
  assert.equal(NS.hasActiveMyRules({ mode: 'my', tags: [], customTags: [], sources: [], mutes: [], onlyImportant: false }), false);

  const list = [it1, it2, it3];
  const r1 = NS.filterList(list, { mode: 'my', tags: ['macro'], customTags: [], sources: ['jin10', 'cls'], mutes: ['票房'], onlyImportant: true }, { watchlist: wl, cryptoOn: true });
  assert.deepEqual([...r1.map((x) => x.id)], ['a1']);

  const r2 = NS.filterList(list, { mode: 'my', tags: ['watch', 'semicon'], customTags: [], sources: [], mutes: ['寒潮'], onlyImportant: false }, { watchlist: wl, cryptoOn: false });
  assert.deepEqual([...r2.map((x) => x.id)], ['a1'], 'cryptoOn=false 应过滤含比特币条目');

  const r3 = NS.filterList(list, { mode: 'all', tags: [], customTags: [], sources: [], mutes: [], onlyImportant: false }, { watchlist: wl, cryptoOn: true, activeTag: 'semicon' });
  assert.deepEqual([...r3.map((x) => x.id)], ['a3'], '临时 Tag 聚焦应只留命中项');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
