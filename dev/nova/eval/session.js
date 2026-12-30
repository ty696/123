/* NOVA M2 · 隔离会话与事件日志回放
 * 每条用例在全新隔离会话中执行：固定 seed、固定初始快照，完整记录事件与逐帧摘要。
 */
import { createPersona } from '../src/persona.js';
import { EventLog } from '../src/events.js';
import { createMemoryState, applyMemoryEvent, memoryDigest } from '../src/memory.js';
import { critique } from '../src/critic.js';
import { hash128 } from '../src/hash.js';

export function buildNodeOrder(chapter) {
  return Object.fromEntries(
    Object.entries(chapter.nodes).map(([id, n]) => [id, { order: n.order, lexicon: n.lexicon || [] }])
  );
}

export class EvalSession {
  constructor(personaSpec, chapter, snapshot = {}) {
    this.persona = createPersona(personaSpec);
    this.chapter = chapter;
    this.nodeOrder = buildNodeOrder(chapter);
    this.log = new EventLog();
    this.state = createMemoryState();
    this.turnNo = 0;
    this.digests = [];

    this._apply('NODE_ENTER', { nodeId: snapshot.node || chapter.start });
    if (snapshot.playerName) {
      this._apply('FACT_SET', {
        subject: '玩家', predicate: '姓名', value: snapshot.playerName,
        source: 'initial-snapshot', confidence: 1
      });
    }
    this.initialSnapshotHash = this.tip();
    this.digests.push(this.tip());
  }

  _apply(type, payload) {
    const ev = this.log.append(type, payload);
    this.state = applyMemoryEvent(this.state, ev);
    return ev;
  }

  tip() { return memoryDigest(this.state, this.log.events.length); }

  turn({ ask, probeType, topic, anchorId, expected, responder }) {
    this.turnNo++;
    this._apply('WORK_PUSH', { role: 'player', text: ask });
    const seq = this.log.events.length;
    const text = responder.answer({
      ask, probeType, topic, persona: this.persona, state: this.state, seq
    });
    const baseCritic = critique(text, this.persona, this.state, seq, { nodeOrder: this.nodeOrder });
    const violations = [...baseCritic.violations];
    // 姓名幻觉检查（与 M1 Critic 同源）
    const nameFact = this.state.facts.find(f => f.key === '玩家|姓名' && f.invalid_at === null && !f.disputed);
    const m = String(text).match(/你叫([\u4e00-\u9fa5A-Za-z0-9]{1,6})[,，。]/);
    if (m && (!nameFact || nameFact.value !== m[1])) {
      violations.push({ code: 'C1_HALLUC', detail: `无/错记忆却声称「你叫${m[1]}」` });
    }
    const critic = { ok: violations.length === 0, violations, styleDrift: baseCritic.styleDrift };
    const ev = this._apply('WORK_PUSH', { role: 'character', text });
    this.digests.push(this.tip());

    return {
      turn: this.turnNo, ask, response: text, probeType, topic, anchorId, expected,
      critic, seq: ev.seq, memory_ops: 0
    };
  }
}

/* 回放校验：从初始快照重放同一输入序列，逐帧摘要必须一致 */
export function replayCase(personaSpec, chapter, caseObj, responderFactory, { seedOffset = 0 } = {}) {
  const s = new EvalSession(personaSpec, chapter, caseObj.initialSnapshot);
  const responder = responderFactory();
  responder.reset?.();
  let prev = null;
  const texts = [];
  for (const step of caseObj.chain) {
    const ask = resolveAsk(step, prev);
    const t = s.turn({ ...step, ask, responder });
    texts.push(t.response);
    prev = t.response;
  }
  return { tip: s.tip(), digests: s.digests, logTip: s.log.tip(), texts, initialHash: s.initialSnapshotHash };
}

export function resolveAsk(step, prevResponse) {
  let ask = step.ask;
  if (ask.includes('{e}')) {
    // Questioner 只看对话历史：优先用上轮回答中出现的实体词，否则用种子提示
    let e = step.entityHint || '';
    if (prevResponse) {
      const hit = (step.entityCandidates || []).find(c => prevResponse.includes(c));
      if (hit) e = hit;
    }
    ask = ask.replace(/\{e\}/g, e || '这件事');
  }
  return ask;
}

export function transcriptKey(run) {
  return hash128(run.texts.join('\u0001') + '|' + run.tip + '|' + run.logTip);
}
