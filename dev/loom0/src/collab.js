/* LOOM-0 · M9 双端协作任务单与回执协议
 * 背景：账号 A（协议层/评测层/门禁）与账号 B（服务端/线上运维/快照数据）共用 dev/ 权威源，
 *       口头协作容易漏交付、错归属、无回执。本模块把分工协议落成机读任务单 + 128-bit 回执链。
 * 职责：归属边界校验、双端任务依赖、状态机推导、回执链完整性、与 M7 parity / M8 contract 联动。
 * 红线：纯函数、确定性、不读写文件、不修改 server/、不伪造对端回执。
 */
import { hash128 } from './fingerprint.js';

export const COLLAB_VERSION = 'loom0-collab-1.0.0';
export const OWNERS = Object.freeze(['A', 'B', 'BOTH']);
export const TASK_STATUSES = Object.freeze(['OPEN', 'CLAIMED', 'DELIVERED', 'ACCEPTED', 'REJECTED', 'BLOCKED']);
export const RECEIPT_ACTIONS = Object.freeze(['CLAIM', 'DELIVER', 'ACCEPT', 'REJECT', 'BLOCK']);

/* 与 handoff/协作纪要.md 第 12 节分工协议一致 */
const OWNER_PREFIXES = Object.freeze([
  { owner: 'B', test: p => p === '.data' || p.startsWith('.data/') || p.startsWith('server/') || p === 'data/campaign.json' },
  { owner: 'A', test: p => p.startsWith('src/') || p.startsWith('test/') || p.startsWith('handoff/')
      || p.endsWith('.sh') || (/^M\d+.*验收报告\.md$/.test(p) && !p.includes('/')) }
]);

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(COLLAB_VERSION + '|' + stable(obj));
}

export function normalizePath(p) {
  const s = String(p == null ? '' : p).replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!s || s.startsWith('/') || s.split('/').includes('..')) throw new Error('非法路径: ' + p);
  return s;
}

/* 返回 'A' / 'B'（明确归属）或 'shared'（未单方归属，双端可共同读写） */
export function ownerOfPath(p) {
  const s = normalizePath(p);
  for (const rule of OWNER_PREFIXES) if (rule.test(s)) return rule.owner;
  return 'shared';
}

function cleanId(v, what) {
  const s = String(v == null ? '' : v).trim();
  if (!s || s.length > 64 || !/^[A-Za-z0-9._-]+$/.test(s)) throw new Error(what + ' 非法');
  return s;
}

function cleanText(v, what, max = 400) {
  const s = String(v == null ? '' : v).trim();
  if (!s || s.length > max) throw new Error(what + ' 非法');
  return s;
}

function strArray(v, what, min = 0) {
  if (!Array.isArray(v) || v.length < min) throw new Error(what + ' 必须是数组');
  return v.map((x, i) => cleanText(x, what + '[' + i + ']', 240));
}

/* 任务单校验：单端任务不得越界写入对端归属；BOTH 任务必须同时含双方归属路径 */
export function verifyTask(task) {
  if (!task || typeof task !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  try {
    const id = cleanId(task.id, 'task.id');
    if (!OWNERS.includes(task.owner)) return { ok: false, reason: 'UNKNOWN_OWNER:' + task.owner };
    const status = task.status === undefined ? 'OPEN' : task.status;
    if (!TASK_STATUSES.includes(status)) return { ok: false, reason: 'UNKNOWN_STATUS:' + status };
    const title = cleanText(task.title, 'task.title');
    const scope = strArray(task.scope, 'task.scope', 1).map(normalizePath);
    const acceptance = strArray(task.acceptance, 'task.acceptance', 1);
    const dependsOn = strArray(task.dependsOn || [], 'task.dependsOn').map(x => cleanId(x, 'task.dependsOn'));
    const evidence = strArray(task.evidence || [], 'task.evidence');
    if (task.owner !== 'BOTH') {
      const bad = scope.filter(p => ownerOfPath(p) !== 'shared' && ownerOfPath(p) !== task.owner);
      if (bad.length) return { ok: false, reason: 'OWNERSHIP_VIOLATION:' + bad.join(',') };
    } else {
      const owners = new Set(scope.map(ownerOfPath).filter(o => o !== 'shared'));
      if (!owners.has('A') || !owners.has('B')) return { ok: false, reason: 'BOTH_REQUIRES_TWO_OWNERS' };
    }
    if (new Set(dependsOn).size !== dependsOn.length) return { ok: false, reason: 'DUPLICATE_DEPENDENCY' };
    if (dependsOn.includes(id)) return { ok: false, reason: 'SELF_DEPENDENCY' };
    return { ok: true, reason: null, normalized: { id, owner: task.owner, title, status, scope, acceptance, dependsOn, evidence } };
  } catch (e) {
    return { ok: false, reason: 'FAIL_SCHEMA:' + e.message };
  }
}

export function createTaskBoard(tasks, meta = {}) {
  if (!Array.isArray(tasks) || !tasks.length) throw new Error('任务单为空');
  const seen = new Set();
  const clean = tasks.map(t => {
    const v = verifyTask(t);
    if (!v.ok) throw new Error('任务 ' + (t && t.id) + ' 校验失败: ' + v.reason);
    if (seen.has(v.normalized.id)) throw new Error('重复任务 id: ' + v.normalized.id);
    seen.add(v.normalized.id);
    return v.normalized;
  });
  for (const t of clean) for (const d of t.dependsOn) {
    if (!seen.has(d)) throw new Error('未知依赖任务: ' + d);
  }
  const body = {
    version: COLLAB_VERSION,
    label: cleanText(meta.label || 'LOOM-0 双端协作任务单', 'meta.label', 120),
    updatedAt: cleanText(meta.updatedAt || '2026-12-30', 'meta.updatedAt', 40),
    tasks: clean
  };
  return { ...body, boardDigest: digestOf(body) };
}

export function verifyTaskBoard(board) {
  if (!board || typeof board !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { boardDigest, ...body } = board;
  if (digestOf(body) !== boardDigest) return { ok: false, reason: 'FAIL_BOARD_TAMPER' };
  for (const t of body.tasks || []) {
    const v = verifyTask(t);
    if (!v.ok) return { ok: false, reason: 'FAIL_TASK:' + t.id + ':' + v.reason };
  }
  return { ok: true, reason: null };
}

/* 回执链：每条折叠 (seq, prev, boardDigest, payload)，绑定任务单指纹，防替换与篡改 */
export function createReceiptChain(boardDigest) {
  if (!/^[0-9a-f]{32}$/.test(String(boardDigest || ''))) throw new Error('boardDigest 非法');
  const records = [];
  let prev = hash128('COLLAB_INIT|' + COLLAB_VERSION + '|' + boardDigest);
  return {
    append({ taskId, actor, action, note = '', evidence = [] }) {
      const tid = cleanId(taskId, 'taskId');
      if (actor !== 'A' && actor !== 'B') throw new Error('actor 只能为 A 或 B');
      if (!RECEIPT_ACTIONS.includes(action)) throw new Error('未知回执动作: ' + action);
      const safeNote = (note === undefined || note === null || note === '') ? '' : cleanText(note, 'note', 240);
      const ev = strArray(evidence, 'evidence');
      if (action === 'DELIVER' && ev.length === 0) throw new Error('DELIVER 回执必须附带验收证据');
      const seq = records.length + 1;
      const payload = { seq, prev, boardDigest, taskId: tid, actor, action, note: safeNote, evidence: ev };
      const hash = hash128(canonical(payload));
      const rec = { ...payload, hash };
      records.push(rec);
      prev = hash;
      return rec;
    },
    records: () => records.map(r => ({ ...r, evidence: r.evidence.slice() })),
    tip: () => prev,
    verify: () => verifyReceiptChain(records, boardDigest)
  };
}

function canonical(payload) {
  return COLLAB_VERSION + '|' + stable(payload);
}

export function verifyReceiptChain(records, boardDigest) {
  if (!Array.isArray(records)) return { ok: false, reason: 'FAIL_INPUT' };
  let prev = hash128('COLLAB_INIT|' + COLLAB_VERSION + '|' + boardDigest);
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const { hash, ...payload } = r;
    if (payload.seq !== i + 1 || payload.prev !== prev || payload.boardDigest !== boardDigest)
      return { ok: false, at: i, reason: '序号/前序/任务单绑定不匹配' };
    if (hash128(canonical(payload)) !== hash) return { ok: false, at: i, reason: '回执哈希不匹配' };
    if (!RECEIPT_ACTIONS.includes(payload.action)) return { ok: false, at: i, reason: '未知动作' };
    prev = hash;
  }
  return { ok: true, count: records.length, tip: prev };
}

/* 校验回执权限（CLAIM/DELIVER 只能由归属端提交，ACCEPT/REJECT 只能由对方验收） */
export function verifyReceiptAuthority(task, receipts) {
  const own = task.owner;
  let claimed = false, delivered = false;
  for (const r of receipts) {
    if (r.taskId !== task.id) continue;
    const isOwner = own === 'BOTH' || r.actor === own;
    if (r.action === 'CLAIM' || r.action === 'DELIVER') {
      if (!isOwner) return { ok: false, reason: 'UNAUTHORIZED_EXECUTION:' + r.actor + ':' + task.id };
      if (r.action === 'DELIVER' && !claimed) return { ok: false, reason: 'DELIVER_BEFORE_CLAIM:' + task.id };
      if (r.action === 'CLAIM' && claimed) return { ok: false, reason: 'DUPLICATE_CLAIM:' + task.id };
      if (r.action === 'CLAIM') claimed = true;
      if (r.action === 'DELIVER') delivered = true;
    } else if (r.action === 'ACCEPT' || r.action === 'REJECT') {
      if (isOwner && own !== 'BOTH') return { ok: false, reason: 'SELF_ACCEPT:' + r.actor + ':' + task.id };
      if (!delivered) return { ok: false, reason: 'ACCEPT_BEFORE_DELIVER:' + task.id };
    }
  }
  return { ok: true, reason: null, claimed, delivered };
}

/* 推导任务当前状态（以回执为准，不信任任务单静态 status 字段） */
export function taskState(task, receipts) {
  const own = receipts.filter(r => r.taskId === task.id);
  for (let i = own.length - 1; i >= 0; i--) {
    if (own[i].action === 'BLOCK') return 'BLOCKED';
    if (own[i].action === 'REJECT') return 'REJECTED';
    if (own[i].action === 'ACCEPT') return 'ACCEPTED';
  }
  if (own.some(r => r.action === 'DELIVER')) return 'DELIVERED';
  if (own.some(r => r.action === 'CLAIM')) return 'CLAIMED';
  return 'OPEN';
}

/* 协作审计：归属、依赖、回执权限、外部闸门统一裁决 */
export function auditCollaboration({ board, receipts = [], gates = {} }) {
  const b = verifyTaskBoard(board);
  if (!b.ok) return { status: 'FAIL_INTEGRITY', reasons: [b.reason], warnings: [], tasks: [] };
  const c = verifyReceiptChain(receipts, board.boardDigest);
  if (!c.ok) return { status: 'FAIL_INTEGRITY', reasons: ['RECEIPT_CHAIN:' + c.reason], warnings: [], tasks: [] };
  const reasons = [], warnings = [];
  const authBlocked = new Set();
  const waitingOn = new Map();
  const states = new Map();
  for (const t of board.tasks) {
    const auth = verifyReceiptAuthority(t, receipts);
    if (!auth.ok) { reasons.push(auth.reason); authBlocked.add(t.id); }
    states.set(t.id, taskState(t, receipts));
  }
  // 跨端依赖在对方 DELIVER 后即可解锁下游开工；同端依赖需 ACCEPTED。未满足仅告警，视为等待而非阻断。
  for (const t of board.tasks) {
    const wait = [];
    for (const d of t.dependsOn) {
      const dep = board.tasks.find(x => x.id === d);
      const ready = states.get(d) === 'ACCEPTED' || (states.get(d) === 'DELIVERED' && dep.owner !== t.owner);
      if (!ready) { wait.push(d); warnings.push('DEPENDENCY_PENDING:' + t.id + '<-' + d); }
    }
    if (wait.length) waitingOn.set(t.id, wait);
  }
  const gateStates = {};
  for (const [k, v] of Object.entries(gates)) {
    gateStates[k] = v;
    if (v !== 'PASS') reasons.push('FAIL_GATE:' + k);
  }
  const byStatus = { ACCEPTED: 0, DELIVERED: 0, CLAIMED: 0, OPEN: 0, REJECTED: 0, BLOCKED: 0 };
  const tasks = board.tasks.map(t => {
    const state = authBlocked.has(t.id) ? 'BLOCKED' : states.get(t.id);
    byStatus[state]++;
    return {
      id: t.id, owner: t.owner, state, scope: t.scope,
      waitingOn: waitingOn.get(t.id) || [],
      evidence: receipts.filter(r => r.taskId === t.id && r.action === 'DELIVER').flatMap(r => r.evidence)
    };
  });
  if (byStatus.OPEN + byStatus.CLAIMED + byStatus.DELIVERED > 0 && reasons.length === 0)
    warnings.push('PENDING_RECEIPTS');
  const status = reasons.length ? 'BLOCK' : (byStatus.ACCEPTED === tasks.length ? 'READY' : 'PENDING');
  const body = {
    version: COLLAB_VERSION, status, reasons, warnings, gates: gateStates,
    boardDigest: board.boardDigest, receiptCount: receipts.length, receiptTip: c.tip,
    byStatus, tasks
  };
  return { ...body, auditDigest: digestOf(body) };
}

export function verifyAuditReport(report) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { auditDigest, ...body } = report;
  return digestOf(body) === auditDigest ? { ok: true, reason: null } : { ok: false, reason: 'FAIL_AUDIT_TAMPER' };
}

export function renderBoardMarkdown(board, report) {
  const b = verifyTaskBoard(board);
  const r = verifyAuditReport(report);
  if (!b.ok || !r.ok) throw new Error('任务单或审计报告校验位不匹配');
  const lines = [
    '# LOOM-0 M9 · 双端协作看板',
    '',
    '- 任务单：' + board.label + '（' + board.updatedAt + '）',
    '- 任务单指纹：`' + board.boardDigest + '`',
    '- 回执条数：' + report.receiptCount + '，回执链末端：`' + report.receiptTip + '`',
    '- 协作结论：**' + report.status + '**',
    '',
    '| 任务 | 归属 | 状态 | 等待依赖 | 范围 |',
    '|---|---|---|---|---|'
  ];
  for (const t of report.tasks) lines.push(`| ${t.id} | ${t.owner} | ${t.state} | ${(t.waitingOn || []).join(', ') || '-'} | ${t.scope.join(', ')} |`);
  lines.push('', '## 阻断与告警');
  if (!report.reasons.length && !report.warnings.length) lines.push('- 无');
  for (const x of report.reasons) lines.push('- BLOCK: ' + x);
  for (const x of report.warnings) lines.push('- WARN: ' + x);
  return lines.join('\n') + '\n';
}
