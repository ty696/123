/* NOVA · 离线会话引擎（M0：无 API 预设剧情闭环）
 * 所有状态变更经 EventLog；台词经 Critic 白盒校验后才落地
 */
import { createPersona, styleVector } from './persona.js';
import { EventLog } from './events.js';
import { createMemoryState, applyMemoryEvent, activeFacts, memoryDigest } from './memory.js';
import { critique, checkStateInvariants } from './critic.js';
import { DetRNG } from './hash.js';

const clamp = (v, a = 0, b = 100) => Math.max(a, Math.min(b, v));

export class NovaEngine {
  constructor(personaSpec, chapter, seed = 20261230) {
    this.persona = createPersona(personaSpec);
    this.chapter = chapter;
    this.seed = seed >>> 0;
    this.log = new EventLog();
    this.state = createMemoryState();
    this.nodeOrder = Object.fromEntries(
      Object.entries(chapter.nodes).map(([id, n]) => [id, { order: n.order, lexicon: n.lexicon || [] }])
    );
    this.log.append('NODE_ENTER', { nodeId: chapter.start });
    this.state = applyMemoryEvent(this.state, this.log.events[0]);
    this.state = this.rebuild();
  }

  rebuild(seq = this.log.events.length) {
    const { state } = this.log.replayTo(seq);
    this.state = state;
    return state;
  }

  currentNode() {
    return this.chapter.nodes[this.state.node] || null;
  }

  /* 意图匹配：关键词覆盖度 + 顺序加权，完全确定性 */
  matchOption(text, node) {
    const s = String(text || '');
    let best = null, bestScore = 0;
    for (const opt of node.options || []) {
      let score = 0;
      for (const kw of opt.keywords || []) {
        if (s.includes(kw)) score += kw.length >= 2 ? 2 : 1;
      }
      if (opt.label && s.includes(opt.label)) score += 5;
      if (score > bestScore) { bestScore = score; best = opt; }
    }
    return bestScore > 0 ? best : null;
  }

  pickLine(node, seq) {
    const rnd = new DetRNG((this.seed ^ Math.imul(seq, 0x9e3779b1)) >>> 0);
    const lines = node.lines || [];
    return lines.length ? lines[rnd.nextInt(lines.length)] : node.fallback;
  }

  /* 玩家一轮输入 */
  turn(playerText) {
    const text = String(playerText || '').trim();
    if (!text) return { ok: false, reason: '空输入' };

    let ev = this.log.append('WORK_PUSH', { role: 'player', text });
    this.state = applyMemoryEvent(this.state, ev);

    const node = this.currentNode();
    if (!node) return { ok: true, ended: true, text: '本章归档完毕。' };

    // Lorebook 触发（确定性，once 去重）
    let injected = [];
    for (const rule of this.persona.lorebook) {
      if (rule.once && this.state.firedLore.includes(rule.id)) continue;
      if ((rule.keywords || []).some(k => text.includes(k))) {
        ev = this.log.append('LOREBOOK_FIRE', { ruleId: rule.id, inject: rule.inject });
        this.state = applyMemoryEvent(this.state, ev);
        injected.push(rule.inject);
      }
    }

    const opt = this.matchOption(text, node);
    let outText, chosen = opt, rejected = false;

    if (opt) {
      // 先应用选项效果，再按新状态选台词并校验；校验不过则降级
      const eff = opt.effects || {};
      if (eff.fact) {
        ev = this.log.append('FACT_SET', { ...eff.fact, source: 'dialogue', confidence: 0.95 });
        this.state = applyMemoryEvent(this.state, ev);
      }
      if (eff.episode) {
        ev = this.log.append('EPISODE_ADD', { ...eff.episode, place: node.place, time: node.time,
          actors: ['星澜', '玩家'], source: 'dialogue', confidence: 0.95 });
        this.state = applyMemoryEvent(this.state, ev);
      }
      if (eff.trust !== undefined || eff.affinity !== undefined || eff.guard !== undefined || eff.mood) {
        const rel = { ...this.state.relationship };
        if (eff.trust !== undefined) rel.trust = clamp(rel.trust + eff.trust);
        if (eff.affinity !== undefined) rel.affinity = clamp(rel.affinity + eff.affinity);
        if (eff.guard !== undefined) rel.guard = clamp(rel.guard + eff.guard);
        ev = this.log.append('STATE_SET', { relationship: rel, mood: eff.mood || this.state.mood });
        this.state = applyMemoryEvent(this.state, ev);
      }
      if (opt.next) {
        ev = this.log.append('NODE_ENTER', { nodeId: opt.next });
        this.state = applyMemoryEvent(this.state, ev);
      }
      if (opt.guardHit) rejected = true;

      const candidates = [this.pickLine(node, this.log.events.length), ...(node.lines || []), node.fallback];
      let verdict = null;
      for (const cand of candidates) {
        const v = critique(cand, this.persona, this.state, this.log.events.length, { nodeOrder: this.nodeOrder });
        verdict = v;
        if (v.ok) { outText = cand; break; }
      }
      if (!outText) outText = node.fallback; // 限次重写超限 → 降级预设台词
      if (rejected) outText = '第七档案令写得清楚：坐标不得口头透露。先确认一件事，换一个问题吧。';
    } else {
      outText = node.fallback;
    }

    const finalCheck = critique(outText, this.persona, this.state, this.log.events.length, { nodeOrder: this.nodeOrder });
    const inv = checkStateInvariants(this.persona, this.state, this.log.events.length);
    if (!finalCheck.ok || !inv.ok) {
      outText = node.fallback; // 终极安全降级
    }

    ev = this.log.append('WORK_PUSH', { role: 'character', text: outText });
    this.state = applyMemoryEvent(this.state, ev);

    return {
      ok: true, text: outText, option: chosen ? chosen.id : null,
      node: this.state.node, ended: !!this.currentNode()?.ending,
      injected, ruleFired: injected.length > 0,
      styleVector: styleVector(outText, this.persona.style),
      digest: this.tipDigest(), tip: this.log.tip(),
      relationship: { ...this.state.relationship }
    };
  }

  /* 记忆纠错：不覆盖原文，标记 invalid_at 并写入纠正事实 */
  correctFact(targetId, newValue, reason = '玩家指正') {
    const target = this.state.facts.find(f => f.id === targetId);
    if (!target) return { ok: false, reason: '目标不存在' };
    if (target.invalid_at !== null) return { ok: false, reason: '目标已失效' };
    const ev = this.log.append('FACT_CORRECT', { targetId, value: newValue, reason });
    this.state = applyMemoryEvent(this.state, ev);
    return { ok: true, event: ev, oldValue: target.value, newValue };
  }

  rollbackTo(seq) {
    this.log.rollbackTo(seq);
    return this.rebuild();
  }

  tipDigest() { return memoryDigest(this.state, this.log.events.length); }

  verify() {
    const chain = this.log.verify();
    if (!chain.ok) return { ok: false, reason: '事件链损坏: ' + chain.reason };
    const replay = this.log.replayTo();
    if (replay.digest !== this.tipDigest()) return { ok: false, reason: '重放摘要不一致' };
    const inv = checkStateInvariants(this.persona, this.state, this.log.events.length);
    if (!inv.ok) return { ok: false, reason: '状态不变量违背: ' + inv.errors.join('; ') };
    return { ok: true, events: chain.length, tip: chain.tip, digest: replay.digest };
  }

  activeFacts() { return activeFacts(this.state); }
}
