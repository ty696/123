/* NOVA M21 · 真实人工标注空表单与生产态有序激活门禁
 * 把 M9 真实标注导入、M15 准入、M16 披露、M17 巡检、M20 凭据门禁串成严格有序链：
 *   1) 只生成无标签、无原文的空表单与采集规范，绝不制造伪造人工标注；
 *   2) 后续阶段先于前置阶段达成、或配置与证据错配，一律 ACTIVATION_BLOCK；
 *   3) 只有全链自洽才允许 ACTIVATED，且绝不接收或输出凭据明文。
 * 红线：纯函数、确定性、零 io/fetch。
 */
import { hash128 } from '../src/hash.js';
import { JUDGE_MODES } from '../src/judge.js';
import { redactProvider, verifyCredentialGate } from './credentialGate.js';
import { verifyImportReport } from './annotationImport.js';
import { verifyJudgeAdmissionReport } from './judgeAdmission.js';
import { verifyPublishedEvalReport } from './reportPublish.js';
import { verifyPostReleaseWatch } from './postReleaseWatch.js';
import { verifyEvalLedger } from './evalLedger.js';

export const ACTIVATION_VERSION = 'nova-activation-plan-1.0.0';
export const COLLECTION_PROTOCOL = Object.freeze({
  version: 'nova-human-collection-1.0.0',
  principles: [
    'BLIND_PACKET_ONLY: 标注者仅见 packetId 与盲态文本，不得接触 caseId、模型输出或真实 LLM 评分',
    'TWO_INDEPENDENT_ANNOTATORS: annotator-a 与 annotator-b 独立判定，分歧由 arbiter 仲裁',
    'HUMAN_COLLECTED_ONLY: 标签必须由真实人工填写并记录 collectedAt 与 collector，严禁由脚本/代理/模型批量生成',
    'NO_FAKE_GOLD: 未录入真实人工标注时状态必须为 NO_ANNOTATIONS，不得生成伪金标或声称已校准',
    'NO_CREDENTIAL_IN_FORM: 表单与报告中不得出现密钥字段、授权令牌或完整端点地址'
  ],
  requiredFields: ['packetId', 'annotator', 'role', 'blindLabel', 'confidence', 'rationale', 'collectedAt', 'collector', 'consent'],
  allowedAnnotators: ['annotator-a', 'annotator-b', 'arbiter'],
  allowedStages: ['S01_CREDENTIAL', 'S02_HUMAN_ANNOTATION', 'S03_JUDGE_ADMISSION', 'S04_PUBLISHED_DISCLOSURE', 'S05_POST_RELEASE_WATCH', 'S06_CREDENTIAL_ATTESTATION']
});

const SECRET_RE = /(Bearer\s+[A-Za-z0-9._-]+|"apiKey"\s*:|apiKey|accessToken|authorization)/i;

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(ACTIVATION_VERSION + '|' + stable(obj));
}

function hasSecret(obj) {
  return SECRET_RE.test(JSON.stringify(obj || {}));
}

/* 生成空表单：仅含 packetId 与分配关系，所有人工字段为空，绝不含原文或标签 */
export function createBlankAnnotationForm({ plan, packets, dispatch, note = '' } = {}) {
  if (!plan || !Array.isArray(plan.selectedIds) || !Array.isArray(packets) || !dispatch || !dispatch.assignments)
    throw new Error('空表单需要合法 plan / packets / dispatch');
  const packetIds = new Set(packets.map(p => p.packetId));
  const blankRows = [];
  for (const who of COLLECTION_PROTOCOL.allowedAnnotators) {
    const assigned = Array.isArray(dispatch.assignments[who]) ? dispatch.assignments[who] : [];
    for (const packetId of assigned) {
      if (!packetIds.has(packetId)) throw new Error('UNKNOWN_PACKET:' + packetId);
      blankRows.push({
        packetId,
        annotator: who,
        role: who === 'arbiter' ? 'arbiter' : 'annotator',
        blindLabel: null,
        confidence: null,
        rationale: '',
        collectedAt: null,
        collector: '',
        consent: false
      });
    }
  }
  const body = {
    version: ACTIVATION_VERSION,
    protocol: COLLECTION_PROTOCOL,
    planDigest: plan.planDigest,
    dispatchDigest: dispatch.dispatchDigest,
    packetCount: packets.length,
    blankCount: blankRows.length,
    realHumanData: false,
    filled: 0,
    note: String(note || '').slice(0, 200),
    rows: blankRows
  };
  return { ...body, formDigest: digestOf(body) };
}

/* 核验表单仍是空表单且无盲态泄漏 */
export function verifyBlankAnnotationForm(form, { plan, packets, dispatch } = {}) {
  if (!form || typeof form !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  if (hasSecret(form)) return { ok: false, reason: 'CREDENTIAL_LEAK' };
  const { formDigest, ...body } = form;
  if (digestOf(body) !== formDigest) return { ok: false, reason: 'FAIL_FORM_TAMPER' };
  if (body.version !== ACTIVATION_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (body.realHumanData !== false || body.filled !== 0) return { ok: false, reason: 'FAKE_HUMAN_DATA' };
  if (!Array.isArray(body.rows) || body.rows.length !== body.blankCount) return { ok: false, reason: 'ROW_COUNT_MISMATCH' };
  if (plan && body.planDigest !== plan.planDigest) return { ok: false, reason: 'PLAN_MISMATCH' };
  if (dispatch && body.dispatchDigest !== dispatch.dispatchDigest) return { ok: false, reason: 'DISPATCH_MISMATCH' };
  if (packets) {
    const allowed = new Set(packets.map(p => p.packetId));
    const serialized = JSON.stringify(body);
    for (const p of packets) {
      if (p.text && (serialized.includes(p.text) || (p.text.length >= 8 && serialized.includes(p.text.slice(0, 8)))))
        return { ok: false, reason: 'BLIND_TEXT_LEAK' };
      if (p.caseId && serialized.includes(p.caseId)) return { ok: false, reason: 'CASE_ID_LEAK' };
    }
    if (!body.rows.every(r => allowed.has(r.packetId))) return { ok: false, reason: 'UNKNOWN_PACKET' };
  }
  for (const r of body.rows) {
    if (r.blindLabel !== null || r.confidence !== null || r.rationale !== '' ||
        r.collectedAt !== null || r.collector !== '' || r.consent !== false)
      return { ok: false, reason: 'FORM_NOT_BLANK' };
    if (!COLLECTION_PROTOCOL.allowedAnnotators.includes(r.annotator)) return { ok: false, reason: 'UNKNOWN_ANNOTATOR' };
  }
  return { ok: true, reason: null };
}

/* 有序激活门禁：传入已完成阶段的真实证据，判定 NOT_READY / ACTIVATION_BLOCK / ACTIVATED */
export function evaluateActivation({
  provider = null, importReport = null, admission = null,
  publishedReport = null, watch = null, credentialGate = null, evalLedger = null,
  note = ''
} = {}) {
  const inputs = { provider, importReport, admission, publishedReport, watch, credentialGate, evalLedger, note };
  if (hasSecret(inputs)) throw new Error('CREDENTIAL_LEAK: 拒绝组装含明文凭据的激活报告');

  const blockers = [], warnings = [], checks = [], nextSteps = [];
  const add = (id, label, ok, detail) => checks.push({ id, label, ok, detail: String(detail || '') });
  const block = code => { if (!blockers.includes(code)) blockers.push(code); };

  // 校验所有已传入证据的摘要，拒绝伪造或篡改的输入
  const validations = [
    ['importReport', importReport, verifyImportReport],
    ['admission', admission, verifyJudgeAdmissionReport],
    ['publishedReport', publishedReport, verifyPublishedEvalReport],
    ['watch', watch, verifyPostReleaseWatch],
    ['credentialGate', credentialGate, verifyCredentialGate],
    ['evalLedger', evalLedger, verifyEvalLedger]
  ];
  for (const [name, obj, fn] of validations) {
    if (obj !== null) {
      const v = fn(obj);
      if (!v.ok) block('INVALID_EVIDENCE:' + name + ':' + v.reason);
    }
  }

  const p = provider === null ? redactProvider({ configured: false, status: 'NO_CREDENTIALS' }) : provider;
  const configured = p.configured === true;
  const s1 = configured && p.status === 'READY' && p.mode === JUDGE_MODES.PINNED_LLM && Boolean(p.modelId) && Boolean(p.endpointHost);
  add('S01', '宿主凭据脱敏与固定模型已就绪', s1,
    `configured=${configured} status=${p.status || '-'} modelId=${p.modelId || '-'}`);
  if (!s1) nextSteps.push('导出 NOVA_LLM_* 三项并运行 nova-llm-setup.sh install && probe');
  if (configured && !(p.status === 'READY' && p.mode === JUDGE_MODES.PINNED_LLM))
    block('S01_PROVIDER_INVALID');

  const s2 = Boolean(importReport && importReport.status === 'CALIBRATION_READY' &&
    importReport.realHumanData === true && importReport.recordCount > 0 && importReport.pairCount > 0);
  add('S02', '真实人工标注已采集并进入校准', s2,
    `status=${importReport ? importReport.status : 'NO_ANNOTATIONS'} records=${importReport ? importReport.recordCount : 0}`);
  if (!s2) nextSteps.push('由真实标注者填写 dev/handoff/nova-annotation-blank-form.json，再经 M9 importAnnotations 导入');
  if (importReport && importReport.realHumanData !== true && s1) block('S02_HUMAN_ANNOTATION_MISSING');

  const s3 = Boolean(admission && admission.status === 'PASS' &&
    admission.provider && admission.provider.configured === true &&
    admission.counts && admission.counts.realLLM > 0);
  add('S03', 'M15 真实 LLM Judge 准入通过', s3,
    `status=${admission ? admission.status : '-'} realLLM=${admission && admission.counts ? admission.counts.realLLM : 0}`);
  if (!s3) nextSteps.push('用真实 createLlmProvider() 通过 M15 准入审计');

  const s4 = Boolean(publishedReport && publishedReport.status === 'CALIBRATED_REAL_LLM' &&
    publishedReport.disclosure && publishedReport.disclosure.realLLM === true &&
    publishedReport.disclosure.judgeMode === JUDGE_MODES.PINNED_LLM);
  add('S04', 'M16 对外披露已签发 CALIBRATED_REAL_LLM', s4,
    `status=${publishedReport ? publishedReport.status : '-'} realLLM=${publishedReport && publishedReport.disclosure ? publishedReport.disclosure.realLLM : false}`);
  if (!s4) nextSteps.push('经 M16 重签 CALIBRATED_REAL_LLM 对外报告');

  const s5 = Boolean(watch && watch.status === 'HEALTHY' &&
    publishedReport && watch.publishDigest === publishedReport.publishDigest);
  add('S05', 'M17 持续巡检 HEALTHY 且绑定发布摘要', s5,
    `status=${watch ? watch.status : '-'} bound=${Boolean(watch && publishedReport && watch.publishDigest === publishedReport.publishDigest)}`);
  if (!s5) nextSteps.push('复跑 M17 对外披露一致性巡检并绑定最新发布摘要');

  const s6 = Boolean(credentialGate && credentialGate.status === 'CREDENTIALS_ATTESTED' &&
    credentialGate.attested === true && publishedReport &&
    credentialGate.publishedDigest === publishedReport.publishDigest);
  add('S06', 'M20 凭据门禁与发布摘要一致', s6,
    `status=${credentialGate ? credentialGate.status : '-'} attested=${credentialGate ? credentialGate.attested : false}`);
  if (!s6) nextSteps.push('通过 M20 凭据门禁 CREDENTIALS_ATTESTED 并与 M19 评测总账一致');

  if (evalLedger && Array.isArray(evalLedger.unattested) && evalLedger.unattested.length > 0 && (s3 || s4))
    block('S06_LEDGER_UNATTESTED_CONFLICT');
  if (evalLedger && Array.isArray(evalLedger.blockers) && evalLedger.blockers.length)
    block('S06_LEDGER_BLOCK');
  if (evalLedger && publishedReport && evalLedger.publishedDigest !== publishedReport.publishDigest)
    block('S06_LEDGER_PUBLISH_DRIFT');

  // 有序性：进入真实模型激活链后，后置阶段不能先于前置阶段达成；代理态巡检 HEALTHY 不视为跳步
  const stages = [s1, s2, s3, s4, s5, s6];
  const upgradeChain = configured || Boolean(publishedReport && publishedReport.disclosure && publishedReport.disclosure.realLLM === true);
  if (upgradeChain) {
    let seenIncomplete = false;
    for (let i = 0; i < stages.length; i++) {
      if (!stages[i]) seenIncomplete = true;
      else if (seenIncomplete) block('STAGE_ORDER_VIOLATION:' + COLLECTION_PROTOCOL.allowedStages[i]);
    }
  }
  if (!configured && (s3 || s4)) block('UNCONFIGURED_REAL_LLM_CLAIM');
  if (configured && !s6) block('UNATTESTED_REAL_LLM_AVAILABLE');
  if (watch && watch.status === 'DRIFT_BLOCK') block('WATCH_DRIFT_BLOCK');
  if (watch && watch.status === 'WATCH_WITH_WARNINGS') warnings.push('WATCH_WARNINGS');

  const allPass = stages.every(Boolean) && blockers.length === 0;
  const status = blockers.length ? 'ACTIVATION_BLOCK' : allPass ? 'ACTIVATED' : 'NOT_READY';
  const body = {
    version: ACTIVATION_VERSION,
    status,
    configured,
    firstIncompleteStage: stages.findIndex(x => !x) === -1 ? null : COLLECTION_PROTOCOL.allowedStages[stages.findIndex(x => !x)],
    publishedStatus: publishedReport ? publishedReport.status : 'PROXY_ONLY_DISCLOSED',
    publishedDigest: publishedReport ? publishedReport.publishDigest : null,
    judgeMode: p.mode || JUDGE_MODES.PROXY,
    checks, blockers, warnings,
    nextSteps: status === 'ACTIVATION_BLOCK' ? [] : nextSteps,
    note: String(note || '').slice(0, 200)
  };
  return { ...body, activationDigest: digestOf(body) };
}

export function verifyActivationReport(report, opts = {}) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  if (hasSecret(report)) return { ok: false, reason: 'CREDENTIAL_LEAK' };
  const { activationDigest, ...body } = report;
  if (digestOf(body) !== activationDigest) return { ok: false, reason: 'FAIL_ACTIVATION_TAMPER' };
  if (body.version !== ACTIVATION_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (body.status === 'ACTIVATION_BLOCK' && !body.blockers.length) return { ok: false, reason: 'FAKE_BLOCK' };
  if (body.status !== 'ACTIVATION_BLOCK' && body.blockers.length) return { ok: false, reason: 'FAKE_READY' };
  if (body.status === 'ACTIVATED' && (!body.checks.every(c => c.ok) || body.checks.length !== 6))
    return { ok: false, reason: 'FAKE_ACTIVATION' };
  if (Object.keys(opts).length) {
    const rebuilt = evaluateActivation(opts);
    if (rebuilt.activationDigest !== activationDigest) return { ok: false, reason: 'REPLAY_MISMATCH:ACTIVATION' };
  }
  return { ok: true, reason: null };
}

export function renderActivationMarkdown(report) {
  const v = verifyActivationReport(report);
  if (!v.ok) throw new Error('激活报告校验失败: ' + v.reason);
  const lines = [
    '# NOVA M21 · 真实标注空表单与生产态有序激活门禁',
    '',
    '- 结论：**' + report.status + '** ｜ 摘要：`' + report.activationDigest + '`',
    '- 宿主配置：' + (report.configured ? '已配置' : '未配置') + ' ｜ 裁判模式：`' + report.judgeMode + '`',
    '- 对外披露：`' + report.publishedStatus + '` ｜ 首个未完成阶段：' + (report.firstIncompleteStage || '无'),
    '',
    '| 阶段 | 核验项 | 结果 | 详情 |',
    '|---|---|---|---|'
  ];
  for (const c of report.checks)
    lines.push('| ' + c.id + ' | ' + c.label + ' | ' + (c.ok ? 'PASS' : 'PENDING') + ' | ' + c.detail.replace(/\|/g, '\\|') + ' |');
  if (report.blockers.length) {
    lines.push('', '## 阻断项', '');
    for (const b of report.blockers) lines.push('- ' + b);
  }
  if (report.nextSteps.length) {
    lines.push('', '## 下一步（按序）', '');
    report.nextSteps.forEach((s, i) => lines.push((i + 1) + '. ' + s));
  }
  return lines.join('\n') + '\n';
}
