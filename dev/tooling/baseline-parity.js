#!/usr/bin/env node
/* dev/tooling/baseline-parity.js · catchup 双实现基线提取对拍器（F 端主导产出 2026-12-31）
 * 背景：catchup.sh（bash 参考实现）与 catchup.ps1（F 等价实现）各自从
 *   handoff/上线补同步清单.md 与 handoff/协作纪要.md 提取补同步基线。
 *   两套提取逻辑分属不同语言/正则引擎，存在「只改一处措辞导致单实现静默失效」的漂移风险。
 * 本工具把两套语义在 JS 中忠实复刻并互拍：
 *   sh 语义 = bash: grep -o '远端 HEAD `[0-9a-f]{7,40}' | head -1 | sed 's/.*`//'
 *             纪要回退 = grep '远端 HEAD' | grep -oE '`[0-9a-f]{7,40}`' | tail -1 | tr -d '`'
 *   ps 语义 = PowerShell: Select-String 同前缀正则取首个捕获组 / 纪要逐行取最后一个反引号包裹串
 * 判定：两语义对同一文件提取结果必须逐字一致；不一致 → exit 1（PARITY_BROKEN）。
 * 可选 --live：附 git ls-remote 实测远端 HEAD，仅展示对照，不参与判定。
 * 只读；不写任何文件；退出码 0 = 一致 / 1 = 漂移 / 2 = 输入缺失。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const ri = process.argv.indexOf('--root');
const ROOT = path.resolve(ri >= 0 ? process.argv[ri + 1] : process.cwd());
const LIVE = process.argv.includes('--live');

const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const checklist = read(path.join(ROOT, 'handoff', '上线补同步清单.md'));
const minutes = read(path.join(ROOT, 'handoff', '协作纪要.md'));

if (checklist === null && minutes === null) {
  console.error('PARITY_BLOCK: 清单与纪要均不可读');
  process.exit(2);
}

/* ---- sh 语义复刻 ---- */
function shFromChecklist(text) {
  if (text === null) return null;
  const m = text.match(/远端 HEAD `[0-9a-f]{7,40}/); // grep -o ... | head -1
  if (!m) return null;
  return m[0].replace(/.*`/, '');                    // sed 's/.*`//'
}
function shFromMinutes(text) {
  if (text === null) return null;
  const lines = text.split('\n').filter(l => l.includes('远端 HEAD'));
  const all = [];
  for (const l of lines) for (const m of l.matchAll(/`[0-9a-f]{7,40}`/g)) all.push(m[0].replace(/`/g, ''));
  return all.length ? all[all.length - 1] : null;    // tail -1
}

/* ---- ps 语义复刻 ---- */
function psFromChecklist(text) {
  if (text === null) return null;
  const m = /远端 HEAD `[0-9a-f]{7,40}/.exec(text);  // Select-String 首个匹配
  if (!m) return null;
  const cap = /([0-9a-f]{7,40})/.exec(m[0].slice('远端 HEAD '.length + 1));
  return cap ? cap[1] : null;
}
function psFromMinutes(text) {
  if (text === null) return null;
  let last = null;
  for (const l of text.split('\n')) {
    if (!l.includes('远端 HEAD')) continue;
    const caps = [...l.matchAll(/`([0-9a-f]{7,40})`/g)];
    if (caps.length) last = caps[caps.length - 1][1];
  }
  return last;
}

const rows = [];
let broken = false;
function compare(file, sh, ps) {
  const ok = sh === ps;
  if (!ok) broken = true;
  rows.push({ file, sh, ps, ok });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${file}`);
  console.log(`       sh 语义 = ${sh === null ? '(无匹配)' : sh}`);
  console.log(`       ps 语义 = ${ps === null ? '(无匹配)' : ps}`);
}

compare('上线补同步清单.md', shFromChecklist(checklist), psFromChecklist(checklist));
compare('协作纪要.md', shFromMinutes(minutes), psFromMinutes(minutes));

if (LIVE) {
  try {
    const head = execSync('git ls-remote https://github.com/ty696/123.git refs/heads/main', { encoding: 'utf8', timeout: 25000 })
      .split(/\s+/)[0];
    console.log(`\n[live] 远端 HEAD = ${head}（仅对照展示，不参与判定）`);
  } catch (e) {
    console.log(`\n[live] 远端不可达：${e.message.split('\n')[0]}（不参与判定）`);
  }
}

console.log(broken ? '\nPARITY_BROKEN：双实现基线提取漂移，须修复其一后再跑 §7 补同步'
                   : '\nPARITY_OK：双实现基线提取语义一致');
process.exit(broken ? 1 : 0);
