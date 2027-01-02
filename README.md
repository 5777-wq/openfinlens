<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/terminal/assets/logo.svg">
  <source media="(prefers-color-scheme: light)" srcset="apps/terminal/assets/logo-light.svg">
  <img src="apps/terminal/assets/logo.svg" alt="OpenFinLens" width="64">
</picture>

# OpenFinLens

**A 股、港股、美股、加密、全球事件，一块屏幕读完的纯前端行情终端。**

没有后端，没有 API key，不用 `npm install`。克隆下来跑 `node scripts/serve.mjs`，或者直接开线上站。

**[产品主页（真实 K 线封面）→](https://5777-wq.github.io/openfinlens/landing.html)**　·　**[直接进终端 →](https://5777-wq.github.io/openfinlens/)**　·　**[下载 Android APK](https://github.com/5777-wq/openfinlens/releases)**　·　**[MCP / API 文档](docs/API.md)**

[![license](https://img.shields.io/badge/license-MITNC--1.0-000?style=flat-square)](LICENSE)
[![release](https://img.shields.io/github/v/release/5777-wq/openfinlens?style=flat-square&label=release)](https://github.com/5777-wq/openfinlens/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/5777-wq/openfinlens/ci.yml?style=flat-square&label=ci)](https://github.com/5777-wq/openfinlens/actions/workflows/ci.yml)
[![deps](https://img.shields.io/badge/runtime%20deps-0-000?style=flat-square)](#怎么用)

<a href="docs/demo/openfinlens-demo.mp4">
  <img src="docs/demo/openfinlens-demo.gif" alt="OpenFinLens 31 秒演示：产品主页真实 K 线封面、DIY 首页工作台、宁德时代详情与财报、市场预测与 Wiki、AI 盘面助手与日光模式、宏观压力推演" width="100%">
</a>

<sub><a href="docs/demo/openfinlens-demo.mp4">▶ 高清 MP4（1440×900 · 31 秒 · 配乐：Lily J「House 02」）</a></sub>

</div>

## 为什么有这个项目

行情、龙虎榜、南向资金、全球事件，这些数据本来就是免费的，躺在各家公开接口里；收费的只是把它们拼上同一块屏幕——参考价：Bloomberg Terminal，一年三万美元上下。OpenFinLens 在你的浏览器里直接把数据抓回来拼好，计算都在本机，连 `node_modules` 都没有。

后来顺手做了一件事：把这批数据也整理成不用密钥的静态接口和 MCP server。人看网页，Claude Code / Cursor 这类 Agent 直接调工具。

## 怎么用

| 方式 | 做法 |
|---|---|
| 产品主页 | 先看 [landing.html](https://5777-wq.github.io/openfinlens/landing.html)：TradingView 风格的真实 K 线首屏封面；右上「打开终端」一步进入行情页 |
| 在线 | 打开 [5777-wq.github.io/openfinlens](https://5777-wq.github.io/openfinlens/)（直达行情终端，老用户不会多一次点击），支持装成 PWA；带 Service Worker 离线壳，断网时缓存过的页面还能打开，数据接口返回 `503` JSON，页面按降级状态显示 |
| 本地 | `git clone` 后跑 `node scripts/serve.mjs`（需要 Node.js ≥ 18.17，默认 `http://127.0.0.1:8765`）；同一个服务也挂着 `/academy/` 科普子站，并兼容 `/openfinlens/` 前缀 |
| Android | [最新 APK（滚动 Release）](https://github.com/5777-wq/openfinlens/releases/download/apk-latest/OpenFinLens.apk) 或 [Releases 页](https://github.com/5777-wq/openfinlens/releases) 下载独立发布密钥签名的 APK（每次代码 push 自动构建并递增版本，文档/测试提交不触发，不入库）；只申请 `INTERNET` 一个权限；App 内检测到新版本会弹窗，点击「立即更新」即可下载安装；从 build ≤813 旧签名版升级需先卸载一次；`cd android && bash build.sh` 可以自己打 |
| 自部署 | 推到自己仓库 → Settings → Pages → Source 选 **GitHub Actions**，`deploy-pages.yml` 会把 main 和 data 分支拼起来。直连不了币安 / OKX 时，再考虑 `wrangler deploy worker.js` 起个代理 |

只有改 `js/` 或 `css/` 源码才需要重新打包：`node _scripts/build-js-bundle.mjs`、`node _scripts/build-css.mjs`，并同步页面的 `?v=` 与 `sw.js` 的缓存版本（规则写在 [AGENTS.md](AGENTS.md)）。

## 能看什么

- **热力图**：A 股 / 港股 / 美股 / 加密，手写 squarify + Canvas；面积按市值、成交额或等面积切，图例本身就是涨跌幅筛选器。
- **全球事件**：GDELT 和新浪 7×24 落在自绘世界地图上，不依赖地图服务；事件日期能直接对到 K 线。
- **市场预测**：公开预测市场的隐含概率和近 7 天走势。互斥事件画档位环图，独立档位只给概率条并标「不可相加」，不链到交易平台。
- **A 股基本面**：详情页从上往下是 关键读数 → 财报摘要（关键指标 / 利润表 / 资产负债表 / 现金流量表 / 资金流，5 个页签）→ 估值快照（总市值、流通市值、PE 动/静/TTM、PB、ROE、换手率，6 格）→ 最新公告。亏损股的 PE 显示「亏损」，不硬算。
- **披露类资金**：A 股龙虎榜 90 天档案、美股 13F、港股南向持股；只收监管披露数据，上一期取不到就写「环比不可用」。
- **基金**：最多 8 只基金归一化对比（收益 / 回撤 / 夏普 / 年度 / 相关性），输 6 位代码查画像，另有 6 题风格测评，候选的波动档不能高于你的风险档。
- **持仓跟踪**：数量和成本只存在本机；多币种按汇率折成总资产，画日快照曲线。
- **技术面与情绪**：分时 / 分钟 / 日 / 周 / 月 K 线，RSI / MACD / KDJ / BOLL / ATR，`1×1 / 1×2 / 2×2` 多图联动、画线和叠加对比；市场温度计、涨跌家数、七段分布。
- **宏观与产业链**：中美国债收益率曲线、10Y-2Y / 10Y-3M / 中美利差、大类资产矩阵，10 条产业链各环节强度；另有独立的「美股信号」Tab（Meridian）。
- **搜索与分享**：中文 / 代码 / 拼音搜索，⌘K / Ctrl+K 命令面板，跨市场自选；地址栏 URL 就是分享链接。
- **界面与降级**：默认暗色炭灰 + 琥珀（`#0D0D0D` / `#F0A500`），可切日光模式、红涨绿跌；390px 手机宽度可用。数据走主源 → 备源 → 本地缓存/静态快照，降级时保留旧数据并打角标，不弹窗也不编数字。
- **金融小白友好 × AI 助手**：内置 306 条「白话金融」四段式词条抽屉，每个词条底部都能「结合当前盘面问 AI」或「免 Key 复制给外部 AI」；AI 助手按 6 类视图自动切换小白速问芯片，**没配 API Key 也能一键复制当前盘面（含问题）去问豆包 / DeepSeek**。

## 给 Agent 的接口

除了给人看，同一批数据还整理了两条免密钥通道：

- **静态 REST**：12 个端点，统一 `{ ok, data, meta }` 信封（带 `asof`、`stale`、`source`），OpenAPI 3.1 描述在 [`api/openapi.json`](api/openapi.json)。
- **MCP server**：stdio、JSON-RPC、零第三方依赖，共 **24 个 MCP 工具**——行情、K 线、事件、预测概率、13F、宏观、基金画像、A 股财报三表、`get_stock_brief`（一页纸简报）、`get_money_flow`（资金流）、`get_announcements`（公告）、`get_valuation`（估值）、`get_earnings_calendar`（财报预约披露）、`get_news`（6 源 7×24 极速快讯 + 标签订阅）、`get_macro_live`（中美高频宏观 + 经济日历 + 六因子压力推演）、`get_us_signals`（美股 RSI/Vegas 信号）、`search_glossary`（306 条白话金融百科）、`get_user_records`（只读读取本机全部用户与工作台记录）、`get_live_view`（读取终端此刻实时盘面视野）以及 `get_alt_indices`（另类、地缘、情绪、衰退信用与实物周期领先风向标，含五角大楼披萨指数 PizzINT 探针、EPU、维基关注度脉冲、CNN/加密恐慌贪婪、萨姆规则、信用利差、巴菲特指标 Z.1 与巨无霸购买力平价）。实时优先，抓不到就回退仓库里的静态快照，并在结果里标 `via=static` / `stale=true`，缺的字段保持 `null`。

```bash
curl -s https://5777-wq.github.io/openfinlens/api/v1/manifest.json   # 有哪些数据集、字段和新鲜度
claude mcp add openfinlens -- node "/absolute/path/to/openfinlens/mcp/server.mjs"
node mcp/server.mjs --offline                                        # 不发任何网络请求，只读静态快照
node _scripts/pack-mcp.mjs --verify                                  # 脱离仓库独立打包并在临时目录自检
```

端点表、参数示例和错误语义在 [docs/API.md](docs/API.md) 与 [mcp/README.md](mcp/README.md)；给 Agent 装 Skill 见 [skills/openfinlens/SKILL.md](skills/openfinlens/SKILL.md)，4 套零基础研究手册（财报人话体检 / 盘后复盘 / 宏观传导 / 横向对比）见 [skills/openfinlens/PLAYBOOKS.md](skills/openfinlens/PLAYBOOKS.md)。

## 数据从哪来

全部是免密钥的公开数据：行情主源腾讯、备源东财；加密走币安 / OKX；基金画像用天天基金；宏观年度序列来自世界银行；事件来自 GDELT + 新浪 7×24；机构持仓走 SEC 13F；A 股财报、资金流、公告和估值快照从东财公开接口采集；预测市场只保留事件、档位和概率。

海外源由 GitHub Actions 定时采集、清洗成 `data/` 和 `api/v1/` 下的静态 JSON，浏览器只读仓库，所以国内不挂代理也能看到这些数据。链路设计和踩过的坑分别记在 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 和 [docs/FIELD-NOTES.md](docs/FIELD-NOTES.md)。

数据都有延迟，也会缺、会失败。拿不到就回退旧快照并标 `stale`，或者显示空态，不补 0、不编数。

## 测试

```bash
node _test/run-all.mjs --offline   # 主仓离线测试：76 组（另有 6 组实网，跳过）
node _test/run-all.mjs             # 全量 82 组，含 6 组实网
node test/run-all.mjs              # 连 Academy 子站的离线测试一起跑
```

测试只用 Node 内置模块，不装测试框架。覆盖设计令牌（字号 / 间距 / 圆角 / 对比度）、打包产物新鲜度与压缩前后 token 一致、降级链故障注入、`docs/API.md` 与 MCP 工具表 1:1、财报归一与快照结构，以及 MCP 协议和合规词检查。UI 改动还会用无头 Edge 在 1440 和 390 两个宽度实际点一遍，看横向溢出和站内 JS 异常。

## 仓库结构

```
apps/terminal/       主站（/）：行情终端、PWA 离线壳、landing.html
apps/academy/        子站（/academy/）：白话金融科普
core/                共享计算层与数据源适配（指标、schema、降级链）
mcp/                 stdio MCP server（24 个工具）+ 离线快照
api/                 api/v1 静态 JSON + openapi.json
data/                静态数据产物（事件、财报、资金流、估值、公告…）
content/             Academy 文章与术语源
pipelines/           采集管线（全球事件、美股信号、Academy 历史数据）
_scripts/            打包与采集脚本（build-js-bundle / build-css / collect-*）
_test/               主仓测试（Node 原生，零依赖）
skills/openfinlens/  给 Coding Agent 用的 Skill 说明
docs/                架构、API、设计规范、路线图与踩坑记录
android/             安卓 WebView 壳与 build.sh
scripts/serve.mjs    本地静态服务；worker.js 是可选 Cloudflare 代理
```

## 常见问题

**数据是实时的吗？**
不是。都是第三方公开接口，有延迟、会出错，只适合看盘参考和研究，不适合当高频交易信号。行情类尽量实时拉取，抓不到就回退静态快照并标 `stale`。

**会上传我的自选和持仓吗？**
不会。没有后端，没有埋点，自选和持仓只存在你自己浏览器的 `localStorage` 里。

**国内网络能直接用吗？**
能。行情主源腾讯 / 东财和基金源国内直连；GDELT、SEC、世界银行这些海外数据已经由 Actions 采成仓库里的静态 JSON。

**断网还能打开吗？**
加载过一次之后可以。Service Worker 预缓存了核心壳（页面、CSS、JS、图表库），静态资源走 cache-first；数据请求走 network-first，离线时返回 `503` JSON，页面降级显示，恢复网络后自动更新。换版本时 `sw.js` 会把上一代 `ofl-*` 缓存清掉。

**界面能换吗？**
顶栏可以切暗色 / 日光；设置里还能切红涨绿跌 / 绿涨红跌和刷新频率。

## 更多文档

| 文档 | 内容 |
|---|---|
| [docs/API.md](docs/API.md) · [mcp/README.md](mcp/README.md) | 静态 API 与 MCP server 的接入、工具表、参数示例 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 数据链路、降级策略、模块划分 |
| [docs/UI-V2-SPEC.md](docs/UI-V2-SPEC.md) | 设计语言与动效参数 |
| [docs/FIELD-NOTES.md](docs/FIELD-NOTES.md) | 公开接口的字段口径与踩坑记录 |
| [docs/TV-ROADMAP.md](docs/TV-ROADMAP.md) | 功能路线图与已完成项 |
| [docs/PERF.md](docs/PERF.md) | 首屏性能实测 |
| [docs/MINIPROGRAM.md](docs/MINIPROGRAM.md) · [docs/SERVER-COLLECT.md](docs/SERVER-COLLECT.md) | 微信小程序壳 · 自建采集脚本 |

## 免责声明

本项目仅供学习、技术研究与个人看盘参考，**不构成投资建议**。数据来自第三方公开接口，可能延迟、缺失或出错；据此交易，后果自负。

## License

[MITNC-1.0（MIT + NO CLAUDE）](LICENSE) · SPDX：`LicenseRef-MITNC-1.0`

项目自有代码按 MIT 风格条款授权，但明确排除 Anthropic, PBC 及其关联方、Claude 相关产品与训练/评测管线（全文见 [LICENSE](LICENSE)）。这是 **source-available** 许可，不属于 OSI 开源许可。仓库中 vendored 的第三方库（lightweight-charts、d3-geo/d3-array/topojson-client、world-atlas 与加密货币图标）仍遵循各自原有许可，完整清单与许可证正文在 [core/vendor/THIRD_PARTY.md](core/vendor/THIRD_PARTY.md)。

---

<div align="center">

*如果它帮你省了一笔行情软件订阅费，star 就当是咖啡钱。* ☕

</div>
