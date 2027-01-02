#!/usr/bin/env node
/* _scripts/pack-mcp.mjs —— 独立打包并验证零依赖 openfinlens-mcp（只用 Node 内置模块）
 *
 * 用法：
 *   node _scripts/pack-mcp.mjs            # 组装 dist/openfinlens-mcp/
 *   node _scripts/pack-mcp.mjs --verify   # 组装并从 os.tmpdir() 独立进程跑 stdio MCP 离线自检
 *   node _scripts/pack-mcp.mjs --pack     # 组装并调用 npm pack 生成 dist/openfinlens-mcp-<ver>.tgz
 *   node _scripts/pack-mcp.mjs --verify --pack
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = import.meta.dirname || path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const OUT_DIR = path.join(REPO_ROOT, 'dist', 'openfinlens-mcp');

const SNAPSHOT_FILES = [
  'financials-snapshot.json',
  'moneyflow-snapshot.json',
  'announcements-snapshot.json',
  'valuation-snapshot.json',
  'earnings-snapshot.json',
];

const TERMINAL_JS_FILES = [
  'js/utils.js',
  'js/fundparse.js',
  'js/data/universe.js',
  'js/engine/macro-lab.js',
  'js/sources/tencent.js',
  'js/sources/eastmoney.js',
  'js/sources/binance.js',
  'js/sources/worldbank.js',
  'js/sources/news.js',
  'js/sources/macro-cn-us.js',
];

function copyFile(src, dest) {
  if (!existsSync(src)) {
    throw new Error('缺少打包源文件：' + path.relative(REPO_ROOT, src));
  }
  mkdirSync(path.dirname(dest), { recursive: true });
  cpSync(src, dest);
}

function copyDir(src, dest) {
  if (!existsSync(src)) {
    throw new Error('缺少打包源目录：' + path.relative(REPO_ROOT, src));
  }
  mkdirSync(path.dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true });
}

export function assemblePackage(outDir = OUT_DIR) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  // MCP 主体与内置快照
  copyFile(path.join(REPO_ROOT, 'mcp', 'server.mjs'), path.join(outDir, 'server.mjs'));
  copyDir(path.join(REPO_ROOT, 'mcp', 'lib'), path.join(outDir, 'lib'));
  copyFile(path.join(REPO_ROOT, 'mcp', 'README.md'), path.join(outDir, 'README.md'));
  for (const name of SNAPSHOT_FILES) {
    copyFile(path.join(REPO_ROOT, 'mcp', name), path.join(outDir, name));
  }

  // 许可证（严格原样随包，不改动正文）
  copyFile(path.join(REPO_ROOT, 'LICENSE'), path.join(outDir, 'LICENSE'));

  // Skill 与入门研究手册（若 PLAYBOOKS.md 已存在则一并带入）
  copyFile(path.join(REPO_ROOT, 'skills', 'openfinlens', 'SKILL.md'), path.join(outDir, 'skills', 'SKILL.md'));
  const playbooksSrc = path.join(REPO_ROOT, 'skills', 'openfinlens', 'PLAYBOOKS.md');
  if (existsSync(playbooksSrc)) {
    copyFile(playbooksSrc, path.join(outDir, 'skills', 'PLAYBOOKS.md'));
  }

  // 独立运行所需的静态 API、白话百科、术语索引和 10 个只读前端适配器
  copyDir(path.join(REPO_ROOT, 'api', 'v1'), path.join(outDir, 'bundle', 'api', 'v1'));
  copyFile(path.join(REPO_ROOT, 'api', 'openapi.json'), path.join(outDir, 'bundle', 'api', 'openapi.json'));
  copyFile(
    path.join(REPO_ROOT, 'apps', 'academy', 'data', 'content', 'glossary.json'),
    path.join(outDir, 'bundle', 'apps', 'academy', 'data', 'content', 'glossary.json'),
  );
  copyFile(
    path.join(REPO_ROOT, 'data', 'academy-terms.json'),
    path.join(outDir, 'bundle', 'data', 'academy-terms.json'),
  );
  for (const rel of TERMINAL_JS_FILES) {
    copyFile(
      path.join(REPO_ROOT, 'apps', 'terminal', rel),
      path.join(outDir, 'bundle', 'apps', 'terminal', rel),
    );
  }

  // 生成可独立发布的 package.json（移除 private，补全 files）
  const basePkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'mcp', 'package.json'), 'utf8'));
  const outPkg = { ...basePkg };
  delete outPkg.private;
  outPkg.files = [
    'server.mjs',
    'lib',
    ...SNAPSHOT_FILES,
    'bundle',
    'skills',
    'README.md',
    'LICENSE',
  ];
  outPkg.scripts = {
    start: 'node server.mjs',
    offline: 'node server.mjs --offline',
  };
  writeFileSync(path.join(outDir, 'package.json'), JSON.stringify(outPkg, null, 2) + '\n', 'utf8');

  return outDir;
}

function createMcpClient(serverEntry, cwd) {
  const proc = spawn(process.execPath, [serverEntry, '--offline'], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, OPENFINLENS_OFFLINE: '1' },
  });
  let stderr = '';
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (chunk) => { stderr += chunk; });

  const pending = new Map();
  let nextId = 1;
  const rl = readline.createInterface({ input: proc.stdout });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (msg && msg.id != null && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      if (msg.error) reject(new Error('RPC error: ' + JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  function request(method, params = {}, timeoutMs = 15000) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP 请求超时: ${method}\nstderr: ${stderr}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  function notify(method, params = {}) {
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  async function callTool(name, args = {}) {
    const res = await request('tools/call', { name, arguments: args });
    assert.ok(res && Array.isArray(res.content) && res.content[0], `${name} 缺少 content`);
    const text = res.content[0].text;
    assert.equal(res.isError === true, false, `${name} 返回 isError=true: ${text}`);
    return JSON.parse(text);
  }

  async function close() {
    rl.close();
    try { proc.stdin.end(); } catch { /* ignore */ }
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try { proc.kill(); } catch { /* ignore */ }
        resolve();
      }, 1500);
      proc.once('exit', () => { clearTimeout(t); resolve(); });
    });
  }

  return { request, notify, callTool, close, getStderr: () => stderr };
}

export async function verifyStandalone(outDir = OUT_DIR) {
  const serverEntry = path.join(outDir, 'server.mjs');
  assert.ok(existsSync(serverEntry), '找不到独立入口 server.mjs');
  const tmpCwd = os.tmpdir();
  const client = createMcpClient(serverEntry, tmpCwd);
  try {
    const init = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'pack-mcp-verify', version: '1.0.0' },
    });
    assert.equal(init.protocolVersion, '2024-11-05');
    client.notify('notifications/initialized', {});

    const toolList = await client.request('tools/list', {});
    assert.equal(toolList.tools.length, 24, `期望 24 个工具，实际 ${toolList.tools.length}`);

    const resList = await client.request('resources/list', {});
    assert.ok(Array.isArray(resList.resources) && resList.resources.length > 0, 'resources/list 不应为空');

    const checks = [
      ['get_quotes', {}],
      ['get_stock_brief', { symbol: 'sh600519' }],
      ['get_financials', { symbol: 'sh600519' }],
      ['get_money_flow', { symbol: 'sh600519' }],
      ['get_announcements', { symbol: 'sh600519' }],
      ['get_valuation', { symbol: 'sh600519' }],
      ['get_earnings_calendar', { symbol: 'sh600519' }],
      ['get_news', { limit: 5 }],
      ['get_macro_live', { stress_preset: 'hike' }],
      ['search_glossary', { id: 'pe-ratio' }],
      ['get_user_records', { section: 'inventory' }],
      ['get_live_view', {}],
      ['get_alt_indices', { category: 'all' }],
    ];

    const results = {};
    for (const [name, args] of checks) {
      const payload = await client.callTool(name, args);
      assert.equal(payload.ok, true, `${name} payload.ok 不为 true`);
      results[name] = payload;
    }

    const gloss = results.search_glossary;
    assert.ok(gloss && gloss.totalTerms >= 306, `百科词条数不足 306: ${gloss && gloss.totalTerms}`);
    assert.ok(Array.isArray(gloss.matches) && gloss.matches.some((x) => x.id === 'pe-ratio'), 'search_glossary 未返回 pe-ratio');

    const macro = results.get_macro_live;
    assert.ok(macro && macro.stress, 'get_macro_live 缺少 stress 推演结果');

    const inv = results.get_user_records && results.get_user_records.data;
    assert.ok(Array.isArray(inv), 'get_user_records(inventory) 未返回数组');
    const mustExist = [
      'api.index',
      'mcp.financials',
      'mcp.moneyflow',
      'mcp.announcements',
      'mcp.valuation',
      'mcp.earnings',
      'academy.glossary',
    ];
    for (const id of mustExist) {
      const row = inv.find((x) => x && x.id === id);
      assert.ok(row && row.exists === true, `独立包清单缺少文件: ${id}`);
    }

    return {
      tools: toolList.tools.length,
      resources: resList.resources.length,
      checkedTools: checks.length,
      totalTerms: gloss.totalTerms,
      cwd: tmpCwd,
    };
  } finally {
    await client.close();
  }
}

export function packTarball(outDir = OUT_DIR) {
  const dest = path.dirname(outDir);
  const res = spawnSync('npm', ['pack', '--pack-destination', '..'], {
    cwd: outDir,
    shell: process.platform === 'win32',
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error('npm pack 失败:\n' + (res.stderr || res.stdout));
  }
  const lines = String(res.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  const fileName = lines[lines.length - 1];
  const tgzPath = path.join(dest, fileName);
  const size = existsSync(tgzPath) ? statSync(tgzPath).size : 0;
  return { tgzPath, size, stdout: res.stdout.trim() };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const doVerify = args.includes('--verify');
  const doPack = args.includes('--pack');

  const outDir = assemblePackage(OUT_DIR);
  console.log('[pack-mcp] assembled:', path.relative(REPO_ROOT, outDir));

  if (doVerify) {
    verifyStandalone(outDir)
      .then((summary) => {
        console.log('[pack-mcp] verify OK:', JSON.stringify(summary));
        if (doPack) {
          const packed = packTarball(outDir);
          console.log('[pack-mcp] tarball:', path.relative(REPO_ROOT, packed.tgzPath), `(${packed.size} bytes)`);
        }
      })
      .catch((err) => {
        console.error('[pack-mcp] verify FAILED:', err && err.stack ? err.stack : err);
        process.exit(1);
      });
  } else if (doPack) {
    const packed = packTarball(outDir);
    console.log('[pack-mcp] tarball:', path.relative(REPO_ROOT, packed.tgzPath), `(${packed.size} bytes)`);
  }
}
