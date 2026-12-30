/* LOOM-0 M14 · 协作回执链逐步重放与最小放行路径
 * 从已签发任务单与真实回执链出发，按 seq 逐条复原每一步的协作状态，
 * 检出越权、顺序错乱、状态回退与依赖违约，并计算「还差什么才能放行」的最小合法动作。
 * 红线：只做只读重放与建议编排，绝不代签、绝不改写既有任务单或回执链。
 */
import { hash128 } from './fingerprint.js';
import {
  COLLAB_VERSION, verifyTaskBoard, verifyReceiptChain, auditCollaboration, taskState
} from './collab.js';

export const REPLAY_VERSION = 'loom0-collab-replay-1.0.0';

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(REPLAY_VERSION + '|' + stable(obj));
}

function nextAction(task, state) {
  if (state === 'ACCEPTED') return null;
  if (state === 'DELIVERED') {
    const counterpart = task.owner === 'BOTH' ? 'A' : (task.owner === 'A' ? 'B' : 'A');
    return { taskId: task.id, actor: counterpart, action: 'ACCEPT', reason: '对端交付待验收' };
  }
  if (state === 'CLAIMED') return { taskId: task.id, actor: task.owner, action: 'DELIVER', reason: '已领取待交付' };
  if (state === 'OPEN') return { taskId: task.id, actor: task.owner, action: 'CLAIM', reason: '待归属端领取' };
  return { taskId: task.id, actor: null, action: 'REVIEW', reason: '需人工处置 ' + state };
}

/* 逐步重放回执链，返回轨迹、阻断项与最小放行动作 */
export function replayCollaboration({ board, receipts = [], gates = {} } = {}) {
  const b = verifyTaskBoard(board);
  if (!b.ok) return fail('FAIL_BOARD:' + b.reason);
  const c = verifyReceiptChain(receipts, board.boardDigest);
  if (!c.ok) return fail('FAIL_CHAIN:' + c.reason);

  const steps = [], blockers = [], warnings = [];
  const prefix = [];
  let prevStatus = null, prevTip = null;
  for (let i = 0; i < receipts.length; i++) {
    const rec = receipts[i];
    const before = auditCollaboration({ board, receipts: prefix, gates });
    prefix.push(rec);
    const after = auditCollaboration({ board, receipts: prefix, gates });
    const states = new Map(board.tasks.map(t => [t.id, taskState(t, prefix)]));
    const step = {
      seq: rec.seq, actor: rec.actor, action: rec.action, taskId: rec.taskId,
      statusBefore: before.status, statusAfter: after.status,
      taskState: states.get(rec.taskId) || null,
      receiptTip: c.tip && i === receipts.length - 1 ? c.tip : rec.hash,
      reasons: after.reasons.slice(),
      warnings: after.warnings.slice()
    };
    if (after.reasons.length > before.reasons.length) {
      const added = after.reasons.filter(r => !before.reasons.includes(r));
      blockers.push('ILLEGAL_TRANSITION@' + rec.seq + ':' + added.join(','));
      step.verdict = 'ILLEGAL';
    } else if (prevStatus === 'READY' && after.status !== 'READY') {
      blockers.push('REGRESSION@' + rec.seq + ':' + after.status);
      step.verdict = 'REGRESSION';
    } else {
      step.verdict = 'OK';
    }
    if (prevTip && rec.prev !== prevTip) blockers.push('CHAIN_BREAK@' + rec.seq);
    for (const w of step.warnings) if (!warnings.includes(w)) warnings.push(w);
    prevStatus = after.status;
    prevTip = rec.hash;
    steps.push(step);
  }

  const finalReport = auditCollaboration({ board, receipts, gates });
  const pendingActions = [];
  for (const t of finalReport.tasks) {
    const act = nextAction(t, t.state);
    if (!act) continue;
    pendingActions.push({
      ...act,
      waitingOn: t.waitingOn || [],
      status: (t.waitingOn || []).length ? 'WAITING' : 'READY'
    });
  }
  for (const r of finalReport.reasons) if (!blockers.includes(r)) blockers.push(r);
  const status = blockers.length ? 'BLOCK'
    : finalReport.status === 'READY' ? 'PASS'
      : finalReport.status === 'PENDING' ? 'INCOMPLETE' : 'BLOCK';

  const body = {
    version: REPLAY_VERSION, collabVersion: COLLAB_VERSION, status,
    boardDigest: board.boardDigest, receiptCount: receipts.length, receiptTip: c.tip,
    auditDigest: finalReport.auditDigest, finalStatus: finalReport.status,
    stepCount: steps.length, steps, blockers, warnings, pendingActions,
    byStatus: finalReport.byStatus
  };
  return { ...body, replayDigest: digestOf(body) };
}

function fail(reason) {
  const body = {
    version: REPLAY_VERSION, collabVersion: COLLAB_VERSION, status: 'BLOCK',
    boardDigest: null, receiptCount: 0, receiptTip: null,
    auditDigest: null, finalStatus: 'FAIL_INTEGRITY',
    stepCount: 0, steps: [], blockers: [reason], warnings: [], pendingActions: [],
    byStatus: { ACCEPTED: 0, DELIVERED: 0, CLAIMED: 0, OPEN: 0, REJECTED: 0, BLOCKED: 0 }
  };
  return { ...body, replayDigest: digestOf(body) };
}

export function verifyReplayReport(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { replayDigest, ...body } = report;
  if (digestOf(body) !== replayDigest) return { ok: false, reason: 'FAIL_REPLAY_TAMPER' };
  if (body.version !== REPLAY_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (body.steps.length !== body.stepCount) return { ok: false, reason: 'STEP_COUNT_MISMATCH' };
  const legal = ['PASS', 'INCOMPLETE', 'BLOCK'];
  if (!legal.includes(body.status)) return { ok: false, reason: 'UNKNOWN_STATUS' };
  return { ok: true, reason: null };
}

export function renderReplayMarkdown(board, report) {
  const v = verifyReplayReport(report);
  if (!v.ok) throw new Error('协作回放报告校验失败: ' + v.reason);
  const lines = [
    '# LOOM-0 M14 · 协作回执链回放报告',
    '',
    `- 结论：**${report.status}**（协作态 ${report.finalStatus}）`,
    `- 任务单指纹：\`${report.boardDigest}\` · 回执 ${report.receiptCount} 条 · 链末端 \`${report.receiptTip}\``,
    `- 回放报告指纹：\`${report.replayDigest}\``,
    '',
    '## 回放轨迹',
    '',
    '| seq | 归属 | 动作 | 任务 | 协作态 | 判定 |',
    '|---|---|---|---|---|---|'
  ];
  for (const s of report.steps) lines.push(`| ${s.seq} | ${s.actor} | ${s.action} | ${s.taskId} | ${s.statusAfter} | ${s.verdict} |`);
  lines.push('', '## 最小放行动作（仅建议，不代签）', '');
  if (!report.pendingActions.length) lines.push('- 无待办，全部任务已签收。');
  else for (const a of report.pendingActions)
    lines.push(`- \`${a.actor || '?'}\` 对 \`${a.taskId}\` 执行 \`${a.action}\`（${a.reason}${a.waitingOn.length ? '，等待 ' + a.waitingOn.join(',') : ''}）`);
  if (report.blockers.length) {
    lines.push('', '## 阻断项', '');
    for (const x of report.blockers) lines.push('- ' + x);
  }
  if (report.warnings.length) {
    lines.push('', '## 告警', '');
    for (const x of report.warnings) lines.push('- ' + x);
  }
  return lines.join('\n') + '\n';
}
