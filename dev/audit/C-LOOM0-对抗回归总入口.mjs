/* C-LOOM0 对抗回归总入口：一键复跑 C 端全部 LOOM-0 对抗探针并聚合结果
 * 用法：node dev/audit/C-LOOM0-对抗回归总入口.mjs
 * 纪律：只读；各探针自带隔离数据目录（系统临时目录），不改仓库文件、不写 .data、不连外网。
 * 退出码：0=全部通过；1=有用例失败/脚本异常。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');

const PROBES = [
  { id: 'T-14/T-16 可玩版+里程碑2', file: 'C-LOOM0-可玩版-对抗探针.mjs' },
  { id: 'T-14 内核态矢量交叉验证', file: 'C-LOOM0-内核态矢量交叉验证.mjs' },
  { id: 'T-14 内核语义已知答案', file: 'C-LOOM0-内核语义已知答案.mjs' },
  { id: 'T-18 里程碑3 工坊', file: 'C-LOOM0-里程碑3-对抗探针.mjs' },
  { id: 'T-20 静态线上版', file: 'C-LOOM0-静态线上版-对抗探针.mjs' }
];

const REPORTS = [
  'C-LOOM0-可玩版-对抗验收.md',
  'C-LOOM0-里程碑2-对抗验收.md',
  'C-LOOM0-里程碑3-对抗验收.md',
  'C-LOOM0-静态线上版-对抗验收.md',
  'M0-M15-独立复算报告.md'
];

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const pad = (s, n) => String(s).padEnd(n, ' ');
const rows = [];
let bad = 0;

console.log('=== C-LOOM0 对抗回归（只读复跑） ===\n');
for (const p of PROBES) {
  const script = join(HERE, p.file);
  if (!existsSync(script)) { console.log(`MISSING ${p.file}`); bad++; continue; }
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [script], { cwd: REPO, encoding: 'utf8', timeout: 300000, maxBuffer: 32 * 1024 * 1024 });
  const ms = Date.now() - t0;
  const out = (r.stdout || '') + (r.stderr || '');
  const pass = (out.match(/^PASS /gm) || []).length;
  const fail = (out.match(/^FAIL /gm) || []).length;
  /* 矢量交叉验证不逐条打印 PASS，用其汇总行提取计数 */
  const vec = out.match(/=== (\d+) 项 Bloch\/纠缠分量交叉验证，(\d+) 失败 ===/);
  let passN = pass, failN = fail, note = '';
  if (vec) { passN = Number(vec[1]) - Number(vec[2]); failN = Number(vec[2]); note = `矢量独立复算 ${vec[1]} 项`; }
  if (out.includes('语义已知答案全部通过')) note = '已知答案全过';
  const ok = r.status === 0 && failN === 0;
  if (!ok) bad++;
  rows.push({ id: p.id, file: p.file, ok, code: r.status, pass: passN, fail: failN, ms, note, sig: sha256(readFileSync(script)) });
}

console.log(pad('探针', 30) + pad('结果', 8) + pad('PASS', 7) + pad('FAIL', 6) + pad('耗时', 9) + '备注');
for (const x of rows) {
  console.log(pad(x.id, 30) + pad(x.ok ? 'OK' : 'FAIL', 8) + pad(x.pass, 7) + pad(x.fail, 6) + pad((x.ms / 1000).toFixed(1) + 's', 9) + (x.note || x.file));
}

console.log('\n--- 报告在册与署名核验 ---');
for (const name of REPORTS) {
  const fp = join(HERE, name);
  if (!existsSync(fp)) { console.log(`FAIL ${name} 缺失`); bad++; continue; }
  const txt = readFileSync(fp, 'utf8');
  const signed = /署名[:：]\s*C\b/.test(txt) || /C\s*签发/.test(txt);
  if (!signed) { bad++; console.log(`FAIL ${name} 无 C 署名`); continue; }
  console.log(`PASS ${name} | ${statSync(fp).size}B | ${txt.split(/\r?\n/).length} 行 | sha256=${sha256(Buffer.from(txt, 'utf8')).slice(0, 12)}`);
}

console.log(`\n=== 汇总：探针 ${rows.length} 个，报告 ${REPORTS.length} 份，异常 ${bad} ===`);
console.log(`仓库：${relative(REPO, HERE).replace(/\\/g, '/')}（未写入任何仓库文件）`);
process.exit(bad ? 1 : 0);
