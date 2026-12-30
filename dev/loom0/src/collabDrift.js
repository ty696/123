/* LOOM-0 · M13 双端协作漂移检测与待办编排
 * 在 M12 证据封条基础上持续比较「封条 / 发布报告 / 协作回执 / 契约 / 远端基线」的真实状态，
 * 检出时间性漂移（封条过期、发布结论落后、远端前进、契约漂移），并输出按归属编排的待办动作单。
 * 红线：纯函数、确定性、不读写文件、不执行合并/推送、不代签任何一端回执。
 */
import { hash128 } from './fingerprint.js';
import { verifyTaskBoard, verifyReceiptChain, auditCollaboration, verifyAuditReport } from './collab.js';
import { verifyReleaseReport } from './releaseGate.js';
import { verifyContractReport } from './contract.js';
import { verifyReleaseSeal } from './releaseSeal.js';

export const DRIFT_VERSION = 'loom0-collab-drift-1.0.0';

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(DRIFT_VERSION + '|' + stable(obj));
}

/* 漂移诊断：逐条复核并输出待办；只给建议，不代签、不推送、不改写既有证据 */
export function detectDrift({
  board = null, receipts = null, collabReport = null, releaseReport = null,
  seal = null, contractReport = null, remoteSha = null, expectedRemoteSha = null,
  mergeReport = null, snapshot = null, campaign = null, fileManifest = null
} = {}) {
  const checks = [], drifts = [], blockers = [], todos = [], actions = [];
  const record = (chain, status, detail = '') => checks.push({ chain, status, detail });

  // 1. 任务单与回执链自身完整性 + 与协作报告对齐
  let liveCollab = null;
  if (board && receipts) {
    const b = verifyTaskBoard(board), c = verifyReceiptChain(receipts, board.boardDigest);
    if (!b.ok || !c.ok) {
      record('M9-chain', 'FAIL', [b.reason, c.reason].filter(Boolean).join(','));
      blockers.push('M9:CHAIN_INVALID');
    } else {
      liveCollab = auditCollaboration({ board, receipts,
        gates: collabReport && collabReport.gates ? collabReport.gates : {} });
      record('M9-chain', 'PASS', 'receipts=' + c.count + ' tip=' + c.tip);
      if (liveCollab.status === 'FAIL_INTEGRITY') blockers.push('M9:AUDIT_FAIL_INTEGRITY');
    }
  }
  if (collabReport && !verifyAuditReport(collabReport).ok) {
    record('M9-report', 'FAIL', '报告校验位不匹配');
    blockers.push('M9:COLLAB_REPORT_TAMPER');
  } else if (collabReport) {
    record('M9-report', 'PASS', 'status=' + collabReport.status);
  }
  if (liveCollab && collabReport && liveCollab.auditDigest !== collabReport.auditDigest) {
    drifts.push('COLLAB_REPORT_STALE');
    record('M9-freshness', 'STALE', '实时回执链与存档协作报告摘要不一致');
  }

  // 2. 发布报告完整性与协作态一致性
  if (releaseReport) {
    if (!verifyReleaseReport(releaseReport).ok) {
      record('M10-report', 'FAIL', '报告校验位不匹配');
      blockers.push('M10:RELEASE_REPORT_TAMPER');
    } else {
      record('M10-report', 'PASS', 'status=' + releaseReport.status);
      if (liveCollab && liveCollab.status === 'READY' && releaseReport.status !== 'RELEASE') {
        drifts.push('RELEASE_STALE');
        record('M10-freshness', 'STALE', '协作已 READY 但发布报告仍为 ' + releaseReport.status);
      }
      if (liveCollab && liveCollab.status === 'PENDING' && releaseReport.status === 'RELEASE') {
        blockers.push('M10:FAKE_RELEASE');
        record('M10-freshness', 'FAIL', '协作未签收却签发 RELEASE');
      }
    }
  }

  // 3. 契约报告状态
  if (contractReport) {
    if (!verifyContractReport(contractReport).ok) {
      record('M8-report', 'FAIL', '报告校验位不匹配');
      blockers.push('M8:CONTRACT_REPORT_TAMPER');
    } else if (contractReport.status !== 'PASS') {
      record('M8-report', 'FAIL', 'status=' + contractReport.status);
      blockers.push('M8:CONTRACT_DRIFT:' + contractReport.status);
    } else {
      record('M8-report', 'PASS', 'status=PASS');
    }
  }

  // 4. 封条离线重放（报告变动而封条未更新 → STALE_SEAL）
  if (seal) {
    const v = verifyReleaseSeal(seal, {
      releaseReport, mergeReport, collabReport, contractReport,
      snapshot, campaign, fileManifest
    });
    if (!v.ok) {
      drifts.push('STALE_SEAL');
      record('M12-seal', 'STALE', v.reason);
    } else {
      record('M12-seal', 'PASS', 'replay=' + v.replay + ' attestation=' + seal.attestation);
      if (liveCollab && liveCollab.status === 'READY' && seal.attestation === 'HOLD_NOT_ATTESTED') {
        drifts.push('ATTESTATION_STALE');
        record('M12-attestation', 'STALE', '协作已 READY 但封条尚未签发 ATTESTED');
      }
    }
  }

  // 5. 远端基线前进检测
  if (remoteSha && expectedRemoteSha && remoteSha.slice(0, 7) !== expectedRemoteSha.slice(0, 7)) {
    drifts.push('REMOTE_AHEAD');
    record('REMOTE-base', 'STALE', '远端 ' + remoteSha.slice(0, 7) + ' 已越过基线 ' + expectedRemoteSha.slice(0, 7));
  } else if (remoteSha) {
    record('REMOTE-base', 'PASS', remoteSha.slice(0, 7));
  }

  // 6. 按归属编排真实待办（严禁 A 代签 B、B 代签 A）
  if (board && receipts && liveCollab) {
    const state = new Map(liveCollab.tasks.map(t => [t.id, t.state]));
    for (const t of board.tasks) {
      const s = state.get(t.id);
      if (s === 'ACCEPTED') continue;
      const counterpart = t.owner === 'A' ? 'B' : 'A';
      if (s === 'DELIVERED') {
        todos.push({ taskId: t.id, owner: t.owner, state: s, action: 'ACCEPT', actor: counterpart,
          hint: counterpart + ' 复核交付证据后追加 ACCEPT 回执（不得由 ' + t.owner + ' 代签）' });
      } else if (s === 'OPEN' || s === 'CLAIMED') {
        todos.push({ taskId: t.id, owner: t.owner, state: s, action: 'DELIVER', actor: t.owner,
          hint: t.owner + ' 完成验收范围内工作并附证据追加 DELIVER 回执' });
      } else if (s === 'REJECTED') {
        todos.push({ taskId: t.id, owner: t.owner, state: s, action: 'REDELIVER', actor: t.owner,
          hint: t.owner + ' 按驳回意见修订后重新交付' });
      }
    }
  }
  for (const d of drifts) {
    if (d === 'STALE_SEAL' || d === 'ATTESTATION_STALE')
      actions.push('用当前全量报告重新生成 M12 证据封条并离线复验');
    if (d === 'RELEASE_STALE')
      actions.push('以最新协作报告重算 M10 发布就绪报告');
    if (d === 'COLLAB_REPORT_STALE')
      actions.push('基于真实回执链重新生成协作审计报告与看板');
    if (d === 'REMOTE_AHEAD')
      actions.push('先拉取合并对端 dev/ 并复核归属边界，再触发同步（禁止强推覆盖）');
  }
  for (const t of todos) actions.push(t.taskId + ': ' + t.hint);

  const status = blockers.length ? 'DRIFT_BLOCK'
    : drifts.length ? 'STALE'
      : todos.length ? 'AWAITING' : 'IN_SYNC';
  const body = {
    version: DRIFT_VERSION, status, drifts, blockers, checks, todos, actions,
    counts: { checks: checks.length, drifts: drifts.length, blockers: blockers.length, todos: todos.length },
    remoteSha: remoteSha ? remoteSha.slice(0, 7) : null,
    expectedRemoteSha: expectedRemoteSha ? expectedRemoteSha.slice(0, 7) : null,
    sealDigest: seal ? seal.sealDigest : null,
    releaseDigest: releaseReport ? releaseReport.releaseDigest : null
  };
  return { ...body, driftDigest: digestOf(body) };
}

export function verifyDriftReport(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { driftDigest, ...body } = report;
  return digestOf(body) === driftDigest ? { ok: true, reason: null } : { ok: false, reason: 'FAIL_DRIFT_TAMPER' };
}

export function renderDriftMarkdown(report) {
  const v = verifyDriftReport(report);
  if (!v.ok) throw new Error('漂移诊断报告校验位不匹配');
  const lines = [
    '# LOOM-0 M13 · 双端协作漂移检测与待办编排',
    '',
    '- 结论：**' + report.status + '** ｜ 报告摘要：`' + report.driftDigest + '`',
    '- 检查 ' + report.counts.checks + ' 项，漂移 ' + report.counts.drifts + ' 项，阻断 ' +
      report.counts.blockers + ' 项，待办 ' + report.counts.todos + ' 项',
    '',
    '| 检查项 | 状态 | 说明 |',
    '|---|---|---|'
  ];
  for (const c of report.checks) lines.push(`| ${c.chain} | ${c.status} | ${c.detail || '-'} |`);
  lines.push('', '## 待办与建议动作');
  if (!report.actions.length) lines.push('- 无（全链同步且协作已签收）');
  for (const a of report.actions) lines.push('- ' + a);
  lines.push('', '## 阻断项');
  if (!report.blockers.length) lines.push('- 无');
  for (const b of report.blockers) lines.push('- ' + b);
  return lines.join('\n') + '\n';
}
