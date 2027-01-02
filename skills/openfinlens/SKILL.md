---
name: openfinlens
description: Query OpenFinLens financial market data, breaking news, live CN/US macro + stress lab, alternative/geopolitical/sentiment/credit leading indices (`get_alt_indices`), US stock signals, plain-language financial glossary, live terminal screen view (`get_live_view`), and ALL local user/workspace records through its zero-dependency MCP server (24 tools) or static REST snapshots — quotes, OHLC klines, one-page stock briefs, global events, 6-wire 7x24 news with user tag filters, live CN/US macro & calendar, 6-factor macro stress lab, PizzINT probe/EPU/Wikipedia pulse/CNN & crypto Fear & Greed/Sahm Rule/HY OAS/STLFSI4/Buffett Z.1/Big Mac PPP, US RSI/Vegas signals, prediction-market probabilities, 13F/factor-ETF/fund holdings, World Bank macro series, Chinese mutual fund profiles, A-share financials/money flow/announcements/valuation/earnings calendar, 306-term 白话金融 glossary, live screen snapshot, and synced user records (watchlist, portfolio, alerts, newsPrefs, homeLayout, settings, drawings, windowState, snapshotInventory). Use when an Agent needs full OpenFinLens market data, what the user is currently viewing on screen, or the user's complete local workspace records.
---

# OpenFinLens Financial Data Skill

Use the local MCP server (stdio) or the static REST snapshots. Zero API keys, zero third-party dependencies, read-only.

## Beginner-friendly research playbooks (4)

Follow [`PLAYBOOKS.md`](PLAYBOOKS.md) when the user asks a broad plain-language question instead of naming a specific tool:

| Playbook | Typical user prompt | Core tools |
| --- | --- | --- |
| 1. 个股财报人话体检 | 把某只 A 股最新财报翻译成人话 | `search_symbols` → `get_financials` → `get_valuation` → `get_announcements` → `get_earnings_calendar` → `search_glossary` |
| 2. 盘后自选与持仓复盘 | 看看今天自选和持仓有什么异动 | `get_user_records` → `get_quotes` → `get_live_view` → `get_money_flow` / `get_announcements` → `get_news` → `search_glossary` |
| 3. 突发新闻与宏观事件传导解读 | 这条快讯是什么意思、怎么传导 | `get_news` / `get_events` → `get_macro_live` → `get_prediction_markets` → `get_quotes` → `search_glossary` |
| 4. 两只股票/基金客观横向对比 | 客观对比两只股票或基金的区别 | `search_symbols` → `get_quotes` + `get_klines` + `get_valuation` / `get_financials` (or `get_fund_profile`) → `search_glossary` |

Every playbook requires citing `meta.asof`, `via`, and `meta.stale`, explaining jargon via `search_glossary`, separating `DATA / CORRELATION / AI`, and strictly forbidding buy/sell or target-price advice.

## MCP tools (24)

| User question | MCP tool | Key arguments |
| --- | --- | --- |
| What datasets exist / are they stale? | `list_datasets` → `get_health` | `keyword?`, `stale_only?` |
| Field definitions & sample | `get_manifest` | `dataset?` |
| Fuzzy ticker lookup (Chinese / pinyin / code; live Eastmoney US fallback when online) | `search_symbols` | `query` (required), `market?`, `limit?` |
| Spot quotes (A/HK/US/crypto/FX/commodities/yields) | `get_quotes` | `symbols?`, `market?`, `limit?`, `live?` |
| Daily/weekly/monthly OHLC klines | `get_klines` | `symbol` (required), `period?`, `limit?`, `live?` |
| Global events (macro/geopolitics/central banks) | `get_events` | `category?`, `country?`, `since?`, `keyword?`, `limit?` |
| Prediction-market implied probabilities | `get_prediction_markets` | `category?`, `keyword?`, `min_percent?`, `limit?` |
| SEC 13F / factor ETF / mutual-fund holdings | `get_institution_holdings` | `kind?`, `institution?`, `quarter?`, `limit?` |
| World Bank annual macro series | `get_macro_series` | `series_id?`, `country?`, `indicator?`, `from?`, `to?`, `limit?` |
| Chinese mutual fund profile & top holdings | `get_fund_profile` | `code` (required, 5–6 digits) |
| A-share financial reports (indicators / income / balance / cashflow) | `get_financials` | `symbol` (required, A-share), `statement?`, `periods?` |
| One-page fact brief for a single stock/asset (quote + kline stats + A-share financials + valuation + announcements + earnings schedule + related events) | `get_stock_brief` | `symbol` (required), `days?` (20–250, default 60) |
| A-share daily money flow (main / super-large / large / medium / small net inflow in CNY + net ratios, window summary) | `get_money_flow` | `symbol` (required, A-share), `days?` (5–120, default 20) |
| A-share company announcements (disclosure date, title, category) | `get_announcements` | `symbol` (required, A-share), `limit?` (1–20, default 10), `since?` (YYYY-MM-DD) |
| A-share valuation snapshot (market cap, PE dynamic/static/TTM, PB, turnover, ROE, margins, debt ratio, YoY) | `get_valuation` | `symbol` (required, A-share) |
| A-share earnings disclosure calendar (appointment/actual publish dates per report period, or market-wide window) | `get_earnings_calendar` | `symbol?` (A-share), `from?`, `to?` (YYYY-MM-DD), `limit?` (1–50, default 10) |
| 6-wire 7×24 breaking financial news + personalized tag filter (Jin10 / CLS / WSCN / Gelonghui / EM 7×24 / Sina 7×24) | `get_news` | `sources?`, `tags?`, `custom_tags?`, `mutes?`, `only_important?`, `keyword?`, `use_my_prefs?`, `records_path?`, `limit?`, `live?` |
| Live CN/US monthly macro indicators + US economic calendar + 6-factor macro stress lab | `get_macro_live` | `country?` (`all`/`cn`/`us`), `include_calendar?`, `stress_preset?`, `shocks?`, `live?` |
| US stock technical signals (daily RSI6/14, weekly RSI6, Vegas tunnels, SPMO) | `get_us_signals` | `filter?` (`all`/`ob`/`os`/`obr`/`osr`/`wob`/`wos`/`watch`), `symbol?`, `limit?`, `live?` |
| 306-term 白话金融 encyclopedia offline lookup & fuzzy search | `search_glossary` | `id?`, `query?`, `category?`, `limit?` |
| ALL local user & workspace records (watchlist, portfolio, snapshots, alerts, settings, newsPrefs, homeLayout, drawings, windowState, snapshotInventory) | `get_user_records` | `section?`, `records_path?` |
| Live terminal screen snapshot (active tab/symbol/period/indicators/compact K-line summary/breadth/news) | `get_live_view` | `live_view_path?` |
| Alternative, geopolitical, sentiment, recession/credit & real-economy leading indices (PizzINT probe, US EPU, Wikipedia pulse, CNN & crypto Fear & Greed, VIX/OVX/GVZ/DVOL, Sahm Rule, HY/IG/CCC OAS, STLFSI4/NFCI, 10Y breakeven, UMich, Buffett Z.1, RRP, Cass Freight, Big Mac PPP) | `get_alt_indices` | `category?`, `include_crypto?`, `live?` |

### Financial reports (`get_financials`)
- Covers **A-shares only**: `sh600519`, `600519`, `sz000001`, `bj...`, or Chinese name / pinyin resolved via the symbol universe.
- `statement` selects the view (all return most-recent periods first, `periods` default 4):
  - `indicators` (default, max 12 periods): `revenue`, `revenueYoY`, `netProfit`, `netProfitYoY`, `deductedNetProfit`, `deductedNetProfitYoY`, `roe`, `roic`, `grossMargin`, `netMargin`, `debtRatio`, `eps`, `bps`, `operatingCashflowPerShare`.
  - `income` (利润表, max 8): total/operating revenue, operating cost, selling/admin/research/finance expenses, operating profit, total profit, income tax, net profit, parent net profit, deducted net profit, basic/diluted EPS + YoY fields.
  - `balance` (资产负债表, max 8): total assets/liabilities/equity, parent equity, current/non-current assets & liabilities, cash, receivables, inventory, fixed assets, CIP, intangibles, goodwill, debt, payables, plus derived `debtRatio` (%).
  - `cashflow` (现金流量表, max 8): sales cash, operating/investing/financing inflow/outflow/net cash, capex, debt repayment, dividends/interest paid, FX effect, cash net increase/begin/end, plus derived `freeCashFlow`.
- Missing fields are `null` (never fabricated). Monetary amounts are CNY yuan; ratios/YoY are percent numbers (e.g. `24.47` = 24.47%). Bank/insurer statements may lack generic line items and return empty/missing values honestly.
- Live public Eastmoney source. Offline or when live fails, the tool automatically falls back to the bundled `mcp/financials-snapshot.json` (28 A-shares from the universe, 4 periods, `via=static`, `meta.stale=true`). Other symbols need network. Announcements are covered by `get_announcements` and disclosure schedules by `get_earnings_calendar`; announcement full text is not included — do not invent it.

### One-page brief (`get_stock_brief`)
- Composes existing tools and static snapshots only (no extra external endpoint): quote (live first, static fallback), daily kline facts over `days` (`returnPct`, `maxDrawdownPct`, `volatilityAnnualPct`, `high`, `low`), latest A-share `financials`, `valuation` snapshot (market cap, PE dynamic/static/TTM, PB, turnover, ROE), up to 5 recent `announcements` (date/title/type), up to 4 `earnings` disclosure schedule rows (report name, appoint/actual publish dates, published) — all for `market=cn` only — and up to 5 related global `events`.
- Each part carries its own `via` / `stale`; a failed part is listed in `errors` and forces `meta.stale=true` while missing values stay `null`. Use this when the user asks "give me the full picture for X" before drilling into any single dataset.
- The terminal detail page uses the same bundled A-share snapshot (`data/financials.json`) to render a compact "财报摘要" block for A-shares.

### Money flow (`get_money_flow`)
- A-shares only (`sh600519`, `600519`, `sz300750`, Chinese name / pinyin resolved via the universe). `days` defaults to 20 (5–120), rows sorted ascending by date.
- Each row: `date`, `close`, `changePct`, `mainNet`, `superLargeNet`, `largeNet`, `mediumNet`, `smallNet` (net inflow in CNY yuan; positive = inflow, negative = outflow) and `mainPct` / `superLargePct` / `largePct` / `mediumPct` / `smallPct` (net ratios in percent).
- `summary`: `days`, `latestDate`, `latestMainNet`, `latestMainPct`, `mainNetSum` (`mainNetSumYi` in 100M CNY), component sums, `positiveDays` / `negativeDays`, `maxInflowDay`, `maxOutflowDay`.
- Live public Eastmoney money-flow endpoint; offline or on failure falls back to the bundled `mcp/moneyflow-snapshot.json` (28 A-shares × latest 20 trading days, `via=static`, `meta.stale=true`). Money flow is a transaction-size classification by market software — it does not identify real traders. Report facts, never give buy/sell advice.

### Announcements (`get_announcements`)
- A-shares only (`sh600519`, `600519`, `sz300750`, Chinese name / pinyin resolved via the universe). `limit` defaults to 10 (1–20); rows sorted by disclosure date descending.
- Each row: `noticeDate` (YYYY-MM-DD), `title` (filing title with the leading "short-name:" prefix stripped), `type` (announcement category, empty string when unknown).
- Optional `since` (`YYYY-MM-DD`) keeps rows with `noticeDate >= since` (filtering happens before `limit`; live fetches a wider window of up to 20 rows, the static snapshot only holds the latest 10). `summary`: `count`, `latestDate`, `latestTitle`, `earliestDate`, `typeCount`, `byType`.
- Live public Eastmoney announcement index; offline or on failure falls back to the bundled `mcp/announcements-snapshot.json` (28 A-shares × latest 10 announcements, `via=static`, `meta.stale=true`). Only dates, titles and categories are returned — no full text, no links. Report facts only, never give buy/sell advice.

### Valuation (`get_valuation`)
- A-shares only (`sh600519`, `600519`, `sz300750`, Chinese name / pinyin resolved via the universe).
- Returns `price`, `totalMarketCap` / `floatMarketCap` (CNY, plus `totalMarketCapYi` / `floatMarketCapYi` in 100M CNY), `peDynamic` (annualized latest period), `peStatic` (latest annual report), `peTtm` (trailing four quarters), `pb`, `turnoverPct`, `roe`, `grossMargin`, `netMargin`, `debtRatio`, `revenueYoY`, `netProfitYoY` (percent numbers, e.g. 24.47 = 24.47%).
- Loss-making companies may have negative or null PE; missing values are null (never fabricated, never zero-filled).
- Live public Eastmoney quote endpoint (`push2.eastmoney.com/api/qt/stock/get`); offline or on failure falls back to the bundled `mcp/valuation-snapshot.json` (28 A-shares from the universe, `via=static`, `meta.stale=true`).
- Report the multiples as facts only; never call a stock cheap or expensive, never give buy/sell advice.

### Earnings calendar (`get_earnings_calendar`)
- `symbol` (optional, A-share only): returns that company's latest report periods sorted by `reportDate` descending. Omit `symbol` (or pass `from`/`to`) for calendar mode: rows sorted by `appointDate` ascending inside a disclosure-date window (`from`/`to` as YYYY-MM-DD; default today through +90 days when omitted). `limit` defaults to 10 (1–50).
- Each row: `code`, `name`, `reportDate`, `reportName` (e.g. 2026年三季报), `appointDate` (scheduled disclosure date), `firstAppointDate`, `actualPublishDate` (null if not yet disclosed), `published` (true only when an actual publish date exists), `residualDays`. `summary`: `count`, `publishedCount`, `unpublishedCount`, `latestReportDate`, `latestReportName`, `nextAppointDate`.
- Live public Eastmoney data-center endpoint (`RPT_PUBLIC_BS_APPOIN`); offline or on failure falls back to the bundled `mcp/earnings-snapshot.json` (28 A-shares × latest 8 report periods, `via=static`, `meta.stale=true`).
- Scheduled dates are exchange disclosure arrangements; actual disclosure may be earlier or later. Report the schedule as facts only; never forecast results or give buy/sell advice.

### Breaking news & personalized stream (`get_news`)
- Fetches 6 ultra-fast 7×24 financial wires concurrently via Node `fetch()` and reuses the terminal's exact parser, CN/EN deduplication, semantic tagger (16 built-in tags including `watch`, `macro`, `geo`, `ai`, `semicon`, `commodity`, `fxrate`, `usbig`, `earnings`, `nev`, `robot`, `storage`, `pharma`, `defense`, `xinchuang`, `crypto`), and filter logic (`apps/terminal/js/sources/news.js`).
- Set `use_my_prefs: true` to automatically read the user's saved `newsPrefs` (tags, custom tags, sources, mute words, only-important flag) and `watchlist` from local `user-records.json`.
- Offline or when all live wires fail, automatically falls back to `api/v1/events/global.json` (`via=static`, `meta.stale=true`) while still applying the same tag/mute/keyword filter.

### Live CN/US macro & stress lab (`get_macro_live`)
- Reuses `apps/terminal/js/sources/macro-cn-us.js` (China CPI/PPI/PMI/LPR/M2/GDP; US Fed target rate/CPI/core CPI/nonfarm payrolls/unemployment/ISM PMI + upcoming US release calendar) and `apps/terminal/js/engine/macro-lab.js`.
- Pass `stress_preset` (`neutral` / `hike` / `oilshock` / `riskoff` / `cnweak`) or custom `shocks` (`{ rate, oil, dxy, jpy, cnh, copper }`) to run the deterministic 6-factor Macro Stress Lab — works completely offline.
- When offline or live macro fails, macro indicators fall back to `api/v1/macro/series.json` (`via=static`, `meta.stale=true`) while stress output stays live. Educational sensitivity illustration only — not a forecast or advice.

### US technical signals (`get_us_signals`)
- Reads `us-signals.json` (daily RSI6/RSI14, weekly RSI6, 3-channel Vegas positions/breakouts, SPMO momentum tags) from the newest local cache (`.data-local/data/us-signals.json` or desktop `D:\OpenFinLens\user-data\data-cache\data\us-signals.json` or `OPENFINLENS_US_SIGNALS`), or fetches the GitHub `data` branch when `!offline`.
- Filters: `all`, `ob`, `os`, `obr`, `osr`, `wob`, `wos`, `watch`; optional `symbol` filter (`NVDA`, `AAPL`, `SPMO`). Returns an honest `found: false` empty result if absent offline.

### Plain-language financial glossary (`search_glossary`)
- 100% offline lookup over all 306 four-part "白话金融" entries (`apps/academy/data/content/glossary.json`: `one` 一句话说清 / `metaphor` 生活比喻 / `number` 真实数字 / `pit` 常见坑, plus `source`, `cat`, `sym`, `lens`).
- Supports exact `id`, ranked Chinese/English `query`, or `category` browsing.

### Reading ALL local user & workspace records (`get_user_records`)
External Agents connecting to this Skill should follow this exact workflow to access **every record** in OpenFinLens:
1. **User & workspace records first**: call `get_user_records()` (or filter via `section`: `watchlist`, `portfolio`, `portSnaps`, `alerts`, `settings`, `newsPrefs`, `homeLayout`, `breadthHist`, `tabScope`, `drawings`, `windowState`, `inventory`).
2. **Personalized breaking news**: call `get_news({ use_my_prefs: true })` so the stream respects the user's saved tags, custom keywords, sources, mute words, and watchlist.
3. **Full market context**: pair with `get_quotes`, `get_stock_brief` (for symbols in `watchlist` / `portfolio`), `get_macro_live`, `get_us_signals`, `get_events`, `get_prediction_markets`, `get_institution_holdings`, and `search_glossary`.
4. **How local records stay synced**: `scripts/serve.mjs` and the Electron desktop app automatically accept localhost-only `POST /_desktop/records` writes from `apps/terminal/js/store.js` (when `window.PROXY === '/proxy'`), writing `user-records.json` into `.data-local/` (dev) or `user-data/data-cache/` (desktop). Zero cloud upload, gitignored. Override the path anytime via `OPENFINLENS_USER_RECORDS` or the `records_path` argument.
5. **If `found: false`**: tell the user honestly to open the OpenFinLens desktop app or run `node scripts/serve.mjs` once so `localStorage` syncs to `user-records.json`, or pass `records_path`.

### Live screen view (`get_live_view`) & in-app AI Copilot
- Call `get_live_view()` to inspect the exact screen the user is currently viewing in OpenFinLens (active tab/zone/symbol/period, active MA/pane indicators, compact K-line summary with last ≤8 bars, market breadth & attribution, core tape quotes, latest filtered news, and watchlist overview). Check `isFresh` (`ageSec <= 600`) and cite `view.asof` before explaining.
- Call `get_alt_indices({ category: 'all' })` for alternative geopolitical/crowd/tail-risk proxies (never fabricate Pentagon Pizza scores if upstream reports `status: 'unavailable'`).
- The terminal also ships a built-in zero-dependency right-side **AI 盘面助手** drawer supporting BYOK OpenAI Chat, OpenAI Responses, and Anthropic Messages protocols (**OpenCode Go**, **OpenCode Zen**, **Command Code**, OpenAI, Anthropic, Gemini, DeepSeek, OpenRouter, Zhipu GLM, SiliconFlow, DashScope, Ollama, Custom) with 3-layer context compaction (observation masking, market staleness eviction, anchored 4-section rolling `/compact`). API keys stay strictly inside browser `localStorage` (`gfd_aiCfgV1`) and are excluded from `user-records.json`.

## Running the MCP server

```bash
node mcp/server.mjs            # live public sources first, fallback to static snapshots
node mcp/server.mjs --offline  # local static snapshots only (no network)
node _scripts/pack-mcp.mjs --verify  # assemble standalone dist/openfinlens-mcp/ and verify from os.tmpdir()
node _scripts/pack-mcp.mjs --pack    # also build a local openfinlens-mcp-<ver>.tgz tarball
```

Optional env vars:
- `OPENFINLENS_USER_RECORDS` — explicit path to `user-records.json`
- `OPENFINLENS_LIVE_VIEW` — explicit path to `live-view.json`
- `OPENFINLENS_US_SIGNALS` — explicit path to `us-signals.json`
- `OPENFINLENS_TIMEOUT_MS` — upstream request timeout in ms (default `12000`)

See `mcp/README.md` for client configuration. Static REST fallback: `https://5777-wq.github.io/openfinlens/api/v1/index.json` (CORS-open, no auth).

## Symbol conventions

- **A-shares / China ETFs**: `sh600519`, `sz002594`, bare 6-digit `600036`
- **Hong Kong**: `hk00700`, `hkHSI`
- **US**: `usAAPL`, `usNVDA`, `usINX`, or uppercase ticker `PLTR`
- **Crypto**: `BTCUSDT`, `SOLUSDT`, or `BTC`
- **FX / commodities / yields**: `EM:101.GC00Y` (gold), `EM:102.CL00Y` (WTI), `EM:171.US10Y`, `EM:133.USDCNH`

## Output & compliance rules

1. **Always cite freshness**: include `meta.asof`, `via` and whether `meta.stale === true`; if a source is offline/unavailable, say so.
2. **Factual reporting only**: present prices, indicators, drawdowns, holdings and financial metrics as objective facts — never buy/sell recommendations, target prices, or guarantees.
3. **Never fabricate**: missing values stay `null` / `--`; `get_financials` is A-share-only. Offline fallback only covers the 28-symbol snapshot; otherwise it returns an explicit error.
4. **Report scope**: distinguish live vs static vs offline, and financial-report period vs current price data.
