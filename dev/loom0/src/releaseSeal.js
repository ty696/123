/* LOOM-0 · M12 双端发布证据封存与离线复验链
 * 把 M10 发布就绪报告、M11 合并仲裁、M9 协作回执、M8 契约审计、M6 快照校验与文件清单
 * 绑定成一份可机读、可离线复验的证据封条，用于账号 A / 账号 B 之间的交接与事后审计。
 * 红线：纯函数、确定性、不读写文件、不执行网络或推送、不伪造对端回执；
 *       HOLD / BLOCK 态允许封存为交接证据，但绝不签发 ATTESTED。
 */
import { hash128 } from './fingerprint.js';
import { normalizePath } from './collab.js';
import { verifyReleaseReport } from './releaseGate.js';
import { verifyMergeReport } from './collabMerge.js';
import { verifyAuditReport } from './collab.js';
import { verifyContractReport } from './contract.js';
import { verifyProtocolSnapshot } from './snapshot.js';

export const SEAL_VERSION = 'loom0-release-seal-1.0.0';

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(SEAL_VERSION + '|' + stable(obj));
}

export function digestOfManifest(manifest) {
  const entries = Object.entries(manifest || {}).map(([p, sha]) => [normalizePath(p), String(sha).toLowerCase()]);
  entries.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return digestOf(entries);
}

/* 证据封存：逐条复核报告自身校验位与内容校验，任一条不合法即拒绝封存 */
export function createReleaseSeal({
  releaseReport, mergeReport = null, collabReport = null, contractReport = null,
  snapshot = null, campaign = null, snapshotMode = 'campaign',
  fileManifest = null, remoteSha = null, note = ''
} = {}) {
  if (!releaseReport || !verifyReleaseReport(releaseReport).ok)
    throw new Error('M10 发布就绪报告缺失或校验失败，拒绝封存');
  const evidence = [];
  evidence.push({ chain: 'M10-release', digest: releaseReport.releaseDigest, status: releaseReport.status });

  const releaseEvidence = new Map((releaseReport.evidence || []).map(e => [e.chain, e]));
  const checkReport = (chain, report, verify, digestKey) => {
    if (!report) return;
    const v = verify(report);
    if (!v.ok) throw new Error(chain + ' 报告校验失败: ' + v.reason);
    const rec = releaseEvidence.get(chain);
    if (rec && rec.digest !== report[digestKey])
      throw new Error(chain + ' 与 M10 发布报告内记录不一致，拒绝拼装封条');
    evidence.push({ chain, digest: report[digestKey], status: report.status });
  };
  checkReport('M11-merge', mergeReport, verifyMergeReport, 'mergeDigest');
  checkReport('M9-collab', collabReport, verifyAuditReport, 'auditDigest');
  checkReport('M8-contract', contractReport, verifyContractReport, 'reportDigest');

  if (snapshot) {
    if (!campaign) throw new Error('封存快照必须同时提供 campaign 基线');
    const v = verifyProtocolSnapshot(snapshot, campaign, snapshotMode);
    if (!v.ok) throw new Error('M6 快照校验失败: ' + v.reason);
    evidence.push({ chain: 'M6-snapshot', digest: snapshot.checksum, status: 'PASS' });
  }

  let manifestDigest = null, manifestCount = 0;
  if (fileManifest) {
    if (typeof fileManifest !== 'object' || Array.isArray(fileManifest)) throw new Error('文件清单必须为对象');
    manifestCount = Object.keys(fileManifest).length;
    manifestDigest = digestOfManifest(fileManifest);
    evidence.push({ chain: 'FILE-manifest', digest: manifestDigest, status: 'PASS' });
  }

  evidence.sort((a, b) => a.chain < b.chain ? -1 : a.chain > b.chain ? 1 : 0);
  const hasFailure = evidence.some(e => e.status === 'BLOCK' || e.status === 'FAIL' ||
    e.status === 'FAIL_INTEGRITY' || e.status === 'FAIL_BOUNDARY');
  const collabAccepted = collabReport && collabReport.status === 'READY';
  const attestation = hasFailure || releaseReport.status === 'BLOCK' ? 'BLOCKED'
    : (releaseReport.status === 'RELEASE' && collabAccepted) ? 'ATTESTED' : 'HOLD_NOT_ATTESTED';

  const body = {
    version: SEAL_VERSION, status: 'SEALED', attestation,
    releaseDigest: releaseReport.releaseDigest, releaseStatus: releaseReport.status,
    evidenceDigest: digestOf(evidence), evidence,
    manifestDigest, manifestCount,
    remoteSha: remoteSha ? String(remoteSha).slice(0, 40) : null,
    note: String(note || '').slice(0, 200),
    blockerCount: (releaseReport.blockers || []).length,
    warningCount: (releaseReport.warnings || []).length
  };
  return { ...body, sealDigest: digestOf(body) };
}

/* 离线复验：只传封条时做自身校验；传入报告/清单时做全量重放比对，拦截「报告改了封条没改」 */
export function verifyReleaseSeal(seal, {
  releaseReport = null, mergeReport = null, collabReport = null, contractReport = null,
  snapshot = null, campaign = null, snapshotMode = 'campaign', fileManifest = null
} = {}) {
  if (!seal || typeof seal !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { sealDigest, ...body } = seal;
  if (digestOf(body) !== sealDigest) return { ok: false, reason: 'FAIL_SEAL_TAMPER' };
  if (body.version !== SEAL_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (digestOf(body.evidence) !== body.evidenceDigest) return { ok: false, reason: 'FAIL_EVIDENCE_DIGEST' };
  if (body.releaseStatus === 'RELEASE' && body.attestation === 'ATTESTED' && !body.evidence.some(e => e.chain === 'M9-collab' && e.status === 'READY'))
    return { ok: false, reason: 'FAKE_ATTESTATION' };

  const byChain = new Map(body.evidence.map(e => [e.chain, e]));
  const inputs = [
    ['M10-release', releaseReport, verifyReleaseReport, 'releaseDigest'],
    ['M11-merge', mergeReport, verifyMergeReport, 'mergeDigest'],
    ['M9-collab', collabReport, verifyAuditReport, 'auditDigest'],
    ['M8-contract', contractReport, verifyContractReport, 'reportDigest']
  ];
  let replayed = 0;
  for (const [chain, report, verify, digestKey] of inputs) {
    if (!report) continue;
    replayed++;
    const v = verify(report);
    if (!v.ok) return { ok: false, reason: 'FAIL_REPLAY_' + chain + ':' + v.reason };
    const rec = byChain.get(chain);
    if (!rec || rec.digest !== report[digestKey] || rec.status !== report.status)
      return { ok: false, reason: 'REPLAY_MISMATCH:' + chain };
  }
  if (snapshot) {
    replayed++;
    if (!campaign) return { ok: false, reason: 'CAMPAIGN_MISSING' };
    const v = verifyProtocolSnapshot(snapshot, campaign, snapshotMode);
    if (!v.ok) return { ok: false, reason: 'FAIL_REPLAY_M6:' + v.reason };
    const rec = byChain.get('M6-snapshot');
    if (!rec || rec.digest !== snapshot.checksum) return { ok: false, reason: 'REPLAY_MISMATCH:M6-snapshot' };
  }
  if (fileManifest) {
    replayed++;
    const rec = byChain.get('FILE-manifest');
    if (!rec || rec.digest !== digestOfManifest(fileManifest)) return { ok: false, reason: 'REPLAY_MISMATCH:FILE-manifest' };
  }
  return { ok: true, reason: null, replay: replayed ? 'FULL' : 'SELF_ONLY', replayed };
}

export function renderSealMarkdown(seal) {
  const v = verifyReleaseSeal(seal);
  if (!v.ok) throw new Error('发布证据封条校验失败: ' + v.reason);
  const lines = [
    '# LOOM-0 M12 · 双端发布证据封存',
    '',
    '- 封存状态：**' + seal.status + '** ｜ 签发结论：**' + seal.attestation + '**',
    '- 封条摘要：`' + seal.sealDigest + '`',
    '- M10 发布结论：`' + seal.releaseStatus + '`（摘要 `' + seal.releaseDigest + '`）',
    '- 文件清单：' + seal.manifestCount + ' 项' + (seal.manifestDigest ? '（`' + seal.manifestDigest + '`）' : ''),
    '- 远端基线：`' + (seal.remoteSha || '-') + '`',
    '',
    '| 证据链 | 状态 | 摘要 |',
    '|---|---|---|'
  ];
  for (const e of seal.evidence) lines.push(`| ${e.chain} | ${e.status} | ${e.digest || '-'} |`);
  lines.push('', '## 说明');
  lines.push(seal.attestation === 'ATTESTED'
    ? '- 全链复核通过，协作回执已全部签收。'
    : '- 未签发发布证明：协作未全部签收或存在阻断，封条仅作为交接证据，不代表可发布。');
  if (seal.note) lines.push('- 备注：' + seal.note);
  return lines.join('\n') + '\n';
}
