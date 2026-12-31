/* LOOM-0 · M17 发布后持续验收与线上只读取证巡检
 * 在 M16 正式发布包基础上，把后续每一轮线上只读探测、协作回执链、角色表摘要与缺陷清单
 * 对照发布基线逐项复验，拦截「发布后线上漂移 / 回执链断裂 / 未签发能力变更 / 未闭环阻断缺陷」。
 * 红线：纯函数、确定性、不读写文件、不发起网络请求、不输出凭据；
 *       任何与发布基线不一致的线上状态一律显式阻断，绝不把漂移态包装成健康态。
 */
import { hash128 } from './fingerprint.js';
import { verifyPublishBundle } from './releasePublish.js';
import { verifyReceiptChain } from './collab.js';
import { verifyDriftReport } from './collabDrift.js';

export const WATCH_VERSION = 'loom0-post-release-watch-1.0.0';

const SECRET_RE = /(Bearer\s+[A-Za-z0-9._-]+|"apiKey"\s*:|"authorization"\s*:|"accessToken"\s*:|NOVA_LLM_API_KEY\s*=\s*\S+)/i;
const ACTORS = new Set(['A', 'B']);
const REPORTERS = new Set(['A', 'B', 'C', 'D', 'E', 'F']);

function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join('}');
}

export function digestOf(obj) {
  return hash128(WATCH_VERSION + '|' + stable(obj));
}

function probeView(p) {
  if (!p || typeof p !== 'object') return null;
  const vs = p.verifySnapshot || null;
  const parity = p.parity || null;
  return {
    apiVersion: p.apiVersion == null ? null : String(p.apiVersion),
    healthOk: p.healthOk === true,
    storeOk: p.storeOk === true,
    capabilities: Array.isArray(p.capabilities) ? p.capabilities.map(String).sort() : [],
    realLLM: p.realLLM === true,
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

function hasSecret(obj) {
  return SECRET_RE.test(JSON.stringify(obj || {}));
}

/* 组装一次发布后巡检报告；publishBundle 缺失或篡改直接拒绝 */
export function createPostReleaseWatch({
  publishBundle = null, liveProbe = null, baselineProbe = null,
  receiptChain = null, boardDigest = null, baselineReceiptTip = null, rolesDigest = null,
  baselineRolesDigest = null, issues = [], driftReport = null,
  observedAt = null, note = ''
} = {}) {
  const inputs = {
    publishBundle, liveProbe, baselineProbe, receiptChain, boardDigest, baselineReceiptTip,
    rolesDigest, baselineRolesDigest, issues, driftReport, note
  };
  if (hasSecret(inputs)) throw new Error('CREDENTIAL_LEAK: 拒绝组装含凭据的巡检报告');
  if (!publishBundle || !verifyPublishBundle(publishBundle).ok)
    throw new Error('M16 正式发布包缺失或校验失败，拒绝发布后巡检');
  if (publishBundle.status === 'BLOCK')
    throw new Error('M16 发布包处于 BLOCK 态，不得执行健康巡检');
  if (!Array.isArray(issues)) throw new Error('缺陷清单必须为数组');

  const checks = [], blockers = [], warnings = [];
  const add = (id, label, ok, detail) => checks.push({ id, label, ok, detail: String(detail || '') });
  const block = code => { if (!blockers.includes(code)) blockers.push(code); };
  const warn = code => { if (!warnings.includes(code)) warnings.push(code); };

  add('W01', 'M16 发布包签发链与摘要复验', true,
    `publishDigest=${publishBundle.publishDigest} status=${publishBundle.status}`);

  const probe = probeView(liveProbe);
  const base = probeView(baselineProbe);
  if (!probe) {
    add('W02', '线上只读探测存在且健康', false, 'LIVE_PROBE_MISSING');
    block('LIVE_PROBE_MISSING');
  } else {
    const healthy = probe.healthOk && probe.storeOk;
    add('W02', '线上只读探测存在且健康', healthy,
      `apiVersion=${probe.apiVersion} healthOk=${probe.healthOk} storeOk=${probe.storeOk}`);
    if (!probe.healthOk) block('LIVE_HEALTH_FAIL');
    if (!probe.storeOk) block('LIVE_STORE_FAIL');

    const versionOk = Boolean(probe.apiVersion) && probe.apiVersion === publishBundle.liveApiVersion &&
      (!base || probe.apiVersion === base.apiVersion);
    add('W03', '线上契约版本与发布基线一致', versionOk,
      `live=${probe.apiVersion} published=${publishBundle.liveApiVersion} baseline=${base ? base.apiVersion : '-'}`);
    if (!versionOk) block('LIVE_VERSION_DRIFT');

    const vs = probe.verifySnapshot;
    const checksumOk = Boolean(vs && vs.ok && publishBundle.snapshotChecksum &&
      vs.checksum === publishBundle.snapshotChecksum && (!base || !base.verifySnapshot || vs.checksum === base.verifySnapshot.checksum));
    add('W04', '线上快照校验和与条数一致', checksumOk,
      vs ? `checksum=${vs.checksum} boardRows=${vs.boardRows} communityRecords=${vs.communityRecords}` : 'verifySnapshot=missing');
    if (!checksumOk) block('LIVE_SNAPSHOT_CHECKSUM_DRIFT');
    if (base && base.verifySnapshot && vs &&
      (vs.boardRows !== base.verifySnapshot.boardRows || vs.communityRecords !== base.verifySnapshot.communityRecords))
      block('LIVE_SNAPSHOT_COUNT_DRIFT');

    const parityOk = Boolean(probe.parity && probe.parity.ok && probe.parity.verify &&
      (!probe.parity.status || probe.parity.status === 'PASS'));
    add('W05', '线上 parity 只读复验通过', parityOk,
      probe.parity ? `status=${probe.parity.status} verify=${probe.parity.verify}` : 'parity=missing');
    if (!parityOk) block('LIVE_PARITY_FAIL');

    const baselineCaps = base ? base.capabilities : [];
    const capsSame = !base || probe.capabilities.join('|') === baselineCaps.join('|');
    const realLlmOk = !probe.realLLM || probe.capabilities.includes('pinned-llm-judge');
    add('W06', '线上能力清单与真实 LLM 声明一致', capsSame && realLlmOk,
      `capabilities=${probe.capabilities.join(',') || '-'} realLLM=${probe.realLLM}`);
    if (!capsSame) block('LIVE_CAPABILITY_DRIFT');
    if (!realLlmOk) block('LIVE_FAKE_REAL_LLM');
  }

  let chainTip = null;
  let chainOk = false;
  if (receiptChain !== null) {
    const bd = boardDigest || (Array.isArray(receiptChain) && receiptChain[0] && receiptChain[0].boardDigest);
    const v = verifyReceiptChain(receiptChain, bd);
    const actorsOk = Array.isArray(receiptChain) && receiptChain.every(r => r && ACTORS.has(r.actor));
    chainOk = v.ok && actorsOk;
    chainTip = Array.isArray(receiptChain) && receiptChain.length ? receiptChain[receiptChain.length - 1].hash : null;
    add('W07', '协作回执链完整且无代签', chainOk,
      `count=${Array.isArray(receiptChain) ? receiptChain.length : 0} tip=${chainTip || '-'} verify=${v.ok} actors=${actorsOk}`);
    if (!chainOk) block('RECEIPT_CHAIN_INVALID');
    if (baselineReceiptTip && chainTip !== baselineReceiptTip) block('RECEIPT_TIP_DRIFT');
  }

  const rolesOk = typeof rolesDigest === 'string' && rolesDigest.length >= 8 &&
    (!baselineRolesDigest || rolesDigest === baselineRolesDigest);
  add('W08', '角色表摘要与发布基线一致', rolesOk,
    `rolesDigest=${rolesDigest || '-'} baseline=${baselineRolesDigest || '-'}`);
  if (!rolesOk) block('ROLES_DIGEST_DRIFT');

  let openBlockIssues = 0;
  let unknownReporters = 0;
  for (const it of issues) {
    if (!it || typeof it !== 'object') { block('ISSUES_INVALID'); continue; }
    if (!REPORTERS.has(it.reporter)) unknownReporters++;
    if (it.severity === 'block' && it.status !== 'closed' && it.status !== 'resolved') {
      openBlockIssues++;
      block('OPEN_BLOCK_ISSUE:' + String(it.id || 'unknown'));
    }
  }
  add('W09', '缺陷清单结构与阻断项闭环', openBlockIssues === 0 && unknownReporters === 0,
    `issues=${issues.length} openBlock=${openBlockIssues} unknownReporter=${unknownReporters}`);
  if (unknownReporters > 0) warn('UNKNOWN_ISSUE_REPORTER');

  if (driftReport !== null) {
    const v = verifyDriftReport(driftReport);
    add('W10', 'M13 协作漂移报告复验', v.ok && driftReport.status !== 'DRIFT_BLOCK',
      `status=${driftReport && driftReport.status} verify=${v.ok}`);
    if (!v.ok) block('DRIFT_REPORT_INVALID:' + v.reason);
    else if (driftReport.status === 'DRIFT_BLOCK') block('DRIFT_BLOCK');
    else if (driftReport.status === 'STALE') warn('DRIFT_STALE');
  }

  const status = blockers.length ? 'DRIFT_BLOCK' : warnings.length ? 'WATCH_WITH_WARNINGS' : 'HEALTHY';
  const body = {
    version: WATCH_VERSION, status,
    publishDigest: publishBundle.publishDigest,
    publishStatus: publishBundle.status,
    liveProbeDigest: probe ? digestOf(probe) : null,
    baselineProbeDigest: base ? digestOf(base) : null,
    receiptTip: chainTip,
    receiptChainVerified: receiptChain === null ? null : chainOk,
    rolesDigest: rolesDigest || null,
    issueCount: issues.length,
    openBlockIssues,
    checks, blockers, warnings,
    observedAt: observedAt == null ? null : String(observedAt),
    note: String(note || '').slice(0, 200)
  };
  return { ...body, watchDigest: digestOf(body) };
}

/* 离线复验：自身摘要 + 伪造健康态拦截 + 可选全量重放 */
export function verifyPostReleaseWatch(report, opts = {}) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'FAIL_INPUT' };
  if (hasSecret(report)) return { ok: false, reason: 'CREDENTIAL_LEAK' };
  const { watchDigest, ...body } = report;
  if (digestOf(body) !== watchDigest) return { ok: false, reason: 'FAIL_WATCH_TAMPER' };
  if (body.version !== WATCH_VERSION) return { ok: false, reason: 'VERSION_MISMATCH' };
  if (body.status === 'HEALTHY' && body.blockers.length) return { ok: false, reason: 'FAKE_HEALTHY' };
  if (body.status === 'DRIFT_BLOCK' && !body.blockers.length) return { ok: false, reason: 'FAKE_DRIFT_BLOCK' };
  if (opts.publishBundle && body.publishDigest !== opts.publishBundle.publishDigest)
    return { ok: false, reason: 'REPLAY_MISMATCH:M16-publish' };
  let replayed = 0;
  if (Object.keys(opts).length) {
    const rebuilt = createPostReleaseWatch(opts);
    replayed++;
    if (rebuilt.watchDigest !== watchDigest) return { ok: false, reason: 'REPLAY_MISMATCH:WATCH' };
  }
  return { ok: true, reason: null, replay: replayed ? 'FULL' : 'SELF_ONLY', replayed };
}

export function renderPostReleaseWatchMarkdown(report) {
  const v = verifyPostReleaseWatch(report);
  if (!v.ok) throw new Error('发布后巡检报告校验失败: ' + v.reason);
  const lines = [
    '# LOOM-0 M17 · 发布后持续验收巡检',
    '',
    '- 巡检结论：**' + report.status + '** ｜ 巡检摘要：`' + report.watchDigest + '`',
    '- M16 发布包：`' + report.publishDigest + '`（' + report.publishStatus + '）',
    '- 线上探测摘要：`' + (report.liveProbeDigest || '-') + '` ｜ 回执末端：`' + (report.receiptTip || '-') + '`',
    '- 角色表摘要：`' + (report.rolesDigest || '-') + '` ｜ 缺陷数：' + report.issueCount,
    '',
    '| 核验项 | 结果 | 详情 |',
    '|---|---|---|'
  ];
  for (const c of report.checks)
    lines.push('| ' + c.id + ' ' + c.label + ' | ' + (c.ok ? 'PASS' : 'FAIL') + ' | ' + c.detail.replace(/\|/g, '\\|') + ' |');
  if (report.blockers.length) {
    lines.push('', '## 阻断项', '');
    for (const b of report.blockers) lines.push('- ' + b);
  }
  if (report.warnings.length) {
    lines.push('', '## 告警', '');
    for (const w of report.warnings) lines.push('- ' + w);
  }
  if (report.note) lines.push('', '备注：' + report.note);
  return lines.join('\n') + '\n';
}
