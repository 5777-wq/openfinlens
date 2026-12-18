/* financials.test.mjs —— 财报能力的纯离线单测（MCP get_financials 后端）
   覆盖：A 股代码归一；主要指标映射；利润表/资产负债表/现金流量表字段映射与派生；
   离线静态快照读取；坏输入/空行容错。零网络请求。 */

import assert from 'node:assert/strict';
import {
  cnFinancialCode, normalizeFinancialIndicators, normalizeFinancialStatement,
  staticFinancials, FINANCIAL_STATEMENTS,
} from '../mcp/lib/live-sources.mjs';

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + e.message); }
}

test('cnFinancialCode：沪深京与纯 6 位归一，非 A 股拒绝', () => {
  assert.deepEqual(cnFinancialCode('sh600519'), { symbol: 'sh600519', prefix: 'sh', code: '600519' });
  assert.deepEqual(cnFinancialCode('SZ000001'), { symbol: 'sz000001', prefix: 'sz', code: '000001' });
  assert.deepEqual(cnFinancialCode('bj830799'), { symbol: 'bj830799', prefix: 'bj', code: '830799' });
  assert.deepEqual(cnFinancialCode('600519'), { symbol: 'sh600519', prefix: 'sh', code: '600519' });
  assert.deepEqual(cnFinancialCode('300750'), { symbol: 'sz300750', prefix: 'sz', code: '300750' });
  assert.deepEqual(cnFinancialCode('830799'), { symbol: 'bj830799', prefix: 'bj', code: '830799' });
  assert.equal(cnFinancialCode('hk00700'), null);
  assert.equal(cnFinancialCode('usAAPL'), null);
  assert.equal(cnFinancialCode('BTCUSDT'), null);
  assert.equal(cnFinancialCode(''), null);
  assert.deepEqual(FINANCIAL_STATEMENTS, ['indicators', 'income', 'balance', 'cashflow']);
});

test('normalizeFinancialIndicators：字段映射 / 空值 / 报告期倒序 / 条数截断', () => {
  const payload = {
    data: [
      {
        SECURITY_CODE: '600519', SECURITY_NAME_ABBR: '贵州茅台',
        REPORT_DATE: '2026-09-30 00:00:00', REPORT_DATE_NAME: '2026三季报', REPORT_TYPE: '三季报',
        NOTICE_DATE: '2026-10-31 00:00:00', CURRENCY: 'CNY',
        EPSJB: 51.53, BPS: 216.95, ROEJQ: 24.47, ROIC: 23.27,
        XSMLL: 89.58, XSJLL: 50.94, ZCFZL: 11.9,
        TOTALOPERATEREVE: 133283652508.95, TOTALOPERATEREVETZ: 1.82,
        PARENTNETPROFIT: 64467425981.95, PARENTNETPROFITTZ: -0.25,
        KCFJCXSYJLR: 64324824599.18, KCFJCXSYJLRTZ: -0.55, MGJYXJJE: 67.24,
      },
      {
        SECURITY_CODE: '600519', SECURITY_NAME_ABBR: '贵州茅台',
        REPORT_DATE: '2026-06-30 00:00:00', REPORT_DATE_NAME: '2026中报',
        EPSJB: '34.00', XSMLL: '', PARENTNETPROFIT: null,
      },
      { SECURITY_CODE: '600519', REPORT_DATE: '' },
      null,
    ],
  };
  const out = normalizeFinancialIndicators(payload, 1);
  assert.equal(out.name, '贵州茅台');
  assert.equal(out.code, '600519');
  assert.equal(out.rows.length, 1);
  const r = out.rows[0];
  assert.equal(r.reportDate, '2026-09-30');
  assert.equal(r.reportName, '2026三季报');
  assert.equal(r.noticeDate, '2026-10-31');
  assert.equal(r.eps, 51.53);
  assert.equal(r.roe, 24.47);
  assert.equal(r.grossMargin, 89.58);
  assert.equal(r.debtRatio, 11.9);
  assert.equal(r.revenue, 133283652508.95);
  assert.equal(r.netProfitYoY, -0.25);
  assert.equal(r.operatingCashflowPerShare, 67.24);

  const all = normalizeFinancialIndicators(payload, 4);
  assert.equal(all.rows.length, 2, '脏行（无 REPORT_DATE）应被剔除');
  assert.ok(all.rows[0].reportDate > all.rows[1].reportDate, '应按报告期倒序');
  assert.equal(all.rows[1].eps, 34);
  assert.equal(all.rows[1].grossMargin, null);
  assert.equal(all.rows[1].netProfit, null);
});

test('normalizeFinancialStatement：利润表字段映射与坏值容错', () => {
  const payload = {
    result: {
      data: [
        {
          SECURITY_CODE: '600519', SECURITY_NAME_ABBR: '贵州茅台',
          REPORT_DATE: '2026-09-30 00:00:00', REPORT_DATE_NAME: '2026三季报', REPORT_TYPE: '三季报',
          NOTICE_DATE: '2026-10-31 00:00:00', CURRENCY: 'CNY',
          TOTAL_OPERATE_INCOME: 133283652508.95, TOTAL_OPERATE_INCOME_YOY: 1.82,
          OPERATE_COST: 13885000000, TOTAL_OPERATE_COST: 51000000000,
          RESEARCH_EXPENSE: 1400000000, SALE_EXPENSE: 4200000000,
          MANAGE_EXPENSE: 7000000000, FINANCE_EXPENSE: -100000000,
          OPERATE_PROFIT: 90000000000, TOTAL_PROFIT: 90000000000,
          INCOME_TAX: 23000000000, NETPROFIT: 67000000000,
          PARENT_NETPROFIT: 64467425981.95, PARENT_NETPROFIT_YOY: -0.25,
          DEDUCT_PARENT_NETPROFIT: 64324824599.18, BASIC_EPS: 51.53, DILUTED_EPS: '51.53',
        },
        { REPORT_DATE: '', TOTAL_OPERATE_INCOME: 1 },
      ],
    },
  };
  const out = normalizeFinancialStatement(payload, 'income', 4);
  assert.equal(out.name, '贵州茅台');
  assert.equal(out.rows.length, 1);
  const r = out.rows[0];
  assert.equal(r.reportDate, '2026-09-30');
  assert.equal(r.totalRevenue, 133283652508.95);
  assert.equal(r.totalRevenueYoY, 1.82);
  assert.equal(r.operatingCost, 13885000000);
  assert.equal(r.researchExpense, 1400000000);
  assert.equal(r.sellingExpense, 4200000000);
  assert.equal(r.adminExpense, 7000000000);
  assert.equal(r.financeExpense, -100000000);
  assert.equal(r.operatingProfit, 90000000000);
  assert.equal(r.netProfit, 67000000000);
  assert.equal(r.parentNetProfit, 64467425981.95);
  assert.equal(r.deductedNetProfit, 64324824599.18);
  assert.equal(r.basicEps, 51.53);
  assert.equal(r.dilutedEps, 51.53);
});

test('normalizeFinancialStatement：资产负债表派生负债率 + 现金流量表派生自由现金流', () => {
  const bal = normalizeFinancialStatement({
    data: [{
      REPORT_DATE: '2026-09-30 00:00:00', REPORT_DATE_NAME: '2026三季报',
      TOTAL_ASSETS: 1000, TOTAL_LIABILITIES: 400, TOTAL_EQUITY: 600,
      TOTAL_PARENT_EQUITY: 580, TOTAL_CURRENT_ASSETS: 500, TOTAL_CURRENT_LIAB: 300,
      MONETARYFUNDS: 200, INVENTORY: 100, FIXED_ASSET: 250, GOODWILL: null,
    }],
  }, 'balance', 2);
  const b = bal.rows[0];
  assert.equal(b.totalAssets, 1000);
  assert.equal(b.debtRatio, 40, '资产负债率 = 400/1000 = 40%');
  assert.equal(b.cash, 200);
  assert.equal(b.goodwill, null);

  const cf = normalizeFinancialStatement({
    result: { data: [{
      REPORT_DATE: '2026-09-30 00:00:00',
      SALES_SERVICES: 5000, NETCASH_OPERATE: 800, NETCASH_INVEST: -300, NETCASH_FINANCE: -100,
      CONSTRUCT_LONG_ASSET: 350, CCE_ADD: 400, BEGIN_CCE: 1000, END_CCE: 1400,
    }] },
  }, 'cashflow', 2);
  const c = cf.rows[0];
  assert.equal(c.salesCash, 5000);
  assert.equal(c.operatingNetCash, 800);
  assert.equal(c.investingNetCash, -300);
  assert.equal(c.financingNetCash, -100);
  assert.equal(c.capex, 350);
  assert.equal(c.freeCashFlow, 450, '自由现金流 = 经营净现金 800 - 资本开支 350');
  assert.equal(c.cashEnd, 1400);

  assert.deepEqual(normalizeFinancialStatement(null, 'balance', 4).rows, []);
  assert.deepEqual(normalizeFinancialStatement({}, 'nope', 4).rows, []);
});

test('staticFinancials：离线快照覆盖 universe 内 A 股，未收录/非 A 股返回 null', () => {
  const ind = staticFinancials('sh600519', 'indicators', 2);
  assert.ok(ind && ind.rows.length === 2, '快照应有贵州茅台主要指标 2 期');
  assert.equal(ind.via, 'static');
  assert.equal(ind.rows[0].reportDate, '2026-09-30');
  assert.ok(typeof ind.rows[0].roe === 'number');
  const inc = staticFinancials('sh600519', 'income', 2);
  assert.ok(inc && inc.rows.length === 2 && typeof inc.rows[0].totalRevenue === 'number');
  const bal = staticFinancials('sh600519', 'balance', 2);
  assert.ok(bal && bal.rows.length === 2 && typeof bal.rows[0].totalAssets === 'number');
  const cf = staticFinancials('sh600519', 'cashflow', 2);
  assert.ok(cf && cf.rows.length === 2 && typeof cf.rows[0].operatingNetCash === 'number');
  assert.equal(staticFinancials('sh999999', 'indicators', 2), null);
  assert.equal(staticFinancials('usAAPL', 'income', 2), null);
  assert.equal(staticFinancials('sh600519', 'bad', 2), null);
});

test('normalizeFinancialIndicators：直接数组与坏输入不炸', () => {
  const arr = normalizeFinancialIndicators([{ REPORT_DATE: '2025-12-31', EPSJB: 10 }], 99);
  assert.equal(arr.rows.length, 1);
  assert.equal(arr.rows[0].eps, 10);
  assert.deepEqual(normalizeFinancialIndicators(null, 4).rows, []);
  assert.deepEqual(normalizeFinancialIndicators({}, 4).rows, []);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
