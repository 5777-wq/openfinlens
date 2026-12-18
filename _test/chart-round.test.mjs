/* chart-round.test.mjs —— Round 1 详情页改版的源码级回归（纯离线）
   覆盖：技术面 7 张旧卡片退场 + 关键读数上线；事件标记聚合/悬停/图内浮层接线；
   MCP get_financials 工具与文档登记。 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const app = read('apps/terminal/js/app.js');
const charts = read('apps/terminal/js/charts.js');
const html = read('apps/terminal/index.html');
const css = read('apps/terminal/css/style.css');

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('✓ ' + name); }
  catch (e) { fail++; console.log('✗ ' + name + '\n   ' + e.message); }
}

test('详情页关键读数：使用 computeProfile + 6 格 .tech-kpi，旧 7 卡渲染已移除', () => {
  assert.match(app, /window\.Technical\.computeProfile/, 'loadTechnical 应复用 computeProfile');
  assert.match(app, /class="breadth-grid tech-kpi"/, '应渲染 tech-kpi 网格');
  assert.ok(!/class="tech-card"/.test(app), '不应再产出旧 .tech-card 卡片');
  assert.ok(!/TECH_GLOSS/.test(app), '旧 TECH_GLOSS 映射应删除');
  assert.match(app, /完整技术指标（MACD \/ RSI \/ KDJ \/ BOLL \/ ATR 等）/, '应提示完整指标收进菜单');
  assert.ok(!/\.tech-card\b/.test(css), 'style.css 旧 .tech-card 规则应清理');
  assert.ok(!/\.tech-grid\b/.test(css), 'style.css 旧 .tech-grid 规则应清理');
});

test('事件标记：按日聚合（多事件数字角标、披露方形/新闻圆点）+ 悬停总线', () => {
  assert.match(charts, /const byDay = new Map\(\)/, 'charts.js 应按日聚合事件');
  assert.match(charts, /shape: disclosure \? 'square' : 'circle'/, '披露类方形、新闻圆点');
  assert.match(charts, /text: hits\.length > 1 \? String\(hits\.length\) : ''/, '多事件显示数量角标');
  assert.match(charts, /window\.Bus\.emit\('chart:event-hover'/, 'charts.js 应抛悬停事件');
  assert.match(charts, /if \(hk !== lastHoverKey\)/, '只在日期变化时发悬停事件');
});

test('事件浮层：图内悬停提示 + 多事件卡片 + 清理接线', () => {
  assert.match(html, /<div class="chart-box" id="chartBox">[\s\S]*?id="chartEventTip"[\s\S]*?id="chartEventCard"/, '浮层应位于 chartBox 内');
  assert.match(app, /function renderChartEventTip\(m\)/, '缺少悬停摘要渲染');
  assert.match(app, /function chartEventItemHtml\(item\)/, '缺少单条事件渲染');
  assert.match(app, /list\.map\(chartEventItemHtml\)\.join\(''\)/, '事件卡应渲染同日多事件列表');
  assert.match(app, /window\.Bus\.on\('chart:event-hover', renderChartEventTip\)/, '缺少悬停总线接线');
  assert.match(app, /function hideChartEventUi\(\)/, '缺少统一隐藏函数');
  assert.match(css, /\.chart-event \{[\s\S]*?position: absolute/, '.chart-event 应改为图内浮层定位');
});

test('MCP get_financials：工具注册 / 文档工具表 / Skill 同步', () => {
  const tools = read('mcp/lib/tools.mjs');
  const docs = read('docs/API.md');
  const skill = read('skills/openfinlens/SKILL.md');
  const live = read('mcp/lib/live-sources.mjs');
  assert.match(tools, /name: 'get_financials'/, 'tools.mjs 应注册 get_financials');
  assert.match(tools, /handler: tGetFinancials/, 'tools.mjs 应挂 handler');
  assert.match(live, /export async function fetchFinancials/, 'live-sources 应导出 fetchFinancials');
  assert.match(live, /export function normalizeFinancialIndicators/, 'live-sources 应导出归一函数');
  assert.match(docs, /\| `get_financials` \|/, 'docs/API.md 工具表缺 get_financials 行');
  assert.match(skill, /get_financials/, 'Skill 应包含 get_financials 用法');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
