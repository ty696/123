#!/usr/bin/env node
/* A 端 · S03 M15 准入脱敏锚离线校验（无凭据、不联网、不 import 被测实现）
 * 规范来源：nova/eval/judgeAdmission.js 的 digestOf（stable 键排序 + hash128）
 *          与 nova/src/hash.js 的 hash128（四通道混合 + fmix32）；本脚本独立实现同一规范。
 * 用途：让无凭据端（C/E/F）也能对仓库内脱敏锚复算 admissionDigest，锚定「12/12 真实模型、0 降级」结论。
 * 边界：逐样本盲测原文与结果留在 A 宿主交换目录，不入库；本脚本不读取任何凭据。
 * 用法：node audit/A-S03-准入锚校验.mjs [锚文件路径]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = 'nova-judge-admission-1.0.0';
const EXPECTED = {
  status: 'PASS',
  admissionDigest: '1e90daea4543c772408cdb553059dbcd',
  resultBatchDigest: 'f91986baac0ce54fe27fec9d7324759b',
  modelId: 'glm-5.3-flash',
  endpointHost: 'tokenhub.tencentmaas.com',
  counts: { total: 12, realLLM: 12, proxy: 0, fallback: 0, blocked: 0 }
};
const SECRET_KEY_RE = /^(api[_-]?key|authorization|bearer|token|secret|x-api-key|accesstoken)$/i;

function fmix32(h) {
  h = h >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function hash128(input) {
  const s = String(input);
  let a = 0x811c9dc5, b = 0x9e3779b9, c = 0x243f6a88, d = 0xb7e15162;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    a = fmix32((a ^ ch) + Math.imul(i + 1, 0x01000193)) >>> 0;
    b = fmix32((b ^ ((ch << 7) | (ch >>> 9)) ^ a) >>> 0);
    c = fmix32((c + Math.imul(a ^ ch, 0x9e3779b1)) >>> 0);
    d = fmix32((d ^ (b + c + i)) >>> 0);
  }
  const h = (x) => (x >>> 0).toString(16).padStart(8, '0');
  return h(a) + h(b) + h(c) + h(d);
}

/* 与生产方 nova/eval/judgeAdmission.js 的 stable 规范逐字节一致：
 * 对象键排序后以 '}' 连接且无末尾闭合符（NOVA 现行口径，独立实现、不 import）。 */
function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

function digestOf(body) {
  return hash128(VERSION + '|' + stable(body));
}

const file = process.argv[2] ? path.resolve(process.argv[2]) : path.join(HERE, 'A-S03-准入脱敏锚.json');
const checks = [];
const ck = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: String(detail) });

let report = null;
try {
  report = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (e) {
  console.log(`\n[A-S03 锚校验] 读取失败: ${file} (${e.message})`);
  process.exit(1);
}

const { admissionDigest, ...body } = report;
const recomputed = digestOf(body);
const counts = report.counts || {};
const provider = report.provider || {};

ck('版本匹配', report.version === VERSION, report.version);
ck('admissionDigest 独立复算一致', recomputed === admissionDigest, `${recomputed} vs ${admissionDigest}`);
ck('admissionDigest 等于发布锚', admissionDigest === EXPECTED.admissionDigest, admissionDigest);
ck('resultBatchDigest 等于发布锚', report.resultBatchDigest === EXPECTED.resultBatchDigest, report.resultBatchDigest);
ck('状态 PASS 且 12/12 realLLM、0 降级/0 回退/0 阻断',
  report.status === EXPECTED.status &&
  counts.total === EXPECTED.counts.total && counts.realLLM === EXPECTED.counts.realLLM &&
  counts.proxy === EXPECTED.counts.proxy && counts.fallback === EXPECTED.counts.fallback &&
  counts.blocked === EXPECTED.counts.blocked && counts.realLLM === counts.total,
  `status=${report.status} counts=${JSON.stringify(counts)}`);
ck('固定模型与端点宿主与发布锚一致',
  provider.modelId === EXPECTED.modelId && provider.endpointHost === EXPECTED.endpointHost && provider.mode === 'pinned-llm-v1',
  `model=${provider.modelId} host=${provider.endpointHost} mode=${provider.mode}`);
ck('无阻断与告警',
  Array.isArray(report.blockers) && report.blockers.length === 0 &&
  Array.isArray(report.warnings) && report.warnings.length === 0,
  `blockers=${(report.blockers || []).length} warnings=${(report.warnings || []).length}`);

const keys = [];
(function walk(v) {
  if (Array.isArray(v)) v.forEach(walk);
  else if (v && typeof v === 'object') Object.keys(v).forEach((k) => { keys.push(k); walk(v[k]); });
})(report);
const secretFree = !keys.some((k) => SECRET_KEY_RE.test(k)) &&
  !/sk-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]+/i.test(JSON.stringify(report));
ck('脱敏：无凭据字段 / 无密钥形态', secretFree, secretFree ? '无' : '发现疑似凭据字段');

console.log(`\n[A-S03 准入脱敏锚校验] ${path.basename(file)}`);
for (const c of checks) console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.name} — ${c.detail}`);
const bad = checks.filter((c) => !c.ok);
console.log(bad.length ? `\n结果: FAIL（${bad.length}/${checks.length} 项不通过）` : `\n结果: PASS（${checks.length}/${checks.length}）— 脱敏锚可被无凭据端独立复算`);
process.exit(bad.length ? 1 : 0);
