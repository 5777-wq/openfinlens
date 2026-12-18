/* financials.test.mjs —— get_financials 的字段归一与代码归一（纯离线单测）
   覆盖：A 股代码识别（sh/sz/bj/纯 6 位/拒绝非 A 股）、F10 主要指标映射、
   报告期倒序 + periods 截断、空值/脏行容错。不发起网络请求。 */

import assert from 'node:assert/strict';
import { cnFinancialCode, normalizeFinancialIndicators } from '../mcp/lib/live-sources.mjs';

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
  assert.equal(all.rows[1].grossMargin, null, '空字符串应归一为 null');
  assert.equal(all.rows[1].netProfit, null);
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
