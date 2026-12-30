/* NOVA M3 · 角色卡 V2/V3 导入导出与版本升级
 * 纪律：规范化 JSON + hash128 校验位；往返字节级无损；core 深度冻结与 coreHash 绑定不放松。
 */
import { hash128 } from './hash.js';
import { createPersona, assertImmutable } from './persona.js';

export const CARD_FORMAT = 'nova-character-card';
export const CARD_SCHEMA_V3 = 3;
export const CARD_RULE_VERSION = 'NOVA-CARD-1';

const ORDER_PRESERVED = new WeakSet();
export function canonicalStringify(v, preserveOrder = false) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(x => canonicalStringify(x, preserveOrder)).join(',') + ']';
  // persona.core 整棵子树的键序参与 coreHash(JSON.stringify(core)) 绑定，导入导出必须原样保留
  const keep = preserveOrder || ORDER_PRESERVED.has(v);
  const keys = keep ? Object.keys(v) : Object.keys(v).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalStringify(v[k], keep)).join(',') + '}';
}

const MEMORY_FIELDS = ['work', 'episodes', 'facts', 'node', 'mood', 'relationship',
  'goals', 'secrets', 'firedLore', 'corrections'];

function clone(v) { return structuredClone(v); }

function defaultPresentation() {
  return {
    portrait: { assetId: 'portrait-xinglan-default', pose: 'standing', layer: 0, anchor: 'center' },
    expressionProfile: { profileId: 'nova-expression-v1', fallbackKey: 'neutral_soft' },
    voiceProfile: {
      profileId: 'nova-voice-v1', voiceId: 'xinglan-calm-v1', rate: 1,
      pitch: 1, volume: 0.8, sampleRate: 24000, encoding: 'pcm16', streaming: true
    }
  };
}

function validateState(state) {
  if (!state || typeof state !== 'object') throw new Error('角色卡缺少 memory.state');
  const keys = Object.keys(state);
  for (const f of MEMORY_FIELDS) if (!keys.includes(f)) throw new Error('记忆结构缺少字段: ' + f);
  for (const f of ['work', 'episodes', 'facts', 'goals', 'secrets', 'firedLore', 'corrections']) {
    if (!Array.isArray(state[f])) throw new Error('记忆字段类型错误: ' + f);
  }
  if (!state.relationship || typeof state.relationship !== 'object') throw new Error('记忆缺少 relationship');
  return clone(state);
}

function buildBody({ personaSpec, state, presentation, provenance, legacyMeta }) {
  const spec = {
    ...personaSpec,
    state: {}, // createPersona 仅用它构造基础 state，真实四层记忆在 memory.state 中完整保存
    lorebook: personaSpec.lorebook || []
  };
  const persona = createPersona(spec);
  const body = {
    identity: {
      id: persona.id,
      name: personaSpec.name || (persona.core.identity || [])[0] || persona.id,
      version: personaSpec.version || '1.0.0',
      coreHash: persona.coreHash
    },
    persona: {
      core: clone(persona.core),
      style: clone(persona.style),
      lorebook: clone(persona.lorebook || [])
    },
    memory: { state: validateState(state) },
    presentation: clone(presentation || defaultPresentation()),
    provenance: clone(provenance || { ruleVersion: CARD_RULE_VERSION, chainTip: null, eventDigest: null })
  };
  if (legacyMeta !== undefined) body.identity.legacyMeta = clone(legacyMeta);
  ORDER_PRESERVED.add(body.persona.core);
  return body;
}

function envelopeOf(body) {
  const checksum = hash128(canonicalStringify(body));
  return {
    format: CARD_FORMAT,
    schemaVersion: CARD_SCHEMA_V3,
    ruleVersion: CARD_RULE_VERSION,
    cardId: 'card-' + body.identity.id + '-' + checksum.slice(0, 12),
    checksum,
    body
  };
}

function defaultMemoryState() {
  return { work: [], episodes: [], facts: [], node: null, mood: 'calm',
    relationship: { trust: 0, affinity: 0, guard: 50 }, goals: [], secrets: [], firedLore: [], corrections: [] };
}

/* 导出 V3 角色卡（canonical JSON 字符串） */
export function exportCardV3({ persona, personaSpec, state, presentation, provenance, legacyMeta }) {
  const spec = personaSpec || {
    id: persona.id,
    version: persona.version || '1.0.0',
    name: persona.name || (persona.core.identity || [])[0] || persona.id,
    core: clone(persona.core),
    style: clone(persona.style),
    lorebook: clone(persona.lorebook || [])
  };
  const body = buildBody({
    personaSpec: spec,
    state: state || defaultMemoryState(),
    presentation,
    provenance,
    legacyMeta
  });
  return canonicalStringify(envelopeOf(body));
}

/* V2 旧格式升级为 V3：完整保留 spec / memory / meta，不丢弃任何字段 */
export function upgradeCardV2(v2) {
  if (!v2 || v2.schemaVersion !== 2) throw new Error('不是 V2 角色卡');
  const spec = v2.spec || v2.persona || v2;
  if (!spec.core || !spec.style || !spec.state) throw new Error('V2 角色卡缺少 core/style/state');
  const meta = v2.meta || (v2.name ? { name: v2.name, description: v2.description || '' } : undefined);
  const body = buildBody({
    personaSpec: spec,
    state: v2.memory || v2.state,
    presentation: v2.presentation || defaultPresentation(),
    provenance: { ruleVersion: CARD_RULE_VERSION, upgradedFrom: 2, chainTip: null, eventDigest: null },
    legacyMeta: meta
  });
  return canonicalStringify(envelopeOf(body));
}

/* 导入：校验格式/校验位/coreHash/风格指纹/冻结性；返回规范化 V3 文本与重建对象 */
export function importCard(text) {
  let env;
  if (text && typeof text === 'object') env = clone(text);
  else {
    try { env = JSON.parse(String(text || '')); }
    catch (e) { throw new Error('角色卡 JSON 解析失败'); }
  }
  if (!env || typeof env !== 'object' || Array.isArray(env)) throw new Error('角色卡结构非法');
  if (env.body && env.body.persona && env.body.persona.core) ORDER_PRESERVED.add(env.body.persona.core);
  if (env.schemaVersion === 2) return importCard(upgradeCardV2(env));
  if (env.format !== CARD_FORMAT || env.schemaVersion !== CARD_SCHEMA_V3)
    throw new Error('角色卡版本或格式不支持');
  const body = env.body;
  if (!body || !body.identity || !body.persona || !body.memory || !body.presentation)
    throw new Error('角色卡缺少必要分区');
  if (hash128(canonicalStringify(body)) !== env.checksum)
    throw new Error('角色卡校验位不匹配（内容可能被篡改）');
  const spec = {
    id: body.identity.id,
    version: body.identity.version,
    name: body.identity.name,
    core: body.persona.core,
    style: body.persona.style,
    state: {},
    lorebook: body.persona.lorebook || []
  };
  const persona = createPersona(spec);
  if (persona.coreHash !== body.identity.coreHash) throw new Error('coreHash 与人格核心不一致');
  if (env.cardId !== 'card-' + body.identity.id + '-' + env.checksum.slice(0, 12))
    throw new Error('角色卡 cardId 与内容不一致');
  if (canonicalStringify(persona.style) !== canonicalStringify(body.persona.style))
    throw new Error('风格指纹重建不一致');
  if (!assertImmutable(persona)) throw new Error('人格核心未被冻结');
  const state = validateState(body.memory.state);
  return {
    cardText: canonicalStringify(env),
    envelope: env,
    persona,
    state,
    presentation: clone(body.presentation),
    provenance: clone(body.provenance || {})
  };
}

/* 幂等往返：导入 -> 导出，输出应与输入字节完全一致 */
export function reexportCard(text) {
  return importCard(text).cardText;
}

/* 从引擎直接生成可归档的角色卡字符串 */
export function cardFromEngine(engine, presentation) {
  return exportCardV3({
    persona: engine.persona,
    personaSpec: {
      id: engine.persona.id,
      version: engine.persona.version || '1.0.0',
      name: engine.persona.name || (engine.persona.core.identity || [])[0] || engine.persona.id,
      core: engine.persona.core,
      style: engine.persona.style,
      lorebook: engine.persona.lorebook || []
    },
    state: engine.state,
    presentation,
    provenance: {
      ruleVersion: CARD_RULE_VERSION,
      chainTip: engine.log.tip(),
      eventDigest: engine.tipDigest()
    }
  });
}
