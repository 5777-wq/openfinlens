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
- [x] **M1.4 财报摘要三表页签（Round 6 完成）**：详情页「财报摘要」四页签（关键指标 / 利润表 / 资产负债表 / 现金流量表）；`data/financials-statements.json`（28 只 A 股 × 4 期 × 33 核心科目，100KB）空闲预取 + 首次点页签懒加载；`openDetail` 与报价/K 线并行预取 KPI 快照；`finKeyOf` 归一 `EM:1.600519` 搜索直达目标。
- [ ] **M1.3 公告原文 / 财报日历**：公告检索（披露日期/标题/分类，MCP `get_announcements` + 离线快照，Round 9）+ 财报预约披露日历（MCP `get_earnings_calendar` + 快照，Round 15）已完成；公告正文仍待做。
- [ ] **M2 估值与资金流**：PE/PB 分位、行业对比、主力/北向/龙虎榜查询工具与 Skill。（Round 7 已完成「资金流」MCP `get_money_flow` + 静态快照；Round 8 已接入终端详情页「资金流」页签 `data/moneyflow.json`；Round 11 已完成估值快照 MCP `get_valuation`（PE 动/静/TTM、PB、市值、ROE）+ 静态快照；Round 12 已接入终端详情页「估值快照」区块 `data/valuation.json`；PE/PB 分位、行业对比与北向仍待做）
- [ ] **M3 事件/公告时间轴**：统一事件查询 + 图表事件浮层/筛选（本轮已完成图表交互改版）。
- [ ] **M4 宏观与利率/汇率/商品**：扩展 MCP 与 Skill 配方。
- [x] **M5 研究模板（个股一页纸，本轮完成）**：MCP `get_stock_brief`（行情 + 近 N 日日 K 统计 + A 股最新一期财报指标 + 相关全球事件，分项带 via/stale）+ 终端详情页「财报摘要」区块（`data/financials.json`，28 只 A 股轻量快照）。行业简报/筛选器仍待做。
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

### Round 3 — 2026-12-18
- **精简 / 删除 Vegas Tunnel**：按用户决定直接移除详情主图 Vegas 通道叠线整套能力——`app.js` 的 `detailVegasOn/vegasChannels/vegasEmaList/applyVegasOverlay/ensureVegasToggle/syncVegasBtn` 与按钮、`charts.js` 的叠加 Line 系列池 / `setOverlays` / `barCount` 出口、美股信号日 K 专属 700 根特例（回到统一 320 根）；旧测试断言同步改为“已彻底移除”。（美股信号表与信号卡里的 Vegas 通道数据仍属 Meridian 信号口径，保留展示；上游 core/pipelines 未动。）
- **修复「美股信号详情打不开」**：根因是 `symbol:open` 监听注册在 init 末尾（要等首屏行情与懒加载包）、`openDetail` 又先 `await` 懒加载包+图表库（各 12s×3 重试）才切视图；加上 `syncNavDom` 重入 `setTab('all')` 把 ussig 打回全部。现在 Bus 监听提前到模块尾（DOMContentLoaded 之前）唯一注册；`openDetail` 立即切详情+占位+拉报价，图表/关键读数异步补齐，失败给可重试按钮；`tabscope` 纳入 `ussig`、`syncNavDom` 纯渲染不重入、子项全隐藏的一级整枚收起。实测断掉懒加载包+图表库时点行 100ms 内进入详情骨架并给出重试。
- **点哪里显示哪里（全站交互整修）**：深链 `#tab=compare` 高亮修复；深链还原不再 push 历史、详情/席位返回用 replaceState、空 hash 后退还原 detail/actor；数字键 1–6 与 `?` 速查表一致切可见一级；详情 5 个下拉统一开合（互斥/外部点击/Esc/aria-expanded）；热力图/热力表格/焦点三榜在腾讯备源（无 secid）下按规范 symbol 正确进详情；基金持仓行补 tencent/secid；子面板搜索候选不再被顶栏旧搜索劫持并支持外部点击/Esc 关闭；美股信号行不再劫持星标/术语徽标（RSI/Vegas/不复权）且去掉重复 keydown（一次 Enter 只触发一次）；预测市场档位保持焦点并加 aria-pressed；席位“通道合计”行去掉假手型；13F 行不再冒充可点按钮；折叠标题键盘双触发修复；持仓编辑聚焦滚动；基金画像动态折叠区块带 id/键盘属性；对比图例去重复键盘触发；桌面版信号先筛后截断、搜索加请求代号与清空旧候选。
- **后端 / 脚本精简与修复**：`get_klines` 接受 `EM:` secid 并修复原本被校验误拒；`get_quotes/get_klines/get_fund_profile` 透传 `ctx.timeoutMs`；`get_financials` periods schema 描述与三表 8 期上限对齐；删除无消费方的 `TOOL_NAMES` 与未用 `readJson` 导入；财报两个 normalizer 合并共用 `normalizeFinancialRows`；快照读取失败不再永久缓存 null；`collect-financials.mjs` 整轮失败不覆盖旧快照、部分失败用旧数据逐条补齐并记 `mergedFromPrevious`；`mcp/package.json` 收录 `financials-snapshot.json`。
- **验证**：`node _test/run-all.mjs --offline` → 共 63 组（离线 57 全绿 / 实网 6 跳过）；`round3.test.mjs` 9 项通过；无头 Edge 实测一级导航 6 枚逐一点击高亮/二级栏/视图一致、`#tab=ussig` 深链与返回正确、断网场景详情 100ms 进入并出现重试、菜单互斥/外部点击/Esc、术语徽标点击不跳详情、移动 390 无横向溢出；桌面 1440 / 移动 390、深色 / 日光截图存 `_qa/round3-*.png`。
- **发布与线上核验**：提交 `dc21207` → `deploy-pages` run `50283616707` 成功；线上 HTTP 版本 `20261218e` / `ofl-v12`，bundle 含 `heatTargetOf`/`originTab` 且无 `setOverlays`/`vegasToggle`；线上无头 Edge 实测：点一级「美股信号」高亮/二级栏/视图一致，点行 **41ms** 进入详情骨架（加载占位）并异步补全 K 线与关键读数，0 JS 异常，返回后仍在美股信号。
- **下一轮候选**：M1.3 公告/财报日历；或 build-api 部分失败合并旧快照与 stale 标注一致性修复（本轮审计发现，未动）。

### Round 4 — 2026-12-18/19
- **精简**：删除无引用的一次性迁移脚本 `_scripts/repoint-frontend-tests.mjs`（-54 行）；build-api 去掉死变量 `fetched` 与“旧信封原样透传”分支，统一为 `reusePrevEnvelope / mergeQuotesWithPrev / mergeSeriesWithPrev` 三个纯函数 + `BUILD_API_ROOT` 测试根；修复 `Charts.retheme` 只认底层实例的问题（换肤时包装 API 走 `applyTheme`，图表不再停在旧主题底色）。
- **修复 build-api 部分源失败合并与 stale 语义**：quotes 逐标的实时优先、缺失用旧快照补齐（`via=mixed/snapshot`、`reusedFromSnapshot`、`stale=true`）；机构持仓三块独立判断——13F 缺失只沿用旧机构块，不再整块回退吞掉新鲜的 ETF/基金持仓；events/prediction 缺源沿用旧 data 时重写信封（新 `generatedAt`、`stale=true`、`note` 说明），无旧快照输出诚实空数组 + 合成 sample（manifest 字段↔sample 契约不断）；macro 按序列 id 用旧快照补缺并如实标注；空态数据集不再抛错中断整轮构建。
- **新增（MCP）**：第 13 个工具 `get_stock_brief`（个股一页纸事实简报）：行情 + 近 N 日日 K 统计（区间涨跌/最大回撤/年化波动/高低）/ A 股最新一期财报指标 / 相关全球事件；组合现有工具与静态快照、不新增外部源，分项自带 `via/stale`，失败进 `errors` 并置 `meta.stale=true`；同步 `docs/API.md`、`AGENTS.md`、`mcp/README.md`、`skills/openfinlens/SKILL.md`（13 工具）与在线实测。
- **新增（UI）**：A 股详情页新增「财报摘要」区块（`data/financials.json`，28 只 A 股、约 33KB：最新一期 6 格 KPI + 近 4 期营收同比），仅 A 股按需加载、成功缓存一次、换标的竞态守卫、失败/无快照安静留空；`collect-financials.mjs` 同步产出轻量视图；顺修详情页深链显示快照中文名与主题切换后图表不重绘。
- **验证**：`node _test/run-all.mjs --offline` → 共 64 组（离线 58 全绿 / 实网 6 跳过）；`round4.test.mjs` 11 项通过（含临时夹具实跑 build-api 缺源/无旧快照/13F 缺失 ETF 更新、manifest/health 自洽）；在线 `get_stock_brief` 实测 `sh600519`（live 行情/K线/财报，0 errors）与 `usAAPL`（financials=null）；无头 Edge 实测 A 股详情显示财报摘要（6 格、标题「贵州茅台」）、日光下图表正确重绘（浅色底）、美股详情无该区块、移动 390 无横向溢出、0 JS 异常；截图 `_qa/round4-*.png`。
- **发布与线上核验**：提交 `5bdd428` → `deploy-pages` run `50446886529` 成功；线上 HTTP 版本 `20261218f` / `ofl-v13`，bundle 含 `loadDetailFinancials`/`fin-block`/`retheme` 包装修复，`data/financials.json` 可直接读取（32,156 bytes）且 data 分支产物未覆盖它；线上无头 Edge 实测 `#symbol=sh600519` 出现「财报摘要 · 「贵州茅台」」6 格 + 三季报日期 + 近 4 期营收同比，日光模式下图表正确切成浅色底，`#symbol=usAAPL` 无该区块，0 JS 异常、无横向溢出；截图 `_qa/round4-live-*.png`。
- **下一轮候选**：M1.3 公告/财报日历；M2 估值与资金流（PE/PB 分位/北向/主力）；财报摘要扩展三表切换 + 提前到 openDetail 并行渲染（不依赖 K 线取数完成）；观察 data 分支真实失败场景下的 build-api 合并表现。

### Round 5 — 2026-12-18/19（UI 排版对称性整修）
- **精简**：删除 `style.css` 里泄漏到所有 `.bd-cell` 网格的 `padding-left:0`（`:first-child` / `:nth-child(3)` 两条旧规则）；`#heatReset[hidden]` 从「visibility 占位」改回 `display:none`（不再在工具条右端留 80px 死空）；持仓页初始「—」状态位删除；对比页嵌在 `.cmp-seg/.cmp-quick` 里的「下划线文字 tab」与直接子级「描边按钮」两套皮肤合并成一套方钮规则。
- **修复主线（子智能体三轮排版审计 → 逐条根因修复）**：
  - 详情页头部拆三段分组（`.detail-title / .detail-quote / .detail-links`），390px 排成「返回 | 名称+代码 | 星标」「现价+涨跌」「科普/百科链接」三行、星标固定右上；`.detail-price` 不再自己 `margin-left:auto`。
  - 财报摘要 6 格：`.tech-kpi` 的 3 列规则圈进 `@media (min-width:861px)`（旧桌面规则在窄屏 2 列里抹掉第 4 格左边框），所有格 `padding-left:16px` 一致。
  - `.section-head .section-sub` 由 `flex:1 1 auto` 改 `flex:0 1 auto`（期权「源不可用」/持仓「—」不再停在行中段，细线铺到右端）；`:empty` 隐藏；折叠加 `data-fold` 头窄屏箭头 `order:1` 留在标题行、副标题 `order:2` 独占第二行。
  - 对比页控件重排：7 组控件统一 `.cmp-ctl-row`（桌面横排 / ≤640「40px 标签列 + 控件列」两列网格：视图/区间/粒度/归一/起点/坐标），分段与快捷区间每行等宽铺满，预设 7 枚 3 列铺满（末枚跨整行），chips 每行铺满，日期两列等宽；搜索状态贴右（去掉 `.cmp-retry` 的 auto 外边距）；placeholder 缩短到 390px 不截断。
  - 持仓页：`.port-curve-wrap canvas[hidden]{display:none}`（空持仓不再有 596px 隐形画布）、`#portCurveSec` 补 24px 上边距、`.port-search .search-input{width:100%}`（搜索框不再缩在 928px wrapper 左端 200px）、工具条控件统一 32px 高、`.heat-toolbar > .pill[hidden]` 真正隐藏（「取消编辑」不再常驻）、`.tool-status:empty` 隐藏、`.port-addbar` 窄屏搜索独占行 + 数量/成本/记一笔同排；空态文案缩短。
  - 宏观：`.mac-chips` 固定 6 轨（6 张全球股指卡铺满整行，加密 2 卡同轨宽）、`.mac-sig-grid` auto-fit（5 张读数卡均摊）、`macSigSub` 无读数留空。
  - 美股信号：≤640 改为卡片行（`☆ 代码 / 价格`、`名称 / 涨跌`、`RSI+温度条 / 短中长通道点`，次要列高特异性隐藏）；`.ussig-chips` 占满整行让「复制摘要/导出 CSV」贴右缘，导出按钮改方角 `--r-sm` 与筛选 chip 同形。
  - 行情/图表：A 股 `.qrow` 列宽改为 `minmax(180px,1.35fr) repeat(3,minmax(96px,.7fr)) minmax(112px,.9fr) 32px`（名称与「现价」之间不再空 830px）；详情 `.k-legend` 窄屏让出 64px 价格轴宽；K 线 `rightPriceScale.scaleMargins {top:.08,bottom:.08}`（顶部刻度不再裁半截）；`#view-detail .pill[aria-pressed="true"]` 纳入选中态（联动手动开启不再灰着）；画线字形按钮加静止 `--border-soft` 描边；`#syncToggle` 联动。
  - 事件/预测：`.pm-out-p` 定宽 44px、`.pm-chg` 定宽 48px（无 24h 变化的档位也输出空占位，整卡百分比右缘对齐；rest 行同样占位）；`.pm-ov-leg { width:100%; justify-content:space-between }`（总览图例铺满整卡）；详情科普块去底边（不再与页脚夹出 49px 空带）。
  - 其他：窄屏一级/二级导航 `justify-content:space-between` 两端铺满；`.page-sub` `text-wrap:pretty` + `.nowrap`（`抓取 13:54` 不断开、`本机浏览器` 不拆词）；`.cardWall` 分组计数 `flex:0 0 auto` 回标题行；产业链 `.crow` 窄屏两行表（`no name avg arrow / no mix mix arrow`，隐藏领涨领跌与热度条）；热力工具条成对按钮窄屏半行等宽；`#cmpInput` 提示缩短；「+ 对比」改名「加入对比」；对比图横轴 `tickMarkFormatter`：跨度 >2 年只显示 `YYYY年`（不再混入孤立的「2月」）；`Charts.ensureVendor` 暴露 + 对比页冷启动自拉轻量图表库后重画（此前只有进过详情才会出图）。
- **验证**：`node _test/run-all.mjs --offline` → 共 65 组（离线 59 全绿 / 实网 6 跳过）；新增 `round5.test.mjs` 14 项通过；无头 Edge 本地 390/1440 全视图 0 溢出 0 异常（含财报格 padding 实测 16px、期权头副标题贴右 1361–1408、骨架失败空态单行 `.gcell`）；线上 `bbfc7e3` → `deploy-pages` run `50452511571` 成功，线上版本 `20261218g` / `ofl-v14`；线上复拍桌面/移动全视图 0 溢出 0 异常（移动事件总览图例均摊、档位 % 竖线对齐、移动热力工具条等）。截图 `_qa/r5t-*.png`、`_qa/live-*.png`。
- **有意保留/暂缓**：事件卡同排等高留白（保留等高底边）；K 线主图与成交量副图之间天然带 lightweight-charts v4 主图时间轴（共享底轴需自绘刻度，留作后续）；线上无头环境遇到腾讯 K 线 `web.ifzq.gtimg.cn` CORS 与东财 `ERR_EMPTY_RESPONSE`（上游/网络环境问题，页面按既有降级给「日K 数据不足」+ 重试，不造假）。

### Round 6 — 2026-12-19（详情页财报三表页签 + 搜索直达修复）
- **精简/无新增依赖**：三表快照以白名单核心科目压缩（利润表 13 / 资产负债表 12 / 现金流量表 8 行），生成 `data/financials-statements.json`（28 只 A 股 × 4 期，100,820 bytes），只在 A 股详情空闲时预取、点页签首次按需懒加载；不引入任何新库。
- **新增（UI 能力）**：详情页「财报摘要」升级为四页签——**关键指标 / 利润表 / 资产负债表 / 现金流量表**。静态三表由 `_scripts/collect-financials.mjs#compactStatements` 从 `mcp/financials-snapshot.json` 压缩产出（字段缺失一律 null，不补 0、不重算）；前端 `ensureFinStatements / switchFinTab / finStatementPaneHTML / finKeyOf`：页签选中态复用详情工具条方钮语言（琥珀描边 + 8% 底），窄屏四等分铺满；三表为网格表（首列 sticky 冻结、数字 mono+tabular 右对齐、金额折亿/万、比率%、每股元、缺失 `--`、窄屏右缘渐隐提示可横滚）；切标的/离开详情有竞态守卫，失败在页签内诚实提示。
- **性能/并行**：`openDetail` 在报价/K 线并行的同时提前发起 `ensureFinView()`（不再等日 K 解析完才取财报）；KPI 渲染后 `requestIdleCallback` 预取三表，点页签近即时。
- **修复（子智能体真实用户模拟实测发现）**：线上真实用户从顶栏搜索「茅台」→ 点击候选 → 详情目标 symbol 是东财 secid 形态 `EM:1.600519`（旧 `loadDetailFinancials` 只认 `sh/sz/bj` 前缀 → 搜出来的 A 股详情看不到财报摘要/三表）。新增 `finKeyOf(t)` 把 `EM:1.<code>→sh`、`EM:0.<code>→sz`（及裸 6 位码按首位归沪/深/北）统一成快照键；prefetch/加载/页签切换三处共用。同步：移动热力工具条四按钮成对半行等宽、持仓空态文案缩短、画线钮描边。
- **验证**：`node _test/run-all.mjs --offline` → 共 66 组（离线 60 全绿 / 实网 6 跳过）；新增 `round6.test.mjs` 5 项（三表白名单/快照一致性与体积预算/前后端白名单双向核对/页签接线与竞态守卫/样式契约）；本地 CDP 实测桌面+移动四页签切换（利润表 13 行 × 5 列、资产负债表 12 行，指标↔三表显隐正确）、`#symbol=EM%3A1.600519` 正确显示「贵州茅台」财报摘要与三表、0 溢出 0 异常；线上 `3fc1fd7` → `deploy-pages` run `50455049520` 成功，线上版本 `20261218h` / `ofl-v15`、`data/financials-statements.json` 可读（100,820 bytes）；线上冷启动 `#tab=compare` 直接出图（7 canvas、横轴仅年刻度）、移动端三表四等分页签 + 13 行收入表、移动热力工具条 175×2 对齐；截图 `_qa/r6-*.png`、`_qa/live-h-*.png`。
- **下一轮候选**：M2 估值与资金流（PE/PB 分位 / 北向 / 主力资金）；M1.3 公告原文/财报日历；三表增加同比列/报告期切换；K 线共享底轴；继续用子智能体真实用户模拟覆盖移动端全流程。

### Round 7 — 2026-12-19（MCP 第 14 个工具：A 股个股资金流 get_money_flow）
- **精简**：把 `fetchFinancials` / `fetchMoneyFlow` 重复的 AbortController + 超时 + UA/Referer + 错误话术抽成 `fetchJsonTimed(url, {label, referer, timeoutMs})` 单一助手（两处各删约 18 行，净减重复逻辑，错误语义保持「财务接口不可达 / 资金流接口不可达」）；资金流快照复用 `cnFinancialCode` 的代码归一，不复制解析；零新增依赖。
- **新增（MCP / Skill / 快照）**：第 14 个工具 `get_money_flow`（A 股个股资金流日线）：`symbol`（sh/sz/bj + 6 位 / 中文名 / 拼音经 universe 解析，非 A 股提前报「只支持 A 股」）+ `days`（默认 20，范围 5~120）。返回按日期升序的 `rows`：`date/close/changePct/mainNet/superLargeNet/largeNet/mediumNet/smallNet`（净流入，元，正=流入）与各自 `*Pct` 净占比（%）；`summary`：`days / latestDate / latestMainNet / latestMainPct / mainNetSum / mainNetSumYi / 各分项合计 / positiveDays / negativeDays / maxInflowDay / maxOutflowDay`。实时源为东财公开资金流接口（`push2his.eastmoney.com/.../fflow/daykline/get`，lmt=0 取约 120 个交易日）；`--offline` 或实时失败自动回退 `mcp/moneyflow-snapshot.json`（`_scripts/collect-moneyflow.mjs` 生成：universe 内 28 只 A 股 × 最近 20 个交易日，141,575 bytes，`via=static`、`meta.stale=true`）；`parseMoneyFlowKlines` 纯函数带真实日历校验（`2026-13-99` 之类剔除）、空值保持 null。同步 `docs/API.md` 工具表/参数细节/示例、`mcp/README.md`（14 工具）、`skills/openfinlens/SKILL.md`（`## MCP tools (14)` + Money flow 段落）、`AGENTS.md`、`README.md`、`docs/ARCHITECTURE.md`、`docs/TV-ROADMAP.md`、`mcp/package.json`（收录快照）、`_test/round4.test.mjs`（工具数 13→14）。
- **验证**：`node _test/run-all.mjs --offline` → 共 67 组（离线 61 全绿 / 实网 6 跳过）；新增 `round7.test.mjs` 7 项（解析/归一等价/快照结构与体积/静态截尾/MCP 离线汇总自洽/错误语义/契约同步）；在线实测 `fetchMoneyFlow('sh600519')` 返回 120 日、最新 2026-12-18 主力净流入 -137,194,160 元；`callTool('get_money_flow',{symbol:'贵州茅台',days:6})` 在线返回 `via=live:eastmoney`、name=XD贵州茅；离线返回 `via=static`、`meta.stale=true`、rows=5 与自洽 summary；非 A 股/未知标的/缺参均 `isError` 可读中文。
- **下一轮候选**：M2 剩余（PE/PB 估值分位、北向资金）；M1.3 公告原文 / 财报日历；把资金流接进终端详情页（近 N 日主力净流入迷你条）；继续子智能体真实用户模拟。

### Round 8 — 2026-12-19（详情页「资金流」第五页签：把 MCP 资金流能力接到终端）
- **新增（数据视图）**：`_scripts/collect-moneyflow.mjs` 增加 `compactMoneyFlow(snapshot, days=10)` 并写出 `data/moneyflow.json`（28 只 A 股 × 最近 10 个交易日 × 7 个展示字段：date / close / changePct / mainNet / mainPct / superLargeNet / largeNet；约 40KB；非有限值一律归一 null，不补 0）；采集脚本补主流程守卫（import 不再触发采集）。
- **新增（UI 能力）**：详情页「财报摘要」升级为五页签——关键指标 / 利润表 / 资产负债表 / 现金流量表 / **资金流**。资金流页签显示：顶部汇总行（近 10 日主力净流入合计折亿、净流入/净流出天数、最新一日净流入与净占比）+ 7 列网格表（日期降序、收盘、涨跌幅、主力净流入、主力净占比、超大单净流入、大单净流入；金额折亿；首列 sticky；窄屏右缘渐隐可横滚）；`ensureMoneyFlow` 缓存 + 在飞去重 + 失败安静回退；沿用 `switchFinTab` 的 `state.detail`/`isConnected` 竞态守卫；KPI 渲染后 `requestIdleCallback` 同时预取三表与资金流；五页签在 390px 折成 3+2 两行铺满（首行三等分、次行两枚对半分）。净流入只显示带正负号数字（不借用涨跌色，遵守「涨跌色只表涨跌」）。
- **验证**：`node _test/run-all.mjs --offline` → 共 68 组（离线 62 全绿 / 实网 6 跳过）；新增 `round8.test.mjs` 4 项（compactMoneyFlow 白名单/NaN→null、落盘视图一致性与体积预算、五页签接线与 7 列/汇总/竞态/预取、样式契约）；本地 CDP 实测桌面/移动：五页签宽度正确（移动 117×3 + 177×2）、资金流 10 行 × 7 列、汇总「近 10 个交易日主力净流入合计 -9.34 亿 · 净流入 2 天 / 净流出 8 天 · 最新 12-18 -1.37 亿（净占比 -2.72%）」、0 溢出 0 异常；截图 `_qa/r8-d-flow.png`、`_qa/r8-m-flow.png`。
- **下一轮候选**：M2 剩余（PE/PB 估值分位、北向资金）；M1.3 公告原文 / 财报日历；资金流折线/柱状迷你图与区间切换（5/10/20 日）；K 线共享底轴；继续子智能体真实用户模拟。

### Round 8.5 — 2026-12-19（按 verifier 真实用户模拟验收报告二次迭代：6 项缺陷修复）
- **背景**：`verifier` 子智能体用无头 Edge 对线上站做桌面 + 移动真实点击流（搜索/详情/财报页签/事件/宏观/对比/持仓/换肤），抓出 6 项可复现缺陷；本轮逐条根因修复并补回归测试。
- **修复**：
  1. 预测档位百分比列右缘不齐（实测相差 34px）：根因 `03-panels.css` 的 `.pm-out .pm-chg, .pm-out .pm-out-p { flex:none }` 后置覆盖了 Round 5 的 44/48px 定宽 → 改 `.pm-out .pm-out-p{flex:0 0 44px}` / `.pm-out .pm-chg{flex:0 0 48px}` / `.pm-out .pm-out-na{flex:0 0 auto}`。
  2. 对比图不跟日光主题重绘（切日光后 canvas 仍深色底）：`applyTheme` 漏了 CompareView 自持图表 → `CompareView.retheme()` 导出 + `app.js applyTheme` 调用 + `createCompare.applyTheme` 重压 `rightPriceScale.scaleMargins {top:.10,bottom:.04}`。
  3. 1×1 布局下「联动」按钮 disabled 却挂着 `aria-pressed="true"` + 琥珀选中态：`index.html` 初始改 `aria-pressed="false"` + title「切到 1×2 / 2×2 多图布局后可用」；`app.js` 两处（`applyMultiLayoutUi` 与图表类型切换）统一三态（disabled / active / aria-pressed / title）。
  4. 对比页快捷区间按钮点击后无选中态：`syncControls()` 按 `state.start/end` 反推命中预设并同步 `.active` / `aria-pressed`（手动改日期全部熄灭），点击时先 `syncControls()` 再 `persist(); refresh()`。
  5. 持仓保存成功提示被 `setEdit(null)` 里的 `setStatus('')` 同步覆盖：`save()` 先收集 `okMsg`，`setEdit(null)` 之后再 `setStatus(okMsg)`。
  6. 有持仓但行情/汇率未到位时统计副文案仍写「还没有记录」：改三元式（`n>0` →「行情/汇率未到位，暂无法折算」）。
- **测试**：新增 `_test/round85.test.mjs` 6 项（档位定宽 / 对比图换肤 / 联动三态 / 区间选中 / 持仓提示顺序 / 统计副文案）并登记 `run-all.mjs`；`node _test/run-all.mjs --offline` → 共 69 组（离线 63 全绿 / 实网 6 跳过）。
- **发布**：版本 bump `20261218k` / `ofl-v18`（`index.html`、`desktop.html`、`sw.js`）。
- **发布与线上核验**：提交 `201beff` → `deploy-pages` run `50460307626` 成功；线上 HTTP 核验 `index.html` 已切 `20261218k`、`sw.js` 为 `ofl-v18`，`bundle.css` 含 `.pm-out .pm-out-p{flex:0 0 44px;}`、`bundle.js` 含 `CompareView.retheme()`。

### Round 9 — 2026-12-19（MCP 第 15 个工具：A 股公告检索 get_announcements）
- **精简/无新增依赖**：公告请求复用 `live-sources.mjs` 既有的 `cnFlowTarget` + `fetchJsonTimed`（零新请求层、零第三方依赖）；解析只用三字段白名单（`noticeDate/title/type`），标题去掉东财自带的「贵州茅台:」证券简称前缀；`parseAnnouncements` 与 `parseMoneyFlowKlines` 同口径做真实日历校验（`2026-13-99` 这类格式合法的脏行也会被剔除，由 `round9.test.mjs` 实测抓出后补上）。
- **新增（MCP / 快照）**：第 15 个工具 `get_announcements`（A 股公告检索）：`symbol`（sh/sz/bj + 6 位 / 中文名 / 拼音经 universe 解析，非 A 股提前报「只支持 A 股」）+ `limit`（默认 10，范围 1~20）+ `since`（可选 `YYYY-MM-DD`，只保留披露日期不早于该日的条目，坏格式提前报可读错误）。返回按披露日期倒序的 `rows[{noticeDate,title,type}]` 与 `summary{count,latestDate,latestTitle,earliestDate,typeCount,byType}`；实时源为东财公开公告索引 `np-anotice-stock.eastmoney.com/api/security/ann`（`ann_type=A`，按披露时间倒序、去重、按日期降序）；`--offline`/失败自动回退 `mcp/announcements-snapshot.json`（`_scripts/collect-announcements.mjs` 生成：28 只 A 股 × 最近 10 条，38,803 bytes，`via=static`、`meta.stale=true`）；`meta.dataset='announcements.stock'`，仅收录披露日期/标题/分类，不含正文与链接，不构成投资建议。
- **验证**：`node _test/run-all.mjs --offline` → 共 70 组（离线 64 全绿 / 实网 6 跳过）；新增 `round9.test.mjs` 7 项（解析纯函数含日历校验与冒号前缀误伤防护/selectAnnouncements 先过滤后截取/快照结构与体积/静态截尾与 since/MCP 离线摘要自洽/错误语义/文档与包清单契约），`round4/round7` 工具数同步 15；在线实测 `get_announcements('sh600519', limit:5)` 返回 `via=live:eastmoney`、首条「贵州茅台2026年中期权益分派实施公告」（2026-12-12，分配方案实施）；离线返回 `via=static`、`stale=true` 与一致 summary；AAPL / 缺 symbol / 坏 since / 无快照标的均 `isError` 可读中文；快照内 0 条非法日期。
- **同步文档**：`docs/API.md` 工具表/5.1 参数/示例、`mcp/README.md`（15 工具）、`skills/openfinlens/SKILL.md`（`## MCP tools (15)` + Announcements 段 + 去掉「announcements 未覆盖」旧声明）、`AGENTS.md`、`README.md`、`docs/ARCHITECTURE.md`、`docs/TV-ROADMAP.md`、`mcp/package.json`（收录 `announcements-snapshot.json`）、LOOP backlog M1.3 更新。
- **发布与核验**：提交 `e0f4254` → `deploy-pages` run `50460847918` 成功；随后按顾问复核补丁：带 `since` 时实时先扩窗到最多 20 条再过滤（此前先按 limit 截取会漏掉更早但符合条件的公告）+ 标题前缀仅当冒号前像证券简称（2~8 字且不含「关于/公告/报告/通知/批复/决议/说明/的/会」）才剥离；真实线上 180 条标题扫描：179 条冒号前缀均为证券简称、0 条异常，`round9.test.mjs` 7 项全绿。
- **下一轮候选**：M2 估值（PE/PB 分位、北向资金）；把公告接进终端详情页（公告列表/时间线）；财报日历；继续子智能体真实用户模拟复测。

### Round 10 — 2026-12-19（精简采集骨架 + 详情页「最新公告」区块：把 get_announcements 能力接进终端）
- **精简**：把 `collect-moneyflow.mjs` 与 `collect-announcements.mjs` 重复的「读 universe A 股清单 → 并发抓取（单只重试一次）→ 部分失败沿用旧快照并记 mergedFromPrevious → 整轮无新数据不覆盖」抽成 `_scripts/lib/collect-universe.mjs`（`universeAShares` + `collectUniverse`）；两个采集脚本各自只保留 `compact*` 纯函数与 `main()`，不再各写一套重试/合并/旧快照回退。
- **新增（数据视图）**：`collect-announcements.mjs` 增加 `compactAnnouncements(snapshot, limit=6)` 写出 `data/announcements.json`（28 只 A 股 × 最近 6 条 × 3 字段 `noticeDate/title/type`，约 25KB；缺失归一 null/空串，不补造）；重构后实测重跑成功（快照 38,933 bytes + 视图 24,986 bytes）。
- **新增（UI 能力）**：详情页新增「最新公告」区块（`#detailAnn`，紧跟财报摘要之后，与 `#detailFin` 同级；正常/日K不足两处详情骨架都挂载）。`ensureAnnView` 缓存 + 在飞去重，`openDetail` 与报价/K线并行预取；复用 `finKeyOf(t)`（搜索直达 `EM:1.600519` 形态同样命中）；`loadDetailAnnouncements` 带 `state.detail !== t` 与 `host.isConnected` 竞态/离页守卫；仅 A 股，非 A 股不拉不占位，失败/无快照安静留空。每行三列（披露日期 / 分类 / 标题），无链接无正文；窄屏 ≤640 折两行（日期+分类一行、标题独占一行），标题 `text-wrap:pretty` + `overflow-wrap:anywhere` 兜底长标题；间距全部走 `--sp-*` 令牌。
- **验证**：`node _test/run-all.mjs --offline` → 共 71 组（离线 65 全绿 / 实网 6 跳过）；新增 `round10.test.mjs` 6 项（compactAnnouncements 白名单/视图一致性与体积/详情区块接线与竞态守卫/样式契约/采集骨架抽取/版本 bump）；本地无头 Edge 实测桌面 1440：6 行三列对齐（日期 x=32/宽92、分类 x=136/宽104、标题 x=252/宽1156）、区块位于财报摘要之下、0 横向溢出 0 JS 异常；移动 390：两行布局（日期 16/2178/70、分类 94/2177/280、标题 16/2200/358，行高 64）、0 溢出；`#symbol=EM%3A1.600519` 正确显示「贵州茅台」公告、`#symbol=usAAPL` 无公告区块；截图 `_qa/r10-d-ann-dark.png`、`_qa/r10-d-ann-day.png`、`_qa/r10-m-ann.png`。
- **下一轮候选**：M2 估值（PE/PB 分位、北向资金）；详情页公告与事件时间线合并；财报日历；继续子智能体真实用户模拟复测。

### Round 11 — 2026-12-19（MCP 第 16 个工具：A 股估值快照 get_valuation）
- **精简/复用**：估值采集直接复用 Round 10 抽出的 `_scripts/lib/collect-universe.mjs`（`collectUniverse` 泛化出 `isFresh` 谓词与旧快照合并判断，支持无 `rows` 的指标型快照，公告/资金流脚本零改动）；请求仍走既有 `cnFlowTarget` + `fetchJsonTimed`，零新增依赖。
- **口径自证**：`f162/f163/f164` 三个 PE 字段先用 `data/financials.json` 反推核对——sh600519 静态 PE 23.03 ↔ 2025 年报净利 823.2 亿、TTM PE 23.07 ↔ TTM 821.6 亿、动态 PE 22.05 ↔ 前三季年化 859.6 亿（sh601398 同样吻合），确认依次为动态(年化最新期)/静态(最近年报)/TTM(最近四季)，不靠猜测标注。
- **新增（MCP / 快照）**：第 16 个工具 `get_valuation`（A 股估值快照）：`symbol`（sh/sz/bj + 6 位 / 中文名 / 拼音经 universe 解析，非 A 股提前报「只支持 A 股」）。返回 `price`、`totalMarketCap` / `floatMarketCap`（元，另给 `*Yi` 亿元）、`peDynamic` / `peStatic` / `peTtm`、`pb`、`turnoverPct`、`roe`、`grossMargin` / `netMargin` / `debtRatio`、`revenueYoY` / `netProfitYoY`；亏损股负 PE 原样保留、缺失归一 null 不补 0；实时源 `push2.eastmoney.com/api/qt/stock/get`（`fltt=2`），`--offline`/失败自动回退 `mcp/valuation-snapshot.json`（`_scripts/collect-valuation.mjs` 生成：28 只 A 股，10,196 bytes，`via=static`、`meta.stale=true`）；`meta.dataset='valuation.stock'`，note 明确「不判断贵贱、不构成投资建议」。
- **验证**：`node _test/run-all.mjs --offline` → 共 72 组（离线 66 全绿 / 实网 6 跳过）；新增 `round11.test.mjs` 6 项（parseValuation 映射/缺失/负 PE、快照 14 字段与市值量级 + 两项 PE 口径守卫、staticValuation、MCP 离线自洽、错误语义、16 工具文档与包清单契约），round4/7/9 工具数同步 16；在线实测 `get_valuation('sh600519')` 返回 `via=live:eastmoney`：PE 动 22.05 / 静 23.03 / TTM 23.07、PB 7.92、总市值 18,956.74 亿；离线返回 `via=static`、`stale=true`；AAPL / 缺 symbol / 无快照标的均 `isError` 可读中文。
- **同步文档**：`docs/API.md` 工具表/参数/示例、`mcp/README.md`（16 工具）、`skills/openfinlens/SKILL.md`（`## MCP tools (16)` + Valuation 段 + 描述）、`AGENTS.md`、`README.md`、`docs/ARCHITECTURE.md`、`docs/TV-ROADMAP.md`、`mcp/package.json`（收录 `valuation-snapshot.json`）。
- **下一轮候选**：把估值接进终端详情页（估值读数/PE 分位）；verifier 复测报告修复；公告与事件时间线合并；财报日历。

### Round 12 — 2026-12-19（详情页「估值快照」区块：把 get_valuation 能力接进终端 + PE 口径自证）
- **精简/复用**：估值视图新增 `compactValuation(snapshot)`（8 个展示字段 + name/code 白名单，非有限值归一 null，亏损股负 PE 保留）；区块读数格直接复用财报摘要的 `finKpi()` 与 `.breadth-grid.tech-kpi`（桌面 3×2 / 窄屏 2×3），不另写一套卡片；`valuationBlockHTML` 与 `announcementBlockHTML` 同用 `.section-head` 与 24px 段间距；快照 name 改取 universe 中文名（去掉「XD」除权前缀）。
- **新增（数据视图 + UI 能力）**：`_scripts/collect-valuation.mjs` 增加写出 `data/valuation.json`（28 只 A 股，6,358 bytes）；详情页在「财报摘要」与「最新公告」之间新增「估值快照 · 「名称」」区块（`#detailVal`；`ensureValView` 缓存 + 在飞去重，`openDetail` 与报价/K线并行预取，复用 `finKeyOf(t)`，`state.detail !== t` / `isConnected` 竞态守卫，仅 A 股、失败安静留空）。6 格读数：总市值 / 流通市值（≥1 万亿折「X.XX 万亿」否则「X.XX 亿」）/ 市盈率（TTM，sub 动态·静态）/ 市净率 / 净资产收益率 / 换手率；亏损股 PE 显示「亏损」并在副文案注明「亏损期 PE 为负 · 动态 -12.73 · 静态 -12.47」；副文案 `word-break: keep-all` + 不换行空格绑定数值对，窄屏只在 `·` 处换行（不会把「静态」拆字）。
- **验证**：`node _test/run-all.mjs --offline` → 共 73 组（离线 67 全绿 / 实网 6 跳过）；新增 `round12.test.mjs` 5 项（compactValuation 白名单/视图一致性与体积/区块接线与 finKpi 复用/样式契约/版本保持 l）；本地无头 Edge 实测桌面 1440：6 格 3×2（x=33/491/949，宽 458；y=743/847）、区块顺序 财报(372)→估值(712)→公告(977)、0 溢出 0 JS 异常；移动 390：2×3（x=17/195，宽 178），副文案按「动态 22.05 ·」「静态 23.03」干净换行、0 溢出；`#symbol=sh601012`（隆基绿能）显示「亏损」+ 负 PE 说明；`#symbol=EM%3A1.600519` 正常、`#symbol=usAAPL` 无估值区块；截图 `_qa/r12-d-val.png`、`_qa/r12-m-val.png`。
- **下一轮候选**：等 verifier 线上复测报告并修复；公告与事件时间线合并；财报日历；估值与财报口径联动（PE 分位/行业对比）。

### Round 13 — 2026-12-19（get_stock_brief 一页纸简报并入估值快照分项）
- **精简/复用**：`get_stock_brief` 的估值分项直接调用第 16 工具 `tGetValuation(...)`（实时优先 / 离线回退静态快照 / 分项自带 `via`/`stale`），不另写取数逻辑；非 A 股返回 `valuation=null`，与 `financials=null` 同一口径。
- **新增/增强（MCP）**：`get_stock_brief`（一页纸事实简报）新增 `valuation` 分项（仅 A 股）：`totalMarketCap` / `floatMarketCap` 及 `*Yi` 亿元、`peDynamic` / `peStatic` / `peTtm`、`pb`、`turnoverPct`、`roe`；分项走静态快照时记入 `staleParts`（`meta.stale=true` + `滞后分项` 注明），失败进 `errors` 不阻断其它分项；`meta.source` 补 `get_valuation`，note 说明「不判断贵贱」。
- **验证**：`node _test/run-all.mjs --offline` → 共 73 组（离线 67 全绿 / 实网 6 跳过）；`round4.test.mjs` 11 项补断言（A 股简报 `valuation.via=static`、`stale=true`、`peStatic`/`totalMarketCapYi` 为数字；`usAAPL` 的 `valuation=null`）；同步 `docs/API.md` 工具表/5.1 stock brief 条/示例、`mcp/README.md`、`skills/openfinlens/SKILL.md`、`AGENTS.md`。
- **发布与线上核验（R10–13）**：提交 `762a20e`（R10 公告区块/采集骨架）/ `6afcdce`（R11 get_valuation）/ `8ed116e`（R12 估值区块）/ `d8dbe86`（R13 简报估值分项）→ `deploy-pages` run `50464416611` 成功；线上 HTTP 核验 `index.html` 为 `20261218l`、`sw.js` 为 `ofl-v19`、`data/announcements.json`（200）与 `data/valuation.json`（200）可读、`bundle.js` 含 `announcementBlockHTML` / `valuationBlockHTML`。

### Round 14 — 2026-12-19（verifier 第 2 轮线上复测报告：Round 8.5 五过一 + 修复 5 项）
- **verifier 复测结论（线上 k/v18，桌面 1440 + 移动 390，真实点击流）**：6 项修复中 5 项通过——对比图日光重绘（dark `[19,19,19]`→daylight `[255,255,255]`→dark 恢复，移动一致）、联动三态（1×1 disabled/aria=false/无 active → 1×2 enabled/true/active → 切回恢复，桌面+移动）、快捷区间选中（点近5年点亮、手动改日期全部熄灭）、持仓保存提示（0/0.4/1.6/2.6s 均显示「已记录 XD贵州茅」且落盘、刷新保留）、持仓统计双分支（空态「还没有记录」；断行情后「行情/汇率未到位，暂无法折算」实机触发）；第 1 项部分通过：12 张卡 10 张 0.00px，2 张独立问句卡尾行「不可相加」仍偏 231.6px（桌面）/138.95px（移动）。控制台 0 站内 JS 异常（187 条全为上游 push2delay/ifzq/binance/push2his 的 CORS/空响应）。
- **根因与修复（Round 14）**：
  1. 独立问句尾行错位：`pmview.js restRow` 非 partition 分支不渲染 `.pm-out-bar`（flex:1 撑开），`.pm-out-p` 失去右推 → `03-panels.css` 加 `.pm-out-rest .pm-out-na { margin-left: auto; }`（配既有 `flex:0 0 auto` 按内容宽），本地合成 DOM 实测普通行与尾行 `.pm-out-p` 右缘差 0.0px（420px / 340px 两宽）。
  2. 持仓搜索币对：`[A-Z0-9]{4,11}USDT` 要求前缀 ≥4 位，BTCUSDT/ETHUSDT（3 位）落不进本地分支 → 改 `{3,11}`；本地实测 BTCUSDT / ETHUSDT / DOGEUSDT 均出候选。
  3. K 线源失败时 `#syncToggle` 停在 HTML 默认可点未选中：`index.html` 初始加 `disabled` + `openDetail` 早段（作图前）调 `applyMultiLayoutUi()` 收敛三态；本地 700ms 与 9.5s（无 canvas 的失败态）均 disabled=true / aria-pressed=false / 无 active。
  4. 布局菜单选完不收起：`layoutMenu change` 后调 `setDetailMenu(el.layoutToggle, false)`；实测选 1×2 后 hidden=true 且联动钮 enabled/pressed，切回 1×1 同样收起并恢复禁用。
  5. 移动触控目标偏小（顶栏 icon 28px、页签 31px）：≤640 断点给 `.topbar .icon-btn` 36×36、`.topbar .cmd-btn` min-height 36、`#brandHome` 36×36、`.subnav-tabs .tab` min-height 36；实测 390px：brandHome 36×36、cmdOpen 48×36、alertBell 42×36、themeToggle 36×36、settingsBtn 42×36、subnav tab 40×36、0 横向溢出。
- **验证**：`node _test/run-all.mjs --offline` → 共 74 组（离线 68 全绿 / 实网 6 跳过）；新增 `round14.test.mjs` 6 项（尾行 auto 规则顺序/币对正则样例/联动初始 disabled + openDetail 收敛/布局菜单收起/移动触控规则在 640 断点内/版本 m·v20），round10/12 版本断言同步 `20261218m` / `ofl-v20`。
- **发布**：版本 bump `20261218m` / `ofl-v20`（index/desktop/sw）；随 R10–14 部署。
- **发布与线上核验**：提交 `a040434` → `deploy-pages` run `50464965486` 成功；线上 HTTP 核验 `index.html` 为 `20261218m`、`sw.js` 为 `ofl-v20`；线上无头 Edge 实测（1440/390）：详情页 财报(372)→估值(712)→公告(977) 三区块齐全（估值 6 格：总市值 1.90 万亿 / 流通市值 1.90 万亿 / PE TTM 23.07 / PB 7.92 / ROE 24.47% / 换手率 0.27%；公告 6 行）、`#syncToggle` 初始 disabled/aria-pressed=false/无 active、布局菜单选 1×2 与切回 1×1 后均 hidden=true 且三态正确、合成 DOM 尾行与普通行右缘差 0px、持仓搜 BTCUSDT 出候选、移动顶栏 36×36 / 48×36 / 42×36 / 36×36 / 42×36 与二级页签 40×36、移动详情 0 横向溢出、0 站内 JS 异常；截图 `_qa/r14-live-d.png`、`_qa/r14-live-m.png`。

### Round 15 — 2026-12-19（MCP 第 17 个工具：A 股财报预约披露日历 get_earnings_calendar）
- **精简/复用**：采集复用 `_scripts/lib/collect-universe.mjs`（28 只 A 股各取最近 8 个报告期，重试/旧快照合并沿用骨架）；请求复用 `cnFlowTarget` + `fetchJsonTimed`；快照行只保留 9 个白名单字段；零新增依赖。
- **口径说明**：「是否已披露」以实际披露日存在为唯一口径（实测东财 `IS_PUBLISH` 过滤/取值不可靠——`(IS_PUBLISH='0')` 过滤返回的仍是已披露行，故不采用该字段做判定）；报告名去空格（「2026年 三季报」→「2026年三季报」）；非法日历日期（如 2026-13-99）与重复 code+reportDate 一律剔除。
- **新增（MCP / 快照）**：第 17 个工具 `get_earnings_calendar`（A 股财报预约披露日历）：`symbol?`（可选，A 股 sh/sz/bj + 6 位 / 中文名 / 拼音；省略则走日历模式）、`from?`/`to?`（YYYY-MM-DD 预约披露日窗口，日历模式缺省「今天起 90 天」）、`limit?`（默认 10，范围 1~50）。个股模式按报告期倒序返回最近报告期；日历模式按预约披露日升序；`symbol`+`from/to` 按预约披露日过滤。每行 `code/name/reportDate/reportName/appointDate/firstAppointDate/actualPublishDate/published/residualDays`；`summary` 给 `count/publishedCount/unpublishedCount/latestReportDate/latestReportName/nextAppointDate`。实时源为东财数据中心 `datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_PUBLIC_BS_APPOIN`；`--offline`/失败自动回退 `mcp/earnings-snapshot.json`（`_scripts/collect-earnings.mjs` 生成：28 只 × 8 期，52,475 bytes，`via=static`、`meta.stale=true`）；`meta.dataset='earnings.calendar'`，note 明确「预约日可能提前/延后，以公司公告为准，不构成投资建议」。
- **验证**：`node _test/run-all.mjs --offline` → 共 75 组（离线 69 全绿 / 实网 6 跳过）；新增 `round15.test.mjs` 6 项（parseEarningsRows 映射/去重/非法日期/已披露口径、快照结构与体积、staticEarningsSymbol/Calendar 截断与升序、MCP 离线个股+区间+symbol 叠加区间、错误语义、17 工具文档/包清单/骨架复用契约），round4/7/9/11 工具数同步 17；在线实测：默认窗口（2026-12-19 ~ 2027-03-19）返回 1 条「奥精医疗 2026-12-31 2026年三季报 未披露」；离线 `symbol=贵州茅台 limit=4` 返回 4 期（首条 2026-09-30 三季报 预约/实际披露 2026-10-31）；AAPL / 坏日期 / from>to / 无快照标的均 `isError` 可读中文。
- **同步文档**：`docs/API.md` 工具表/参数/示例、`mcp/README.md`（17 工具）、`skills/openfinlens/SKILL.md`（`## MCP tools (17)` + Earnings calendar 段 + 描述）、`AGENTS.md`、`README.md`、`docs/ARCHITECTURE.md`、`docs/TV-ROADMAP.md`、`mcp/package.json`（收录 `earnings-snapshot.json`）。
- **下一轮候选**：公告与事件时间线（终端）；行业估值对比；verifier 第 3 轮报告修复。
- **发布**：提交 `e5480a6` → `deploy-pages` run `50465997090` 与 CI 均成功（站点仍 m/v20，MCP/文档随 main 生效）。

### Round 16 — 2026-12-19（get_stock_brief 补全公告与财报披露安排分项）
- **精简/复用**：新增两个分项直接调用已有 `tGetAnnouncements` / `tGetEarningsCalendar`（实时优先 / 离线回退静态快照 / 分项自带 `via`/`stale`），不新增请求与解析逻辑；非 A 股保持 `null`。
- **增强（MCP）**：`get_stock_brief` 新增 `announcements`（最近 5 条公告：`noticeDate`/`title`/`type` + `count`/`latestDate`）与 `earnings`（最近 4 期财报披露安排：`reportDate`/`reportName`/`appointDate`/`actualPublishDate`/`published` + `latestReportDate`/`latestReportName`）分项；离线/静态走 `staleParts` 记入 `meta.stale`，失败进 `errors` 不阻断其它分项；`meta.source` 补 `get_announcements + get_earnings_calendar`，note 说明分项口径。
- **验证**：`node _test/run-all.mjs --offline` → 共 76 组（离线 70 全绿 / 实网 6 跳过；中途一次 insight.test 加密 K 线用例并行抖动，单跑与重跑均绿）；新增 `round16.test.mjs` 4 项（公告 5 条与快照一致、披露安排 4 期与快照一致、非 A 股全 null + 合规、文档契约），`round4.test.mjs` 11 项补断言；同步 `docs/API.md` 工具表/参数/示例、`mcp/README.md`、`skills/openfinlens/SKILL.md`、`AGENTS.md`。
- **发布**：提交 `007ce14` / `77bd000` → `deploy-pages` run `50467017506` 与 CI 均成功。

### Round 17 — 2026-12-19（verifier 第 3 轮线上验收报告修复：币对提示 + 无图表时联动钮禁用）
- **verifier 第 3 轮结论（线上 m/v20，桌面 1440 + 移动 390，真实点击流 + 全站探索）**：11 项验收 9 项通过——预测独立问句尾行对齐（真实 3 张独立问句卡 7 行右缘差均 0px；合成 DOM 差 0px）、布局菜单选完自动收起（1×2/2×2/单图后 hidden=true、原菜单中心命中 canvas）、移动顶栏/二级页签触控（36×36 / 47.5×36 / 42×36 / 36×36 / 42×36；页签 36px；首页与详情 0 横向溢出）、详情三区块与估值快照（顺序 fin→val→ann；6 格：总市值 1.90 万亿 / 流通 1.90 万亿 / PE TTM 23.07（动态 22.05 · 静态 23.03）/ PB 7.92 / ROE 24.47% / 换手 0.27%；桌面 3×2、移动 2×3、PE 副文案不拆字）、公告 6 行（日期倒序、桌面左缘 32/136/252、移动两行 grid-areas）、亏损股隆基「亏损」+ 负 PE 副文案、美股无区块 + EM 直达三区块、暗/日光对比度与分隔线正常、MCP 离线冒烟（get_valuation / get_announcements / get_stock_brief 含 valuation）通过；0 站内 JS 异常 / 0 console.error / 0 同源 4xx（网络错误全为上游源 CORS/空响应，页面诚实占位）。
- **未通过 2 项（中）与修复**：
  1. 持仓币对候选缺「币安币对（按回车选中）」提示：`runSearch` 把提示当 `emptyMsg` 传给 `paintResults()`，非空候选分支不渲染 → `paintResults(emptyMsg, hintMsg)` 双参，非空分支在列表前渲染 `.sr-hint`（`style.css` 全令牌样式）；本地实测 BTCUSDT/ETHUSDT 下拉含提示且回车可选（「已选 BTCUSDT，填数量后记账」）。
  2. 预存多图布局（`gfd_multiLayoutV1="1x2"`）+ K 线源失败时联动钮仍 enabled/active：`applyMultiLayoutUi` 只看布局是否 1x1，失败分支直接 return → 新增 `syncToggleNoChart()`（disabled + 去 active + aria-pressed=false + title「联动：K 线数据未加载，暂不可用」）；`applyMultiLayoutUi` 检测 `chartBox.off` 走该函数；K 线无数据分支与图表库加载失败分支均调用；本地实测（阻断 web.ifzq.gtimg.cn / push2his）chartBox `chart-box off`、无 canvas、联动钮 disabled/pressed=false/无 active、title 正确，布局 radio 仍回显 1x2。
- **同步**：`_test/round17.test.mjs` 3 项；round10/12/14 版本断言同步 `20261218n` / `ofl-v21`。
- **遗留低级观察（记入 backlog，不阻塞）**：D3 移动端顶栏/二级页签之外部分密集控件高度 22–34px（一级导航 32px、筛选 chip 26–28px、输入框 32px、分享 22px 等）；D4 主站 `index.html` 未注册 Service Worker（离线壳仅 desktop.html 注册，TV-ROADMAP PWA 离线壳仍为未勾选待办）。
- **验证**：`node _test/run-all.mjs --offline` → 共 77 组（离线 71 全绿 / 实网 6 跳过）。
- **发布与线上核验**：版本 bump `20261218n` / `ofl-v21`；提交 `865e2ad` → `deploy-pages` run `50470313293` 成功；线上 HTTP/无头 Edge 核验（1440）：`index.html`/`bundle.css`/`bundle.js` 均为 `?v=20261218n`、`sw.js` 为 `ofl-v21`；持仓搜 BTCUSDT 下拉含 `.sr-hint`「币安币对（按回车选中）」且回车选中「已选 BTCUSDT，填数量后记账」；正常 1×1 联动 disabled、选 1×2 后菜单收起且联动 enabled/pressed=true/active、切回 1×1 恢复禁用；阻断 K 线源（web.ifzq.gtimg.cn / push2his）且预存 `gfd_multiLayoutV1="1x2"` 时 chartBox 为 `chart-box off`、无 canvas、联动 disabled/pressed=false/无 active、title「联动：K 线数据未加载，暂不可用」、布局 radio 仍回显 1x2；0 JS 异常。
- **verifier 第 4 轮复验（线上 n/v21，聚焦快速验收）**：**PASS**——桌面 37/37、移动 30/30 断言全过：版本 `20261218n` / `ofl-v21`；BTCUSDT/ETHUSDT 候选 + `.sr-hint`「币安币对（按回车选中）」可见且回车选中；预存 1×2 + 阻断 K 线源时 chartBox `chart-box off`、无 canvas、联动 disabled/aria-pressed=false/无 active/title「联动：K 线数据未加载，暂不可用」、布局 radio 回显 1×2（预存 multiSync=true 严格变体同样正确）；正常 1×1 联动禁用 → 选 1×2 菜单收起且联动启用 → 切回 1×1 恢复禁用；详情三区块顺序 fin→val→ann 回归通过、0 横向溢出、0 站内 JS/console 异常（仅上游 push2delay 空响应）；证据 `_qa/verify-r7-{d,m}.json` 与截图 `verify-r7-{d,m}-portfolio-btcusdt.png`、`verify-r7-{d,m}-klinefail-persisted-1x2.png`、`verify-r7-{d,m}-detail-regression.png`。

### Round 18 — 2026-12-19（补 D4：主站 index.html 注册 Service Worker + 版本 o/v22）
- **背景**：verifier 第 3 轮观察 D4——主站 index.html 无 SW 注册代码（仅 desktop.html 有），主站访问不会填充 ofl-* 离线缓存；TV-ROADMAP 的 PWA 离线壳仍未勾选。
- **改动**：`apps/terminal/index.html` 在 bundle.js 之后加入与 desktop.html 相同的注册脚本 `if('serviceWorker' in navigator)addEventListener('load',function(){navigator.serviceWorker.register('sw.js')})`；版本 bump `20261218o` / `ofl-v22`（index/desktop/sw）；新增 `_test/round18.test.mjs` 3 项、round10/12/14/17 版本断言同步 o/v22。
- **验证**：`node _test/run-all.mjs --offline` → 共 78 组（离线 72 全绿 / 实网 6 跳过）；线上 HTTP 核验 index 含 `20261218o` 与 `serviceWorker`、sw.js 含 `ofl-v22`；线上无头 Edge 实测（全新 profile，1440）：`getRegistration().scope = https://5777-wq.github.io/openfinlens/`、`navigator.serviceWorker.ready` active = `.../sw.js`、`caches.keys() = ['ofl-v22']`、刷新后 `controller = .../sw.js`、页面 topbar 正常、0 JS 异常；资源版本均为 `?v=20261218o`。
- **发布**：提交 `b67f5b6` → `deploy-pages` run `50471367223` 成功。
- **verifier 第 5 轮快速验收（o/v22，SW + 核心回归）**：**PASS**（版本 `20261218o` / `ofl-v22`）：主站 SW 注册 scope=`/openfinlens/`、`ready.active=sw.js`、`caches=['ofl-v22']`、刷新后 `controller=sw.js`，首屏与刷新渲染正常；核心回归——详情三区块 fin→val→ann（公告 6 行 / 估值 6 格）、0 横向溢出、1×1 联动禁用；持仓 BTCUSDT 提示「币安币对（按回车选中）」+ 候选 + 回车选中（桌面+移动）；移动顶栏 36×36 / 47.5×36 / 42×36 / 36×36 / 42×36、0 溢出；0 站内 JS/console 异常、0 同源 4xx（仅上游 push2delay 空响应）；证据 `_qa/verify-r8-result.json` 与 8 张 `verify-r8-*.png`。
- **说明**：D3（移动端顶栏/页签之外密集控件高度 22–34px）未在本轮改动——它会改变信息密集工具条的密度与换行，需专项视觉评审；已记入 backlog。

### Round 19 — 2026-12-19（D3 子集：移动端一级导航与持仓加仓条触控高度 36px + 版本 p/v23）
- **背景**：verifier 第 3 轮 D3 观察——移动端顶栏/二级页签之外多类控件高度 22–34px。本轮先做低风险、独立行的两处：一级导航 `.primary-nav` 32→36px、持仓加仓条 `#portInput/#portShares/#portCost/#portSave` 32→36px（其余密集 chip/分享等控件仍留 backlog，需专项评审密度与换行）。
- **改动**：`01-shell.css` ≤640 断点 `.primary-nav { height: 36px }`；`03-panels.css` ≤640 断点新增 `.port-addbar` 控件 36px 规则（桌面 32px 规则保留）；版本 bump `20261218p` / `ofl-v23`（index/desktop/sw）；新增 `_test/round19.test.mjs` 3 项，round10/12/14/17/18 版本断言同步 p/v23。
- **验证**：`node _test/run-all.mjs --offline` → 共 79 组（离线 73 全绿 / 实网 6 跳过）；本地+线上无头 Edge 390 实测：`.primary-nav` 36px（`.nav-primary` 40×36）、`.topbar` 高度 93px（`--shell-topbar-real: 93px` 动态量测）、`.subbar` 顶边 93 = topbar 底边（无重叠）、二级页签 40×36；持仓 `#portInput 358×36 / #portShares 140×36 / #portCost 140×36 / #portSave 62×36`；0 横向溢出、0 JS 异常；版本 p/v23。
- **发布**：提交 `48c3d73` → `deploy-pages` run `50472628038` 成功。
- **verifier 第 6 轮快速验收（p/v23，移动触控 + 回归）**：**PASS**（版本 `20261218p` / `ofl-v23`）：移动 390 首页 `.primary-nav` 36px、6 个 `.nav-primary` 均 36px、`.topbar` 93px 无裁切、`.subbar` top=93 与 topbar 底齐平、二级页签 36px、0 溢出；持仓 `#portInput/#portShares/#portCost/#portSave` 高度均 36px、无重叠、中心可点命中、0 溢出；桌面 1440 详情三区块 fin→val→ann（top 1183/1523/1788）、公告 6 行、估值 6 格、1×1 下 `#syncToggle` disabled/aria=false/无 active；0 站内 JS/console 异常、0 同源 4xx（仅上游 push2delay 9 次空响应）；无旧 SW 缓存；证据 `_qa/verify-r9-audit.json` 与 `verify-r9-*.png`。（首跑因 verifier 自身脚本漏查 1×1 布局选中态误报，修正脚本重跑后 overallPass=true）

### Round 20 — 2026-12-19（离线壳加固：预缓存核心壳 + 静态 cache-first(ignoreSearch) + 缓存写入 await 落盘 + 版本 q/v24）
- **发现**：Round 18 主站注册 SW 后做严格离线实测（`Network.clearBrowserCache` 后断网重载）发现缓存键里没有 css/js——旧 `fetch` 处理器的 `caches.open(CACHE).then(put)` 未 await（fire-and-forget），worker 可能在写入完成前退出；静态分支 stale-while-revalidate 依赖浏览器内存缓存兜底，冷启动浏览器离线会掉样式；首访页面资源在 SW 接管前已加载，不会进 SW 缓存。
- **改动（`apps/terminal/sw.js`）**：PRECACHE 增加 `css/bundle.css`、`js/bundle.js`、`js/bundle-lazy.js`、`core/vendor/lightweight-charts.standalone.production.js`（不带 ?v 查询串），install 改 `Promise.allSettled` 逐项容错；静态分支改 Cache-First + `caches.match(req, { ignoreSearch: true })`（无 ?v 预缓存键匹配带版本查询串请求；发版换 CACHE/activate 清旧缓存，不卡旧资源）；data/static 两条分支都在 `respondWith` 的 async Promise 内 `await putIfCacheable(...)`，保证缓存写入随响应生命周期完成；数据分支保持 Network-First + 离线 503 JSON 兜底；activate 代际清理保留。版本 bump `20261218q` / `ofl-v24`；新增 `_test/round20.test.mjs` 4 项、round10/12/14/17/18/19 版本断言同步 q/v24。
- **验证**：`node _test/run-all.mjs --offline` → 共 80 组（离线 74 全绿 / 实网 6 跳过）；线上 HTTP 核验 `20261218q` / `ofl-v24`；线上两阶段无头 Edge 实测：①单次访问首页后 `ofl-v24` 缓存 7 项且 `hasCss/hasJs/hasLazy/hasVendor` 全 true、刷新后 controller 生效且缓存 11 项；②清 HTTP 缓存 + 断网重载：首页正常渲染（title 全球金融看板、topbar fixed 44px、view-market、sheets 1、bodyLen 937），详情渲染三区块（fin/val/ann、公告 6 行）；③冷启动第二个 Edge 进程（同 profile，导航前即离线）：首页仍从 SW 缓存渲染（topbar 44 fixed、view-market、sheets 2、bodyLen 922），两阶段 jsExceptions=0。
- **发布**：提交 `1055c78` → `deploy-pages` run `50474179215` 成功。
- **verifier 第 7 轮（q/v24，离线壳 + 回归）**：**PASS**（22/22 项机械检查；版本 `20261218q` / `ofl-v24`）：全新 profile 首访 `ofl-v24` 缓存 7 键（`/`、index、manifest、css/bundle.css、js/bundle.js、js/bundle-lazy.js、core/vendor/lightweight-charts.standalone.production.js，全无查询串）；刷新后 `controller=sw.js`、document/css/js/lazy 全部 `fromSW=true`（`transferSize=0`、`deliveryType=cache-storage`）；`clearBrowserCache` + offline 后首页（title/view-market/topbar fixed/0 溢出）与详情（view-detail、fin/val/ann、估值 6 格、公告 6 行、同源 15/15 SW 200）正常，恢复在线正常；在线回归详情三区块顺序 fin→val→ann、0 同源 4xx/5xx；0 站内 JS/console.error（104 条 network 均上游/离线 ERR_INTERNET_DISCONNECTED）；证据 `_qa/verify-r10-result.json` 与 `verify-r10-*.png`。
- **MCP stdio 端到端冒烟**：`mcp/server.mjs --offline` 走 JSON-RPC：initialize `2024-11-05`（server openfinlens）→ tools/list 17 工具（含 get_valuation/get_earnings_calendar/get_announcements/get_stock_brief）→ 四工具离线返回一致（估值 市值 18956.74 亿/PE 22.05·23.03·23.07/PB 7.92/ROE 24.47%；日历 4 期首条 2026-09-30 三季报；公告 3 条最新 2026-12-12；brief 含 quote/kline/financials/valuation/announcements 5/earnings 4/errors []）→ 未知工具 `UNKNOWN_TOOL` isError → resources/list 11 条；退出码 0。

### Round 21 — 2026-12-19（D3 第二批：移动端 chip/事件页签/热力 pill/对比页控件 36px + 问号/分享透明命中区 + 版本 r/v25）
- **背景**：verifier 第 3 轮 D3 观察 + Round 19 后线上 390px 实测——热力市场筛选 `.chip` 26px、热力工具 4 枚 `.pill` 28px、事件子视图 `.seg.seg-lg button` 34px、对比页 `#cmpInput` 32px / `#cmpAdd` 30px / `#cmpRetry` 26px / `.cmp-chip-x` 32px、事件卡 `.pm-share` 22px；行情「?」视觉 26px 且可点区仅 26px。
- **改动（仅 ≤640 移动断点，列宽/文案/桌面不变）**：`02-market.css` `.chip { min-height: 36px; }`（热力市场/美股指数/美股信号/事件类型/新闻/期权标的共用）、`.seg.seg-lg button` 与热力工具 4 按钮 `min-height: 36px`、`.pm-share::after { inset: -8px -2px; }`（44×36 透明命中区，视觉仍 22px 不压标题/正文）；`03-panels.css` 对比条 `.search-input/.icon-btn/.cmp-retry min-height:36px`、`.cmp-chip-x 36×36`（44px 胶囊内居中）；`style.css` 行情 `.ask::after` 26→36×36（left/top -5px，视觉圆圈保持 26×26）。版本 bump `20261218r` / `ofl-v25`；新增 `_test/round21.test.mjs` 4 项、round10/12/14/17/18/19/20 版本断言同步 r/v25；`run-all` 登记第 81 组。
- **验证**：`node _test/run-all.mjs --offline` → 共 81 组（离线 75 全绿 / 实网 6 跳过）；`round21` 4 项、`bundle` 12 项（CSS 产物新鲜、首屏 CSS 预算）、`tokens` 70 项（含窄屏 ? 视觉 26×26 守卫）全绿；本地 + 线上 390 无头 Edge 实测：热力 chip 4×36、热力工具 pill 4×36、事件子页签 3×36、对比 `#cmpInput/#cmpAdd/#cmpRetry/.cmp-chip-x` 均 36、`.pm-share::after` 44×36、`.ask::after` 36×36（`.ask` 本体 26）、热力/事件/对比/详情 0 横向溢出、0 JS 异常。
- **发布与线上核验**：提交 `b9545d6` → `deploy-pages` run `50476301931` 成功；线上 HTTP `index.html` = `20261218r`（无 q）、`sw.js` = `ofl-v25`、`bundle.css` 含移动 36px 规则；线上 390 实测同上并确认 `?v=20261218r`。
- **下一轮候选**：D3 尾巴（热力图例色块 `.heat-band` 命中区 30×26、页脚/详情行内文字链 20–25px）；公告与事件时间线合并；财报日历终端视图；行业估值对比。

### Round 22 — 2026-12-19（verifier 第 8 轮抓出 #cmpAdd 粗指针 40px → 显式压回 36px + 版本 s/v26）
- **verifier 第 8 轮（线上 r/v25，快速复验）**：41 项断言 40 过 / 1 失败；HTTP r/v25、移动热力 chip/pill 4×36、事件页签 3×36、`.pm-share::after` 44×36、`.ask::after` 36×36、对比 `#cmpInput/#cmpRetry/.cmp-chip-x` 36、离线壳（`ofl-v25` 7 键、刷新 3 资源 fromSW、清 HTTP 缓存离线渲染、恢复在线）、桌面三区块（fin→val→ann、公告 6 行、估值 6 格）均通过；唯一失败 `#cmpAdd` 在 390 触屏粗指针下 40px（`@media (pointer: coarse) .icon-btn { height: 40px }` 压过 min-height）。证据 `_qa/verify-r11-result.json` 与 4 张截图。
- **修复（`03-panels.css` ≤640）**：`.cmp-bar .search-input, .cmp-bar .icon-btn, .cmp-bar .cmp-retry { height: 36px; min-height: 36px; }`（更高特异性 `.cmp-bar .icon-btn` 显式压回 36，与输入/重试同高；桌面/其他 `.icon-btn` 粗指针 40px 不变）；版本 bump `20261218s` / `ofl-v26`；新增 `_test/round22.test.mjs` 2 项、round10/12/14/17/18/19/20/21 版本断言同步 s/v26；run-all 第 82 组。
- **验证**：`node _test/run-all.mjs --offline` → 共 82 组（离线 76 全绿 / 实网 6 跳过）；round22 2 项、round21 4 项、bundle 12 项、tokens 70 项全绿；线上 HTTP `20261218s`（无 r）/ `ofl-v26`；线上 390 实测 `#cmpInput 36 / #cmpAdd 36 / #cmpRetry 36 / .cmp-chip-x 36`、事件页签 36、`.pm-share::after` 44×36、`.ask::after` 36×36、0 横向溢出、0 JS 异常。
- **发布与线上核验**：提交 `59a5d28` → `deploy-pages` run `50477676312` 成功；线上实测同上并确认 `?v=20261218s`。离线壳版本 `ofl-v26` 沿用 Round 20 逻辑（本轮仅 CSS 单属性 + 版本串变更）。
- **下一轮候选**：D3 尾巴（热力图例色块 `.heat-band` 命中区 30×26、页脚/详情行内文字链 20–25px）；公告与事件时间线合并；财报日历终端视图；行业估值对比。

### Round 23 — 2026-12-19（verifier 第 9 轮抓出移动 `.cmp-chip-x` 4 字母代码宽 34.9px → flex 不收缩 36×36 + 版本 t/v27）
- **verifier 第 9 轮（线上 s/v26，42 项只读终验）**：**41/42 通过**，`overallPass=false`——HTTP s/v26 与 `ofl-v26`（预缓存 7 项）、移动热力 chip/tool 4×36、事件页签 3×36、`#cmpInput/#cmpAdd/#cmpRetry` 36（Round 22 修复确认）、`.pm-share::after` 44×36、`.ask::after` 36×36、`.primary-nav` 36、桌面 9 视图 0 溢出 0 JS 异常、详情三区块 fin→val→ann（估值 6 格 / 公告 6 行 / 5 页签）、离线壳 8/8（`ofl-v26` 7 键、清 HTTP 缓存离线刷新全部静态 fromSW、离线数据 503 JSON `{"stale":true,"offline":true}`、离线详情可渲染、恢复在线）均通过；唯一失败 `mobile.compare_chip_x_36x36`——高度全 36px，但 4 字母代码 SCHD/SPMO/SCHG 的 × 键宽实测 34.9px（QQQ/DIA/SPY 36px）。根因：`.cmp-chip` 窄屏 `flex: 1 1 calc(33.333% - 8px)`，`.cmp-chip-x` 只写 width/height/min-height，未禁 flex 收缩（`flex-shrink:1`、`min-width:auto`）被压约 1.1px。证据 `_qa/verify-r12-result.json` / `_qa/verify-r12-check.mjs` / `_qa/verify-r12-offline.png`。
- **修复（`03-panels.css` ≤640）**：`.cmp-chip-x` 改 `flex: 0 0 36px; width: 36px; min-width: 36px; height: 36px; min-height: 36px;`（不收缩 + 最小宽兜底；视觉/列宽/桌面不变）；版本 bump `20261218t` / `ofl-v27`（index/desktop/sw）；`round22.test.mjs` 增 1 项（Round 23 补修断言）、`round21.test.mjs` 规则断言同步；round10/12/14/17/18/19/20/21/22 版本断言同步 t/v27；总组数仍 82（复用 round22 组）。
- **验证**：`node _test/run-all.mjs --offline` → 共 82 组（离线 76 全绿 / 实网 6 跳过）；定向 round10/12/14/17/18/19/20/21/22 + bundle 12 项 + tokens 70 项全绿；`build-css.mjs` 重建（6 层 331KB → 238KB，minify 开）。
- **发布与线上复测**：提交 `04bec3a` → `deploy-pages` run `50480635471` success；第 9 轮同一 42 项脚本适配版本串后线上复测（`_qa/verify-r13-check.mjs` → `_qa/verify-r13-result.json`）：**42/42 全过，overallPass=true**（43.6s）——`.cmp-chip-x` 6 枚均 36×36（widthShortfalls []、flexShrink 0），HTTP `20261218t` / `ofl-v27`（预缓存 7 键），移动/桌面/离线壳各项全过；仅上游外部接口失败 126 次（0 站内数据/资源失败、0 站内 JS 异常）。3 个临时 profile 已回收，`_qa` 无 `.tmp-*` 残留。
- **下一轮候选**：余下 D3 尾巴（热力图例 `.heat-band` 命中区约 30×26、页脚/详情行内文字链 20–25px）；公告与事件时间线合并；财报日历终端视图；行业估值对比；PE/PB 历史分位与北向资金。

### Round 24 — 2026-12-20（产品主页入口显性化：README 首链 + 终端顶栏琥珀「产品主页」CTA，版本 20261220a / ofl-v28）
- **背景**：v4 落地页 `apps/terminal/landing.html`（真实 K 线首屏封面）已在 main 且线上 `/landing.html` 可访问，但 Pages 根 `/`、README「线上体验」与 GitHub homepageUrl 均指向终端首页，顶栏旧入口「官网」样式弱且 ≤860px 被 `.topbar-link { display: none }` 隐藏，容易误以为封面没有上传。
- **改动（保持 `/` 直达终端，老用户不多点一次）**：`README.md` 顶部首链改为「产品主页（真实 K 线封面）→ landing.html」、第二链「直接进终端 → /」，「怎么用」表格补产品主页行；`apps/terminal/index.html` `#landingLink` 文案「官网」→「产品主页」并加 `topbar-cta` 类；`apps/terminal/css/ui/01-shell.css` 新增 `.topbar-link.topbar-cta`（琥珀描边 + 淡琥珀底 + 600 字重，消费 `--accent-signature` / `--accent-soft` 令牌，`display:inline-flex` 让 641–860px 平板段保留，≤640px 压成 36px 高且 `padding: 0 var(--sp-8)` 与顶栏动作齐平）；`apps/terminal/landing.html` 三处「11 只读 MCP/数据工具」更正为 17；版本 bump `20261218t → 20261220a` / `ofl-v27 → ofl-v28`，重建 `css/bundle.css`（6 层 332KB → 239KB 源，minify 开），round10/12/14/17/18/19/20/21/22 版本断言同步，`round22.test.mjs` 增 Round 24 回归断言（总组数仍 82）。
- **验证**：`node _test/run-all.mjs --offline` → 共 82 组（离线 76 全绿 / 实网 6 跳过）；本地无头 Edge 1440 + 390 深/日光实测 `#landingLink` 可见可点（1440 74×28、390 66×36、琥珀 `rgb(240,165,0)` / 日光 `rgb(159,72,7)`），1920→320px 关键宽度 `overflowX=0`、顶栏元素零重叠、0 JS 异常；`/` 仍为终端「OpenFinLens · 全球金融看板」。
- **发布与线上核验**：提交 `6130e32` → `deploy-pages` run `50626566490` success；线上 HTTP `/index.html` 含 `20261220a`、`topbar-link topbar-cta`、`>产品主页</a>` 且无旧版本；`sw.js` 含 `ofl-v28`；`landing.html` 200 且三处 17 工具、无旧 11 文案；raw README 首链 landing 且含「产品主页」表格行。
- **下一轮候选**：落地页 v4 时代旧数字（`186.8 KB`、`52/52`、`33+37 模块`）与现版本对齐；余下 D3 尾巴（热力图例 `.heat-band` 命中区、行内文字链）；公告×事件时间线；财报日历终端视图；行业估值对比。

### Round 25 — 2026-12-20（落地页口径对齐现版本 + 产品界面移除 OSI「开源」措辞，版本 20261220b / ofl-v29）
- **背景**：Round 24 把落地页推到入口后，页面仍残留 v4 时代旧数字（186.8 KB / 52/52 / 37 扩展模块）并多处自称「开源」，与当前 17 工具、82 组测试和 MITNC-1.0（source-available，非 OSI 开源）不一致。
- **改动**：`apps/terminal/landing.html` 首屏关键传输 186.8→199.2 KB（index+bundle.css+bundle.js 的 gzip level 6 实测 199.2 KB）、离线测试门禁 52/52→76/76（另 6 组实网按需，总 82 组）、扩展懒加载模块 37→39（manifest files 72 / lazy 39 / 首屏 33）；标题 / meta / eyebrow / H1 / 页脚去除 OSI「开源」措辞（OPEN-SOURCE→SOURCE-AVAILABLE，公开源→公开数据源）；`apps/terminal/index.html` meta description、页脚「GitHub 开源仓库」→「GitHub 仓库」、设置提示「开源」→「源码可用」；版本 bump `20261220a → 20261220b` / `ofl-v28 → ofl-v29`，round10/12/14/17/18/19/20/21/22 版本断言同步，`round22.test.mjs` 增 Round 25 回归断言（总组数仍 82）。
- **验证**：`node _test/run-all.mjs --offline` → 共 82 组（离线 76 全绿 / 实网 6 跳过）；本地无头 Edge 1440/390 实测 landing/index：`overflowX=0`、eyebrow 无溢出、0 JS 异常、旧数字与「开源」零命中；`index` 资源版本统一 `?v=20261220b`。
- **发布与线上核验**：提交 `2496f0a` → `deploy-pages` run `50635368716` success；线上 `index.html` 含 `20261220b` / `GitHub 仓库` / `源码可用` 且无旧 20261220a；`sw.js` 含 `ofl-v29`；`landing.html` 200 含 199.2 KB / 76/76 / 39 扩展模块 / SOURCE-AVAILABLE，无 186.8 / 52/52 / 37 / OPEN-SOURCE / 开源。
- **下一轮候选**：余下 D3 尾巴（热力图例 `.heat-band` 命中区、行内文字链）；公告×事件时间线；财报日历终端视图；行业估值对比；PE/PB 分位与北向资金。

### 2026-12-21 — 第三方许可合规补齐（提交 4b81395）
- **修正**：`core/vendor/THIRD_PARTY.md` 路径对齐实际位置（`core/vendor/*`、`apps/terminal/assets/globe/countries-110m.json`、`apps/terminal/assets/icons/crypto/*.svg`）；`core/vendor/` 补全四份完整许可证正文：`LICENSE-Apache-2.0.txt`（lightweight-charts）、`LICENSE-ISC.txt`（topojson-client / d3-geo / d3-array / world-atlas，含各自版权行）、`LICENSE-MIT.txt`（d3-geo 上游 LICENSE 内 GeographicLib 的 MIT 条款）、`LICENSE-CC0-1.0.txt`（crypto icons）。查证 80 个加密图标中 43 个真实图标与 `spothq/cryptocurrency-icons` 字节级一致（CC0-1.0），37 个缺失币 `<text>` 占位为项目自绘（MITNC-1.0）；修正旧「MIT」误标、`app.js` 注释与 README License 说明；`core-registry.test.mjs` 增加路径与正文守卫。
- **验证**：`node _test/run-all.mjs --offline` → 82 组（离线 76 全绿 / 实网 6 跳过）；`git diff --check` 干净；远端 raw `THIRD_PARTY.md` 与四份许可证均 200；`deploy-pages` run `50714879166` success。

### 2026-12-26 — 终端全栈升级 + 6 源快讯标签流 + MCP 17→22 工具与本机记录同步桥
- **终端与百科**：导航重排（资产末位、美股信号默认隐藏）、基金持仓优先改版；「白话金融」同步至 306 条四段式术语，落地页内百科抽屉 `wiki-drawer.js` 与设置持久化开关 `academy-gate.js`；首页 12 栅格 DIY 小组件工作台（`home-layout.js`、`home-widgets.js`）、多实例世界地图、实时中美高频宏观与压力推演（`sources/macro-cn-us.js`）。
- **6 源 7×24 快讯与个人订阅标签**：`apps/terminal/js/sources/news.js` 与 `scripts/serve.mjs` 接入金十/财联社/华尔街见闻/格隆汇/东财 7×24/新浪 7×24，支持 16 类内置语义标签、自定义词、来源勾选、屏蔽词、重要程度与自选关联（`newsPrefsV1`），中英别名去重（lookbehind 边界）。
- **MCP 17→22 与 Skill 全记录接入**：新增 `scripts/serve.mjs` `GET/POST /_desktop/records` 与 `store.js` `Store.exportAllRecords()` + `window.PROXY === '/proxy'` 防抖同步桥（写 `.data-local/user-records.json` 或桌面端 `user-data/data-cache/user-records.json`，不上传云端）；MCP 新增 `get_news`（支持 `use_my_prefs`）、`get_macro_live`、`get_us_signals`、`search_glossary`、`get_user_records` 五个工具，同步 `skills/openfinlens/SKILL.md`、`docs/API.md`、`mcp/README.md`、`AGENTS.md`、`README.md`、`docs/ARCHITECTURE.md`、`docs/TV-ROADMAP.md` 与 `apps/terminal/landing.html`；新增 `_test/mcp-records.test.mjs`。

### 2026-12-26 — 方案三：共享盘面视野 + MCP `get_live_view` (#23) + 多厂商 AI 盘面助手与上下文压缩 Harness（20261226e / ofl-v37）
- **共享视野与外部联动**：新增 `screen-snapshot.js`（核心盘面/广度归因/聚焦标的/压缩 K 线摘要/快讯/可选 K 线截图/免 API 复制盘面文本），本地服务新增 `GET/POST /_desktop/live-view`、`POST /_desktop/mcp-tool`、`POST /_desktop/llm`（SSRF 白名单 + 系统代理 CONNECT 隧道 + SSE 流式透传）；MCP 新增第 23 个工具 `get_live_view`。
- **站内 AI 盘面助手与 Harness**：新增 `ai-providers.js`（13 个预设：OpenCode Go、OpenCode Zen、Command Code、OpenAI、Anthropic、Gemini、DeepSeek、OpenRouter、智谱 GLM、硅基流动、阿里云百炼、Ollama、自定义；支持 OpenAI Chat / Responses / Anthropic Messages 三协议与 Prompt Cache）、`ai-harness.js`（3 层上下文压缩：工具结果微压缩 / 行情时效淘汰 / 锚定 4 栏 `/compact` + 13 工具循环）与 `ai-drawer.js`；安全加固 `store.js` 排除 `aiCfg*` / `aiChat*` 不进 `user-records.json`；新增 `_test/ai-copilot.test.mjs`。

### 2026-12-26 — OpenCode Harness 路线 A 落地：6 大机制复刻（20261226f / ofl-v38）
- **改动（Step 1→7）**：`scripts/serve.mjs` 透传 `retry-after` / `retry-after-ms` / `x-ratelimit-reset-*`；`store.js` 两处排除正则加入 `aiSessions`；`ai-providers.js` 新增有序 `MODEL_CAPS` 能力表、`resolveModelCaps`、动态 `recommendedBudget`（manual/auto 兼容）、三协议精细 usage（Anthropic `input_tokens + cache_read + cache_creation` 合并、OpenAI 不重复加 cached）、Anthropic 多断点缓存（system + tools + 历史倒数第 2 个 user = 3 个断点）、带上限指数退避重试器（`parseRetryAfterMs` 30s 上限 / `isRetryableError` / `sleepAbortable` / 仅在首个 SSE chunk 前重试）；`ai-harness.js` 升级 `CompactionPart` 无损分界（`buildModelMessages` 恒定 `SYSTEM_PROMPT`、`sliceMessagesForPersistence` 工具成对）、`isOverflow` usage 优先、Token 保护窗 `pruneToolOutputs`（12000/3000 门槛）、`DOOM_LOOP_THRESHOLD=3` 稳定签名熔断（下一步 `tools: []`）、`truncateToolOutput` 金融结构化裁剪；`ai-drawer.js` + `03-panels.css` 新增多会话持久化（`aiSessionsV1` 上限 8，迁移旧 `aiChatV1`）、一键「继续生成」、中止保留部分输出、`Alt+T` 思考档位循环、重试/熔断提示、真实 token 仪表、压缩分界条并把「复制盘面」移入 `.ai-ctx-top` 让 `.ai-ctx-opts` 单行；`_test/ai-copilot.test.mjs` 扩展 6 大机制 + 429 透传 + `serve.mjs` retry-after 透传 + store 隔离；发版版本 `20261226f` / `ofl-v38`，round 版本守卫同步。
- **精简收益**：浮窗 `.ai-ctx-opts` 去掉孤立折行、头部/上下文栏更紧凑；工具入口超长 JSON 先结构化裁剪再纯文本兜底，避免无效上下文与重复输出；`pruneToolOutputs` 最小回收门槛与保护窗减少破坏 Prompt Cache 的无效改写；`CompactionPart` 保留历史浏览并降低压缩后重复压缩概率；`store.js` 隔离面扩至多会话，隐私边界更紧。
- **验证**：`node _test/run-all.mjs --offline` → 共 87 组（离线 81 组全绿 / 实网 6 跳过）；专项 `ai-copilot` 10 项、`tokens` 70 项、`bundle` 12 项、`minify` 122 项、`desktop-app` 10 项全绿；无头 Edge QA（`_qa/ai-harness-qa.mjs`）覆盖 1440 深色 / 1440 日光 / 390 移动端：0 JS 异常、0 横向溢出、`.ai-ctx-opts` 单行、`.ai-sess-row`/「继续生成」不裁切、`Alt+T` 与两处 select 同步、真实 token 仪表通过；截图 `_qa/ai-harness-dark-1440.png`、`_qa/ai-harness-daylight-1440.png`、`_qa/ai-harness-mobile-390.png`。
- **桌面端同步**：镜像 `apps/terminal/` 与 `scripts/serve.mjs` 至 `D:\OpenFinLens\resources\app-assets\`（未 kill 正在运行的 `OpenFinLens.exe`，需用户手动重启桌面端加载新版本）。
- **下一轮候选**：提交/推送本轮（当前工作区含前序未提交改动需归并）；OpenCode 其余原语（并发工具调度/子 Agent/文件编辑）按只读终端口径评估；桌面端重启后实测 SSE 429 重试与多会话恢复。

### 2026-12-26 — Harness Review 修复（20261226g / ofl-v39）
- **修复**：`ai-drawer.js` 持久化会话按 `sliceMessagesForPersistence` 裁剪消息时同步重置 `lastUsage/lastUsageMsgCount`（仅在消息数组完整保留时持久化实测 usage），`loadSessionIntoGlobals` 恢复时校验 `lastUsageMsgCount` 范围并向估算路径兜底；`ai-harness.js` `isOverflow` 要求 `0 < lastUsageMsgCount <= messages.length`，避免下标错位误判溢出；强制收尾（`tools: []`）阶段 `assistantMsg.toolCalls` 置空，杜绝模型仍返回 toolCalls 时留下孤立调用；`doCompact` 生成中直接拒绝并提示，避免与 `runTurn` 并发改会话；`clear` 同步重置 `sessionsState.byId[activeSessionId].title`；熔断提示与思考参数回退提示改为拼接；`loadCfg` 将无 `tokenBudgetMode` 的旧配置迁移为 `auto`（保留 `normalizeCfg({ tokenBudget: 16000 })` 的 manual 兼容语义）。
- **测试**：`_test/ai-copilot.test.mjs` 新增「Review 回归」1 项（usage 下标失效回退估算 / 强制收尾剥离孤立 toolCalls / 浮窗修复源码契约守卫），共 11 项；`_qa/ai-harness-qa.mjs` 种子改为旧配置（含 `tokenBudget: 16000` 无 mode）验证 auto 迁移、真实 token 仪表、清空后标题重置；版本 `20261226g` / `ofl-v39`，round10/12/14/17/18/19/20/21/22 版本断言同步；重建 JS/CSS bundle。
- **验证**：`node _test/run-all.mjs --offline` → 87 组（离线 81 全绿 / 实网 6 跳过）；`ai-copilot` 11 项、`tokens` 70 项、`bundle` 12 项、`minify` 122 项全绿；无头 Edge 三场景全部通过（含清空标题重置、0 JS 异常、0 横向溢出）。

### 2026-12-26 — Harness 审查第 2 轮修复（20261226h / ofl-v40）
- **修复**：`ai-providers.js` Anthropic 多断点优先打在倒数第 2 个 user 消息（仅 1 条 user 时回退 `<compacted_history>`），压缩后多轮断点可持续前移；`ai-harness.js` `runTurn` 自动压缩成功后新增 `o.onCompact(compactRes)` 回调并返回 `compactions`，`ai-drawer.js` 监听回调在对话流中插入带「已自动压缩早期 N 条对话」文案的分界条；`mergeCompactionSummaries` 按四栏归并去重并限条数/字数（单栏 6 条、900 字符），本地规则反复降级不再无界叠加标题；`truncateToolOutput` 新增纯文本超 `maxLines` 行截断兜底（保留头 65% / 尾 25% 行并写省略标记）；`sendMessage` 的 `skipContext` 同时跳过 K 线截图（`includeImage`）；`updateTokenMeter` 改为「实测输入 + lastUsageMsgCount 之后尾部估算」，与 `isOverflow` 口径对齐；`03-panels.css` 新增 `@media (max-width: 360px) .ai-ctx-opts { flex-wrap: wrap; }`。
- **桌面镜像修复**：重新镜像 `apps/terminal/` 至 `D:\OpenFinLens\resources\app-assets\apps\terminal\`（robocopy 复制 10 文件），SHA256 比对确认 `index.html`、`desktop.html`、`sw.js`、`bundle.js`、`bundle-lazy.js`、`bundle.css`、`ai-drawer.js`、`ai-harness.js`、`ai-providers.js`、`scripts/serve.mjs` 全部一致；未 kill 运行中的 `OpenFinLens.exe`。
- **测试**：`_test/ai-copilot.test.mjs` 扩充至覆盖 Anthropic 压缩后断点前移、自动压缩 `onCompact`/`compactions`、四栏摘要归并限长、超行数纯文本截断与浮窗/CSS 契约检查；`_qa/ai-harness-qa.mjs` 新增 token 仪表尾部估算动态断言与 350px 超窄屏折行断言；版本 `20261226h` / `ofl-v40`，round10/12/14/17/18/19/20/21/22 版本断言同步；重建 JS/CSS bundle。
- **验证**：`node _test/run-all.mjs --offline` → 87 组（离线 81 全绿 / 实网 6 跳过）；`ai-copilot` 11 项、`tokens` 70 项、`bundle` 12 项、`minify` 122 项全绿；无头 Edge 1440 深/日光 / 390 移动 / 350 超窄屏全部通过（真实 token 仪表 `12.4k / 64k` 含尾部 +18、350px 下 `.ai-ctx-opts` 折行且无横向溢出）。

### 2026-12-26 — 安卓 APK 版本同步 + 每次 push 自动构建 + 应用内一键更新（20261226i / ofl-v41）
- **版本基线**：`android/AndroidManifest.xml` 推至 `versionName="2.0.0"`、`versionCode="108"`；`android/build.sh` 改为自动解析版本并在 `aapt2 link` 前注入临时 Manifest（versionName = 基准 + 站点 `?v=`，如 `2.0.0-20261226i`；versionCode = max(manifest 基线, git 提交数)），同时产出稳定名 `OpenFinLens.apk` 与版本名 `OpenFinLens-v<ver>.apk`、写出 `build/version.env`。
- **CI 自动同步**：`.github/workflows/android-apk.yml` 改为每次 push `main` 即构建（移除 `paths: ['android/**']` 限制），`fetch-depth: 0` 计算单调 versionCode；发布/更新滚动 Release `apk-latest`（`--latest`）并上传 `OpenFinLens.apk`、版本资产与 `apk-update.json`，Release 正文写入 `apk-version-code/name/source-version/sha256/commit` 供 App 读取；支持 `ANDROID_KEYSTORE_BASE64` 等 Secrets，未配置时使用 uber-apk-signer 内置固定 debug 密钥保证跨次构建同签名可覆盖升级（旧 1.0.x 因历史随机签名需一次性卸载重装）。
- **应用内更新**：`MainActivity.java` UA 注入 `OpenFinLensApp/<code>/<name>`，启动后台查 `releases/tags/apk-latest`，发现更高 versionCode 弹原语 AlertDialog（立即更新 → 系统浏览器下载 APK；稍后记住 dismissed_code）；新增 `apps/terminal/js/android-update.js`（登记进 `files` + `lazy`）读取 Release 元数据，在设置页动态新增「安卓应用更新」行与页脚/关于处版本文案、更新态高亮，点击一键跳转稳定下载地址；`index.html` APK 链接改为 `releases/download/apk-latest/OpenFinLens.apk`，移除写死的 v1.0.2。
- **验证**：新增 `_test/android-update.test.mjs`（8 项，登记进 run-all 离线组）；更新 round10/12/14/17/18/19/20/21/22 版本断言至 `20261226i / ofl-v41`；重建 JS/CSS bundle；`bash -n android/build.sh` 通过，`python yaml.safe_load` 校验 workflow 8 步通过；离线全量门禁 88 组（离线 82 / 实网 6）全绿；无头 Edge `android-update-qa.mjs` 桌面/安卓壳 UA 全绿。
- **真实 CI 首跑修复（20261226j / ofl-v42）**：首次推 `7d0f71e` 触发 `android-apk` 失败——`android16.jar` 不含 `org.json` 且远端完整提交数为 810+；改为原生纯字符串解析（无第三方 JSON 库）、Manifest 基线同步 `811→812`；`386707c` 构建成功，`apk-latest` 创建（v2.0.0-20261226i / build 811，OpenFinLens.apk + 版本资产 + apk-update.json，SHA256 与 release body 一致）。随后发现匿名 GitHub API 在共享出口 IP 会 60 次/小时限流且 release 资产无 CORS，再次加固：新增同源 `apk-update.json`（`deploy-pages.yml` 从 `apk-latest` 下载注入、SW 列为 Network-First），`android-update.js` 与 `MainActivity` 均改为读取同源元数据，`android-apk.yml` 发布后 `workflow_dispatch` 触发 `deploy-pages` 重新部署；`apk-update.test.mjs` 同步覆盖；站点版本 `20261226j` / `ofl-v42`。

### 2026-12-27 — 安卓审查修复：独立发布签名 / 离线保护 / 下载与更新链路加固（20261227a / ofl-v43）
- **签名与备份安全（High）**：生成独立发布 keystore（本地 `android/toolchain/release.keystore` + `release.env`，均已 gitignore，需自行备份），并把 `ANDROID_KEYSTORE_BASE64 / ANDROID_KEYSTORE_PASSWORD / ANDROID_KEY_ALIAS / ANDROID_KEY_PASSWORD` 写入仓库 Actions Secrets；`android-apk.yml` 缺少签名 Secrets 时显式失败，删除 uber-apk-signer 内置公开 debug 密钥回退；`AndroidManifest.xml` 增加 `allowBackup="false"`、`fullBackupContent="false"`、`usesCleartextTraffic="false"`，`targetSdkVersion` 升至 `33`；CI 编译平台 jar 升级为 Sable API33（`android-33.jar`，校验含 `JavascriptInterface.class`），`build.sh` 消费 `OFL_AJAR`。**迁移提示**：build 814 起改为发布密钥签名，build ≤813（旧 debug 签名）设备需先卸载旧版一次再安装。
- **离线保护与原生加固（High/Medium）**：`MainActivity.onReceivedError` 改为精确匹配主文档 URL（`/openfinlens/`、`index.html`、`desktop.html`），子资源失败不再覆写整页；站内路由收敛到 `https://5777-wq.github.io/openfinlens/`；`apkUrl` 仅允许 `https://github.com/5777-wq/openfinlens/releases/` 白名单；`parseJsonString` 支持 `\" \\ \/ \n \r \t \uXXXX` 转义；新增 `DownloadListener` + `OpenFinLensAndroid` JS 桥，支持 `data:` / `blob:` 下载（Android 10+ 用 MediaStore 写入 `下载/OpenFinLens/`，旧版写应用私有下载目录，仍只申请 `INTERNET`）；销毁时移除 JS 桥，所有 catch 改为记录日志。
- **CI 触发与滚动 Release（High）**：`android-apk.yml` 的 push 触发增加 `paths-ignore`（`**.md / docs / _test / _qa / mcp / skills / desktop`），文档/测试提交不再推高 versionCode 打扰用户；`gh release edit` 增加 `--target "$GITHUB_SHA"` 并显式 `git tag -f apk-latest && git push --force` 前移滚动 tag；Actions 升级（checkout@v7 / setup-java@v6 / upload-artifact@v7；deploy-pages 同步 checkout@v7 / configure-pages@v6 / upload-pages-artifact@v5 / deploy-pages@v5）。
- **构建脚本与资产（Medium）**：删除过期 `android/gen_icons.py`（其外环圆点图标与官方斜切四柱 Logo 不一致，缺失图标改由 aapt2 显式失败）；`build.sh` 支持 `OFL_JDK_BIN` / `OFL_AAPT2` / `OFL_AJAR`，本地优先复用 `toolchain/release.keystore + release.env`（与 CI 同签名），无密钥时生成机器专属 debug 密钥并提示仅供测试；浅克隆检测并警告版本回退基线；清理 `android/toolchain/` 内旧 build 811 APK 与 `update.json`。
- **低项打磨**：`android-update.js` 每次加载都后台刷新 `apk-update.json`（带 `?ts`，本地缓存仅离线回退），消除与原生弹窗的版本缓存窗差异；`#androidUpdateBtn` 窄屏 `nowrap` 不再竖排，关于栏 `data-apk-label="short"` 更新态简写为「更新 APK」；`android-update-qa.mjs` 等 360ms 淡入并滚动更新行进视口后再截图，断言 `rowInViewport / opacity=1` 与短链接文案；`landing.html` 直链 `releases/download/apk-latest/OpenFinLens.apk`；README 注明签名与卸载迁移。
- **发布前收口**：`android/.gitignore` 补 `*.apk`、`*.keystore`、`release.env` 防本地构建产物误提交；`MainActivity.shouldOverrideUrlLoading` 对 `data:/blob:` 直接转 `handleDownload`（部分 WebView 内核先走此回调）；下载上限收紧 `48M→16M` 字符并单独捕获 `OutOfMemoryError`；`AndroidManifest.xml` 版本基线 `812→814` 与线上 build 813/下一构建对齐。
- **验证**：本地工具链构建（JDK25 + API33 jar + 发布 keystore）成功且签名校验 v1/v2/v3 通过；`node _test/run-all.mjs --offline` → 88 组（离线 82 全绿 / 实网 6 跳过）；`android-update` 9 项、`tokens` 70 项、`bundle` 12 项、`minify` 123 项全绿；`bash -n android/build.sh`、`python yaml.safe_load` 两份 workflow 通过；无头 Edge `android-update-qa.mjs` 全绿（桌面隐藏/安卓壳更新行可见且完整在视口内、0 异常/0 横向溢出）。

### 2026-12-27 — AI 工具链标的解析修复：实时美股搜索兜底 + us_signals 精确匹配（20261227b / ofl-v44）
- **问题定位**：AI 解盘分析 Anthropic 时，盘面快照已有 `157.05` 与 25 根 K 线，但 `search_symbols` / `get_quotes` / `get_klines` / `get_stock_brief` 均报无法识别标的，`get_us_signals("usANT")` 还返回无关的 `PLTR`。核查确认东财实时接口存在美股 `105.ANT`（Anthropic，NASDAQ），腾讯行情/K 线也能取到；根因是 MCP 标的解析只读静态 `api/v1/universe.json`（194 条），实时搜索命中的新上市/长尾美股未进入解析链；`us-signals` 的 `symbol` 过滤用名称子串（`PALANTIR` 含 `ANT`）导致误配。
- **修复**：`mcp/lib/live-sources.mjs` 新增 `mapLiveSearchRows` / `searchLiveSymbols` / `resolveLiveSymbol`（联网调用东财 suggest、只映射美股、10 分钟进程内缓存、支持 `EM:105.ANT` 直接 secid 解析）；`mcp/lib/tools.mjs` 的 `search_symbols` 联网合并实时结果并在精确命中时剔除弱子串候选，`get_quotes` / `get_klines` / `get_stock_brief` 对静态库未收录 symbol 走实时精确解析；`loadUsSignals` 改为精确代码优先、仅查询词 ≥4 字符才允许子串匹配并返回 `symbolMatched`（未命中不再返回其它标的）；`ai-harness.js` 提示词补充“不要仅凭模型记忆断言标的不存在/未上市”“快照滞后以带 asof 工具为准”，`search_symbols` 工具说明注明实时美股搜索。
- **验证**：在线实测 `search_symbols("Anthropic")` → `usANT`（source `static+live`）；`get_quotes(["usANT","EM:105.ANT"])` 返回 Anthropic `157.05`（`via: live`）；`get_klines("usANT")` 走 `live:tencent`；`get_stock_brief("usANT")` 返回区间收益 `61.62%`；`get_us_signals({symbol:"usANT"})` 返回 `symbolMatched:false` 与空 `items`。`_test/mcp-records.test.mjs` 新增东财实时搜索映射/精确解析/离线不联网用例（共 10 项），`ai-copilot.test.mjs` 契约断言同步；`docs/API.md`、`mcp/README.md`、`skills/openfinlens/SKILL.md` 同步；站点版本 `20261227b` / `ofl-v44`。
- **二次实测补充（AI 调用 API 解读盘面）**：
  - **行情/K 线不再把静态回退伪装成实时**：`tGetQuotes` 行级加 `via/stale`，混合返回时 `meta.stale=true` 且 note 列出静态补齐 symbol 与快照 asof（实测 `sh600519` live + `EM:101.GC00Y/EM:171.US10Y` 回退静态时正确标 `mixed/stale`）；`tGetKlines` 静态回退一律 `stale=true` 并去掉 note 末尾多余分号。
  - **本机 data-cache 优先**：`live-sources.mjs` 新增 `loadLocalEventsEnvelope / loadLocalPredictionEnvelope / loadLocalInstitutionsEnvelope`，在线模式 `get_events` / `get_prediction_markets` / `get_institution_holdings` 优先读桌面端 `data-cache` 最新产物（实测读到 2026-12-27 事件 89 条/预测 30 条/13F 4 家，`via=local-cache`），离线仍读 `api/v1`；`metaOf` 按 asof 年龄动态标 stale（冻结旧快照不再 `stale:false`）；`get_stock_brief` 事件分项同步使用新鲜缓存。
  - **AI 工具面补齐 13→23**：`ai-harness.js` 的 `TOOL_SCHEMAS` 补齐 MCP 其余 10 个工具（`get_events` 外的预测市场/机构持仓/宏观序列/基金画像/公告/披露日历/`get_live_view`/`list_datasets`/`get_manifest`/`get_health`），并新增契约测试确保与 `mcp/lib/tools.mjs` 23 工具名完全一致；提示词新增“涉及具体数据主动调用工具（可并行）”“stale/static 必须标注滞后/静态快照”；`browserFallbackTool` 支持 `get_live_view`、`search_symbols`（复用页面搜索）与按请求 symbol 过滤的 `get_quotes`（不再无条件返回整条 tape）；`sendMessage` 同步最新盘面到 `/_desktop/live-view`。
  - **估值 live 回退**：`fetchValuation` 依次尝试 `push2delay.eastmoney.com` / `push2.eastmoney.com`（与页面同口径），均失败再回退静态快照（`meta.stale=true`）。
  - **测试**：`_test/mcp-records.test.mjs` 新增 data-cache 优先/离线隔离用例（11 项）；`_test/api.test.mjs` 补行情/K 线 stale 与行级 via/stale 断言；`_test/ai-copilot.test.mjs` 补 23 工具 schema 一致性断言（11 项）；离线全量门禁 88 组（离线 82 全绿 / 实网 6 跳过）；在线实测 HTTP `/_desktop/mcp-tool` + AI Harness 三步并行工具循环通过（search_symbols→usANT、get_quotes→157.05、get_stock_brief→61.62%）。

### 2027-01-02 — 缺陷排查 29 项已复核问题全量修复与门禁收口（20270102a / ofl-v45）
- **安全与桌面/代理（#15/#3/#4/#16）**：`scripts/serve.mjs` 新增 `sanitizeDataishRel()` 堵住 `/data` 与 `/api` 路径穿越写盘；`streamUpstreamLlm` 移除带 `createConnection` 时的 `agent:false` 并补隧道 socket 销毁兜底防泄漏；`desktop/package.json` `extraResources` 补入 `mcp/`；`desktop/main.mjs` 拆分 `ensureBackend`/`createMainWindow` 并加 `ipcRegistered`/`trayCreated` 守卫防止 macOS `activate` 重入崩溃。
- **MCP 与 AI 链路（#2/#24/#14/#26/#21/#8/#9/#10/#11）**：`mcp/lib/api-store.mjs` `resolveSymbol` 改为精确优先 + 仅中文受控模糊（杜绝 `ANT/ARM/LI/usAM` 错配）；`resolveSymbolForTool` 在 `live=false` 时零网络请求；`get_us_signals` `symbolMatched` 移到 `filter` 前计算；`get_user_records` 非 `all` section 补齐 `meta.asof`；`ScreenSnapshot.syncToLocal` 支持 `immediate:true` 并在发消息前等待落盘（上限 400ms）；`ai-harness.js` 工具轮次耗尽补发一次 `tools:[]` 收尾、修复静态回退 `get_news` `{list}` 读取与过滤、`get_quotes` `meta.asof`/`stale` 口径以及 `get_macro_live` `stress` 解包保留。
- **终端/源/Worker（#1/#5/#6/#7/#12/#13/#17/#20/#22/#23/#30）**：首页 `HUB_DEFS` 7 个金融中心补齐 `secid/tencent` 且 `openDetail` 纵深补全；首页快讯刷新修正为 `state.view === 'market' && state.tab === 'all'`；`#tab=compare` 画像默认态不提前拉对比请求且切换同步 hash；`eastmoney.js` 分页中断/残缺返回 `[]` 并标 `em-clist` fail；`macro-cn-us.js` 改用 `U.Cache` 并把 `macroCnUsV1` 纳入持久化白名单（同步 `build-legacy.mjs`）；`worker.js` 白名单/请求头/路径守卫与 `serve.mjs` 38 主机 1:1 对齐；`home-layout.js` `move` 支持 `visibleOnly` 跳过隐藏项；异动榜修复 `0.00%` 哨兵值；无 `【】` 长快讯按句末标点切分不重复；`syncAcademyTheme` 与 `storage` 监听移出 `applyTheme`。
- **Academy 与门禁（#18/#19/#27/#28/#29）**：`cross.js` 尊重显式空 `lensSym` 并收敛绝对地址到相对 `../index.html#...`，18 条术语 `lens` 改为相对 `#...`；重跑 `gen-seo.mjs`（505 URL / 306 词）；修复 `sync-docs.mjs` 与 `infra-test.mjs` monorepo 路径并接入 `test/run-all.mjs`；新增 `_test/audit-29-fixes.test.mjs`；清理 `_qa/.demo-work/` 并加入 `.gitignore`。

### 2027-01-02 — Agent 结合 + 独立零依赖 MCP 打包 + 金融小白友好升级（20270102b / ofl-v46）
- **独立零依赖 `openfinlens-mcp` 打包**：`mcp/lib/window-env.mjs` 导出 `MCP_DIR` 并自动识别 monorepo / 独立 `bundle/` 双模式；`mcp/lib/live-sources.mjs` `buildSnapshotInventory()` 优先从 `MCP_DIR` 定位 5 份内置快照；新增 `_scripts/pack-mcp.mjs`（支持 `--verify` 从 `os.tmpdir()` 独立进程跑 23 工具离线自检与 `--pack` 生成 `.tgz`）；`.gitignore` 忽略 `/dist/`；更新 `mcp/package.json` 与 `mcp/README.md`。
- **研究手册与方向收敛**：新增 `skills/openfinlens/PLAYBOOKS.md`（4 套只读事实模板：个股财报人话体检 / 盘后自选与持仓复盘 / 突发新闻与宏观事件传导解读 / 两只股票或基金客观横向对比）；`skills/openfinlens/SKILL.md` 增加手册导航与独立打包指令；`docs/TV-ROADMAP.md` 顶部补充 2027-01 主航道与冻结轨道边界；`README.md` 同步小白 × Agent 能力说明（`LICENSE` 保持 `MITNC-1.0` 未改动）。
- **金融小白 × AI / Wiki 交互升级**：`screen-snapshot.js` `toPromptText(snap, opts)` 向后兼容并支持 `{ beginner, question, term }`；`ai-drawer.js` 升级 6 类视图场景速问芯片、免 Key 一键复制盘面（`copy-beginner` / `copy-pending` + `execCommand` 兜底，保留顶栏「复制盘面」标签）与 `AiDrawer.askWithContext(prompt, opts)`；`wiki-drawer.js` 在 306 条词条与标的摘要底部新增 `.wiki-ai-bar`（`结合当前盘面问 AI` / `免 Key 复制给外部 AI`）；`03-panels.css` 按令牌补齐样式与 `:focus-visible`。
- **验证**：新增 `_test/beginner-agent.test.mjs` 并登记进 `_test/run-all.mjs`；重建 JS/CSS bundle；bump 至 `20270102b` / `ofl-v46`；离线测试与无头 Edge QA 通过后推送触发 `ci` 与 `deploy-pages`。

### 2027-01-02 — 提速（IdbCache / K线深历史翻页 / 代理 SWR）+ 主站去 AI 味精修 + OpenBB/OpenCode 停靠 AI 侧栏（20270102c / ofl-v47）
- **百倍体感速度与稳定性**：新增零依赖 `apps/terminal/js/idb-cache.js`（L1 内存 LRU + L2 IndexedDB `openfinlens_v1`，无 indexedDB 自动降级）；`utils.js` `request()` 增瞬态 1 次重试并同步 `build-legacy.mjs`；`scripts/serve.mjs` `/proxy` 历史分页缓存 30 分钟且东财熔断/上游报错时优先吐出 `STALE` 旧响应；`eastmoney.js` 将 `push2his` 置于链首并支持 `limit=1000..5000` / `end` 翻页；`tencent.js` 预置 24 只高频美股后缀并持久化避免首击空转；`binance.js` 支持 `endTimeMs` 分页；`charts.js` 新增 `prependData`（精确平移逻辑视野零跳动）、`updateData`、`setHistoryBadge` 与 `onNeedMoreHistory`；`app.js` 接线 0ms SWR 秒开、1200ms Hedged Racing 主备竞速、`api/v1/klines/*.json` 静态兜底、向左无限翻页与悬停预取。
- **主站去 AI 味视觉精修**：`01-shell.css` 将「产品主页」退为幽灵链接，仅留「AI 解盘」一枚克制琥珀入口；`style.css` 加宽 `.main` 至 `1320px` 并收紧顶部留白，弱化 `.pm-badge` 喧宾夺主边框；`03-panels.css` `.home-bar` 去箱化为细线工具条、淡化 `.hw-card` 描边、移除小组件筛选按钮满屏琥珀框，增加微按压反馈与 `.k-hist-badge`。
- **OpenBB 停靠侧栏 × OpenCode AI Harness**：`ai-drawer.js` 改造成全高右侧停靠边栏（左侧拖宽手柄 340–720px、持久化 `aiDockV1`、展开自动隐藏底部触发胶囊、支持 `Alt+A`）；顶栏收敛为单行会话选择器 + 工具；`#aiShortcutHint` 下移至输入区上方不再遮挡；聊天区自动隐藏空态速问芯片、去除逐条卡片厚框（仅流式回答亮 2px 左琥珀条）、补齐 Markdown 表格/代码块/引用/有序列表与逐条「复制回答」；底部整合一体式内凹 Composer 与交互式 `/` 斜杠命令菜单；设置页改为全高覆盖层，内置分组服务商芯片、分厂商独立配置档案（`gfd_aiProfilesV1`，`store.js` 两处同步排除）与一键模型芯片。
- **验证**：新增 `_test/overhaul-speed-ui.test.mjs` 并登记进 `_test/run-all.mjs`；实测发现 `web.ifzq.gtimg.cn` 返回 501 JS 挑战页（K线「凭运气刷出来」头号真因），已将 `tencent.js` / `history.js` / `core/sources/history.mjs` 与测试切至直连 200 OK（93–300ms）的裸域 `ifzq.gtimg.cn`；视觉审图后将 `#aiTokenMeter` 迁至输入区底栏、收敛单层 Composer 焦点环、去重设置页拉取按钮；重建 JS/CSS bundle；bump 至 `20270102c` / `ofl-v47`；实测贵州茅台详情页自动翻页至 `1,279 根 · 2021-09-17 起`，离线门禁（85/85 主仓、6271/6271 Academy、102/102 infra）与无头 Edge 1440 暗/亮/390/详情页截图审查全绿。

### 2027-01-02 — 桌面版实机冒烟拦截：腾讯 `fqkline` 501 WAF → 双域 `newfqkline/get` + 美股指数后缀修复（20270102d / ofl-v48）
- **根因**：更新打包 `D:\OpenFinLens\OpenFinLens.exe` 并执行 `OFL_SMOKE_TEST=1` 时捕获 2 处真实缺陷：① 旧端点 `fqkline/get` 在 `ifzq.gtimg.cn` 与 `web.ifzq.gtimg.cn` 均间歇返回 HTTP 501 JS 挑战页且缺 ACAO 响应头，导致东财 socket 断开时 K 线白屏；② `US_CODE_SEED` 将三大美股指数错写为 `IXIC.OQ / INX.N / DJI.N`（仅返回 1 根 K 线），实际腾讯代码为 `us.IXIC / us.INX / us.DJI`（各 640 根）。
- **修复**：`tencent.js` 与 `mcp/lib/live-sources.mjs` 改为双域 `newfqkline/get` 顺序兜底（`ifzq.gtimg.cn` → `proxy.finance.qq.com`，21/21 并发全 200 OK + `ACAO: *`）；修正 `US_CODE_SEED` 三大美股指数并禁止旧 `localStorage` 缓存覆盖预置种子；`scripts/serve.mjs` 与 `worker.js` 同步将 `proxy.finance.qq.com` 纳入白名单（39 主机 1:1 对齐）、`gu.qq.com` Referer 与历史分页 30 分钟缓存 TTL。
- **测试与升版**：更新 `degrade.test.mjs`、`live.test.mjs` 与 `overhaul-speed-ui.test.mjs`（新增 `usIXIC → us.IXIC` 与 `ifzq` 501 自动回退 `proxy.finance.qq.com` 断言）；升版至 `20270102d` / `ofl-v48`。

### 2027-01-02 — 1.75px 矢量图标体系 + Telegram/Emil 丝滑动效 + 宏观压力实验室收起 + 白话金融深度联动（20270102e / ofl-v49）
- **矢量图标体系**：全站顶栏（搜索/刷新/提醒/AI 解盘/双态太阳月亮/设置）、命令面板、K 线 6 件画线工具与双态眼睛 `#drawHide`、首页快讯刷新、AI 侧栏顶栏/发送/停止/复制与 Wiki 抽屉全部升级统一 `1.75px` round/round 内联 SVG（`.ui-ic`），零运行时依赖；`app.js` 移除 `themeToggle.textContent` 覆写保护双层 SVG 交叉淡切。
- **动效精修**：`style.css` 新增 `--ease-drawer`；`motion.js` + `01-shell.css` 为二级栏 `#tabs` 补滑块 `.subnav-ink`；`04-motion.css` 将 `⌘K` 收至 `120ms/90ms` 极脆无弹簧、为 AI/Wiki 抽屉与设置/斜杠菜单补 GPU 合成进出场、取消高密度表格行（`.qrow/.crow/.srow`）按压缩放保留瞬时高亮；`gloss-tip.js` 补 `data-instant` 温热提示组零延迟切换。
- **宏观压力滑杆收起为实验室**：`home-layout.js` 在默认 `event-flow` 与 `macro-fund` 预设中关闭 `macro-stress`（补 `movers`/`news` 保持专业均衡），`home-widgets.js` 平滑迁移未自定义旧默认；`macroview.js` 与 `macrolab.js` / `index.html` 默认折叠滑杆至按需展开按钮（不删除底层引擎与 MCP `get_macro_live`）。
- **白话金融双向联动**：静止期 `[data-gloss]` 虚线降噪至 `--border-hover`（悬停亮琥珀）；`#detailGloss` 与 `⌘K` 术语默认在站内 `WikiDrawer` 打开不跳出心流；`wiki-drawer.js` 新增实时盘面指标直读（`extractLiveMetric`）与 `openContext()`「本页核心概念速读」；`command.js` 新增「本页金融概念速读」与「切换白话伴学 / 纯净专业模式」。
- **测试与升版**：新增 `_test/polish-academy-macro.test.mjs` 并登记进 `_test/run-all.mjs`；升版至 `20270102e` / `ofl-v49`。
