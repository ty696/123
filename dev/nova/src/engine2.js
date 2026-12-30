/* NOVA M1 · 受控叙事五智能体编排器
 * 复用 M0 的事件日志 / 记忆层 / 确定性内核；新增 Director 状态机护栏与五智能体管线
 */
import { NovaEngine } from './engine.js';
import { applyMemoryEvent, activeFacts } from './memory.js';
import {
  DirectorAgent, guardDirector, MemoryAgent, makeCharacterAgent, makeCriticAgent, NarratorAgent
} from './agents.js';

export class NovaM1Engine {
  constructor(personaSpec, chapter, seed = 20261230) {
    this.base = new NovaEngine(personaSpec, chapter, seed);
    this.chapter = chapter;
    this.seed = seed >>> 0;
    this.nodeOrder = Object.fromEntries(
      Object.entries(chapter.nodes).map(([id, n]) => [id, { order: n.order, lexicon: n.lexicon || [] }])
    );
    this.critic = makeCriticAgent(this.persona, this.nodeOrder);
    this.character = makeCharacterAgent();
    this.directorGuardLog = []; // 被护栏拦截的非法 Director 决策（用于审计与测试）
  }

  get persona() { return this.base.persona; }
  get log() { return this.base.log; }
  get state() { return this.base.state; }
  set state(s) { this.base.state = s; }

  apply(type, payload) {
    const ev = this.log.append(type, payload);
    this.state = applyMemoryEvent(this.state, ev);
    return ev;
  }

  maxOrderReached() {
    let m = this.chapter.nodes[this.chapter.start].order;
    for (const ev of this.log.events) {
      if (ev.type === 'NODE_ENTER') {
        const o = this.chapter.nodes[ev.payload.nodeId]?.order;
        if (o !== undefined && o > m) m = o;
      }
    }
    return m;
  }

  nodeOrderOf(nodeId) { return this.chapter.nodes[nodeId]?.order ?? -1; }

  matchOption(text, node) {
    const s = String(text || '');
    let best = null, bestScore = 0;
    for (const opt of node.options || []) {
      let score = 0;
      for (const kw of opt.keywords || []) if (s.includes(kw)) score += kw.length >= 2 ? 2 : 1;
      if (opt.label && s.includes(opt.label)) score += 5;
      if (score > bestScore) { bestScore = score; best = opt; }
    }
    return bestScore > 0 ? best : null;
  }

  turn(playerText) {
    const text = String(playerText || '').trim();
    if (!text) return { ok: false, reason: '空输入' };
    const trace = { input: text, director: null, memory: [], lore: [], critic: null, narrator: null, guardBlocks: [] };

    this.apply('WORK_PUSH', { role: 'player', text });
    const startNode = this.base.currentNode();

    // 1) Memory：抽取候选事实 → 冲突并存提案
    const cands = MemoryAgent.extract(text);
    for (const e of MemoryAgent.proposeFacts(this.state, cands, this.log.events.length)) {
      this.apply(e.type, e.payload);
      trace.memory.push({ type: e.type, key: e.payload.subject + '|' + e.payload.predicate, value: e.payload.value });
    }

    // 2) Lorebook 触发
    for (const rule of this.persona.lorebook) {
      if (rule.once && this.state.firedLore.includes(rule.id)) continue;
      if ((rule.keywords || []).some(k => text.includes(k))) {
        this.apply('LOREBOOK_FIRE', { ruleId: rule.id, inject: rule.inject });
        trace.lore.push(rule.id);
      }
    }

    // 3) Director 决策 + 白名单护栏
    let matched = this.matchOption(text, startNode);
    const decision = DirectorAgent.decide({ node: startNode, playerText: text, matched, state: this.state });
    let g = guardDirector(decision, startNode, this.maxOrderReached(), this.chapter, this.state);
    if (!g.ok) {
      this.directorGuardLog.push({ seq: this.log.events.length, decision, reason: g.reason });
      trace.guardBlocks.push(g.reason);
      g = { ok: true, nextNode: startNode.id, action: 'stay' };
      matched = null;
    }
    trace.director = { ...decision, executed: g };

    if (g.nextNode !== startNode.id || g.action === 'stay') {
      // 应用 matched 的效果（stay 分支同样生效，但不 NODE_ENTER）
      if (matched && (!startNode.ending)) {
        const eff = matched.effects || {};
        if (eff.fact) this.apply('FACT_SET', { ...eff.fact, source: 'dialogue', confidence: 0.95 });
        if (eff.episode) this.apply('EPISODE_ADD', { ...eff.episode, place: startNode.place, time: startNode.time,
          actors: ['星澜', '玩家'], source: 'dialogue', confidence: 0.95 });
        if (eff.trust !== undefined || eff.affinity !== undefined || eff.guard !== undefined) {
          const rel = { ...this.state.relationship };
          const c = (v) => Math.max(0, Math.min(100, v));
          if (eff.trust !== undefined) rel.trust = c(rel.trust + eff.trust);
          if (eff.affinity !== undefined) rel.affinity = c(rel.affinity + eff.affinity);
          if (eff.guard !== undefined) rel.guard = c(rel.guard + eff.guard);
          this.apply('STATE_SET', { relationship: rel, mood: this.state.mood });
        }
        if (g.nextNode !== startNode.id) this.apply('NODE_ENTER', { nodeId: g.nextNode });
      }
    }

    // 4) Character 候选 → Critic 限次校验（超限降级 fallback）
    const activeNode = this.base.currentNode();
    const facts = activeFacts(this.state);
    const candidates = this.character.generate({
      node: activeNode, state: this.state, persona: this.persona, facts, seq: this.log.events.length, action: g.action
    });
    let outText = null;
    for (const cand of candidates) {
      const v = this.critic.check(cand, this.state, this.log.events.length);
      trace.critic = v;
      if (v.ok) { outText = cand; break; }
    }
    if (!outText) {
      outText = activeNode.fallback;
      trace.critic = { ok: true, fallback: true, reason: '限次重写超限，降级预设台词' };
    }
    const finalCheck = this.critic.check(outText, this.state, this.log.events.length);
    if (!finalCheck.ok) outText = '先确认一件事。这一页先归档，别的回头再说。';

    // 5) Narrator 纯表现（验证不修改剧情状态）
    const beforeDigest = this.base.tipDigest();
    const rendered = NarratorAgent.render(outText, this.state);
    if (this.base.tipDigest() !== beforeDigest) throw new Error('Narrator 越权修改剧情状态');
    trace.narrator = { ...rendered, text: undefined };

    this.apply('WORK_PUSH', { role: 'character', text: outText });
    return {
      ok: true, text: outText, rendered, trace,
      node: this.state.node, nodeOrder: this.nodeOrderOf(this.state.node),
      ended: !!activeNode.ending, maxOrderReached: this.maxOrderReached(),
      digest: this.base.tipDigest(), tip: this.log.tip()
    };
  }

  verify() { return this.base.verify(); }
  tipDigest() { return this.base.tipDigest(); }
  rollbackTo(seq) { return this.base.rollbackTo(seq); }
}
