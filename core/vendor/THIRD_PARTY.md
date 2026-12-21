# Third-party vendored libraries

All loaded locally. No runtime CDN.

| File | Package | Version | License | Upstream |
|---|---|---|---|---|
| `core/vendor/lightweight-charts.standalone.production.js` | lightweight-charts | 4.2.3 | [Apache-2.0](LICENSE-Apache-2.0.txt) | github.com/tradingview/lightweight-charts |
| `core/vendor/topojson-client.min.js` | topojson-client | 3.1.0 | [ISC](LICENSE-ISC.txt) | github.com/topojson/topojson-client |
| `core/vendor/d3-geo.min.js` | d3-geo | 3.1.1 | [ISC](LICENSE-ISC.txt) + [MIT](LICENSE-MIT.txt) (GeographicLib) | github.com/d3/d3-geo |
| `core/vendor/d3-array.min.js` | d3-array (d3-geo external dependency) | 3.2.4 | [ISC](LICENSE-ISC.txt) | github.com/d3/d3-array |
| `apps/terminal/assets/globe/countries-110m.json` | world-atlas (Natural Earth 110m) | 2.0.2 | [ISC](LICENSE-ISC.txt) (data: public domain Natural Earth) | github.com/topojson/world-atlas |
| `apps/terminal/assets/icons/crypto/*.svg` | cryptocurrency-icons (real icons) + project-drawn placeholders | — | [CC0-1.0](LICENSE-CC0-1.0.txt); placeholders project-owned (MITNC-1.0) | github.com/spothq/cryptocurrency-icons |

## License texts

- [`LICENSE-Apache-2.0.txt`](LICENSE-Apache-2.0.txt) — full Apache License 2.0 text (lightweight-charts).
- [`LICENSE-ISC.txt`](LICENSE-ISC.txt) — ISC notices for topojson-client, d3-geo, d3-array and world-atlas.
- [`LICENSE-MIT.txt`](LICENSE-MIT.txt) — MIT notice for GeographicLib as included in the upstream d3-geo LICENSE.
- [`LICENSE-CC0-1.0.txt`](LICENSE-CC0-1.0.txt) — CC0 1.0 Universal text for the cryptocurrency icon set.

> Icon notes: real SVG icons in `apps/terminal/assets/icons/crypto/` are byte-identical to `spothq/cryptocurrency-icons` (`svg/color/`, CC0-1.0). Newer coins without an upstream glyph (37 files using `<text>` placeholders) are project-drawn plain text tiles and remain under the project MITNC-1.0 license. The earlier "MIT" label for the icon set was inaccurate and has been corrected here.

## Removed

| File | Package | Note |
|---|---|---|
| historical `globe.gl.min.js` (old lib layout, deleted) | globe.gl 2.46.2 | 2026-09-14 随 3D 地球下线移除（用户决策：事件页只留平面地图）；文件不再被引用 |
