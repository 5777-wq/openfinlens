/* profile.test.mjs —— 详情页「公司简介 / ETF 档案 / 资产简介」专项测试（纯离线） */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + (e && e.message || e)); }
}

const ctx = vm.createContext({
  console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON, URL, Error, Promise,
  isNaN, isFinite, parseInt, parseFloat, encodeURIComponent, decodeURIComponent,
  window: null, globalThis: null,
});
ctx.window = ctx;
ctx.globalThis = ctx;
vm.runInContext(read('apps/terminal/js/utils.js'), ctx, { filename: 'js/utils.js' });
vm.runInContext(read('apps/terminal/js/auniverse.js'), ctx, { filename: 'js/auniverse.js' });
vm.runInContext(read('apps/terminal/js/data/explain.js'), ctx, { filename: 'js/data/explain.js' });
vm.runInContext(read('apps/terminal/js/profile.js'), ctx, { filename: 'js/profile.js' });

const AP = ctx.window.AssetProfile;
const EX = ctx.window.Explain;

await test('classifyTarget：覆盖 8 类标的形态与边界', () => {
  assert.equal(AP.classifyTarget({ symbol: 'sh600519', code: '600519', market: 'cn' }).kind, 'cn_stock');
  assert.equal(AP.classifyTarget({ symbol: 'EM:1.600519', code: '600519', secid: '1.600519' }).secucode, '600519.SH');
  assert.equal(AP.classifyTarget({ symbol: 'EM:0.300750', code: '300750', secid: '0.300750' }).secucode, '300750.SZ');
  assert.equal(AP.classifyTarget({ symbol: 'bj920001', code: '920001', market: 'cn' }).secucode, '920001.BJ');
  assert.equal(AP.classifyTarget({ symbol: 'EM:1.510300', code: '510300', secid: '1.510300' }).kind, 'cn_etf');
  assert.equal(AP.classifyTarget({ symbol: 'EM:1.510300', code: '510300', secid: '1.510300', market: 'cn', name: '沪深300ETF华泰柏瑞' }).kind, 'cn_etf');
  assert.equal(AP.classifyTarget({ symbol: 'sz159915', code: '159915', market: 'cn', name: '创业板ETF' }).kind, 'cn_etf');
  assert.equal(AP.classifyTarget({ symbol: 'sh588000', code: '588000', market: 'cn' }).kind, 'cn_etf');
  assert.equal(AP.classifyTarget({ symbol: 'hk00700', code: '00700', market: 'hk' }).kind, 'hk_stock');
  assert.equal(AP.classifyTarget({ symbol: 'hk02800', code: '02800', market: 'hk', name: '盈富基金' }).kind, 'hk_etf');
  assert.equal(AP.classifyTarget({ symbol: 'usAAPL', code: 'AAPL', market: 'us' }).kind, 'us_stock');
  const brk = AP.classifyTarget({ symbol: 'usBRK.B', code: 'BRK.B', market: 'us' });
  assert.equal(brk.kind, 'us_stock');
  assert.equal(brk.secucode, 'BRK_B');
  assert.equal(AP.classifyTarget({ symbol: 'usQQQ', code: 'QQQ', market: 'us' }).kind, 'us_etf');
  assert.equal(AP.classifyTarget({ symbol: 'usSPY', code: 'SPY', market: 'us' }).kind, 'us_etf');
  assert.equal(AP.classifyTarget({ symbol: 'usSPMO', code: 'SPMO', market: 'us' }).kind, 'us_etf');
  assert.equal(AP.classifyTarget({ symbol: 'BTCUSDT', code: 'BTCUSDT', market: 'crypto' }).code, 'BTC');
  assert.equal(AP.classifyTarget({ symbol: '1000PEPEUSDT', code: '1000PEPEUSDT', market: 'crypto' }).code, 'PEPE');
  assert.equal(AP.classifyTarget({ symbol: 'sh000001', code: '000001', secid: '1.000001', name: '上证指数' }).kind, 'other');
  assert.equal(AP.classifyTarget({ symbol: 'hkHSI', code: 'HSI', market: 'hk' }).kind, 'other');
  assert.equal(AP.classifyTarget({ symbol: 'EM:100.N225', code: 'N225', secid: '100.N225' }).kind, 'other');
});

await test('parseCnCompany：处理 ORG_PROFIE 拼写 quirk 与噪音概念过滤', () => {
  const prof = AP.parseCnCompany({
    SECURITY_NAME_ABBR: '贵州茅台',
    ORG_NAME: '贵州茅台酒股份有限公司',
    EM2016: '食品饮料-饮料-白酒',
    TRADE_MARKET: '上交所主板',
    LISTING_DATE: '2001-08-27 00:00:00',
    REGIONBK: '贵州省',
    CHAIRMAN: '陈华',
    TOTAL_NUM: 34992,
    ORG_WEB: 'www.moutaichina.com',
    ORG_PROFILE: '高端白酒龙头短摘要。',
    ORG_PROFIE: '贵州茅台酒股份有限公司成立于1999年，主营茅台酒及系列酒。',
    MAIN_BUSINESS: '茅台酒及系列酒的生产与销售',
    BLGAINIAN: '白酒,超级品牌,乡村振兴,HS300_,融资融券,机构重仓,昨日成交前十,百元股,MSCI中国,央国企改革',
  });
  assert.equal(prof.kind, 'company');
  assert.equal(prof.tagline, '高端白酒龙头短摘要。');
  assert.ok(prof.description.includes('1999年'));
  assert.equal(prof.website.href, 'https://www.moutaichina.com/');
  assert.ok(prof.tags.includes('白酒') && prof.tags.includes('超级品牌'));
  assert.ok(!prof.tags.includes('融资融券') && !prof.tags.includes('HS300_') && !prof.tags.includes('昨日成交前十'));
});

await test('parseHkCompany / parseUsCompany / parseNasdaqCompany 解析完整', () => {
  const hk = AP.parseHkCompany({
    ORG_NAME: '腾讯控股有限公司', ORG_EN_ABBR: 'Tencent Holdings Limited',
    BELONG_INDUSTRY: '软件服务', BELONG_MARKET: '香港主板',
    ORG_PROFILE: '领先的互联网科技公司。', MAIN_BUSINESS: '增值服务与广告。',
  }, null);
  assert.equal(hk.kind, 'company');
  assert.equal(hk.fullName, '腾讯控股有限公司');

  const hkEtf = AP.parseHkCompany({ BELONG_MARKET: '香港主板', ORG_WEB: 'www.hangseng.com' }, AP.HK_ETFS['02800']);
  assert.equal(hkEtf.kind, 'etf');
  assert.ok(hkEtf.meta.some(([k, v]) => k === '跟踪标的' && v === '恒生指数'));

  const us = AP.parseUsCompany({
    ORG_NAME: '苹果公司', ORG_EN_ABBR: 'Apple Inc.', BELONG_INDUSTRY: '电脑硬件', ORG_PROFILE: '设计并销售 iPhone 等产品。',
  });
  assert.equal(us.source, '东方财富美股 F10 公开资料');

  const nq = AP.parseNasdaqCompany({
    CompanyName: { value: 'Example Corp' },
    Sector: { value: 'Technology' },
    CompanyDescription: { value: 'Makes widgets.' },
  }, 'EXMP');
  assert.equal(nq.fullName, 'Example Corp');
  assert.equal(nq.source, 'Nasdaq 公开资料（英文）');
});

await test('parseCnEtf 与 parseUsEtf：规模换算与可点击持仓构造', () => {
  const cnEtf = AP.parseCnEtf({
    FCODE: '510300', SHORTNAME: '沪深300ETF华泰柏瑞', FULLNAME: '华泰柏瑞沪深300ETF',
    FTYPE: '指数型-股票', INDEXNAME: '沪深300指数', JJGS: '华泰柏瑞基金', JJJL: '柳军',
    ENDNAV: '106879396730.03', ESTABDATE: '2012-05-04', MGREXP: '0.15%', TRUSTEXP: '0.05%',
    INVTGT: '紧密跟踪标的指数。', INVSTRA: '完全复制法。',
  }, {
    fundStocks: [{ GPDM: '600519', GPJC: '贵州茅台', JZBL: '3.09', NEWTEXCH: '1' }],
  });
  assert.equal(cnEtf.kind, 'etf');
  assert.ok(cnEtf.meta.some(([k, v]) => k === '资产规模' && v === '1068.79 亿元'));
  assert.ok(cnEtf.meta.some(([k, v]) => k === '费率' && v === '管理 0.15% / 托管 0.05%'));
  assert.equal(cnEtf.holdings[0].secid, '1.600519');

  const usEtf = AP.parseUsEtf('SPMO', AP.US_ETFS.SPMO, {
    summaryData: { AUM: { value: '5,120,000' }, ExpenseRatio: { value: '0.13%' }, Yield: { value: '0.6%' }, Beta: { value: 1.05 } },
  }, { companyName: 'Invesco S&P 500 Momentum ETF' }, {
    effectiveDate: '2026-11-29',
    holdings: [{ ticker: 'AAPL', zh: '苹果', sym: 'usAAPL', pct: 11.47 }],
  });
  assert.ok(usEtf.meta.some(([k, v]) => k === '资产规模' && v === '51.2 亿美元'));
  assert.equal(usEtf.holdings[0].symbol, 'usAAPL');
  assert.equal(usEtf.holdings[0].pct, '11.47%');
});

await test('sanitizeWebsite：阻断危险协议与注入', () => {
  assert.equal(AP.sanitizeWebsite('javascript:alert(1)'), null);
  assert.equal(AP.sanitizeWebsite('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(AP.sanitizeWebsite('https://a.com/"onclick=1'), null);
  assert.equal(AP.sanitizeWebsite('not-a-domain'), null);
  assert.equal(AP.sanitizeWebsite('www.apple.com').href, 'https://www.apple.com/');
  assert.equal(AP.sanitizeWebsite('http://example.org/ir').href, 'http://example.org/ir');
});

await test('renderHTML：HTML 转义防 XSS、长文折叠、持仓按钮、零荐股措辞', () => {
  const longDesc = 'A'.repeat(220) + '<script>alert(1)</script>';
  const html = AP.renderHTML({
    kind: 'etf',
    title: 'ETF 档案',
    name: '测试<img src=x onerror=alert(1)>',
    meta: [['基金全称', '<b>Bad</b>']],
    website: null,
    tagline: '',
    mainBusiness: '',
    description: longDesc,
    tags: [],
    holdings: [{ name: '茅台"x', code: '600519', secid: '1.600519', pct: '3.09%' }],
    source: '测试源',
  }, { name: '测试<x>', code: '510300' }, null);
  assert.ok(!html.includes('<script>'), '脚本标签必须转义');
  assert.ok(!html.includes('<img src=x'), '图片注入必须转义');
  assert.ok(!html.includes('<b>Bad</b>'), '表格值 HTML 必须转义');
  assert.ok(html.includes('dp-desc clamped') && html.includes('data-dpmore="1"'), '超 160 字应折叠并提供展开按钮');
  assert.ok(html.includes('data-dpstock="1.600519"'), '持仓应输出可点击按钮');

  // 合规扫描：全部内置百科文案不得出现荐股/买卖/目标价措辞
  const allCopy = JSON.stringify({ us: AP.US_ETFS, hk: AP.HK_ETFS, crypto: AP.CRYPTO_PROFILES });
  const banned = /买入|卖出|目标价|推荐|值得投资|稳赚|抄底|追高|必涨/;
  assert.ok(!banned.test(allCopy), '内置简介不得包含合规禁词：' + (allCopy.match(banned) || [])[0]);
});

await test('Explain.of：EM:1.600519 / EM:116.00700 / EM:105.AAPL 命中精确科普', () => {
  assert.equal(EX.of({ symbol: 'EM:1.600519', secid: '1.600519', market: 'cn' }).kind, 'specific');
  assert.ok(EX.of({ symbol: 'EM:1.600519', secid: '1.600519', market: 'cn' }).text.includes('白酒'));
  assert.equal(EX.of({ symbol: 'EM:116.00700', secid: '116.00700', market: 'hk' }).kind, 'specific');
  assert.equal(EX.of({ symbol: 'EM:105.AAPL', secid: '105.AAPL', market: 'us' }).kind, 'specific');
  assert.equal(EX.of({ symbol: '1000PEPEUSDT', code: '1000PEPEUSDT', market: 'crypto' }).kind, 'market');
});

await test('serve.mjs：代理白名单包含 datacenter.eastmoney.com 与 api.nasdaq.com', () => {
  const serve = read('scripts/serve.mjs');
  assert.ok(serve.includes("'datacenter.eastmoney.com'"), 'serve.mjs 白名单缺 datacenter.eastmoney.com');
  assert.ok(serve.includes("'api.nasdaq.com'"), 'serve.mjs 白名单缺 api.nasdaq.com');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
