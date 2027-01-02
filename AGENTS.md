# AGENTS.md — OpenFinLens 工程与设计宪法（当前 monorepo 版）

> 本文件是 `openfinlens` monorepo 的工程/设计约定。历史 v4 存档里的旧版 AGENTS 含未迁入本树的 MCP v2.0/CLI 描述，以本文件与 `docs/LOOP.md` 为准。

## 1. 每轮循环协议（Permanent / Goal）
- 持续演进由 MiniMax Code 的 **Goal（目标模式）** 驱动：用户从输入框 `/` → 目标 或 `+` → 目标 启动；每轮按 `docs/LOOP.md` 执行。
- 每轮 = 一次可合并的增量：**先做可度量的精简**（删死代码/重复逻辑/缩小 bundle 或 CSS，至少一项指标下降且行为不回退）→ **再新增一个能力** → 同步 **静态 API/数据 + MCP 工具 + Skill 说明 + 测试** → 门禁全绿 → 部署并核验 → 记录本轮日志。
- 新功能默认面向 Agent：优先补齐 `mcp/lib/tools.mjs` 工具、`docs/API.md` 工具表与 `skills/openfinlens/SKILL.md`；UI 是消费端之一，不是唯一交付。

## 2. 品牌与视觉宪法
- 默认白色官方主题 `html[data-theme="daylight"]`：中性哑光纸面（`#F5F5F3` / `#FFFFFF`）；可选暗色 `nexus`：纯中性黑曜炭灰（`#090909`，R=G=B，0 偏色）；唯一强调色为机构钴蓝（白底 `#1563C0` / 暗色 `#4F9EFF`，与白话金融 Academy 同源），只用于当前态/焦点/关键交互/品牌尾柱。
- 官方 Logo「量化盘口斜切四柱」几何与资产不可篡改（`assets/logo*.svg/png`、`assets/icons/*`、`android/res/mipmap-*/ic_launcher.png`、`index.html .logo-mark`）。
- 工业锐角 `--r-sm/md/lg = 2/4/6px`；暗色零阴影零毛玻璃；不用粉彩百分比胶囊；涨跌色只表达涨跌方向（`body[data-updown]` 可反转）。
- CSS 只消费 `css/style.css` 令牌：字号只用 `--fs-12/13/15/20/32`，间距只用 `--sp-4/8/12/16/24/32/48`，圆角只允许 `var(--r-sm/md/lg/pill)/0/50%/999px`。遵守 `_test/tokens.test.mjs` 的裸值与方向色白名单守卫。
- 动效只动 `transform/opacity/color/background-color`，尊重 `prefers-reduced-motion`；禁止 `setInterval`（用 `setTimeout` 链 / `rAF` / 事件）。

## 3. 架构与构建
- 零第三方运行时依赖：不引入 `node_modules`、npm 包或外部打包链；脚本/测试/MCP 只用 Node 内置模块（Node ≥ 18.17，推荐 20+）。
- 站点树：`apps/terminal`（终端）、`apps/academy`（科普站）、`core/`（共享引擎/源）、`mcp/`（stdio MCP）、`api/v1`（静态 REST 快照）、`scripts/serve.mjs`（本地服务）。
- 修改 `apps/terminal/js/**` 或 `css/**` 后必须：
  - 新 JS 模块登记进 `_scripts/js-bundle.manifest.json` 的 `files` 与 `lazy`（首屏必需除外）；
  - `node _scripts/build-js-bundle.mjs`、`node _scripts/build-css.mjs`；
  - 同步 `apps/terminal/index.html` / `desktop.html` 的 `?v=YYYYMMDDx`（两处一致）与 `sw.js` 的 `CACHE` 版本（`ofl-vN`）。
- 缓存/依赖与生成文件不进 C 盘用户目录；项目依赖留在工作区内，不全局安装。

## 4. 数据诚实、安全与合规
- 不写死密钥、不埋点；用户自选/持仓/提醒只存本机 `localStorage`。
- 降级链：实时公开源 → 静态快照（标注 `stale/asof`）→ 诚实空态；抓不到不伪造价格、财报、事件或概率。
- 只读事实：不出现买入/卖出/目标价/荐股措辞；技术指标、财报、持仓只做客观描述。
- `mcp/` 中禁止出现第三方预测平台品牌词与 `\bvolume\b` 等交易活跃度标识；`docs/API.md` 的 MCP 工具表必须与 `mcp/lib/tools.mjs` 的 `TOOLS` 1:1 同步（`_test/api.test.mjs` 守卫）。
- 上游字符串拼进 HTML/属性前必须转义（XSS 防线）。

## 5. MCP / Skill（Agent 统一入口）
- 当前 MCP 工具 24 个：`list_datasets`、`get_manifest`、`get_health`、`search_symbols`、`get_quotes`、`get_klines`、`get_events`、`get_prediction_markets`、`get_institution_holdings`、`get_macro_series`、`get_fund_profile`、`get_financials`（A 股主要财务指标，实时优先/快照回退）、`get_stock_brief`（个股一页纸事实简报：行情+K线统计+A股财报+A股估值快照+最近公告+财报披露安排+相关事件）、`get_money_flow`（A 股个股资金流日线：主力/超大单/大单/中单/小单净流入与占比，离线回退快照）、`get_announcements`（A 股公告检索：最近 N 条公告的披露日期/标题/分类，可按起始日期过滤，离线回退快照）、`get_valuation`（A 股估值快照：总/流通市值、PE 动/静/TTM、PB、换手率、ROE、毛利率/净利率/负债率、营收/净利同比，离线回退快照）、`get_earnings_calendar`（A 股财报预约披露日历：个股报告期安排或日期窗口全市场预约披露，离线回退快照）、`get_news`（6 源 7×24 极速财经快讯与标签筛选，`use_my_prefs` 联动用户本机偏好，离线回退全球事件快照）、`get_macro_live`（中美月度高频宏观 + 美国经济日历 + 六因子压力推演）、`get_us_signals`（美股 RSI/Vegas/SPMO 信号快照读取）、`search_glossary`（306 条白话金融术语离线百科检索）、`get_user_records`（只读读取本机全部用户与工作台记录及快照清单）、`get_live_view`（只读读取终端当前实时盘面视野快照）、`get_alt_indices`（另类、地缘、情绪、衰退信用与实物周期领先风向标，含 PizzINT 披萨指数探针、EPU、维基脉冲、CNN/加密恐慌贪婪、萨姆规则、信用利差、巴菲特指标 Z.1 与巨无霸购买力平价）。
- 新增/修改工具必须同步：`mcp/lib/tools.mjs`、`mcp/lib/live-sources.mjs`（如需实时源）、`docs/API.md` 工具表与参数说明、`skills/openfinlens/SKILL.md`、`mcp/README.md` 计数、`_test/api.test.mjs`（工具表 1:1）与专项单测。
- Agent 使用说明见 `skills/openfinlens/SKILL.md`；静态 API 回退见 `docs/API.md`。

## 6. 交付门禁
- 必跑：`node _test/run-all.mjs --offline`（全部离线组通过；组数以实际输出为准）。
- 关键专项：`tokens.test.mjs`（设计守卫）、`bundle.test.mjs`（产物新鲜度/体积/版本一致）、`minify.test.mjs`（压缩无损）、`api.test.mjs`（API/MCP/合规）、`financials.test.mjs`（财报归一）。
- UI 改动：`node openfinlens/scripts/serve.mjs <port>` 起本地服务，用 `_qa/shot.mjs` 或 CDP 无头 Edge 实测桌面 1440 + 移动 390、深色 + 日光，检查 0 JS 异常与无横向溢出；截图存 `_qa/`（gitignored）。
- 发布：提交 → 快进合并 `main` → 推送 → 等 `deploy-pages` 成功 → 线上 HTTP/无头核验版本与资源。
- 每轮完成后把「精简收益 / 新增能力 / 验证结果 / 下一轮候选」写入 `docs/LOOP.md`。
