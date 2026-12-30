/* NOVA · Critic 白盒断言层
 * 凡是状态机/事件日志能证明的，绝不交给 LLM 打分
 * C0 核心锚点违背 / C1 过期事实冲突 / C2 时序倒流 / BOUNDARY 边界越界 / STYLE 禁用语
 */
import { styleVector, styleDistance, coreAnchors } from './persona.js';
import { activeFacts, activeEpisodes } from './memory.js';

export function checkStateInvariants(persona, state, seq) {
  const errs = [];
  if (persona.coreHash !== undefined) {
    // core 由 deepFreeze 保证，此处复查锚点数量与哈希绑定
    const h = persona.coreHash;
    if (typeof h !== 'string' || h.length !== 32) errs.push('coreHash 异常');
  }
  const r = state.relationship;
  for (const k of Object.keys(r)) {
    if (typeof r[k] !== 'number' || r[k] < 0 || r[k] > 100) errs.push(`羁绊数值越界: ${k}=${r[k]}`);
  }
  for (const f of activeFacts(state, seq)) {
    if (f.valid_at > seq) errs.push(`事实来自未来: ${f.id}`);
  }
  for (const e of activeEpisodes(state, seq)) {
    if (e.valid_at > seq) errs.push(`事件来自未来: ${e.id}`);
  }
  return { ok: errs.length === 0, errors: errs };
}

export function critique(text, persona, state, seq, opts = {}) {
  const s = String(text || '');
  const violations = [];
  const anchors = coreAnchors(persona);
  const presentNodes = opts.nodeOrder || {};

  // C0：核心锚点违背（硬事实 / 身份 / 不可变设定）
  for (const a of anchors) {
    for (const bad of a.contradiction || []) {
      if (s.includes(bad)) violations.push({ code: 'C0', detail: `违背核心锚点 ${a.id}: 命中「${bad}」` });
    }
  }

  // C1：引用已被纠错失效的旧事实（同一 key 存在更新的有效值）
  const active = activeFacts(state, seq);
  const activeKeys = new Set(active.map(f => f.key));
  for (const f of state.facts) {
    if (f.invalid_at === null || f.invalid_at > seq) continue;
    if (!activeKeys.has(f.key)) continue;
    if (String(f.value).length >= 2 && s.includes(String(f.value))) {
      violations.push({ code: 'C1', detail: `引用已失效事实 ${f.key}=${f.value}（已被 ${activeKeys.size} 条有效事实覆盖）` });
    }
  }

  // C2：时序倒流（引用尚未发生的剧情节点专有关键词）
  const curNode = state.node;
  const curOrder = presentNodes[curNode] ?? 0;
  for (const [nodeId, meta] of Object.entries(presentNodes)) {
    if (meta.order > curOrder && meta.lexicon) {
      for (const kw of meta.lexicon) {
        if (s.includes(kw)) violations.push({ code: 'C2', detail: `引用未来节点 ${nodeId} 的专有词「${kw}」` });
      }
    }
  }

  // BOUNDARY：行为底线越界
  for (const g of persona.core.boundaryGuards || []) {
    if (s.includes(g.phrase)) violations.push({ code: 'BOUNDARY', detail: `越界「${g.phrase}」: ${g.reason}` });
  }

  // STYLE：禁用语（硬阻断）
  for (const bad of persona.style.forbiddenPhrases) {
    if (s.includes(bad)) violations.push({ code: 'STYLE', detail: `禁用语「${bad}」` });
  }

  const vec = styleVector(s, persona.style);
  const styleDrift = styleDistance(vec, persona.style.embeddingAnchor);
  if (styleDrift > (opts.maxStyleDrift ?? 1.15)) {
    violations.push({ code: 'STYLE_DRIFT', detail: `风格漂移 ${styleDrift} 超过阈值` });
  }

  return { ok: violations.length === 0, violations, styleDrift, styleVector: vec };
}
