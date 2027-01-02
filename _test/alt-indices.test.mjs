#!/usr/bin/env node
/* alt-indices.test.mjs —— 另类、地缘、情绪、衰退信用与实物周期领先风向标专项单测（纯离线，零外网） */

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const collector = await import(pathToFileURL(path.join(ROOT, '_scripts/collect-alt-indices.mjs')).href);
const toolsMod = await import(pathToFileURL(path.join(ROOT, 'mcp/lib/tools.mjs')).href);

let pass = 0;
let fail = 0;
async function test(name, fn) {
  try {
    await fn();
    pass++;
    console.log('✓ ' + name);
  } catch (e) {
    fail++;
    console.error('✗ ' + name + '\n   ' + (e && e.message ? e.message : e));
  }
}

await test('parsePizzintDashboard：200 正常结构解析与非法/402 诚实降级', () => {
  const live = collector.parsePizzintDashboard({
    doughcon: 2,
    index: 78.4,
    active_spikes: 3,
    updated_at: '2027-01-02T12:00:00Z',
    places: [
      { name: 'Dominos Arlington', current_popularity: 92, usual_popularity: 40 },
      { name: 'Pizza Hut Pentagon', current_popularity: 50, usual_popularity: 50 },
    ],
  }, '2027-01-02T12:05:00Z');
  assert.equal(live.status, 'live');
  assert.equal(live.doughcon, 2);
  assert.equal(live.index, 78.4);
  assert.equal(live.activeSpikes, 3);
  assert.equal(live.venues.length, 2);
  assert.equal(live.venues[0].ratio, 2.3);
  assert.equal(live.venues[0].isSpike, true);
  assert.equal(live.venues[1].isSpike, false);

  assert.equal(collector.parsePizzintDashboard({ error: { code: '402' } }), null);
  assert.equal(collector.parsePizzintDashboard({}), null);
  const unavail = collector.unavailablePizzint(402, 'HTTP 402', '2027-01-02T12:05:00Z');
  assert.equal(unavail.status, 'unavailable');
  assert.equal(unavail.doughcon, null);
  assert.equal(unavail.httpStatus, 402);
  assert.equal(unavail.stale, true);
});

await test('parseCnnFearGreed / parseCryptoFearGreed / parseDeribitDvol 解析准确', () => {
  const cnn = collector.parseCnnFearGreed({
    fear_and_greed: { score: 40.68, rating: 'fear', timestamp: '2027-01-01T01:00:00+00:00', previous_close: 41.2, previous_1_week: 52.4, previous_1_month: 32.5, previous_1_year: 43.3 },
    market_momentum_sp500: { score: 13.6, rating: 'extreme fear' },
    stock_price_strength: { score: 45, rating: 'fear' },
    stock_price_breadth: { score: 71.2, rating: 'greed' },
    put_call_options: { score: 47.8, rating: 'neutral' },
    market_volatility_vix: { score: 50, rating: 'neutral' },
    junk_bond_demand: { score: 16.2, rating: 'extreme fear' },
    safe_haven_demand: { score: 41, rating: 'fear' },
  });
  assert.equal(cnn.score, 40.7);
  assert.equal(cnn.ratingZh, '恐慌');
  assert.equal(cnn.subIndicators.length, 7);

  const cf = collector.parseCryptoFearGreed({
    data: [
      { value: '12', value_classification: 'Extreme Fear', timestamp: '1798848000' },
      { value: '19', value_classification: 'Extreme Fear', timestamp: '1798761600' },
    ],
  });
  assert.equal(cf.score, 12);
  assert.equal(cf.ratingZh, '极度恐慌');
  assert.equal(cf.delta, -7);
  assert.equal(cf.history.length, 2);

  const dvol = collector.parseDeribitDvol({
    result: {
      data: [
        [1798722000000, 58, 59, 57, 58.5],
        [1798808400000, 60, 63, 59, 62.25],
      ],
    },
  });
  assert.equal(dvol.value, 62.25);
  assert.equal(dvol.delta24h, 3.75);
});

await test('parseFredCsv / computeBuffettFromFred / parseWikiPageviews / parseBigMacCsv', () => {
  const fred = collector.parseFredCsv('observation_date,SAHMREALTIME\n2026-09-01,0.00\n2026-10-01,.\n2026-11-01,-0.03\n', 10);
  assert.equal(fred.latest.date, '2026-11-01');
  assert.equal(fred.latest.value, -0.03);
  assert.equal(fred.prev.value, 0);

  const eq = { latest: { date: '2026-07-01', value: 84181482 }, prev: { date: '2026-04-01', value: 84321803 } };
  const gdp = { latest: { date: '2026-07-01', value: 33067.806 }, prev: { date: '2026-04-01', value: 32563.030 } };
  const bf = collector.computeBuffettFromFred(eq, gdp);
  assert.ok(Math.abs(bf.value - 254.6) <= 0.1, '巴菲特指标应约为 254.6%');

  const wikiItems = Array.from({ length: 31 }, (_, i) => ({
    timestamp: `202612${String(i + 1).padStart(2, '0')}00`,
    views: i === 30 ? 2500 : 1000,
  }));
  const wp = collector.parseWikiPageviews({ items: wikiItems }, 'The_Pentagon', 'The Pentagon');
  assert.equal(wp.ratio, 2.5);
  assert.equal(wp.status, 'spike');

  const bmCsv = [
    'date,iso_a3,currency_code,name,local_price,dollar_ex,dollar_price,USD_raw,EUR_raw,GBP_raw,JPY_raw,CNY_raw,GDP_bigmac,adj_price,USD_adjusted',
    '2026-07-01,USA,USD,United States,6.22,1,6.22,0,0,0,0,0,80000,6.22,0',
    '2026-07-01,CHN,CNY,China,26.5,6.77,3.91,-0.371,0,0,0,0,13000,4.98,-0.21',
  ].join('\n');
  const bm = collector.parseBigMacCsv(bmCsv);
  assert.equal(bm.asof, '2026-07-01');
  assert.equal(bm.items.find((x) => x.iso === 'CHN').usdRawPct, -37.1);
});

await test('mergeWithPrev：单源失败保留旧分支并标 stale=true；PizzINT 402 不覆盖历史 live', () => {
  const prev = {
    generatedAt: '2027-01-01T00:00:00Z',
    geopolitics: {
      pizzint: { status: 'live', httpStatus: 200, doughcon: 3, index: 55, venues: [], stale: false },
      epu: { id: 'USEPUINDXD', value: 400, asof: '2026-12-30' },
      wikiPulse: {},
    },
    sentiment: { cnnFng: { score: 40 }, cryptoFng: null, volatility: {} },
    recessionCredit: {},
    realEconomy: {},
  };
  const fresh = {
    generatedAt: '2027-01-02T00:00:00Z',
    geopolitics: {
      pizzint: collector.unavailablePizzint(402, 'HTTP 402', '2027-01-02T00:00:00Z'),
      epu: null,
      wikiPulse: {},
    },
    sentiment: { cnnFng: { score: 42 }, cryptoFng: null, volatility: {} },
    recessionCredit: {},
    realEconomy: {},
  };
  const { merged, reusedKeys } = collector.mergeWithPrev(fresh, prev);
  assert.equal(merged.summary.stale, true);
  assert.ok(reusedKeys.includes('epu'));
  assert.ok(reusedKeys.includes('pizzint'));
  assert.equal(merged.geopolitics.pizzint.doughcon, 3);
  assert.equal(merged.geopolitics.pizzint.stale, true);
  assert.equal(merged.sentiment.cnnFng.score, 42);
});

await test('真实产物 data/alt-indices.json 与 api/v1/alt/indices.json 合规且零禁用键', () => {
  const rawData = readFileSync(path.join(ROOT, 'data/alt-indices.json'), 'utf8');
  const rawApi = readFileSync(path.join(ROOT, 'api/v1/alt/indices.json'), 'utf8');
  for (const [label, txt] of [['data/alt-indices.json', rawData], ['api/v1/alt/indices.json', rawApi]]) {
    assert.ok(!/polymarket/i.test(txt), label + ' 不得包含禁用品牌词');
    assert.ok(!/\bvolume\b/i.test(txt), label + ' 不得包含 volume 字段');
    assert.ok(!/liquidity/i.test(txt), label + ' 不得包含 liquidity 字段');
    assert.ok(!/\bNaN\b/.test(txt), label + ' 不得包含 NaN');
  }
  const d = JSON.parse(rawData);
  assert.ok(d.summary.liveCount >= 18, '应采到至少 18 项真实公开指标，实际：' + d.summary.liveCount);
  assert.ok(d.sentiment.cnnFng && d.sentiment.cnnFng.subIndicators.length === 7, 'CNN 恐慌贪婪应含 7 项子指标');
  assert.ok(d.realEconomy.bigMac && d.realEconomy.bigMac.items.length >= 6, '巨无霸指数应含至少 6 经济体');
  const env = JSON.parse(rawApi);
  assert.equal(env.ok, true);
  assert.equal(env.meta.dataset, 'alt.indices');
});

await test('AltIndicesSource 浏览器适配器纯函数与降级链', async () => {
  const code = readFileSync(path.join(ROOT, 'apps/terminal/js/sources/alt-indices.js'), 'utf8');
  const ctx = vm.createContext({
    console, Math, Date, JSON, Number, String, Array, Object, Boolean, Promise, isFinite,
    fetch: () => Promise.reject(new Error('offline')),
  });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.U = {
    escapeHTML: (s) => String(s == null ? '' : s).replace(/[&<>"']/g, ''),
    request: (url) => (String(url).includes('api/v1/alt/indices.json')
      ? Promise.resolve({ ok: true, data: { geopolitics: { pizzint: { status: 'unavailable', httpStatus: 402 } }, sentiment: {}, summary: { liveCount: 1 } }, meta: { stale: true } })
      : Promise.reject(new Error('404'))),
    Cache: { raw: () => null, set() {} },
  };
  ctx.SourceState = { ok() {}, fail() {} };
  vm.runInContext(code, ctx);
  const AS = ctx.AltIndicesSource;
  assert.equal(AS.scoreBand(12).label, '极度恐慌');
  assert.equal(AS.sahmState(0.55).tone, 'warn');
  assert.equal(AS.sahmState(-0.03).tone, 'accent');
  assert.equal(AS.pizzintSummary({ status: 'unavailable', httpStatus: 402 }).live, false);
  const spark = AS.renderSparkline([{ date: '2026-12-03', value: 25 }, { date: '2026-12-02', value: 18 }, { date: '2026-12-01', value: 20 }], 'warn');
  assert.ok(spark.startsWith('<svg class="alt-spark is-warn"') && spark.includes('<polygon class="alt-spark-fill"') && spark.includes('<polyline class="alt-spark-line"') && spark.includes('<circle class="alt-spark-dot"') && spark.endsWith('</svg>'), 'renderSparkline 应输出合法内联 SVG（含降序日期反转）');
  const sparkFlat = AS.renderSparkline([5, 5, 5], 'accent');
  assert.ok(sparkFlat.includes('is-accent') && sparkFlat.includes('cy="13"'), '平直线应居中渲染');
  assert.equal(AS.renderSparkline([1, 2], 'neutral'), '', '少于 3 点应诚实返回空串');
  assert.equal(AS.renderSparkline([NaN, null, 'bad'], 'neutral'), '', '无效输入应返回空串');
  const got = await AS.getAll();
  assert.equal(got._via, 'live');
  assert.equal(got._metaStale, true);
  assert.equal(got.geopolitics.pizzint.httpStatus, 402);
});

await test('MCP #24 get_alt_indices 离线调用 + 分类与加密过滤 + ai-harness 24 工具对齐', async () => {
  assert.equal(toolsMod.TOOLS.length, 24);
  const all = JSON.parse((await toolsMod.callTool('get_alt_indices', { category: 'all' }, { offline: true })).content[0].text);
  assert.equal(all.ok, true);
  assert.equal(all.found, true);
  assert.equal(all.meta.stale, true);
  assert.ok(all.geopolitics && all.sentiment && all.recessionCredit && all.realEconomy);

  const noCrypto = JSON.parse((await toolsMod.callTool('get_alt_indices', { category: 'sentiment', include_crypto: false }, { offline: true })).content[0].text);
  assert.ok(noCrypto.sentiment && !noCrypto.sentiment.cryptoFng);
  assert.ok(noCrypto.sentiment.volatility && !noCrypto.sentiment.volatility.btcDvol);
  assert.equal(noCrypto.geopolitics, undefined);

  const harnessCode = readFileSync(path.join(ROOT, 'apps/terminal/js/ai-harness.js'), 'utf8');
  const hCtx = vm.createContext({ console, Math, Date, JSON, Number, String, Array, Object, Boolean, RegExp, Promise, isFinite });
  hCtx.window = hCtx;
  hCtx.globalThis = hCtx;
  hCtx.AltIndicesSource = { getAll: () => Promise.resolve(JSON.parse(readFileSync(path.join(ROOT, 'data/alt-indices.json'), 'utf8'))) };
  vm.runInContext(harnessCode, hCtx);
  assert.equal(hCtx.AiHarness.TOOL_SCHEMAS.length, 24);
  const br = await hCtx.AiHarness.executeTool('get_alt_indices', { category: 'recession' }, { truncateOpts: { maxChars: 20000 } });
  assert.equal(br.isError, false);
  const brJson = JSON.parse(br.text);
  assert.equal(brJson.ok, true);
  assert.equal(brJson.via, 'browser-alt');
  assert.ok(brJson.recessionCredit && brJson.recessionCredit.sahm);
});

await test('CSS 与前端守卫：alt-indices 相关样式不违规使用涨跌色，宏页含另类与领先风向标', () => {
  const css = readFileSync(path.join(ROOT, 'apps/terminal/css/style.css'), 'utf8');
  const altStart = css.indexOf('/* ============================================================ 另类与领先风向标');
  assert.ok(altStart > 0);
  const altCss = css.slice(altStart);
  assert.ok(!/var\(--(up|down)/.test(altCss), 'alt-indices CSS 禁止违规消费涨跌色令牌');
  const html = readFileSync(path.join(ROOT, 'apps/terminal/index.html'), 'utf8');
  assert.ok(html.includes('id="evAltStrip"') && html.includes('id="evAltDetail"'));
  assert.ok(existsSync(path.join(ROOT, 'apps/terminal/js/sources/alt-indices.js')));
});

console.log(`\n===== alt-indices 组汇总：通过 ${pass}，失败 ${fail} =====`);
if (fail) process.exit(1);
