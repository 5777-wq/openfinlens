# 持续迭代协议（Permanent / Goal Loop）

> 对应 MiniMax Code 官方 **Goal（目标模式）**：从输入框 `/` → 目标 或 `+` → 目标 启动，粘贴下面的目标文本。Goal 会围绕可验证终点反复执行，直到达标/阻塞/暂停。

## 目标（可粘贴到 Goal）

```text
把 OpenFinLens 持续演进成 Agent 可直接调用的科技金融数据平台。每轮只做一个可合并的增量：先做一次可度量的精简（删死代码/重复逻辑或缩小 bundle/CSS，至少一项指标下降且不改变行为），再新增一个科技金融能力，并同步补齐静态数据/API、MCP 工具（mcp/lib/tools.mjs + docs/API.md + mcp/README.md）、Skill 使用说明（skills/openfinlens/SKILL.md）与测试；UI 改动需无头浏览器验收。每轮以 node _test/run-all.mjs --offline 全绿、MCP tools/list 可发现新工具为验收标准，完成后部署并核验线上，记录本轮精简收益、新增能力、验证结果和下一轮候选。优先顺序：1) 财报与基本面；2) 估值与资金流；3) 事件/公告时间轴；4) 筛选器与研究模板 Skills；5) 宏观与组合风险；6) 每轮精简与性能。约束：不破坏现有功能、不荐股、不引入需密钥或付费的数据源（除非我确认）；停止条件：达到预设轮数/用量上限、连续两轮无实质进展或遇到无法解决的阻塞时汇报。
```

## 每轮固定流程（一轮 = 一个可合并提交）

1. **基线**：跑 `node _test/run-all.mjs --offline`；记录当前 bundle/CSS 体积或文件行数基线。
2. **精简（必须有度量）**：删除死代码/重复样式/未用逻辑，或缩小实现；至少一项指标下降，行为不回退；记录前后数字。
3. **新增一个能力**：从 backlog 取一项；优先 Agent 可用能力，按「静态数据/API → MCP tool → Skill 文档 → 测试」四件套交付；必要时同步 UI。
4. **同步契约**：
   - 新/改 MCP 工具：`mcp/lib/tools.mjs`、`mcp/lib/live-sources.mjs`、`docs/API.md` 工具表、`mcp/README.md`、`skills/openfinlens/SKILL.md`、`_test/api.test.mjs` 与专项单测；
   - 新/改 UI：`apps/terminal/index.html`、`css/**`、`js/**`，重打 `bundle.js` / `bundle-lazy.js` / `bundle.css`，升 `?v=` 与 `sw.js CACHE`；
   - 新 JS 模块登记 `_scripts/js-bundle.manifest.json`。
5. **验证**：
   - `node _test/run-all.mjs --offline` 全绿；
   - MCP 工具表与 `tools/list` 1:1；必要时联网实测工具返回；
   - UI 改动用本地服务 + 无头 Edge 验证桌面/移动、深色/日光、0 JS 异常、无横向溢出。
6. **发布与记录**：提交 → 快进合并 `main` → push → 等 `deploy-pages` 成功 → 线上 HTTP/无头核验；更新下方 Round Log 与 backlog 勾选。

## 停止 / 预算条件

- 轮数或用量上限由用户在 Goal 中设定；建议先 6–10 轮试跑。
- 连续两轮没有可验证进展（测试不变绿/无新增可调用能力）→ 停下汇报。
- 遇到上游数据源不可达、权限/凭据缺失、离线门禁无法修复等阻塞 → 汇报已尝试路径与所需输入，不空转。
- 高风险操作（删数据、付费/需密钥数据源、对外发布）保留用户确认。

## Backlog（按优先级）

- [x] **M1 财报与基本面（第一阶段）**：新增 MCP `get_financials`（A 股主要财务指标：营收/净利/ROE/毛利率/净利率/资产负债率/EPS/每股净资产/每股经营现金流等，按报告期倒序）；同步 API 文档、Skill 与单测。
- [x] **M1.2 财报扩展（三表 + 离线快照）**：`get_financials` 支持 `indicators/income/balance/cashflow`；28 只 A 股离线快照自动回退；银行/保险部分通用报表口径缺失时保持空/null。
- [ ] **M1.3 公告原文 / 财报日历**：公告检索与业绩日历（下一轮候选）。
- [ ] **M2 估值与资金流**：PE/PB 分位、行业对比、主力/北向/龙虎榜查询工具与 Skill。
- [ ] **M3 事件/公告时间轴**：统一事件查询 + 图表事件浮层/筛选（本轮已完成图表交互改版）。
- [ ] **M4 宏观与利率/汇率/商品**：扩展 MCP 与 Skill 配方。
- [ ] **M5 筛选器与研究模板 Skills**：一键生成个股/行业事实简报。
- [ ] **M6 组合归因与风险**：组合风险/相关性/回撤分析工具。
- [ ] **M7 持续精简与性能**：每轮保持可度量瘦身与 bundle 预算。

## Round Log

### Round 1 — 2026-12-18
- **精简**：删除详情页 7 张技术指标解读卡（均线/MACD/RSI/KDJ/BOLL/ATR/量能）的 DOM 渲染与旧 CSS（`.tech-summary/.tech-grid/.tech-card/.tc-*`）；删除 `TECH_GLOSS` 映射；用 6 格关键读数替代。CSS 层同步瘦身，随后由 `build-css.mjs` 重新压缩。
- **新增（UI）**：详情页「关键读数」= 趋势 / 20日动量 / 52周位置 / 最大回撤 / 年化波动 / 量比（复用 `Technical.computeProfile`，零新增数据源）；完整指标保留在上方「指标」菜单。
- **新增（事件交互）**：K 线事件标记按交易日聚合（多事件计数角标、披露类方形/新闻类圆点）；十字线悬停出摘要提示（`chart:event-hover`）；点击标记出图内右上浮层，支持同日多事件列表；事件卡不再占用图下方版面。
- **新增（MCP / Skill）**：MCP 新增 `get_financials`（A 股主要财务指标，东财 F10 公开接口，需联网）；同步 `docs/API.md`、`mcp/README.md`、`skills/openfinlens/SKILL.md`、`_test/financials.test.mjs`。
- **验证**：`node _test/run-all.mjs --offline` → 共 61 组（离线 55 全部通过 / 实网 6 跳过）；`financials.test.mjs` 3 项、`chart-round.test.mjs` 4 项通过；MCP `get_financials` 在线实测返回贵州茅台 2026Q3（营收 1332.84 亿、ROE 24.47%），离线模式明确报错；无头 Edge 实测详情页桌面 1440（关键读数 3 列 × 2 行）、移动 390（2 列 × 3 行），事件悬停摘要与多事件浮层均在图内定位，0 JS 异常、无横向溢出。
- **下一轮候选**：M1.2 财报三表/公告/离线快照；或 M2 估值/资金流。

### Round 2 — 2026-12-18
- **精简 / 按用户视角删除空功能**：Vegas 只在美股信号标的 + 日K + 当前图表实际根数 ≥ EMA144 时显示；逐通道要求整对 EMA 都算得出（144/169、288/338、576/676），不满足的通道不画，一对都凑不齐则按钮隐藏/禁用；非日K不显示。美股信号日K抓取提升到 700 根以覆盖最长 EMA676；同时修掉 Vegas 首次点击没反应（undefined 取反仍为 true）的旧问题。另把已无人消费的 `Technical.analyze` 七段信号文案/多空计票（约 4.5KB 源码）精简为 `ma/atr/volRatio` 三项事实（约 0.6KB），懒加载包 313KB→309KB。
- **新增（MCP / Skill）**：`get_financials` 扩展 `statement=income/balance/cashflow`（利润表/资产负债表/现金流量表核心科目 + 负债率/自由现金流派生）；新增 `_scripts/collect-financials.mjs` 与 `mcp/financials-snapshot.json`（28 只 A 股 × 4 口径 × 4 期），离线或实时失败自动回退（`via=static`、`stale=true`）；同步 API/MCP README/Skill 与 `_test/round2.test.mjs`。
- **验证**：`node _test/run-all.mjs --offline` → 共 62 组（离线 56 全部通过 / 实网 6 跳过）；`financials.test.mjs` 6 项、`round2.test.mjs` 4 项、`technical.test.mjs` 10 项通过；MCP 实测四类 statement 均在线返回，离线回退静态快照（via=static、stale=true），银行缺失通用报表诚实报错；无头 Edge 实测美股信号详情日K Vegas 显示六个 EMA、首次点击即关闭、切周K 隐藏禁用、切回日K 恢复，0 JS 异常。
- **下一轮候选**：M1.3 公告/财报日历；或 M2 估值/资金流（PE/PB/北向）。
