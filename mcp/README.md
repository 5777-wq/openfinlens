# OpenFinLens MCP Server

把 OpenFinLens 的全球金融数据接进任意支持 MCP 的 Agent 客户端。**stdio 传输、JSON-RPC 2.0、零第三方依赖**，只用 Node 内置模块。

- 协议版本：`2024-11-05`
- 传输：stdio，一行一个 JSON 消息
- 依赖：Node.js ≥ 18.17（需要全局 `fetch`；推荐 Node 20+）
- 数据：优先实时抓取公开行情接口，失败自动回退仓库里的 `api/v1/**` 静态快照
- 无需访问密钥、无需账号、只读

## 目录

```
mcp/
  server.mjs              入口（stdio 循环）
  package.json            type=module，bin 指向 server.mjs
  lib/
    rpc.mjs               JSON-RPC 2.0 协议层
    tools.mjs             24 个工具的定义与实现
    api-store.mjs         读静态 API、统一信封校验、标的模糊匹配
    live-sources.mjs      实时行情/K线/基金画像/6源快讯/宏观/美股信号/百科/本机记录
    window-env.mjs        用 vm + 假 window 加载前端模块
```

## 先自检

在仓库根目录执行：

```bash
node mcp/server.mjs --help
```

正常启动后进程会停在 stdin 上等待 JSON-RPC 消息（stderr 会打印启动模式）。手动打一发 `initialize`：

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"manual","version":"0"}}}' \
  | node mcp/server.mjs --offline
```

期望输出一行 JSON，包含 `"protocolVersion":"2024-11-05"` 和 `"serverInfo"`。

> 离线模式 `--offline`（或环境变量 `OPENFINLENS_OFFLINE=1`）不发起任何网络请求，只读 `api/v1/**`。适合 CI、无网环境和演示。

## Claude Code

把 `/absolute/path/to/openfinlens` 换成仓库所在目录。**推荐用绝对路径**，因为客户端不保证从仓库根目录启动；路径含空格时必须加英文双引号。

- 绝对路径：`node "D:\path\to\openfinlens\mcp\server.mjs"`（任何客户端、任何 cwd 都能用，推荐）；
- 相对路径：`node ./mcp/server.mjs` 只有在客户端固定从仓库根目录启动时才成立。Claude Code / Cursor 保存的是命令而不是 cwd，换机器或换目录就会失效，所以不要依赖相对路径。

可以直接复制粘贴的形态（macOS / Linux）：

```bash
claude mcp add openfinlens -- node "/absolute/path/to/openfinlens/mcp/server.mjs"
```

Windows PowerShell / CMD（`\` 在 shell 里原样写，**不要**写成 `\\`；只有 JSON 配置里才需要 `\\` 转义）：

```bash
claude mcp add openfinlens -- node "D:\57的vibe coding内容\openfin\openfinlens\mcp\server.mjs"
```

离线注册（只读静态快照）：

```bash
claude mcp add openfinlens -- node "/absolute/path/to/openfinlens/mcp/server.mjs" --offline
```

`--` 是 Claude Code 的参数分隔符：它左边的 `openfinlens` 是 MCP 名称，右边的 `node .../server.mjs` 才是真正的启动命令。少了 `--`，Claude Code 会把 `node` 当成自己的参数。

查看与移除：

```bash
claude mcp list
claude mcp remove openfinlens
```

## Cursor

项目级 `.cursor/mcp.json`，或用户级 `~/.cursor/mcp.json`：

```json
{
  "mcpServers": {
    "openfinlens": {
      "command": "node",
      "args": ["/absolute/path/to/openfinlens/mcp/server.mjs"],
      "env": {
        "OPENFINLENS_TIMEOUT_MS": "12000"
      }
    }
  }
}
```

Windows 的 `args` 写绝对路径并保留反斜杠转义，例如 `"D:\\57的vibe coding内容\\openfin\\openfinlens\\mcp\\server.mjs"`。

## Claude Desktop / 其他客户端

`claude_desktop_config.json` 或等价的 MCP 配置：

```json
{
  "mcpServers": {
    "openfinlens": {
      "command": "node",
      "args": ["/absolute/path/to/openfinlens/mcp/server.mjs", "--offline"]
    }
  }
}
```

任何支持 stdio MCP 的客户端都可以接入；在仓库内运行时 server 会按自身位置向上一级定位仓库根目录，独立打包后会自动识别包内的 `bundle/` 目录（不依赖工作目录）。

## 独立打包（脱离仓库运行 / `.tgz` / `npx`）

仓库根提供零依赖打包脚本 `_scripts/pack-mcp.mjs`，会把 `server.mjs`、`lib/`、5 份内置快照、`api/v1/**`、`api/openapi.json`、306 条白话金融词库、`academy-terms.json`、10 个只读前端适配器、`skills/` 与 `LICENSE` 组装进 `dist/openfinlens-mcp/`（已 `.gitignore`）：

```bash
# 仅组装 dist/openfinlens-mcp/
node _scripts/pack-mcp.mjs

# 组装并从 os.tmpdir() 启动独立进程跑 stdio MCP 离线自检（24 个工具 + 核心快照清单）
node _scripts/pack-mcp.mjs --verify

# 生成可本地分发的 openfinlens-mcp-<version>.tgz
node _scripts/pack-mcp.mjs --pack
```

也可在 `mcp/` 目录下执行 `npm run verify:standalone` 或 `npm run pack:standalone`。生成 `.tgz` 后，可在任意目录验证或接入 MCP 客户端：

```bash
npx -y ./dist/openfinlens-mcp-1.0.0.tgz --offline
```

> 说明：发布到公共 npm registry 前请确认许可证策略；仓库根目录 `LICENSE` 未改动（当前为 `MITNC-1.0`）。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `OPENFINLENS_OFFLINE` | 未设置 | 设为 `1` 等价于 `--offline`，只读静态快照 |
| `OPENFINLENS_TIMEOUT_MS` | `12000` | 单次上游请求超时（毫秒），小于 1000 时按 12000 处理 |
| `OPENFINLENS_USER_RECORDS` | 自动探测 | 显式指定本机 `user-records.json` 路径（未设置时自动按 `.data-local/` 与桌面端 `user-data/data-cache/` 最新修改文件查找） |
| `OPENFINLENS_LIVE_VIEW` | 自动探测 | 显式指定本机 `live-view.json` 路径 |
| `OPENFINLENS_US_SIGNALS` | 自动探测 | 显式指定本机 `us-signals.json` 路径 |

## 工具一览

| 工具 | 作用 |
| --- | --- |
| `list_datasets` | 列出全部数据集、更新时间与滞后状态（Agent 第一步） |
| `get_manifest` | 读取字段定义、样例与数据截止时间 |
| `get_health` | 链路自检：各数据集 lastBuilt / 条数 / 耗时 / stale |
| `search_symbols` | 中文名、拼音首字母、代码、别名模糊搜索；联网时补充东财实时美股搜索 |
| `get_quotes` | 行情快照；实时优先，失败回退静态 |
| `get_klines` | 日/周/月 K 线，只含时间与开高低收 |
| `get_events` | 全球事件，按分类/国家/时间/关键词过滤 |
| `get_prediction_markets` | 预测市场概率，事件 + 档位两层 |
| `get_institution_holdings` | 13F / 因子 ETF / 基金合计持仓 |
| `get_macro_series` | 世界银行年度宏观序列 |
| `get_fund_profile` | 公募基金画像（费率、收益、净值、持仓） |
| `get_financials` | A 股财报：主要指标 / 利润表 / 资产负债表 / 现金流量表（`statement` 切换；离线/失败回退静态快照） |
| `get_stock_brief` | 个股一页纸事实简报（研究模板）：行情 + 近 N 日日 K 统计 + A 股最新一期财报指标 + 估值快照 + 最近 5 条公告 + 最近 4 期披露安排 + 相关全球事件；各分项自带 `via/stale` |
| `get_money_flow` | A 股个股资金流日线：主力/超大单/大单/中单/小单净流入（元）与净占比、区间合计与极值日；离线/失败回退 `moneyflow-snapshot.json` |
| `get_announcements` | A 股公告检索：最近 N 条公告的披露日期、标题与分类（默认 10，最多 20，可按 `since` 过滤）；离线/失败回退 `announcements-snapshot.json` |
| `get_valuation` | A 股估值快照：总/流通市值、市盈率（动态/静态/TTM）、市净率、换手率、ROE、毛利率/净利率/负债率、营收/净利同比；离线/失败回退 `valuation-snapshot.json` |
| `get_earnings_calendar` | A 股财报预约披露日历：个股最近报告期安排，或日期窗口全市场预约披露（升序）；离线/失败回退 `earnings-snapshot.json` |
| `get_news` | 6 源 7×24 极速快讯（金十/财联社/见闻/格隆汇/东财7×24/新浪7×24），支持标签/来源/屏蔽词过滤与 `use_my_prefs` 读取本机偏好 |
| `get_macro_live` | 中美月度高频宏观 + 美国经济日历 + 六因子压力推演（预设或自定义冲击，始终可离线运行） |
| `get_us_signals` | 美股技术信号扫描（日/周线 RSI6/14、Vegas 三通道与 SPMO），优先读本机缓存 |
| `search_glossary` | 离线检索「白话金融」306 条四段式百科术语 |
| `get_user_records` | 只读读取本机全部用户与工作台记录（自选/持仓/资产曲线/提醒/设置/新闻流偏好/首页 DIY 布局/画线/窗口状态/快照清单） |
| `get_live_view` | 只读读取终端此刻正在查看的实时盘面视野快照（板块/标的/周期/指标/压缩 K 线/广度归因/快讯） |
| `get_alt_indices` | 只读查询另类、地缘、情绪、衰退信用与实物周期领先风向标（PizzINT 探针/EPU/维基脉冲/CNN与加密恐慌贪婪/萨姆规则/信用利差/巴菲特指标/巨无霸指数） |

每个工具都有中文 `description` 与 JSON Schema `inputSchema`；`tools/call` 返回 `content: [{type:"text", text:"<JSON>"}]`。参数错误、未识别标的、离线不可用等情况返回 `isError: true`，文本里是可读的中文错误信息，不会抛异常栈。

### 资源

`resources/list` 暴露 `api/v1` 下的静态产物，URI 形如 `openfinlens://api/v1/quotes/latest.json`；`resources/read` 返回原文件文本。K 线是每个标的一个文件，`resources/list` 只列目录（`api/v1/markets/klines.json`），单标的文件通过 `get_klines` 读取更合适。

## 推荐调用顺序

1. `list_datasets`：确认有哪些数据、哪些已经 stale；
2. `get_manifest({dataset:"..."})`：看字段名、单位与样例；
3. `search_symbols({query:"茅台"})`：把用户口语解析成标准 `symbol`；
4. 按问题选数据工具：行情 `get_quotes`、走势 `get_klines`、事件 `get_events`、概率 `get_prediction_markets`、持仓 `get_institution_holdings`、宏观 `get_macro_series`、基金 `get_fund_profile`、A 股财报 `get_financials`（`statement=indicators|income|balance|cashflow`）；一页纸个股简报用 `get_stock_brief`；A 股资金流用 `get_money_flow`；A 股公告用 `get_announcements`；A 股估值用 `get_valuation`；财报预约披露日用 `get_earnings_calendar`；6 源快讯与个人订阅流用 `get_news`（`use_my_prefs:true` 自动读取用户偏好与自选）；中美高频宏观+压力推演用 `get_macro_live`；美股技术信号用 `get_us_signals`；白话金融百科用 `search_glossary`；另类、地缘、情绪与衰退风向标用 `get_alt_indices`（可设 `OPENFINLENS_ALT_INDICES` 覆盖快照路径）；一次性读取本机全部用户与工作台记录用 `get_user_records`；直接查看用户软件当前正在盯的盘面用 `get_live_view`。

回答用户时请把 `meta.asof` 与 `meta.stale` 一并考虑：`stale=true` 表示数据滞后或已降级，应主动说明，不要当成实时数据。

## 常见故障

| 现象 | 原因与处理 |
| --- | --- |
| 客户端显示 server 启动失败 | 先在本机执行 `node mcp/server.mjs --help`；确认 Node ≥ 18.17 且 `node` 在 PATH |
| 客户端连上但没有工具 | 确认客户端配置的是 `node` + `server.mjs` 绝对路径；Windows 路径空格要加引号 |
| 进程立刻退出 | 检查 stderr。stdio 模式下 stdin 关闭即正常退出，不是崩溃 |
| 工具返回 `isError: true` | 文本里有中文原因：未识别标的就先用 `search_symbols`；离线模式不支持基金画像；静态文件缺失则先跑一次构建 |
| 数据 `stale: true` | 上游采集未更新或实时抓取失败。用 `get_health` 看是哪个数据集；需要最新快照时在仓库根目录跑 `node _scripts/build-api.mjs` |
| 实时抓取超时 | 提高 `OPENFINLENS_TIMEOUT_MS`，或加 `--offline` 只读静态快照 |
| 中文乱码 | 行情源是 GBK，服务端已用 `TextDecoder('gbk')` 解码；若你的 Node 是精简版（无 full-icu），请换官方发行版 |
| stdout 出现非 JSON 文本 | 不应发生。诊断信息只走 stderr；若出现请附上 stderr 提 issue |

## 合规与边界

- 只读：不提供下单、交易、账户或任何写操作；
- 无访问密钥：所有上游都是公开接口或仓库内静态产物；
- 不展示交易活跃度字段：行情与 K 线只保留价格、涨跌与开高低收；
- 预测市场只保留事件、档位与概率，不含平台标识、链接与交易功能；
- 中文输出；所有概率与统计只描述事实，不构成预测或投资建议，也不推荐买卖。

## 测试

```bash
node _test/api.test.mjs          # API 契约 + MCP 协议冒烟（离线）
node _test/run-all.mjs --offline # 全量离线测试组
```
