/* M0 验收门 3：内核架构静态扫描
 * 纪律检查：确定性内核不得接触非确定性源、宿主环境、I/O 与浮点状态。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KERNEL = ['prng.js', 'fingerprint.js', 'pauli.js', 'tableau.js', 'vm.js',
  'invariant.js', 'solver.js', 'level.js', 'designer.js'];

const FORBIDDEN = [
  { re: /\bMath\.random\b/, why: '非确定性随机源' },
  { re: /\bDate\.now\b|\bperformance\.now\b/, why: '时钟依赖' },
  { re: /\bcrypto\.getRandomValues\b|\brandomBytes\b/, why: '外部随机源' },
  { re: /\bMath\.(sin|cos|tan|exp|log|pow)\b/, why: '超越函数（跨平台浮点差异风险）' },
  { re: /\b(window|document|localStorage|sessionStorage)\b/, why: '宿主环境耦合' },
  { re: /\b(fetch|XMLHttpRequest|WebSocket)\b/, why: '网络 I/O' },
  { re: /from\s+['"]node:|require\s*\(|\bprocess\./, why: 'Node I/O 耦合' },
  { re: /\bconsole\.log\b/, why: '内核日志输出' }
];
// pauli.js 仅在模块初始化时用浮点常量生成共轭表，不参与运行时状态演化
const ALLOW_FLOAT = new Set(['pauli.js']);
const FLOAT = /(?<![\w.])\d+\.\d+(?![\w])/;

let violations = [];
for (const f of KERNEL) {
  const p = path.join(ROOT, 'src', f);
  const src = fs.readFileSync(p, 'utf8');
  const lines = src.split('\n');
  lines.forEach((line, i) => {
    const code = line.replace(/\/\/.*$/, '');
    for (const rule of FORBIDDEN)
      if (rule.re.test(code)) violations.push(`${f}:${i + 1} [${rule.why}] ${line.trim()}`);
    if (!ALLOW_FLOAT.has(f) && FLOAT.test(code))
      violations.push(`${f}:${i + 1} [浮点字面量进入内核] ${line.trim()}`);
  });
}

// 参考实现不得被内核引用
for (const f of KERNEL) {
  const src = fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
  if (/sim\.js/.test(src)) violations.push(`${f} 引用了参考实现 sim.js`);
}

// 对外发布目录：只允许经 tools/build-static.mjs 产出的完整静态发布包，其它半成品一律不得出现
const gamesDir = path.join(ROOT, '..', 'myjzl-v2', 'games');
if (fs.existsSync(gamesDir)) {
  const entries = fs.readdirSync(gamesDir);
  const extra = entries.filter((e) => e !== 'loom0');
  if (extra.length) violations.push('myjzl-v2/games 含未授权的对外发布物：' + extra.join(', '));
  if (entries.includes('loom0')) {
    const base = path.join(gamesDir, 'loom0');
    const need = ['play/index.html', 'play/app.js', 'play/local-api.js', 'play/sw.js', 'kernel/tableau.js', 'data/campaign.json'];
    const missing = need.filter((f) => !fs.existsSync(path.join(base, f)));
    if (missing.length) {
      violations.push('myjzl-v2/games/loom0 发布包不完整，缺少：' + missing.join(', '));
    } else {
      const html = fs.readFileSync(path.join(base, 'play/index.html'), 'utf8');
      if (!html.includes('__LOOM0_STATIC__')) violations.push('myjzl-v2/games/loom0 未带静态托管标记');
      let shipped = null;
      try {
        shipped = JSON.parse(fs.readFileSync(path.join(base, 'data', 'campaign.json'), 'utf8'));
      } catch (e) {
        violations.push('myjzl-v2/games/loom0 关卡数据不可解析');
      }
      const local = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'campaign.json'), 'utf8'));
      if (shipped && JSON.stringify(shipped) !== JSON.stringify(local))
        violations.push('myjzl-v2/games/loom0 关卡数据与源数据不一致（请重新运行 build-static）');
    }
  }
}

console.log('=== M0 内核架构静态扫描 ===');
console.log(`  扫描内核文件: ${KERNEL.length} 个`);
if (violations.length) {
  console.log(`  [FAIL] ${violations.length} 处违例:`);
  violations.forEach(v => console.log('    ' + v));
  process.exit(1);
}
console.log('  [OK] 0 违例：无非确定性源 / 无宿主耦合 / 无运行时浮点 / 参考实现隔离 / 无半成品外泄');
