/* collect-universe.mjs —— 采集脚本共用骨架（零依赖）
 * 读 api/v1/universe.json 的 A 股清单（market=cn, kind=stock）
 * → 并发抓取（单只失败重试一次，间隔 retryDelayMs）
 * → 单只失败沿用旧快照并记 mergedFromPrevious
 * → 整轮无新数据时不写文件（返回 empty:true，由调用方保留旧快照并 exit(1)）。
 * collect-moneyflow / collect-announcements 等脚本只提供 fetchOne 与 entryOf。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function universeAShares(uniPath) {
  const uni = JSON.parse(readFileSync(uniPath, 'utf8'));
  return ((uni.data && uni.data.symbols) || [])
    .filter((x) => x && x.market === 'cn' && x.kind === 'stock' && /^(sh|sz|bj)\d{6}$/i.test(x.symbol || ''));
}

export async function collectUniverse({ root, outFile, label, extra = {}, source, fetchOne, entryOf, concurrency = 4, retryDelayMs = 600 }) {
  const outPath = path.join(root, outFile);
  const symbols = universeAShares(path.join(root, 'api', 'v1', 'universe.json'));
  console.log('需要采集' + label + '的 A 股：' + symbols.length + ' 只');

  let prev = null;
  try { prev = JSON.parse(readFileSync(outPath, 'utf8')); } catch { /* 首次运行无旧快照 */ }
  const prevSyms = (prev && prev.symbols) || {};
  const snapshot = {
    generatedAt: new Date().toISOString(),
    source,
    universeCount: symbols.length,
    ...extra,
    mergedFromPrevious: 0,
    symbols: {},
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let cursor = 0, done = 0, freshRows = 0;

  async function fetchWithRetry(symbol) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const got = await fetchOne(symbol);
        if (got && Array.isArray(got.rows) && got.rows.length) return got;
      } catch (e) {
        if (attempt === 1) console.warn('  ! ' + symbol + ' 失败：' + (e && e.message || e));
        else await sleep(retryDelayMs);
      }
    }
    return null;
  }

  async function worker() {
    while (cursor < symbols.length) {
      const sym = symbols[cursor++];
      const got = await fetchWithRetry(sym.symbol);
      const old = prevSyms[sym.symbol];
      if (got && got.rows.length) {
        snapshot.symbols[sym.symbol] = entryOf(sym, got);
        freshRows += got.rows.length;
      } else if (old && Array.isArray(old.rows) && old.rows.length) {
        snapshot.symbols[sym.symbol] = old;
        snapshot.mergedFromPrevious++;
      }
      done++;
      console.log('[' + done + '/' + symbols.length + '] ' + sym.symbol + ' ' + (sym.name || '') +
        ' rows=' + ((snapshot.symbols[sym.symbol] && snapshot.symbols[sym.symbol].rows.length) || 0));
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));

  if (!freshRows) return { snapshot, outPath, empty: true };
  writeFileSync(outPath, JSON.stringify(snapshot) + '\n', 'utf8');
  return { snapshot, outPath, empty: false };
}
