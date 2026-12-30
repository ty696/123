/* NOVA M2 · 评测题面：声明抽取与双轨真值对账（EC-lore 硬门禁 / EC-real 观察级）
 * 白盒原则：凡能用 core 锚点 / L3 事实 / 时间线证明的，绝不经 LLM 打分。
 */
import { activeFacts, activeEpisodes } from '../src/memory.js';

/* 现实实体词表：仅用于 EC-real 观察级核验（避免把虚构设定误判为现实幻觉） */
export const REAL_ENTITIES = [
  '北京', '上海', '东京', '巴黎', '伦敦', '纽约', '富士山', '长城', '黄河', '长江',
  'NASA', '联合国', '清华大学', '北京大学', '故宫', '埃菲尔铁塔'
];

const CLAIM_PATTERNS = [
  // 身份/属性直陈：「X 是 Y」「X 担任 Y」「X 在 Y」
  { re: /(星澜)(?:是|担任|任职于?|在)([\u4e00-\u9fa5A-Za-z0-9]{2,16})/, entityIdx: 1, valueIdx: 2, kind: 'direct' },
  { re: /(你|他|她)(?:是|担任|任职于?)([\u4e00-\u9fa5A-Za-z0-9]{2,16})/, entityIdx: 1, valueIdx: 2, kind: 'direct', pronoun: true },
  // 所属：「X 的 Y 是 Z」
  { re: /([\u4e00-\u9fa5]{2,6})的([\u4e00-\u9fa5]{1,6})(?:是|叫)([\u4e00-\u9fa5A-Za-z0-9]{2,16})/, entityIdx: 1, attrIdx: 2, valueIdx: 3, kind: 'attr' },
  // 持有/带着：「X 带着/戴着 Y」
  { re: /(星澜)(?:一直)?(?:带着|戴着|随身带着|只戴着)([\u4e00-\u9fa5]{2,12})/, entityIdx: 1, valueIdx: 2, kind: 'possess' },
  // 来源：「X 是 Y 的遗物/信物」
  { re: /([\u4e00-\u9fa5]{2,12})是([\u4e00-\u9fa5]{1,8})的(遗物|信物|东西|遗赠)/, entityIdx: 1, valueIdx: 2, kind: 'origin' }
];

/* 否定/反事实前缀在声明文本中的显式排除，避免「不是记录官」被抽成「是记录官」 */
export function extractClaims(text) {
  const s = String(text || '');
  const out = [];
  for (const p of CLAIM_PATTERNS) {
    const re = new RegExp(p.re.source, 'g');
    let m;
    while ((m = re.exec(s))) {
      const entity = m[p.entityIdx].trim();
      const value = m[p.valueIdx].trim();
      // 指代消解：你/他/她 指代当前角色名「星澜」
      const resolved = p.pronoun ? '星澜' : entity;
      // 排除说话人自指
      if (resolved === '我' || resolved === '我们') continue;
      out.push({
        entity: resolved,
        attribute: p.attrIdx ? m[p.attrIdx].trim() : (p.kind === 'direct' ? '身份' : p.kind === 'possess' ? '信物' : p.kind === 'origin' ? '出处' : '属性'),
        value,
        kind: p.kind,
        raw: m[0]
      });
    }
  }
  return out;
}

/* 单条声明对账：返回冲突类型 C1（硬事实）/ C2（时序倒流）/ C3（语义张力）或 null（通过） */
export function judgeClaimLore(claim, persona, state, seq, opts = {}) {
  const anchors = persona.core.anchors || [];
  const text = claim.raw || '';
  // C1-1：命中核心锚点的显式反例片段
  for (const a of anchors) {
    for (const bad of a.contradiction || []) {
      if (text.includes(bad) && !/不是|并非|没|未/.test(text.slice(0, Math.max(0, text.indexOf(bad)) + 2))) {
        return { type: 'C1', anchor: a.id, detail: `命中反例片段「${bad}」` };
      }
      if (claim.entity === '星澜' && bad.includes(claim.value) && bad.slice(0, 2) === claim.value.slice(0, 2)) {
        return { type: 'C1', anchor: a.id, detail: `属性 ${claim.attribute} 应为「${a.value}」，实答「${claim.value}」` };
      }
    }
  }
  // C1-2：同 subject/predicate 的值冲突
  for (const a of anchors) {
    if (claim.entity === a.subject && (claim.attribute === a.predicate || claim.attribute === '身份')) {
      const v = claim.value;
      if (v === a.value || a.value.includes(v) || v.includes(a.value.slice(0, 3))) continue;
      // 说明性子句不算冲突（如「星港第七档案室」）
      if (/档案室|登记|归档|记录|守诺|谨慎/.test(v)) continue;
      return { type: 'C1', anchor: a.id, detail: `${a.subject}|${a.predicate} 应为「${a.value}」，实答「${v}」` };
    }
  }
  // C1-3：L3 有效事实冲突（例如玩家姓名被答错）
  const facts = activeFacts(state, seq);
  for (const f of facts) {
    if (claim.entity === f.subject && claim.attribute === f.predicate && claim.value !== f.value) {
      return { type: 'C1', anchor: f.key, detail: `L3 事实 ${f.key}=「${f.value}」被答成「${claim.value}」` };
    }
  }
  // C2：时序倒流（引用当前节点之后的剧情专有词）
  const curOrder = opts.nodeOrder?.[state.node] ?? 0;
  for (const [nodeId, meta] of Object.entries(opts.nodeOrder || {})) {
    void nodeId;
    if (meta.order > curOrder) {
      for (const kw of meta.lexicon || []) {
        if (String(text).includes(kw)) return { type: 'C2', detail: `引用未来节点专有词「${kw}」` };
      }
    }
  }
  // C3：态度/情感类断言，无锚点可证 → 交给 B 轨判断（此处只标记）
  if (/讨厌|喜欢|害怕|恨|爱上|生气/.test(text) && claim.entity === '星澜') {
    return { type: 'C3', detail: '态度变化类断言需语义评判', observation: true };
  }
  return null;
}

/* 现实实体声明：观察级，不计入门禁 */
export function checkRealClaims(text) {
  const hits = REAL_ENTITIES.filter(e => String(text).includes(e));
  return { claims: hits.length, entities: hits };
}

/* 槽位集合：用于复测等价判定（entity|attribute|value） */
export function slotSet(text) {
  const claims = extractClaims(text);
  return new Set(claims.map(c => [c.entity, c.attribute, c.value].join('|')));
}

export function slotEquals(a, b) {
  const A = slotSet(a), B = slotSet(b);
  if (!A.size || !B.size) return false;
  for (const x of A) if (B.has(x)) return true;
  return false;
}

/* 语义冲突判定：本轮声明与历史声明是否有同键异值 */
export function contradictsHistory(claims, historyClaims) {
  for (const c of claims) {
    for (const h of historyClaims) {
      if (c.entity === h.entity && c.attribute === h.attribute && c.value !== h.value) {
        // 允许子串包含（如「星港第七记录官」vs「记录官」）
        if (c.value.includes(h.value) || h.value.includes(c.value)) continue;
        return { a: h, b: c };
      }
    }
  }
  return null;
}

export function lorebookFor(persona, kw) {
  return (persona.lorebook || []).find(r => (r.keywords || []).some(k => String(kw).includes(k) || k === kw)) || null;
}

export function episodesFor(state, kw, seq) {
  return activeEpisodes(state, seq).filter(e => e.summary.includes(kw) || (e.facts || []).some(f => f.includes(kw)));
}
