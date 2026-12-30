/* LOOM-0 M2 · 关卡编辑器与分享码（UGC 关卡天然可解：由参考解正向构造目标态）
 * 分享码 = base64url(stablePayload) + '.' + hash12；解码时校验哈希、重建下界并复核目标态
 */
import { StabilizerTableau } from './tableau.js';
import { hash128, RULE_VERSION } from './fingerprint.js';
import { gateMetrics } from './solver.js';
import { lowerBound, verifyLowerBound } from './invariant.js';
import { levelHash, validateLevel } from './level.js';

export const SHARE_VERSION = 1;

function compactInstrs(instrs) {
  return instrs.map(i => i.g === 'CNOT' ? `C:${i.c}:${i.t}` : `${i.g}:${i.q}`);
}
function expandInstrs(compact) {
  return compact.map(s => {
    const p = String(s).split(':');
    if (p[0] === 'C' && p.length === 3) return { g: 'CNOT', c: +p[1], t: +p[2] };
    if (['H', 'S', 'SDG'].includes(p[0]) && p.length === 2) return { g: p[0], q: +p[1] };
    throw new Error('非法压缩门: ' + s);
  });
}

function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

function toB64Url(str) {
  const b = typeof Buffer !== 'undefined' ? Buffer.from(str, 'utf8') : null;
  if (b) return b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const c of bytes) bin += String.fromCharCode(c);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64Url(s) {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const b = typeof Buffer !== 'undefined' ? Buffer.from(pad, 'base64') : null;
  if (b) return b.toString('utf8');
  const bin = atob(pad);
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function buildCore(level) {
  return {
    v: SHARE_VERSION,
    rv: RULE_VERSION,
    name: level.name || 'UGC 关卡',
    n: level.n,
    seed: String(level.seed),
    gateSet: [...level.gateSet].sort(),
    budget: {
      maxGates: level.budget.maxGates,
      coherence: level.budget.coherence,
      maxDepth: level.budget.maxDepth
    },
    ref: compactInstrs(level.proof.reference.instrs)
  };
}

export function createCustomLevel({ n, gateSet, referenceInstrs, slack = {}, name = '自定义关卡', seed = '1' }) {
  const tab = new StabilizerTableau(n);
  for (const i of referenceInstrs) tab.apply(i);
  const targetKey = tab.canonicalKey();
  const m = gateMetrics(referenceInstrs, n);
  const cert = lowerBound(tab, n);
  const level = {
    schemaVersion: 1,
    id: 'ugc-' + hash128(targetKey + n).slice(0, 10),
    name, tier: 'UGC', tierName: '玩家工坊', seed: String(seed), n,
    gateSet: [...gateSet].sort(),
    targetKey,
    budget: {
      maxGates: m.gates + (slack.gates ?? 0),
      coherence: m.coherence + (slack.coherence ?? 0),
      maxDepth: m.depth + (slack.depth ?? 0)
    },
    proof: {
      type: 'proven-lower-bound',
      analytic: cert,
      reference: { instrs: referenceInstrs.map(i => ({ ...i })), metrics: m }
    }
  };
  level.hash = levelHash(level);
  return level;
}

export function encodeLevelShare(level) {
  const body = stableStringify(buildCore(level));
  return toB64Url(body) + '.' + hash128(body).slice(0, 12);
}

export function decodeLevelShare(code) {
  const parts = String(code || '').trim().split('.');
  if (parts.length !== 2) throw new Error('分享码格式非法');
  const body = fromB64Url(parts[0]);
  if (hash128(body).slice(0, 12) !== parts[1]) throw new Error('分享码校验位不匹配（可能被篡改）');
  let inner;
  try { inner = JSON.parse(body); } catch (e) { throw new Error('分享码 JSON 解析失败'); }
  if (inner.v !== SHARE_VERSION) throw new Error('分享码版本不支持');
  if (inner.rv !== RULE_VERSION) throw new Error('规则版本不匹配');
  const instrs = expandInstrs(inner.ref);
  const m = gateMetrics(instrs, inner.n);
  const level = createCustomLevel({
    n: inner.n, gateSet: inner.gateSet, referenceInstrs: instrs,
    slack: {
      gates: inner.budget.maxGates - m.gates,
      coherence: inner.budget.coherence - m.coherence,
      depth: inner.budget.maxDepth - m.depth
    },
    name: inner.name, seed: inner.seed
  });
  if (level.budget.maxGates !== inner.budget.maxGates || level.budget.coherence !== inner.budget.coherence ||
      level.budget.maxDepth !== inner.budget.maxDepth) throw new Error('预算重构不一致');
  const v = validateLevel(level);
  if (!v.ok) throw new Error('解码关卡未通过校验: ' + v.errs.join(','));
  const lbOk = verifyLowerBound(level.proof.analytic, level.proof.reference.metrics);
  if (!lbOk.ok) throw new Error('下界证书复核失败: ' + lbOk.reason);
  return level;
}
