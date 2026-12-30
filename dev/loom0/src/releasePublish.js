/* LOOM-0 · M16 正式发布包与线上只读复验绑定
 * 在 M12 封条 ATTESTED、M10 发布 RELEASE、M9 回执 READY 之后，把发布证明与线上只读探测
 * （health / store / verify-snapshot / parity / 能力标志）绑定成可离线复验的发布包。
 * 红线：纯函数、确定性、不读写文件、不发起网络请求；任一探测与契约/快照/能力清单不一致即阻断发布，
 *       绝不把未签发态或线上漂移态包装成已发布。
 */
import { hash128 } from './fingerprint.js';
import { verifyReleaseSeal, digestOfManifest } from './releaseSeal.js';
import { verifyReleaseReport } from './releaseGate.js';
import { verifyAuditReport } from './collab.js';
import { verifyContractReport } from './contract.js';
import { verifyCapabilityLedgerReport } from './capabilityLedger.js';

export const PUBLISH_VERSION = 'loom0-release-publish-1.0.0';

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(PUBLISH_VERSION + '|' + stable(obj));
}

function probeView(probe) {
  if (!probe || typeof probe !== 'object') return null;
  const vs = probe.verifySnapshot || null;
  const parity = probe.parity || null;
  return {
    apiVersion: probe.apiVersion == null ? null : String(probe.apiVersion),
    healthOk: probe.healthOk === true,
    storeOk: probe.storeOk === true,
    capabilities: Array.isArray(probe.capabilities) ? probe.capabilities.map(String).sort() : [],
    realLLM: probe.realLLM === true,
    verifySnapshot: vs ? {
      ok: vs.ok === true,
      boardRows: Number(vs.boardRows || 0),
      communityRecords: Number(vs.communityRecords || 0),
      checksum: vs.checksum == null ? null : String(vs.checksum)
    } : null,
    parity: parity ? {
      ok: parity.ok === true,
      status: parity.status == null ? null : String(parity.status),
      verify: parity.verify === true
    } : null
  };
}

/* 生成正式发布包：逐条复核签发链与线上只读探测，不满足条件一律 BLOCK */
export function createPublishBundle({
  seal = null, releaseReport = null, collabReport = null, contractReport = null,
  ledgerReport = null, snapshot = null, liveProbe = null, fileManifest = null,
  remoteSha = null, publishedAt = null, note = ''
} = {}) {
  const blockers = [], warnings = [];
  if (!seal || !verifyReleaseSeal(seal).ok) throw new Error('M12 发布证据封条缺失或校验失败，拒绝组装发布包');
  if (!releaseReport || !verifyReleaseReport(releaseReport).ok) throw new Error('M10 发布就绪报告缺失或校验失败');
  if (!collabReport || !verifyAuditReport(collabReport).ok) throw new Error('M9 协作报告缺失或校验失败');
  if (!contractReport || !verifyContractReport(contractReport).ok) throw new Error('M8 契约报告缺失或校验失败');

  if (seal.releaseDigest !== releaseReport.releaseDigest)
    throw new Error('封条与 M10 发布报告摘要不一致，拒绝拼装');
  const collabEvidence = (seal.evidence || []).find(e => e.chain === 'M9-collab');
  if (collabEvidence && collabEvidence.digest !== collabReport.auditDigest)
    throw new Error('封条与 M9 协作报告摘要不一致，拒绝拼装');
  const contractEvidence = (seal.evidence || []).find(e => e.chain === 'M8-contract');
  if (contractEvidence && contractEvidence.digest !== contractReport.reportDigest)
    throw new Error('封条与 M8 契约报告摘要不一致，拒绝拼装');

  if (seal.attestation !== 'ATTESTED' || releaseReport.status !== 'RELEASE' || collabReport.status !== 'READY')
    blockers.push('NOT_ATTESTED');
  if (contractReport.status !== 'PASS') blockers.push('CONTRACT_NOT_PASS:' + contractReport.status);

  let ledgerDigest = null;
  if (ledgerReport) {
    const v = verifyCapabilityLedgerReport(ledgerReport);
    if (!v.ok) blockers.push('LEDGER_INVALID:' + v.reason);
    else {
      ledgerDigest = ledgerReport.ledgerDigest;
      if (ledgerReport.status !== 'IN_SYNC') blockers.push('LEDGER_NOT_IN_SYNC:' + ledgerReport.status);
    }
  }

  const probe = probeView(liveProbe);
  if (!probe) blockers.push('LIVE_PROBE_MISSING');
  else {
    const expectedVersion = contractReport.expected ? contractReport.expected.apiVersion : null;
    const observedVersion = contractReport.observed ? contractReport.observed.apiVersion : null;
    if (!expectedVersion || probe.apiVersion !== expectedVersion)
      blockers.push('LIVE_VERSION_DRIFT:' + probe.apiVersion + '!=' + expectedVersion);
    if (observedVersion && probe.apiVersion !== observedVersion)
      blockers.push('LIVE_SOURCE_VERSION_DRIFT:' + probe.apiVersion + '!=' + observedVersion);
    if (!probe.healthOk) blockers.push('LIVE_HEALTH_FAIL');
    if (!probe.storeOk) blockers.push('LIVE_STORE_FAIL');
    if (probe.realLLM && !probe.capabilities.includes('pinned-llm-judge'))
      blockers.push('LIVE_FAKE_REAL_LLM');
    if (ledgerReport && ledgerReport.status === 'IN_SYNC') {
      for (const cap of ledgerReport.items || []) {
        if (cap.realLLM === true && !probe.capabilities.includes('pinned-llm-judge'))
          blockers.push('LIVE_CAPABILITY_MISSING:' + cap.id);
      }
    }
    if (!probe.verifySnapshot || !probe.verifySnapshot.ok) blockers.push('LIVE_SNAPSHOT_VERIFY_MISSING');
    else {
      const vs = probe.verifySnapshot;
      if (snapshot && vs.checksum !== snapshot.checksum)
        blockers.push('LIVE_SNAPSHOT_CHECKSUM_DRIFT:' + vs.checksum + '!=' + snapshot.checksum);
      if (snapshot && (vs.boardRows !== snapshot.boardRows.length || vs.communityRecords !== snapshot.communityRecords.length))
        blockers.push('LIVE_SNAPSHOT_COUNT_DRIFT');
    }
    if (!probe.parity || !probe.parity.ok || !probe.parity.verify)
      blockers.push('LIVE_PARITY_FAIL');
    else if (probe.parity.status && probe.parity.status !== 'PASS')
      blockers.push('LIVE_PARITY_STATUS:' + probe.parity.status);
  }

  let manifestDigest = null, manifestCount = 0;
  if (fileManifest) {
    if (typeof fileManifest !== 'object' || Array.isArray(fileManifest)) throw new Error('文件清单必须为对象');
    manifestCount = Object.keys(fileManifest).length;
    manifestDigest = digestOfManifest(fileManifest);
    const sealManifest = (seal.evidence || []).find(e => e.chain === 'FILE-manifest');
    if (sealManifest && sealManifest.digest !== manifestDigest)
      blockers.push('MANIFEST_DRIFT_FROM_SEAL');
  } else if (seal.manifestDigest) {
    warnings.push('MANIFEST_NOT_BOUND');
  }

  const status = blockers.length ? 'BLOCK' : warnings.length ? 'PUBLISHED_WITH_WARNINGS' : 'PUBLISHED';
  const body = {
    version: PUBLISH_VERSION, status,
    sealDigest: seal.sealDigest, sealAttestation: seal.attestation,
    releaseDigest: releaseReport.releaseDigest, releaseStatus: releaseReport.status,
    collabDigest: collabReport.auditDigest, contractDigest: contractReport.reportDigest,
    ledgerDigest, snapshotChecksum: snapshot ? snapshot.checksum : null,
    liveProbeDigest: probe ? digestOf(probe) : null,
    liveApiVersion: probe ? probe.apiVersion : null,
    manifestDigest, manifestCount,
    remoteSha: remoteSha ? String(remoteSha).slice(0, 40) : seal.remoteSha,
    publishedAt: publishedAt == null ? null : String(publishedAt),
    note: String(note || '').slice(0, 200),
    blockers, warnings
  };
  return { ...body, publishDigest: digestOf(body) };
}

/* 离线复验：自身校验 + 可选全量重放比对，拦截「包改了但签发链没改」 */
export function verifyPublishBundle(bundle, {
  seal = null, releaseReport = null, collabReport = null, contractReport = null,
  ledgerReport = null, snapshot = null, liveProbe = null, fileManifest = null
} = {}) {
  if (!bundle || typeof bundle !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  const { publishDigest, ...body } = bundle;
  if (digestOf(body) !== publishDigest) return { ok: false, reason: 'FAIL_PUBLISH_TAMPER' };
  if (body.version !== PUBLISH_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (body.status === 'PUBLISHED' && body.sealAttestation !== 'ATTESTED')
    return { ok: false, reason: 'FAKE_PUBLICATION' };
  if (body.status === 'PUBLISHED' && body.blockers.length)
    return { ok: false, reason: 'FAKE_PUBLICATION' };

  let replayed = 0;
  const match = (chain, got, want, label) => {
    if (got == null) return { ok: true };
    replayed++;
    if (got !== want) return { ok: false, reason: 'REPLAY_MISMATCH:' + (label || chain) };
    return { ok: true };
  };
  if (seal) {
    const v = verifyReleaseSeal(seal);
    if (!v.ok) return { ok: false, reason: 'FAIL_REPLAY_M12:' + v.reason };
    const m = match('M12-seal', body.sealDigest, seal.sealDigest);
    if (!m.ok) return m;
    if (body.sealAttestation !== seal.attestation) return { ok: false, reason: 'REPLAY_MISMATCH:M12-attestation' };
  }
  if (releaseReport) {
    const v = verifyReleaseReport(releaseReport);
    if (!v.ok) return { ok: false, reason: 'FAIL_REPLAY_M10:' + v.reason };
    const m = match('M10-release', body.releaseDigest, releaseReport.releaseDigest);
    if (!m.ok) return m;
  }
  if (collabReport) {
    const v = verifyAuditReport(collabReport);
    if (!v.ok) return { ok: false, reason: 'FAIL_REPLAY_M9:' + v.reason };
    const m = match('M9-collab', body.collabDigest, collabReport.auditDigest);
    if (!m.ok) return m;
  }
  if (contractReport) {
    const v = verifyContractReport(contractReport);
    if (!v.ok) return { ok: false, reason: 'FAIL_REPLAY_M8:' + v.reason };
    const m = match('M8-contract', body.contractDigest, contractReport.reportDigest);
    if (!m.ok) return m;
  }
  if (ledgerReport) {
    const v = verifyCapabilityLedgerReport(ledgerReport);
    if (!v.ok) return { ok: false, reason: 'FAIL_REPLAY_M15:' + v.reason };
    const m = match('M15-ledger', body.ledgerDigest, ledgerReport.ledgerDigest);
    if (!m.ok) return m;
  }
  if (snapshot) {
    replayed++;
    if (body.snapshotChecksum !== snapshot.checksum) return { ok: false, reason: 'REPLAY_MISMATCH:M6-snapshot' };
  }
  if (liveProbe) {
    replayed++;
    if (body.liveProbeDigest !== digestOf(probeView(liveProbe)))
      return { ok: false, reason: 'REPLAY_MISMATCH:LIVE-probe' };
  }
  if (fileManifest) {
    replayed++;
    if (body.manifestDigest !== digestOfManifest(fileManifest))
      return { ok: false, reason: 'REPLAY_MISMATCH:FILE-manifest' };
  }
  return { ok: true, reason: null, replay: replayed ? 'FULL' : 'SELF_ONLY', replayed };
}

export function renderPublishMarkdown(bundle) {
  const v = verifyPublishBundle(bundle);
  if (!v.ok) throw new Error('发布包校验失败: ' + v.reason);
  const lines = [
    '# LOOM-0 M16 · 正式发布包与线上只读复验',
    '',
    '- 发布结论：**' + bundle.status + '** ｜ 签发态：**' + bundle.sealAttestation + '**',
    '- 发布摘要：`' + bundle.publishDigest + '`',
    '- M12 封条：`' + bundle.sealDigest + '` ｜ M10 发布：`' + bundle.releaseDigest + '`',
    '- M9 协作：`' + bundle.collabDigest + '` ｜ M8 契约：`' + bundle.contractDigest + '`',
    '- 线上版本：' + (bundle.liveApiVersion || '-') + ' ｜ 快照校验和：`' + (bundle.snapshotChecksum || '-') + '`',
    '- 远端基线：`' + (bundle.remoteSha || '-') + '` ｜ 文件清单：' + bundle.manifestCount + ' 项',
    '',
    '| 核验项 | 结果 |',
    '|---|---|',
    '| 签发链（M12/M10/M9/M8） | ' + (bundle.sealAttestation === 'ATTESTED' ? 'PASS' : 'FAIL') + ' |',
    '| 线上只读探测与契约一致 | ' + (bundle.status === 'BLOCK' ? 'BLOCK' : 'PASS') + ' |',
    '| 能力清单同步（M15） | ' + (bundle.ledgerDigest ? 'PASS' : '未绑定') + ' |'
  ];
  if (bundle.blockers.length) {
    lines.push('', '## 阻断项', '');
    for (const b of bundle.blockers) lines.push('- ' + b);
  }
  if (bundle.warnings.length) {
    lines.push('', '## 告警', '');
    for (const w of bundle.warnings) lines.push('- ' + w);
  }
  if (bundle.note) lines.push('', '备注：' + bundle.note);
  return lines.join('\n') + '\n';
}
