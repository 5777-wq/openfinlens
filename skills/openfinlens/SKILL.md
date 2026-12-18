---
name: openfinlens
description: Query OpenFinLens financial market data through its zero-dependency MCP server or static REST snapshots — quotes, OHLC klines, global events, prediction-market probabilities, 13F/factor-ETF/fund holdings, World Bank macro series, Chinese mutual fund profiles, and A-share financial indicators (revenue, net profit, ROE, margins, debt ratio, EPS). Use when a user asks about market data, A/HK/US/crypto prices, technical context, macro data, filings/holdings, fund profiles, or A-share financial reports.
---

# OpenFinLens Financial Data Skill

Use the local MCP server (stdio) or the static REST snapshots. Zero API keys, zero third-party dependencies, read-only.

## MCP tools (12)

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
| A-share financial indicators (reports) | `get_financials` | `symbol` (required, A-share), `periods?` |

### Financial reports (`get_financials`)
- Covers **A-shares only** right now: `sh600519`, `600519`, `sz000001`, `bj...`, or Chinese name / pinyin resolved via the symbol universe.
- Returns most-recent periods first (`periods` default 4, max 12), with `reportDate/reportName/noticeDate`, `revenue`, `revenueYoY`, `netProfit`, `netProfitYoY`, `deductedNetProfit`, `deductedNetProfitYoY`, `roe`, `roic`, `grossMargin`, `netMargin`, `debtRatio`, `eps`, `bps`, `operatingCashflowPerShare`. Missing fields are `null` (never fabricated).
- Live public F10 source; **offline mode has no static snapshot** and returns an explicit error. Full income/balance/cashflow statements and filings are on the roadmap — do not invent them.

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
3. **Never fabricate**: missing values stay `null` / `--`; `get_financials` is A-share-only and requires network.
4. **Report scope**: distinguish live vs static vs offline, and financial-report period vs current price data.
