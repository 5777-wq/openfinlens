// _scripts/build-logo-map.mjs —— 从 TradingView scanner 生成 CN/HK/US 矢量 SVG Logo 映射表
// 输出：apps/terminal/assets/logo-map.json（放在 assets/ 而非 data/，避开 /data/* 远端快照管线）
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'apps', 'terminal', 'assets', 'logo-map.json');
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,96}$/;
const PROXY = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || 'http://127.0.0.1:7890';

function fetchScanner(url, limit) {
  const payload = JSON.stringify({
    columns: ['name', 'logoid', 'market_cap_basic'],
    sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
    range: [0, limit],
  });
  const attempts = [
    ['-sS', '--max-time', '15', '-x', PROXY, '-H', 'Content-Type: application/json', '-d', payload, url],
    ['-sS', '--max-time', '15', '-H', 'Content-Type: application/json', '-d', payload, url],
  ];
  let lastErr;
  for (const args of attempts) {
    try {
      const out = execFileSync('curl.exe', args, { encoding: 'utf8', maxBuffer: 12 * 1024 * 1024 });
      const parsed = JSON.parse(out);
      if (parsed && Array.isArray(parsed.data)) return parsed.data;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('scanner fetch failed: ' + url);
}

const cnRows = fetchScanner('https://scanner.tradingview.com/china/scan', 1200);
const hkRows = fetchScanner('https://scanner.tradingview.com/hongkong/scan', 600);
const usRows = fetchScanner('https://scanner.tradingview.com/america/scan', 900);

const cn = {};
for (const r of cnRows) {
  const code = String(r && r.d && r.d[0] || '').trim();
  const slug = String(r && r.d && r.d[1] || '').trim();
  if (/^\d{6}$/.test(code) && SLUG_RE.test(slug) && !cn[code]) cn[code] = slug;
}

const hk = {};
for (const r of hkRows) {
  const raw = String(r && r.d && r.d[0] || '').trim();
  const slug = String(r && r.d && r.d[1] || '').trim();
  if (/^\d{1,5}$/.test(raw) && SLUG_RE.test(slug)) {
    const code5 = raw.padStart(5, '0');
    if (!hk[code5]) hk[code5] = slug;
  }
}

const us = {};
for (const r of usRows) {
  const raw = String(r && r.d && r.d[0] || '').trim().toUpperCase();
  const slug = String(r && r.d && r.d[1] || '').trim();
  if (/^[A-Z][A-Z0-9.-]{0,9}$/.test(raw) && SLUG_RE.test(slug)) {
    if (!us[raw]) us[raw] = slug;
    if (raw.includes('.')) {
      const dash = raw.replace(/\./g, '-');
      if (!us[dash]) us[dash] = slug;
    } else if (raw.includes('-')) {
      const dot = raw.replace(/-/g, '.');
      if (!us[dot]) us[dot] = slug;
    }
  }
}

const cnCount = Object.keys(cn).length;
const hkCount = Object.keys(hk).length;
const usCount = Object.keys(us).length;

if (cnCount < 500 || hkCount < 200 || usCount < 400) {
  throw new Error(`Insufficient TradingView logoids: cn=${cnCount} hk=${hkCount} us=${usCount}`);
}

const out = {
  source: 's3-symbol-logo.tradingview.com',
  generatedAt: new Date().toISOString().slice(0, 10),
  cn,
  hk,
  us,
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out), 'utf8');

const must = [
  ['cn', '601398'], ['cn', '601288'], ['cn', '601988'], ['cn', '601939'],
  ['cn', '600036'], ['cn', '601857'], ['cn', '600028'], ['cn', '600519'],
  ['hk', '00700'], ['hk', '00939'], ['hk', '00941'], ['hk', '03988'],
  ['us', 'AAPL'], ['us', 'V'],
];
const missing = must.filter(([m, k]) => !out[m][k]);
console.log(`logo-map.json written: cn=${cnCount} hk=${hkCount} us=${usCount} size=${fs.statSync(OUT).size}B`);
if (missing.length) {
  console.warn('Missing expected slugs:', missing);
  process.exitCode = 1;
} else {
  for (const [m, k] of must) console.log(`  ${m}[${k}] = ${out[m][k]}`);
}
