---
name: openfinlens
description: Query OpenFinLens financial market data through its zero-dependency MCP server or static REST snapshots — quotes, OHLC klines, one-page stock briefs, global events, prediction-market probabilities, 13F/factor-ETF/fund holdings, World Bank macro series, Chinese mutual fund profiles, A-share financial reports (key indicators, income statement, balance sheet, cash flow), A-share money flow, A-share valuation multiples (market cap / PE / PB / ROE), A-share company announcements (dates/titles/types), and A-share earnings disclosure schedules. Use when a user asks about market data, A/HK/US/crypto prices, a single-stock fact summary, technical context, macro data, filings/holdings, fund profiles, A-share financial reports, company announcements, valuation multiples, or earnings disclosure schedules.
---

# OpenFinLens Financial Data Skill

Use the local MCP server (stdio) or the static REST snapshots. Zero API keys, zero third-party dependencies, read-only.

## MCP tools (17)

| User question | MCP tool | Key arguments |
| --- | --- | --- |
| What datasets exist / are they stale? | `list_datasets` → `get_health` | `keyword?`, `stale_only?` |
| Field definitions & sample | `get_manifest` | `dataset?` |
| Fuzzy ticker lookup (Chinese / pinyin / code) | `search_symbols` | `query` (required), `market?`, `limit?` |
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

## Running the MCP server

```bash
node mcp/server.mjs            # live public sources first, fallback to static snapshots
node mcp/server.mjs --offline  # local static snapshots only (no network)
```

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
