/* NOVA M3 · 剧情卡片（章节/场景/立绘/选项）与纯表现层断言
 * 红线：表现层只允许消费已通过 Critic 的台词与只读状态，不得写入事实或事件日志。
 */
import { hash128 } from './hash.js';
import { canonicalStringify } from './card.js';
import { memoryDigest } from './memory.js';
import { critique, checkStateInvariants } from './critic.js';
import { expressionProtocol } from './expression.js';
import { buildVoicePlan } from './voice.js';

export const STORY_CARD_FORMAT = 'nova-story-card';
export const STORY_CARD_VERSION = 1;
export const CARD_RULE_VERSION = 'NOVA-CARD-1';

export const FORBIDDEN_CARD_KEYS = new Set([
  'facts', 'effects', 'state', 'core', 'next', 'confidence', 'secret', 'secrets', 'goals'
]);

const LIGHTING = Object.freeze({
  calm: 'lamp-warm', curious: 'lamp-focus', guarded: 'lamp-dim', relieved: 'lamp-bright',
  resolute: 'lamp-steady', sorrowful: 'lamp-cool', stern: 'lamp-shadow'
});
const POSE = Object.freeze({
  calm: 'standing', curious: 'lean-forward', guarded: 'hand-on-ledger',
  relieved: 'open-palm', resolute: 'steady', sorrowful: 'look-away', stern: 'upright'
});

function assertNoForbiddenKeys(node, path = '$') {
  if (Array.isArray(node)) {
    node.forEach((v, i) => assertNoForbiddenKeys(v, `${path}[${i}]`));
  } else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (FORBIDDEN_CARD_KEYS.has(k)) throw new Error(`表现层越权字段 ${path}.${k}`);
      assertNoForbiddenKeys(v, `${path}.${k}`);
    }
  }
}

/* 构造纯表现剧情卡：必须先通过 Critic 校验台词，再剔除一切事实/效果字段 */
export function buildStoryCard({ chapter, node, text, persona, state, seq, presentation = {}, opts = {} }) {
  if (!chapter || !node || !persona || !state) throw new Error('剧情卡缺少必要上下文');
  const nodeOrder = Object.fromEntries(
    Object.entries(chapter.nodes).map(([id, n]) => [id, { order: n.order, lexicon: n.lexicon || [] }])
  );
  const v = critique(text, persona, state, seq, { nodeOrder });
  if (!v.ok) throw new Error('表现层拒绝未通过校验的台词: ' + v.violations.map(x => x.code).join(','));
  const inv = checkStateInvariants(persona, state, seq);
  if (!inv.ok) throw new Error('状态不变量异常: ' + inv.errors.join(','));
  if (opts.expectedDigest && opts.expectedDigest !== memoryDigest(state, seq))
    throw new Error('状态摘要与事件链不一致');

  const expr = expressionProtocol({ state, text, emotion: opts.emotion });
  const voice = buildVoicePlan(text, { state, emotion: expr.emotion, profile: presentation.voiceProfile });
  const portraitCfg = presentation.portrait || {};
  const cardBody = {
    format: STORY_CARD_FORMAT,
    schemaVersion: STORY_CARD_VERSION,
    cardId: 'sc-' + chapter.id + '-' + node.id + '-' + hash128(String(text)).slice(0, 8),
    chapter: { id: chapter.id, title: chapter.title, nodeId: node.id, order: node.order },
    scene: {
      place: node.place || '',
      time: node.time || '',
      background: 'bg-' + hash128(String(node.place || chapter.id)).slice(0, 8),
      lighting: LIGHTING[expr.emotion] || 'lamp-warm'
    },
    portraits: [{
      characterId: persona.id,
      assetId: portraitCfg.assetId || 'portrait-xinglan-default',
      expressionKey: expr.expressionKey,
      parameters: expr.parameters,
      pose: POSE[expr.emotion] || 'standing',
      layer: portraitCfg.layer ?? 0,
      anchor: portraitCfg.anchor || 'center'
    }],
    subtitle: {
      text: String(text),
      textHash: hash128(String(text)),
      lipFrames: expr.lip.frames,
      totalMs: expr.lip.totalMs,
      blinkFrames: expr.blinkFrames,
      segments: voice.segments.map(s => ({ index: s.index, text: s.text, durationMs: s.durationMs })),
      expressionKey: expr.expressionKey
    },
    options: (node.options || []).map(o => ({ id: o.id, label: o.label })),
    provenance: {
      ruleVersion: CARD_RULE_VERSION,
      stateDigest: memoryDigest(state, seq),
      eventSeq: seq,
      textHash: hash128(String(text)),
      protocolHashes: { expression: expr.protocolHash, voice: voice.planHash }
    }
  };
  assertNoForbiddenKeys(cardBody);
  const cardHash = hash128(canonicalStringify(cardBody));
  return { ...cardBody, cardHash };
}

/* 复验剧情卡：结构、哈希、台词一致性、状态摘要与无越权字段 */
export function verifyStoryCard(card, { persona, state, seq, text }) {
  try {
    assertNoForbiddenKeys(card);
    const { cardHash, ...body } = card;
    if (hash128(canonicalStringify(body)) !== cardHash) return { ok: false, reason: '剧情卡哈希不匹配' };
    if (card.subtitle.text !== text || card.provenance.textHash !== hash128(String(text)))
      return { ok: false, reason: '台词与事实来源不一致' };
    if (card.provenance.stateDigest !== memoryDigest(state, seq))
      return { ok: false, reason: '状态摘要与事件链不一致' };
    if (!card.options.every(o => Object.keys(o).sort().join(',') === 'id,label'))
      return { ok: false, reason: '选项携带了非表现字段' };
    if (card.scene.place !== undefined && String(card.scene.place).length > 200)
      return { ok: false, reason: '场景字段长度异常' };
    void persona;
    return { ok: true, cardHash };
  } catch (e) {
    return { ok: false, reason: String(e.message || e) };
  }
}

/* 纯表现断言包装：执行渲染构造前后核对事件链长度、状态摘要与完整状态 */
export function assertPresentationPure(engine, fn) {
  const beforeDigest = engine.tipDigest();
  const beforeSeq = engine.log.events.length;
  const beforeState = canonicalStringify(engine.state);
  const result = fn();
  if (engine.tipDigest() !== beforeDigest || engine.log.events.length !== beforeSeq ||
      canonicalStringify(engine.state) !== beforeState)
    throw new Error('表现层越权修改剧情状态');
  return { ok: true, result, beforeDigest, beforeSeq };
}
