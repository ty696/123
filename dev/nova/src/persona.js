/* NOVA · Persona Schema v1
 * core 不可变锚点 / state 可演化状态 / style 风格指纹 严格分离
 */
import { hash128 } from './hash.js';

function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    for (const k of Object.keys(obj)) deepFreeze(obj[k]);
    Object.freeze(obj);
  }
  return obj;
}

export function styleVector(text, style) {
  const s = String(text || '');
  const sentences = s.split(/[。！？!?；;\n]+/).map(x => x.trim()).filter(Boolean);
  const avgLen = sentences.length ? sentences.reduce((a, b) => a + b.length, 0) / sentences.length : 0;
  const lenScore = Math.min(1, Math.abs(avgLen - (style.sentenceLength[0] + style.sentenceLength[1]) / 2) / 40);
  const ticHit = (style.verbalTics || []).reduce((a, t) => a + (s.includes(t) ? 1 : 0), 0);
  const forbidden = (style.forbiddenPhrases || []).reduce((a, t) => a + (s.includes(t) ? 1 : 0), 0);
  const punct = (s.match(/[，,、：:]/g) || []).length / Math.max(1, s.length);
  return [
    +lenScore.toFixed(4),
    +Math.min(1, ticHit / 2).toFixed(4),
    +Math.min(1, forbidden).toFixed(4),
    +punct.toFixed(4)
  ];
}

export function styleDistance(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2;
  return +Math.sqrt(sum).toFixed(4);
}

export function createPersona(spec) {
  if (!spec || !spec.core || !spec.state || !spec.style) throw new Error('Persona 缺少 core/state/style');
  if (!Array.isArray(spec.core.identity) || !spec.core.identity.length) throw new Error('core.identity 必填');
  if (!Array.isArray(spec.core.boundaries)) throw new Error('core.boundaries 必填');
  if (!Array.isArray(spec.core.traits) || !spec.core.traits.length) throw new Error('core.traits 必填');
  if (!Array.isArray(spec.style.forbiddenPhrases)) throw new Error('style.forbiddenPhrases 必填');
  if (!Array.isArray(spec.core.anchors) || !spec.core.anchors.length) {
    throw new Error('core.anchors 必填：用于白盒硬约束断言的事实槽位');
  }

  const core = deepFreeze(structuredClone(spec.core));
  const style = structuredClone(spec.style);
  style.embeddingAnchor = styleVector(spec.style.anchorSample || '', style);
  deepFreeze(style);

  return {
    id: spec.id,
    version: spec.version || '1.0.0',
    core,                                  // 不可变：任何写入抛错
    style,                                 // 风格指纹不可变
    state: structuredClone(spec.state),    // 可演化，仅由事件日志驱动
    lorebook: deepFreeze(structuredClone(spec.lorebook || [])),
    coreHash: hash128(JSON.stringify(core))
  };
}

/* 白盒约束：从 core.anchors 派生可证明断言
 * anchor: { id, subject, predicate, value, keywords[], contradiction[] }
 */
export function coreAnchors(persona) {
  return persona.core.anchors;
}

export function assertImmutable(persona) {
  try {
    persona.core.identity.push('TAMPERED');
    return false;
  } catch (e) {
    return e instanceof TypeError || /frozen|read only/i.test(String(e));
  }
}
