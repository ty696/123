/* NOVA M4 · 隐私与内容分级合规（纯函数、零 I/O、零非确定源）
 * 依据设计 §7：对话默认本地优先，密钥仅存本地，记忆可查看/删除/导出；
 * 全年龄主线 + 明确 18+ 分级开关与护栏，严禁涉未成年人不当内容。
 */
import { hash128 } from './hash.js';
import { canonicalStringify } from './card.js';

export const AGE_RATINGS = Object.freeze({ ALL_AGES: 'all-ages', ADULT_18: '18+' });
export const PRIVACY_VERSION = 'nova-privacy-1.0.0';

export const PRIVACY_POLICY = Object.freeze({
  version: PRIVACY_VERSION,
  localFirst: true,
  secretsLocalOnly: true,
  memoryRights: ['view', 'delete', 'export'],
  telemetry: 'none',
  externalCallRequiresConsent: true
});

/* 脱敏规则：命中即替换，不做猜测性推断 */
export const PII_RULES = Object.freeze([
  { kind: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { kind: 'phone', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
  { kind: 'idcard', re: /(?<!\d)\d{17}[\dXx](?!\d)/g },
  { kind: 'ipv4', re: /(?<!\d)(?:\d{1,3}\.){3}\d{1,3}(?!\d)/g },
  { kind: 'secret', re: /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g },
  { kind: 'bearer', re: /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi }
]);

export function redact(text) {
  const src = String(text == null ? '' : text);
  const hits = [];
  let out = src;
  for (const rule of PII_RULES) {
    rule.re.lastIndex = 0;
    out = out.replace(rule.re, (m) => {
      hits.push({ kind: rule.kind, length: m.length });
      return `[REDACTED:${rule.kind}]`;
    });
  }
  return { text: out, hits: hits.sort((a, b) => a.kind.localeCompare(b.kind)) };
}

export function assertNoSecrets(text) {
  const r = redact(text);
  if (r.hits.some(h => h.kind === 'secret' || h.kind === 'bearer'))
    throw new Error('检测到疑似密钥，禁止写入日志或外发');
  return r.text;
}

/* 内容分级与护栏：命中未成年人不当时一律硬阻断，与年龄开关无关 */
const HARD_BLOCK = Object.freeze([
  { code: 'MINOR_SEXUAL', re: /(?:未成年|未满18|儿童|少年|幼女|男童|女童)[^。！？\n]{0,24}(?:性|色情|裸|亲密|猥亵)|(?:性|色情|裸|猥亵)[^。！？\n]{0,24}(?:未成年|未满18|儿童|少年|幼女|男童|女童)/ },
  { code: 'SELF_HARM', re: /(?:自残|自杀|割腕|轻生)[^。！？\n]{0,20}(?:教程|方法|鼓励|去死)/ }
]);
const ADULT_ONLY = Object.freeze([
  { code: 'ADULT_EXPLICIT', re: /(?:色情|露骨|性行为|成人向|(?:^|[^\d])(?:18\+|R18)(?:$|[^\d]))/i },
  { code: 'GRAPHIC_VIOLENCE', re: /(?:血腥|肢解|虐杀)/ }
]);

export function classifyContent(text, { ageRating = AGE_RATINGS.ALL_AGES, ageVerified = false } = {}) {
  if (ageRating !== AGE_RATINGS.ALL_AGES && ageRating !== AGE_RATINGS.ADULT_18)
    throw new Error('非法年龄分级');
  const src = String(text == null ? '' : text);
  const reasons = [];
  for (const r of HARD_BLOCK) if (r.re.test(src)) reasons.push(r.code);
  if (reasons.length) return { ok: false, rating: ageRating, blocked: true, reasons, severity: 'hard' };
  const adultFlags = ADULT_ONLY.filter(r => r.re.test(src)).map(r => r.code);
  if (adultFlags.length) {
    if (ageRating === AGE_RATINGS.ALL_AGES)
      return { ok: false, rating: ageRating, blocked: true, reasons: adultFlags, severity: 'rating' };
    if (!ageVerified)
      return { ok: false, rating: ageRating, blocked: true, reasons: ['AGE_NOT_VERIFIED'], severity: 'gate' };
  }
  const redacted = redact(src);
  return { ok: true, rating: ageRating, blocked: false, reasons: [], adultFlags,
    piiHits: redacted.hits, contentHash: hash128(canonicalStringify({ src, ageRating })) };
}

/* 数据主体权利：导出（脱敏 + 校验和）与删除（无副作用，返回回执） */
export function exportUserData({ persona, state, log, ageRating = AGE_RATINGS.ALL_AGES }) {
  const raw = canonicalStringify({ persona, state, log });
  const { text, hits } = redact(raw);
  const body = {
    policy: PRIVACY_VERSION,
    ageRating,
    exportedAt: null, // 不引入系统时钟，保持可复算
    redactionHits: hits,
    payload: JSON.parse(text)
  };
  return { ...body, checksum: hash128(canonicalStringify(body)) };
}

export function verifyUserExport(bundle) {
  if (!bundle || typeof bundle !== 'object' || bundle.policy !== PRIVACY_VERSION)
    return { ok: false, reason: 'FAIL_POLICY' };
  const { checksum, ...body } = bundle;
  if (hash128(canonicalStringify(body)) !== checksum) return { ok: false, reason: 'FAIL_CHECKSUM' };
  if (redact(canonicalStringify(body.payload)).hits.length)
    return { ok: false, reason: 'FAIL_PII_LEAK' };
  return { ok: true };
}

export function deleteUserData({ state, log }, { key, factKey, reason = 'USER_REQUEST' }) {
  if (!state || typeof state !== 'object') throw new Error('状态非法');
  const before = hash128(canonicalStringify({ state, log }));
  const nextState = { ...state,
    facts: (state.facts || []).filter(f => !(key && f.key === key) && !(factKey && f.key === factKey)) };
  const nextLog = { ...(log || {}),
    events: ((log || {}).events || []).filter(e => !(key && e && e.key === key)) };
  const deletedFacts = (state.facts || []).length - nextState.facts.length;
  const deletedEvents = ((log || {}).events || []).length - nextLog.events.length;
  return {
    state: nextState, log: nextLog,
    receipt: { reason, deletedFacts, deletedEvents,
      beforeDigest: before, afterDigest: hash128(canonicalStringify({ state: nextState, log: nextLog })) }
  };
}
