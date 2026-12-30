/* NOVA M5 · 人工标注盲测包、双人共识/仲裁与可审计标注链
 * 纯离线、确定性、零 fetch；原始标注永不覆盖，分歧必须显式仲裁并引用双方记录哈希。
 */
import { hash128 } from './hash.js';
import { canonicalStringify } from './card.js';
import { redact, assertNoSecrets } from './privacy.js';

export const ANNOTATION_VERSION = 'nova-annotation-1.0.0';
export const LABELS = Object.freeze({ FAIL: 0, PASS: 1 });
const ANNOTATORS = new Set(['annotator-a', 'annotator-b', 'arbiter']);

function cleanId(s, what) {
  const v = String(s == null ? '' : s).trim();
  if (!v || v.length > 64 || /[\u0000-\u001f\u007f]/.test(v)) throw new Error(`${what} 非法`);
  return v;
}

/* 盲测包：不含金标、不含代理分数，文本与上下文均先脱敏 */
export function buildAnnotationPacket({ caseId, text, context = {} }) {
  const cid = cleanId(caseId, 'caseId');
  const raw = String(text == null ? '' : text);
  assertNoSecrets(raw);
  const { text: safeText } = redact(raw);
  const ctxRaw = canonicalStringify(context);
  assertNoSecrets(ctxRaw);
  const { text: safeCtx } = redact(ctxRaw);
  let safeContext;
  try { safeContext = JSON.parse(safeCtx); } catch { safeContext = {}; }
  const body = canonicalStringify({ v: ANNOTATION_VERSION, caseId: cid, text: safeText, context: safeContext });
  return {
    packetId: hash128(body), caseId: cid, text: safeText,
    context: safeContext, body, blind: true, realLLM: false
  };
}

export function assertPacketIntegrity(packet) {
  const rebuilt = buildAnnotationPacket(packet);
  if (rebuilt.packetId !== packet.packetId) throw new Error('标注包指纹不匹配（内容被篡改）');
  return true;
}

function checkLabel(label) {
  if (label !== LABELS.PASS && label !== LABELS.FAIL) throw new Error('标注标签只能为 0(FAIL) 或 1(PASS)');
  return label;
}

/* 可审计标注链：每条记录折叠 (seq, prev, payload)，任意篡改/重排/删除均被检出 */
export function createAnnotationLog() {
  const records = [];
  let prev = hash128('ANNOTATION_INIT|' + ANNOTATION_VERSION);
  return {
    append(packet, { annotator, label, note = '', role = 'annotator', references = [] }) {
      assertPacketIntegrity(packet);
      const who = cleanId(annotator, 'annotator');
      if (!ANNOTATORS.has(who)) throw new Error('未知标注者身份');
      const value = checkLabel(label);
      if (role !== 'annotator' && role !== 'arbiter') throw new Error('未知记录角色');
      const rawNote = String(note == null ? '' : note);
      assertNoSecrets(rawNote);
      const { text: safeNote } = redact(rawNote);
      const refs = Array.isArray(references) ? references.map(r => cleanId(r, 'reference')) : [];
      if (role === 'arbiter') {
        const existing = new Set(records.filter(r => r.packetId === packet.packetId).map(r => r.hash));
        if (refs.length !== 2 || refs.some(r => !existing.has(r)) || new Set(refs).size !== 2)
          throw new Error('仲裁记录必须引用同一盲测包下两条不同的原始标注');
      } else if (refs.length) {
        throw new Error('普通标注不得携带仲裁引用');
      }
      const seq = records.length + 1;
      const payload = {
        seq, prev, packetId: packet.packetId, caseId: packet.caseId,
        annotator: who, role, label: value, note: safeNote, references: refs
      };
      const hash = hash128(canonicalStringify(payload));
      const rec = { ...payload, hash };
      records.push(rec);
      prev = hash;
      return rec;
    },
    records: () => records.map(r => ({ ...r, references: r.references.slice() })),
    tip: () => prev,
    verify: () => verifyAnnotationLog(records)
  };
}

export function verifyAnnotationLog(records) {
  let prev = hash128('ANNOTATION_INIT|' + ANNOTATION_VERSION);
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const { hash, ...payload } = r;
    if (r.seq !== i + 1 || r.prev !== prev) return { ok: false, at: i, reason: '序号或前序链不匹配' };
    if (hash128(canonicalStringify(payload)) !== hash) return { ok: false, at: i, reason: '记录哈希不匹配' };
    if (r.annotator === 'arbiter' && (!Array.isArray(r.references) || r.references.length !== 2))
      return { ok: false, at: i, reason: '仲裁记录缺少双引用' };
    prev = hash;
  }
  return { ok: true, count: records.length, tip: prev };
}

/* 双人共识：一致即 CONSENSUS；分歧保留双方原始值进入 DISPUTED，仲裁后 ARBITRATED */
export function reconcile(packet, records) {
  assertPacketIntegrity(packet);
  const chain = verifyAnnotationLog(records);
  if (!chain.ok) throw new Error('标注链校验失败：' + chain.reason);
  const own = records.filter(r => r.packetId === packet.packetId);
  const pair = own.filter(r => r.role === 'annotator').slice(0, 2);
  if (pair.length < 2 || new Set(pair.map(r => r.annotator)).size < 2)
    return { status: 'INSUFFICIENT', consensus: null, original: pair.map(r => r.label) };
  const [a, b] = pair;
  const original = [a.label, b.label];
  const basis = [a.hash, b.hash];
  if (a.label === b.label)
    return { status: 'CONSENSUS', consensus: a.label, disputed: false, original, basis };
  const arb = own.find(r => r.role === 'arbiter' &&
    r.references.includes(a.hash) && r.references.includes(b.hash));
  if (arb)
    return { status: 'ARBITRATED', consensus: arb.label, disputed: true, original, basis: [...basis, arb.hash] };
  return { status: 'DISPUTED', consensus: null, disputed: true, original, basis };
}
