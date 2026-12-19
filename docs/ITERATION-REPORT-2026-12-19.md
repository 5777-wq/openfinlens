# OpenFinLens · 2026-12-19 持续迭代报告（「一直在优化迭代」）

> 时间窗：2026-12-18 13:24 → 2026-12-19 19:50（Round 1 → Round 23，含 9 轮 verifier 真实用户点击流验收 + 线上 42 项终验复测）
> 线上地址：https://5777-wq.github.io/openfinlens/ ｜ 仓库：https://github.com/5777-wq/openfinlens
> 最终线上版本：**20261218t / ofl-v27**（2026-12-19 部署，run 50480635471；含离线壳加固 + 移动端 D3 两批触控 36px + 第 8 轮修复 `#cmpAdd` 粗指针 40→36px + 第 9 轮修复移动对比芯片 `×` 键 flex 不收缩 36×36，6 枚全 36×36）
> 主线：排版对称性整修 + 「真实用户点击流验收 → 修复 → 复测」闭环 + 能力扩张（MCP 工具 13 → 17；A 股详情页从行情/K线扩展到 财报三表 / 资金流 / 估值 / 公告）。

## 一、今天做成了什么（硬指标）

| 指标 | 本轮起点（Round 4 前，13:05） | 收尾（Round 23） |
| --- | --- | --- |
| MCP 工具 | 12 个 | **17 个**（+ get_stock_brief / get_money_flow / get_announcements / get_valuation / get_earnings_calendar） |
| 自动化测试 | 63 组（离线 57 绿 / 实网 6 跳过） | **82 组（离线 76 绿 / 实网 6 跳过）** |
| 终端 A 股详情页 | 行情 + K线 + 关键读数 + 财报摘要（6 格 KPI） | 关键读数 → **财报摘要（5 页签：关键指标/利润表/资产负债表/现金流量表/资金流）** → **估值快照（6 格读数）** → **最新公告（6 条）** |
| 终端静态数据视图 | data/financials.json | + financials-statements.json（102KB）、moneyflow.json（40KB）、announcements.json（25KB）、valuation.json（6.4KB） |
| MCP 离线快照 | financials-snapshot.json | + moneyflow-snapshot.json（142KB）、announcements-snapshot.json（39KB）、valuation-snapshot.json（10KB）、earnings-snapshot.json（52KB） |
| GitHub Pages 部署 | — | 本轮（Round 4 起）21 次全部 success；今日自然日 28 次全部 success（见第四节择要） |
| 提交 | — | 本轮 38 个提交（Round 4→23，含报告口径修正与收尾文档）；截至代码提交 `04bec3a` 相对起点 `159f2f8` 为 66 files changed, 5334 insertions(+), 416 deletions(-)；相对 12-18 中午基线 `6266160` 累计 86 files changed, 8470 insertions(+), 927 deletions(-) |

## 二、逐轮主线（Round 4 → Round 23）

- **Round 4（5bdd428）**：build-api 部分源失败时按数据集合并旧快照并统一 stale 标注；新增第 13 个 MCP 工具 get_stock_brief（一页纸事实简报）；A 股详情页新增「财报摘要」6 格 KPI + 近 4 期营收同比；修复主题切换后图表不重绘。64 组测试。
- **Round 5（bbfc7e3，排版对称性大整修）**：三轮子智能体排版审计 → 逐条根因修复：详情头三段分组（390px 不落单星标）、财报 6 格对齐（padding 一致、3 列规则收进 ≥861px）、对比页控件重排为「40px 标签列 + 控件列」两列网格与全方钮化、持仓工具条统一 32px 高与搜索独占行、宏观 6 轨芯片、美股信号 ≤640 卡片行、热力工具条成对半行、行情 qrow 列宽、K 线价格轴边距、预测档位 44/48px 定宽、对比图横轴年刻度与冷启动 vendor、事件图例铺满等。65 组。
- **Round 6（3fc1fd7）+ 6.5（2c81905）**：详情页「财报摘要」升级为四页签（关键指标 / 利润表 / 资产负债表 / 现金流量表），静态三表快照 data/financials-statements.json（100,820 bytes）+ 空闲预取；修复搜索直达 EM:1.600519 取不到财报（finKeyOf 归一）；页签 aria/方向键、窄屏右缘渐隐；移动持仓行改「标签在上、数值在下」读数格 + 操作钮等分。66 组。
- **Round 7（5eccad0）**：MCP 第 14 个工具 get_money_flow（A 股个股资金流日线：主力/超大单/大单/中单/小单净流入与净占比 + 区间汇总，离线回退快照）；抽 fetchJsonTimed 去掉重复请求层。67 组。
- **Round 8（a4e3ef6）**：详情页第五页签「资金流」（data/moneyflow.json 28 只 × 10 日 × 7 列；汇总行 + 7 列网格表；窄屏五页签 3+2 铺满）。68 组。
- **第 1 轮 verifier 真实用户点击流（桌面 1440 + 移动 390，线上站）**：抓出 6 项缺陷 → **Round 8.5（201beff）**修复：预测档位百分比列定宽（被后置 flex:none 覆盖）、对比图跟随日光重绘（CompareView.retheme）、联动按钮三态（1×1 禁用不残留选中）、对比页快捷区间按 start/end 反推选中、持仓保存提示被 setEdit(null) 清空、持仓统计副文案（行情/汇率未到位）。69 组，部署 k/v18。
- **Round 9（e0f4254）+ 9.5（a08c874）**：MCP 第 15 个工具 get_announcements（A 股公告检索：披露日期/标题/分类，limit 1~20、since 过滤，离线回退 28 只 × 10 条快照）；补真实日历校验（剔除 2026-13-99 类脏行）；按顾问复核把 since 改成「先扩窗 20 条再过滤截取」、标题前缀仅在冒号前像证券简称时才剥离。70 组（round9 7 项）。
- **Round 10（762a20e）**：精简——把 collect-moneyflow / collect-announcements 重复的采集骨架抽成 `_scripts/lib/collect-universe.mjs`（重试/旧快照合并/无新数据不覆盖）；详情页新增「最新公告」区块（data/announcements.json 25KB，桌面三列 / 移动两行，finKeyOf 复用，竞态与离页守卫）。71 组。
- **Round 11（6afcdce）**：MCP 第 16 个工具 get_valuation（A 股估值快照：总/流通市值、PE 动态/静态/TTM、PB、换手率、ROE、毛利率/净利率/负债率、营收/净利同比；离线回退 28 只快照）；PE 口径用 data/financials.json 反推自证（静态 23.03 ↔ 2025 年报 823.2 亿、TTM 23.07 ↔ 821.6 亿、动态 22.05 ↔ 前三季年化 859.6 亿）；采集复用 collect-universe 骨架。72 组。
- **Round 12（8ed116e）**：详情页新增「估值快照」区块（data/valuation.json，位于财报摘要与最新公告之间），6 格读数复用 finKpi 与 .tech-kpi 网格（桌面 3×2 / 移动 2×3）；亏损股 PE 显示「亏损」并注明为负；副文案 word-break: keep-all + 不换行空格绑定，窄屏只在「·」换行。73 组。
- **Round 13（d8dbe86）**：get_stock_brief 并入估值快照分项（复用 get_valuation，分项 via/stale）。73 组。
- **第 2 轮 verifier 真实用户点击流（线上 k/v18）**：Round 8.5 六项中 5 项通过；第 1 项部分通过——独立问句卡尾行「不可相加」偏 231.6px/138.95px；另发现 4 项（持仓 BTCUSDT/ETHUSDT 正则、K 线失败时联动钮初始态、布局菜单不自动收起、移动触控目标偏小）→ **Round 14（a040434）**修复 5 项：`.pm-out-rest .pm-out-na { margin-left:auto }`、USDT 正则 {3,11}、HTML 初始 disabled + openDetail 早段 applyMultiLayoutUi、layoutMenu 选完 setDetailMenu(false)、≤640 顶栏/页签 ≥36px。74 组，部署 m/v20。
- **Round 15（e5480a6）**：MCP 第 17 个工具 get_earnings_calendar（A 股财报预约披露日历：个股最近 8 期或按日期窗口全市场预约披露，缺省今天起 90 天；已披露以实际披露日为准，剔除非法日期与重复）；离线回退 mcp/earnings-snapshot.json（28 只 × 8 期，52,475 bytes）。75 组。
- **Round 16（007ce14）**：get_stock_brief 再补两个分项：announcements（最近 5 条公告）与 earnings（最近 4 期财报披露安排），复用现有工具、分项 via/stale。76 组。
- **第 3 轮 verifier（线上 m/v20，桌面+移动全站探索）**：**11 项 9 过**——预测独立问句尾行真实 3 张卡差 0px、布局菜单选完收起、移动顶栏/页签 36px 触控、详情三区块与估值 6 格（桌面 3×2 / 移动 2×3、PE 副文案不拆字）、公告 6 行（桌面左缘 32/136/252、移动两行）、亏损股「亏损」、美股无区块 + EM 直达、暗/日光对比度、MCP 离线冒烟均通过；0 站内 JS 异常 / 0 console.error / 0 同源 4xx；未通过 2 项：币对候选缺「币安币对（按回车选中）」提示、预存 1×2 + K 线源失败时联动钮仍 enabled/active；另记低级观察 D3（顶栏/页签之外密集控件高度 22–34px）、D4（主站未注册 Service Worker）。
- **Round 17（865e2ad）**：修复上述 2 项：① `paintResults(emptyMsg, hintMsg)` 非空分支渲染 `.sr-hint`「币安币对（按回车选中）」（style.css 全令牌样式）；② 新增 `syncToggleNoChart()`（disabled / aria-pressed=false / 去 active / title「联动：K 线数据未加载，暂不可用」），`applyMultiLayoutUi` 检测 `chartBox.off` 走该函数，K 线无数据分支与图表库加载失败分支均调用。77 组（离线 71 绿）。部署 **n/v21**。
- **Round 18（b67f5b6）**：补 D4——主站 `index.html` 加入与 `desktop.html` 相同的 Service Worker 注册脚本（此前只有 desktop.html 注册，主站访问不填充 ofl-* 离线缓存）；版本 bump `20261218o` / `ofl-v22`；新增 round18 3 项测试；线上实测 `getRegistration().scope=/openfinlens/`、`ready.active=sw.js`、`caches=['ofl-v22']`、刷新后 controller 生效、0 JS 异常。78 组（离线 72 绿）。部署 **o/v22**。
- **第 4 轮 verifier（线上 n/v21，快速复验）**：**PASS**（桌面 37/37、移动 30/30 断言全过）：版本 `20261218n` / `ofl-v21`；BTCUSDT/ETHUSDT 候选 + `.sr-hint` 提示「币安币对（按回车选中）」可见且回车选中「已选 …，填数量后记账」；预存 1×2 + 阻断 K 线源时 chartBox `chart-box off` / 无 canvas / 联动 disabled+aria=false+无 active+title「联动：K 线数据未加载，暂不可用」/ radio 回显 1×2（另附预存 multiSync=true 严格变体同样正确）；正常 1×1 联动禁用 → 选 1×2 菜单收起且联动启用 → 切回 1×1 恢复禁用；详情三区块顺序 fin→val→ann 回归通过、0 横向溢出、0 站内 JS/console 异常（仅上游 push2delay 空响应）。
- **Round 19（48c3d73）**：D3 子集——移动端一级导航 `.primary-nav` 32→36px、持仓加仓条输入/按钮 32→36px（独立行，不改列宽）；`.topbar` 高度由 JS 动态量测更新（93px），`.subbar` 接在 topbar 下方无重叠；版本 bump `20261218p` / `ofl-v23`；79 组（离线 73 绿）。
- **Round 20（1055c78）**：严格离线实测发现 SW 缓存写入未 await —— 预缓存 css/js/lazy/vendor（install 逐项容错）、静态改 cache-first + ignoreSearch、两条 fetch 分支 await putIfCacheable；版本 bump `20261218q` / `ofl-v24`；80 组（离线 74 绿）。线上两阶段严格离线核验：单次访问缓存 7 项含 css/js/lazy/vendor；清 HTTP 缓存断网重载首页/详情正常；**冷启动第二进程导航前离线**首页从 SW 缓存渲染（0 JS 异常）。部署 **q/v24**。MCP stdio 端到端（`mcp/server.mjs --offline`）：initialize、tools/list 17 工具、四个新工具离线返回一致（brief 含 val/ann 5/earn 4/errors []）、未知工具 `UNKNOWN_TOOL`、resources 11 条。
- **Round 21（b9545d6）**：D3 第二批——移动端 `.chip`（热力市场/美股指数/美股信号/事件类型/新闻/期权标的）、事件 `.seg.seg-lg button`、热力工具 4 枚 `.pill`、对比页 `#cmpInput/#cmpAdd/#cmpRetry/.cmp-chip-x` 目标 36px（其中 `#cmpAdd` 初版被粗指针 40px 覆盖，由 verifier 第 8 轮抓出并在 Round 22 修复）；行情「?」透明命中区 36×36（视觉仍 26×26）、事件卡分享钮透明命中区 44×36（视觉仍 22px）；仅 ≤640 断点，桌面/列宽/文案不变。版本 bump `20261218r` / `ofl-v25`；81 组（离线 75 绿）；线上 390 实测四页 0 横向溢出、0 JS 异常。部署 **r/v25**。
- **Round 22（59a5d28）**：verifier 第 8 轮唯一失败项 `#cmpAdd` 粗指针 40px → `03-panels.css` ≤640 显式 `height: 36px; min-height: 36px`，与 `#cmpInput/#cmpRetry/.cmp-chip-x` 对齐；版本 bump `20261218s` / `ofl-v26`；82 组（离线 76 绿）；线上 390 复测 `#cmpAdd=36`、0 溢出、0 JS 异常。部署 **s/v26**。
- **Round 23（04bec3a）**：verifier 第 9 轮唯一失败项——移动对比芯片 4 字母代码（SCHD/SPMO/SCHG）的 `×` 键被 flex 压到 34.9px → `03-panels.css` ≤640 `.cmp-chip-x` 改 `flex: 0 0 36px; width: 36px; min-width: 36px; height: 36px; min-height: 36px`；版本 bump `20261218t` / `ofl-v27`；82 组（离线 76 绿）；部署 **t/v27**；线上同一 42 项脚本复测 **42/42 全过**。
- **verifier 第 6 轮（线上 p/v23，快速验收：移动触控 + 回归）**：**PASS**（版本 `20261218p` / `ofl-v23`）：移动 390 首页 `.primary-nav` 36px、6 个 `.nav-primary` 均 36px、`.topbar` 93px 无裁切、`.subbar` top=93 与 topbar 底齐平、二级页签 36px、0 溢出；持仓 `#portInput/#portShares/#portCost/#portSave` 高度均 36px、无重叠、中心可点命中、0 溢出；桌面 1440 详情三区块 fin→val→ann（top 1183/1523/1788）、公告 6 行、估值 6 格、1×1 下 `#syncToggle` disabled/aria=false/无 active；0 站内 JS/console 异常、0 同源 4xx（仅上游 push2delay 9 次空响应）；无旧 SW 缓存；证据 `_qa/verify-r9-audit.json` 与 `verify-r9-*.png`。（首跑因 verifier 自身脚本漏查 1×1 布局选中态误报，修正脚本重跑后 overallPass=true）
- **verifier 第 5 轮（线上 o/v22，快速验收：SW + 核心回归）**：**PASS**（版本 `20261218o` / `ofl-v22`）：主站 SW 注册 scope=`/openfinlens/`、`ready.active=sw.js`、`caches=['ofl-v22']`、刷新后 `controller=sw.js`，首屏与刷新渲染正常；核心回归——详情三区块 fin→val→ann（公告 6 行 / 估值 6 格）、0 横向溢出、1×1 联动禁用；持仓 BTCUSDT 提示「币安币对（按回车选中）」+ 候选 + 回车选中（桌面+移动）；移动顶栏 36×36 / 47.5×36 / 42×36 / 36×36 / 42×36、0 溢出；0 站内 JS/console 异常、0 同源 4xx（仅上游 push2delay 空响应）；证据 `_qa/verify-r8-result.json` 与 8 张 `verify-r8-*.png`。

## 三、真实用户点击流闭环（9 轮 verifier，全程只读独立验收）

| 轮次 | 被测线上版本 | 验收结果 | 产出 |
| --- | --- | --- | --- |
| 第 1 轮 | g/h/i/j 演进中 | 6 项缺陷（档位列不齐/对比图不换肤/联动禁用态残留选中/快捷区间无选中/持仓保存提示被覆盖/统计副文案） | Round 8.5 修复 → k/v18 |
| 第 2 轮 | k/v18 | 5/6 通过；1 项部分 + 4 项新问题（尾行对齐/币对正则/联动初始态/布局菜单/触控目标） | Round 14 修复 → m/v20 |
| 第 3 轮 | m/v20 | 11 项 9 过；2 项未通过（币对提示文案、预存多图+K线失败联动钮边界）；全站探索 0 JS 异常 | Round 17 修复 → n/v21 |
| 第 4 轮 | n/v21 | **PASS**：桌面 37/37、移动 30/30 断言全过；两项修复 + 正常路径 + 三区块回归全通过，无新增问题 | 无需修复；线上 n/v21 通过 |
| 第 5 轮 | o/v22 | **PASS**：SW 注册/缓存 ofl-v22/刷新 controller 生效；详情三区块、币对提示、移动触控与溢出、0 站内异常全部通过 | 无需修复；线上 o/v22 通过 |
| 第 6 轮 | p/v23 | **PASS**：移动导航/加仓条 36px、topbar/subbar 齐平无重叠、详情三区块回归、SW 缓存 ofl-v23 无旧缓存、0 站内异常 | 无需修复；线上 p/v23 通过 |
| 第 7 轮 | q/v24 | **PASS**：22/22 项全过（预缓存 7 键、刷新 from SW、清 HTTP 缓存离线首页/详情渲染、恢复在线、回归与 0 站内异常） | 无需修复；线上 q/v24 通过 |
| 第 8 轮 | r/v25 | **40/41**：移动热力 chip/pill 4×36、事件页签 3×36、pm-share 命中区 44×36、对比输入/重试/删芯片 36、离线壳（`ofl-v25` 7 键、刷新 3 资源 fromSW、清缓存离线渲染、恢复在线）、桌面三区块、0 站内 JS 异常全过；唯一失败 `#cmpAdd` 粗指针下 40px | Round 22 显式 `height:36px` 修复 → s/v26；线上 390 复测 `#cmpAdd=36` 通过 |
| 第 9 轮 | s/v26 | **41/42**：HTTP/离线壳 8/8（`ofl-v26` 7 键、清缓存离线渲染、离线 503 JSON 优雅降级）、移动热力 chip/tool 36、事件页签 36、`#cmpAdd/#cmpInput/#cmpRetry` 36（Round 22 修复确认）、`.pm-share::after` 44×36、`.ask::after` 36×36、桌面 9 视图 0 溢出/0 JS 异常、详情三区块与 5 页签全过；唯一失败 `.cmp-chip-x` 4 字母代码宽 34.9px | Round 23 加 `flex:0 0 36px` + `min-width:36px` → t/v27；线上同一 42 项脚本复测 **42/42 PASS**（`_qa/verify-r13-result.json`） |

- **Round 22 复验补充**：第 8 轮 verifier 在 r/v25 上完成完整只读验收（证据 `_qa/verify-r11-result.json` 与 4 张 `verify-r11-*.png`）；修复后 s/v26 经线上 390 无头 Edge 复测 `#cmpInput/#cmpAdd/#cmpRetry/.cmp-chip-x` 均 36、事件页签 36、`.pm-share::after` 44×36、`.ask::after` 36×36、0 横向溢出、0 JS 异常；离线壳本轮仅版本串与单条 CSS 变更（预缓存逻辑同 Round 20，`ofl-v25` 全量离线回归已过）。
- **Round 23 复测**：verifier 第 9 轮在 s/v26 上 41/42（唯一失败 `.cmp-chip-x` 宽度 34.9px，高度 36px 全过；证据 `_qa/verify-r12-result.json` 与 `_qa/verify-r12-offline.png`）；Round 23 修复后线上 t/v27 用同一 42 项脚本适配版本串复测 **42/42 全过**（`_qa/verify-r13-result.json`，43.6s）——6 枚 `.cmp-chip-x` 均 36×36（`widthShortfalls: []`、`flexShrink: 0`），HTTP `20261218t` / `ofl-v27`，离线壳与桌面回归全过；仅上游外部接口失败 126 次（0 站内数据/资源失败、0 站内 JS 异常）。

## 四、发布与线上核验（今日 Pages 部署，全部 success）

- Round 5：bbfc7e3 → 50452511571（g/v14）
- Round 6：3fc1fd7 → 50455049520（h/v15）；Round 6.5：2c81905 → 50456587381（i/v16）
- Round 7：5eccad0 → 50458053675；Round 8：a4e3ef6 → 50458983188（j/v17）
- Round 8.5：201beff → 50460307626（k/v18）
- Round 9：e0f4254 → 50460847918；9.5：a08c874 → 50461162261
- Round 10–13：d8dbe86 → 50464416611（l/v19）
- Round 14：a040434 → 50464965486（m/v20）
- Round 15：e5480a6 → 50465997090（CI 绿）
- Round 16：007ce14 / 77bd000 → 50467017506（CI 绿）
- Round 17：865e2ad → 50470313293（n/v21，线上无头 Edge 核验两项修复通过）
- Round 18：b67f5b6 → 50471367223（o/v22，线上实测 SW scope=/openfinlens/、caches=['ofl-v22']、刷新后 controller=sw.js、0 JS 异常）
- Round 19：48c3d73 → 50472628038（p/v23，线上无头 Edge 390 实测 `.primary-nav` 36px、topbar 93px、subbar 顶边=topbar 底边、加仓条 4 控件 36px、0 溢出 0 异常）
- Round 20：1055c78 → 50474179215（**q/v24**，线上两阶段严格离线核验：预缓存 css/js/lazy/vendor；清 HTTP 缓存断网首页/详情渲染；冷启动第二进程离线首页渲染；0 JS 异常）
- Round 21：b9545d6 → 50476301931（**r/v25**，线上 HTTP 确认 `20261218r` / `ofl-v25`；390 实测 chip/事件页签/热力 pill、`.pm-share::after` 44×36、`.ask::after` 36×36、热力/事件/对比/详情 0 溢出 0 JS 异常；`#cmpAdd` 40px 由第 8 轮 verifier 抓出）
- Round 22：59a5d28 → 50477676312（**s/v26**，线上 HTTP 确认 `20261218s` / `ofl-v26`；390 复测 `#cmpInput 36 / #cmpAdd 36 / #cmpRetry 36 / .cmp-chip-x 36`、事件页签 36、`.pm-share::after` 44×36、`.ask::after` 36×36、0 溢出 0 JS 异常）
- Round 23：04bec3a → 50480635471（**t/v27**，线上 HTTP 确认 `20261218t` / `ofl-v27`；同一 42 项只读验收脚本复测 42/42 PASS，`.cmp-chip-x` 6 枚均 36×36，0 站内异常）

## 五、设计宪法与诚信红线（AGENTS.md）

- 令牌体系：炭灰 #0D0D0D + 琥珀 #F0A500、日光 #F4F4F2、2/4/6px 锐角、暗色零阴影；所有新样式只消费 tokens（tokens.test 70 项全绿，含「间距只走 --sp-*」守卫——Round 10 首次触发并修正）。
- 数据诚实：实时 → 静态快照（via=static / meta.stale=true）→ 可读错误；缺失一律 null 不补 0；亏损股 PE 原样保留并在 UI 显示「亏损」；工具结果不含 volume 字段；所有 note 标注「不构成投资建议」。
- 口径自证：PE 动/静/TTM 字段先用自家财报快照反推核对；公告「是否已披露」以实际披露日存在为准（放弃不可靠的 IS_PUBLISH 过滤）。
- 零第三方依赖：全部新能力只用 Node 内置 fetch/fs 与仓库既有模块。

## 六、仍待做 / 下一步候选（backlog）

- 公告正文（当前只收录 披露日期/标题/分类，不含正文与链接——刻意合规克制）。
- PE/PB 历史分位、行业对比、北向资金（M2 剩余）。
- 公告与全球事件合并时间线（终端详情）；财报日历的终端视图。
- D3：移动端密集控件触控高度偏小——**Round 19 已修**一级导航、持仓加仓条 36px；**Round 21 已修**筛选/期权/事件类型 `.chip` 36px、事件子页签 36px、热力 4 pill 36px、对比页输入/添加/重试/删芯片 36px，以及行情「?」与分享钮透明命中区 36px（视觉不变）；**Round 22 已修**粗指针下 `#cmpAdd` 40px → 36px 对齐；**Round 23 已修**移动对比芯片 `×` 键 4 字母代码宽 34.9px → flex 不收缩 36×36（6 枚全 36×36）。余下仅热力图例 `.heat-band` 命中区约 30×26 与页脚/详情行内文字链 20–25px（非主操作控件，后续专项评审）。
- ~~D4：主站 index.html 未注册 Service Worker~~ → **Round 18 已修复**（主站已注册，缓存 ofl-v22 生效）。
- 已知环境限制：无头/本机网络下东财 push2delay/push2his、腾讯 K 线 CORS/空响应会导致行情/热力偶发降级；页面按既有链路诚实提示与自动重试，非站内 JS 异常。


