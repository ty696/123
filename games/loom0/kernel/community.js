/* LOOM-0 M4 · 社区关卡发布与浏览（基于 M2 分享码，做长度与结构校验）
 * 纪律：入库前必须解码复核分享码校验位、规则版本、关卡结构与下界证书；不触碰站点根文件。
 */
import { decodeLevelShare } from './editor.js';
import { levelHash } from './level.js';
import { hash128 } from './fingerprint.js';
import { stableStringify } from './daily.js';

export const COMMUNITY_VERSION = 1;
export const MAX_CODE_LENGTH = 2048;
const CODE_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_TEXT_RE = /^[^\u0000-\u001f\u007f<>]+$/;

function cleanText(v, max, label) {
  const s = String(v || '').trim();
  if (!s || s.length > max || !SAFE_TEXT_RE.test(s)) throw new Error(`${label} 非法或超长`);
  return s;
}

function cleanTags(tags) {
  if (tags === undefined || tags === null) return [];
  if (!Array.isArray(tags) || tags.length > 5) throw new Error('标签数量超限');
  const out = [];
  for (const t of tags) {
    const s = cleanText(t, 12, '标签');
    if (!out.includes(s)) out.push(s);
  }
  return out.sort();
}

export function validateSubmission({ code, author, title, tags }) {
  const s = String(code || '').trim();
  if (s.length < 16 || s.length > MAX_CODE_LENGTH) throw new Error('分享码长度越界');
  if (!CODE_RE.test(s)) throw new Error('分享码含非法字符');
  const level = decodeLevelShare(s); // 校验位 / 版本 / 结构 / 下界 / 目标态
  const entry = {
    version: COMMUNITY_VERSION,
    code: s,
    codeHash: hash128(s),
    codeLength: s.length,
    author: cleanText(author, 24, '作者'),
    title: cleanText(title || level.name, 40, '标题'),
    tags: cleanTags(tags),
    levelId: level.id,
    levelHash: levelHash(level),
    n: level.n,
    gateSet: [...level.gateSet].sort(),
    budget: structuredClone(level.budget),
    analytic: structuredClone(level.proof.analytic)
  };
  const digest = hash128(stableStringify(entry));
  return {
    ...entry,
    publishId: 'ugc-' + digest.slice(0, 12),
    digest
  };
}

export class CommunityHub {
  constructor({ store = [] } = {}) {
    this.records = store.map(r => structuredClone(r));
  }

  publish(submission) {
    try {
      const entry = validateSubmission(submission);
      if (this.records.some(r => r.publishId === entry.publishId))
        return { ok: false, reason: 'DUPLICATE', publishId: entry.publishId };
      const seq = this.records.length + 1;
      const record = { ...entry, digest: entry.digest, seq };
      this.records.push(structuredClone(record));
      return { ok: true, record };
    } catch (e) {
      return { ok: false, reason: 'FAIL_CODE', detail: String(e.message || e) };
    }
  }

  browse({ tag = null, author = null, offset = 0, limit = 20 } = {}) {
    const o = Math.max(0, Number(offset) || 0);
    const l = Math.max(1, Math.min(100, Number(limit) || 20));
    const filtered = this.records
      .filter(r => (tag === null || r.tags.includes(tag)) && (author === null || r.author === author))
      .slice().sort((a, b) => a.seq - b.seq || a.publishId.localeCompare(b.publishId));
    return {
      total: filtered.length,
      offset: o,
      limit: l,
      items: filtered.slice(o, o + l).map(r => {
        const { code, ...meta } = structuredClone(r);
        void code;
        return meta;
      })
    };
  }

  get(publishId) {
    const r = this.records.find(x => x.publishId === publishId);
    return r ? structuredClone(r) : null;
  }

  /* 社区全库复核：重新解码每条分享码并核对摘要与下界 */
  verifyAll() {
    const bad = [];
    for (const r of this.records) {
      const { digest, seq, publishId, ...body } = r;
      void seq; void publishId;
      if (hash128(stableStringify(body)) !== digest) { bad.push({ publishId: r.publishId, reason: 'FAIL_DIGEST' }); continue; }
      try {
        const lv = decodeLevelShare(r.code);
        if (levelHash(lv) !== r.levelHash || r.codeHash !== hash128(r.code))
          bad.push({ publishId: r.publishId, reason: 'FAIL_LEVEL_HASH' });
      } catch (e) {
        bad.push({ publishId: r.publishId, reason: 'FAIL_CODE', detail: String(e.message || e) });
      }
    }
    return { ok: bad.length === 0, checked: this.records.length, bad };
  }
}
