#!/usr/bin/env node
/* LOOM-0 / NOVA · 五端自检一键入口（dev/tooling/ 五方共建区 · F 端主导产出 2026-12-31）
 * 用法：node tooling/selfcheck.js [--root <dev目录>] [--quick|--full] [--live]
 *   quick（默认）：平台报告 + dev/audit/f-audit.cjs + tooling/F-A上线无缝核验.js（约 1 分钟）
 *   full：quick + §7 补同步（自动选 catchup.sh[Git-bash] / catchup.ps1[PowerShell]）+
 *         handoff/verify-all.js --gates-pass（约 15–20 分钟，含双端全量门禁）
 * 红线：只读编排——不改 dev/ 文件、不推送、不读凭据；仅调用 dev/ 内既有只读工具，stdio 直通不捕获。
 * 退出码：0 = 本档全部通过；1 = 存在 FAIL；2 = 根目录/环境不合法。
 */
'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const argv = process.argv.slice(2);
const ri = argv.indexOf('--root');
const ROOT = path.resolve(ri >= 0 ? argv[ri + 1] : process.cwd());
const FULL = argv.includes('--full');
const QUICK = argv.includes('--quick') || !FULL;
const LIVE = argv.includes('--live') || true; /* 线上探测默认开启；均为只读 GET */

if (!fs.existsSync(path.join(ROOT, 'loom0', 'package.json')) || !fs.existsSync(path.join(ROOT, 'nova', 'package.json'))) {
  console.error('SELFCHECK_BLOCK: 未找到包含 loom0/ 与 nova/ 的 dev 根目录，请用 --root 指定');
  process.exit(2);
}

function findBash() {
  if (process.platform !== 'win32') {
    const w = spawnSync('bash', ['-c', 'echo ok'], { stdio: 'ignore' });
    return w.status === 0 ? 'bash' : null;
  }
  for (const c of [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe'
  ]) if (fs.existsSync(c)) return c;
  return null;
}

const results = [];
const step = (name, fn) => {
  console.log(`\n=== ${name} ===`);
  const r = fn();
  results.push({ name, ok: r === 0 });
  console.log(`>>> ${name}: ${r === 0 ? 'PASS' : 'FAIL(exit ' + r + ')'}`);
  return r;
};

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  return r.status === null ? 1 : r.status;
}

console.log('=== 平台报告 ===');
const bash = findBash();
const platform = {
  platform: process.platform, node: process.version,
  bash: bash || '未找到（§7 将用 PowerShell 等价实现）',
  devRoot: ROOT
};
for (const [k, v] of Object.entries(platform)) console.log(`  ${k} = ${v}`);

let failed = 0;

failed += step('F 端独立断言（dev/audit/f-audit.cjs）', () =>
  run(process.execPath, ['audit/f-audit.cjs', '--dev-root', ROOT, ...(LIVE ? ['--live'] : [])], ROOT));

failed += step('A 上线无缝核验（tooling/F-A上线无缝核验.js）', () =>
  run(process.execPath, ['tooling/F-A上线无缝核验.js', '--root', ROOT, ...(LIVE ? ['--live'] : [])], ROOT));

failed += step('catchup 双实现基线对拍（tooling/baseline-parity.js）', () =>
  run(process.execPath, ['tooling/baseline-parity.js', '--root', ROOT], ROOT));

if (FULL) {
  failed += step('§7 补同步门禁（catchup 双实现自动选择）', () => {
    if (bash) return run(bash, ['handoff/catchup.sh', '--root', ROOT], ROOT);
    return run('powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'handoff/catchup.ps1', '-Root', ROOT], ROOT);
  });
  failed += step('M19 全链总账（handoff/verify-all.js --gates-pass）', () =>
    run(process.execPath, ['handoff/verify-all.js', '--root', ROOT, '--gates-pass'], ROOT));
}

console.log('\n=== 自检总结 ===');
for (const r of results) console.log(`  [${r.ok ? 'PASS' : 'FAIL'}] ${r.name}`);
const total = results.length, pass = results.filter(r => r.ok).length;
console.log(`\nSELFCHECK_${pass === total ? 'READY' : 'BLOCK'}: ${pass}/${total} PASS（${QUICK && !FULL ? 'quick 档' : 'full 档'}）`);
if (QUICK && !FULL) console.log('提示：--full 可加跑 §7 补同步双端全量门禁与 M19 总账（约 15–20 分钟）。');
process.exit(failed ? 1 : 0);
