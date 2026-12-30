/* NOVA M4 · 站点游戏实验室入口、月度回归与公开连续性报告（纯函数、零 I/O） */
import { hash128 } from './hash.js';
import { canonicalStringify } from './card.js';
import { redact, AGE_RATINGS } from './privacy.js';
import { JUDGE_DISCLOSURE } from './judge.js';

export const RELEASE_VERSION = 'nova-release-1.0.0';
export const LAB_ENTRY = Object.freeze({
  host: 'myjzl.com', basePath: '/games/nova/', allowedPrefix: 'dev/',
  ageRating: AGE_RATINGS.ALL_AGES, adultGate: '18+'
});
export const PROTECTED_ROOT = Object.freeze(['CNAME', 'index.html', 'upload/']);

export function checkBoundary(files) {
  const bad = [];
  for (const f of (files || [])) {
    const s = String(f).replace(/\\/g, '/').replace(/^\/+/, '');
    if (s.includes('..') || s.startsWith('dev/') === false ||
        PROTECTED_ROOT.some(p => s === p || s.startsWith(p)))
      bad.push(s);
  }
  return bad.length ? { ok: false, code: 'FAIL_BOUNDARY', violations: bad }
    : { ok: true, code: 'OK', count: (files || []).length };
}

export function rolloutManifest({ changedFiles = [], gates = [], checksums = {} } = {}) {
  const boundary = checkBoundary(changedFiles);
  if (!boundary.ok) return { ok: false, code: 'FAIL_BOUNDARY', boundary, pushed: false };
  const missing = gates.filter(g => g && g.ok === false);
  if (missing.length) return { ok: false, code: 'FAIL_GATE', failedGates: missing, pushed: false };
  return { ok: true, code: 'OK_PUSHED', boundary, fileCount: changedFiles.length,
    checksums, pushed: true };
}

export function monthlyRegressionChecklist(period = 'monthly') {
  return [
    { id: 'm0', task: '人格与四层记忆内核门禁（npm run test:m0）', period },
    { id: 'm1', task: '100 轮连续剧情无状态倒流与锚点违背（npm run test:m1）', period },
    { id: 'm2', task: '连续性评测套件全量复跑与阈值比对（npm run test:m2）', period },
    { id: 'm3', task: '角色卡往返无损与纯表现层断言（npm run test:m3）', period },
    { id: 'm4', task: '隐私脱敏、分级护栏与评分来源披露（npm run test:m4）', period },
    { id: 'privacy', task: '核查无 PII/密钥外泄，复核记忆导出与删除回执', period },
    { id: 'rating', task: '复核全年龄主线与 18+ 开关，人工验收新剧情卡片', period }
  ];
}

export function publicContinuityReport({ baseline, report, rating = AGE_RATINGS.ALL_AGES }) {
  const body = { version: RELEASE_VERSION, suite: 'nova-continuity-eval',
    judgeMode: baseline && baseline.judgeMode, judgeDisclosure: JUDGE_DISCLOSURE.statement,
    caseSetVersion: baseline && baseline.caseSetVersion,
    thresholds: baseline && baseline.thresholds,
    metrics: baseline ? {
      IC: baseline.IC, EC_lore: baseline.EC_lore, RC: baseline.RC,
      recall: baseline.recall, ooc: baseline.ooc, charactereval: baseline.charactereval
    } : null,
    reportSummary: report && report.summary ? redact(canonicalStringify(report.summary)).text : null,
    ageRating: rating, containsPII: false };
  const checksum = hash128(canonicalStringify(body));
  return { ...body, checksum, public: true, gate: 'test:m2 && test:m3 && test:m4' };
}
