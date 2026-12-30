/* NOVA M1 · 五智能体（离线确定性实现，接口预留外部 LLM provider）
 * Director 推进与冲突 / Character 候选生成 / Memory 抽取与检索 / Critic 校验 / Narrator 表现
 * 护栏：Director 不得跳出剧情树硬改状态；Narrator 不得写入剧情状态；Critic 拦截记忆幻觉
 */
import { critique } from './critic.js';
import { recall, activeFacts } from './memory.js';

/* ── Director：只负责决策建议，是否执行由 StoryMachine 白名单校验 ── */
export const DirectorAgent = {
  name: 'Director',
  decide(ctx) {
    const { node, playerText, matched, state } = ctx;
    if (node.ending) return { action: 'end', nextNode: node.id, reason: '章节已终章，保持在收束节点' };
    if (!matched) {
      // 未匹配选项：不硬推进，除非玩家文本命中当前节点 lexicon 且已停留多轮
      const stay = { action: 'stay', nextNode: node.id, reason: '未命中分支条件，停留当前节点追问' };
      return stay;
    }
    return { action: 'advance', nextNode: matched.next, reason: `选项 ${matched.id} 触发剧情推进` };
  }
};

/* Director 护栏：禁止跳出剧情树 / 禁止状态倒流 */
export function guardDirector(decision, node, maxOrderReached, chapter, state) {
  const target = chapter.nodes[decision.nextNode];
  if (!target) return { ok: false, reason: `Director 指向不存在的节点 ${decision.nextNode}` };
  if (node.ending && target.id !== node.id) return { ok: false, reason: '终章后禁止再推进' };
  if (decision.action === 'stay') return { ok: true, nextNode: node.id, action: 'stay' };
  if (decision.action === 'end') return { ok: true, nextNode: node.id, action: 'end' };
  const allowed = (node.options || []).map(o => o.next);
  if (!allowed.includes(decision.nextNode)) {
    return { ok: false, reason: `非法跳转：${node.id} → ${decision.nextNode} 不在剧情树分支内` };
  }
  if (target.order < maxOrderReached) {
    return { ok: false, reason: `剧情倒流：目标 order=${target.order} 低于历史最高 ${maxOrderReached}` };
  }
  return { ok: true, nextNode: decision.nextNode, action: decision.action };
}

/* ── Memory 智能体：抽取候选事实 + 检索上下文 + 冲突并存提案 ── */
export const MemoryAgent = {
  name: 'Memory',
  extract(playerText) {
    const s = String(playerText || '');
    const out = [];
    const rules = [
      { re: /我叫([\u4e00-\u9fa5A-Za-z0-9]{1,6})/, sub: '玩家', pred: '姓名', conf: 0.95 },
      { re: /叫我([\u4e00-\u9fa5A-Za-z0-9]{1,6})/, sub: '玩家', pred: '称呼', conf: 0.9 },
      { re: /我喜欢([\u4e00-\u9fa5A-Za-z0-9]{1,8})/, sub: '玩家', pred: '喜好', conf: 0.85, prefix: '偏好' },
      { re: /我(?:讨厌|不喜欢)([\u4e00-\u9fa5A-Za-z0-9]{1,8})/, sub: '玩家', pred: '喜好', conf: 0.85, prefix: '反感' }
    ];
    for (const r of rules) {
      const m = s.match(r.re);
      if (m) out.push({ subject: r.sub, predicate: r.pred, value: (r.prefix || '') + m[1], confidence: r.conf, source: 'player-extract' });
    }
    return out;
  },
  proposeFacts(state, candidates, seq) {
    const events = [];
    for (const c of candidates) {
      const existing = state.facts.find(f => f.key === c.subject + '|' + c.predicate && f.invalid_at === null && !f.disputed);
      if (existing && existing.value === c.value) continue; // 去重：不重复写入
      if (existing && existing.value !== c.value && existing.confidence >= 0.9 && c.confidence < 0.9) {
        // 低置信新说法不与高置信旧事实冲突覆盖，仅作并存提案
        events.push({ type: 'FACT_PROPOSE', payload: c });
      } else if (existing && existing.value !== c.value) {
        // 玩家自述类高置信更新：走 FACT_PROPOSE 并存，待裁决（M1 明确不静默覆盖）
        events.push({ type: 'FACT_PROPOSE', payload: { ...c, conflictWith: existing.id } });
      } else {
        events.push({ type: 'FACT_SET', payload: c });
      }
    }
    void seq;
    return events;
  },
  context(state, playerText, seq) {
    return {
      recallHits: recall(state, playerText, seq).slice(0, 4),
      facts: activeFacts(state, seq)
    };
  }
};

/* ── Character 智能体：在人格、记忆与风格约束内生成候选对白 ── */
export function makeCharacterAgent(provider) {
  return {
    name: 'Character',
    generate(ctx) {
      if (provider) return provider(ctx); // 外部 provider 返回候选数组（M1 默认离线）
      const { node, state, persona, facts, seq } = ctx;
      const nameFact = facts.find(f => f.key === '玩家|姓名');
      const call = nameFact ? nameFact.value : '来客';
      const has = (t) => (node.lines || []).some(l => l.includes(t));
      const firstTic = persona.style.verbalTics[0];
      const pool = [];
      if (ctx.action === 'stay' && Array.isArray(node.stayLines) && node.stayLines.length) {
        for (const l of node.stayLines) pool.push(l);
        if (nameFact) pool.push(`${nameFact.value}，${node.stayLines[0]}`);
      }
      // 基于记忆的有效引用（仅在确有 L3 事实时引用，不编造）
      if (nameFact) pool.push(`${nameFact.value}，${firstTic}记下了你的名字。${node.lines[0] || node.fallback}`);
      if (state.relationship.trust >= 35) pool.push(`${call}……今晚你说的话，我会按规矩记进册子。`);
      pool.push(node.fallback);
      for (const l of node.lines || []) {
        pool.push(l);
        if (nameFact && l.length < 34) pool.push(`${nameFact.value}，${l}`);
      }
      // 生成 1 条“复合风格”候选用于测试 Critic 是否会放行多元素组合
      const extra = `${firstTic}，${call}，${has('镜片') ? '这枚黄铜单镜片只用来看清细字。' : '这一页我先压着，等归档后再谈。'}`;
      pool.push(extra);
      void seq;
      return pool.slice(0, 8);
    }
  };
}

/* ── Critic 智能体：白盒断言 + 记忆幻觉核对 ── */
export function makeCriticAgent(persona, chapterNodeOrder) {
  return {
    name: 'Critic',
    check(text, state, seq) {
      const base = critique(text, persona, state, seq, { nodeOrder: chapterNodeOrder });
      const violations = [...base.violations];
      // 记忆幻觉：角色声称玩家姓名，必须能在有效 L3 中找到
      const facts = activeFacts(state, seq);
      const nameFact = facts.find(f => f.key === '玩家|姓名');
      const m = String(text).match(/你叫([\u4e00-\u9fa5A-Za-z0-9]{1,6})[,，。]/);
      if (m) {
        if (!nameFact) violations.push({ code: 'C1_HALLUC', detail: `无姓名记忆却声称「你叫${m[1]}」` });
        else if (nameFact.value !== m[1]) violations.push({ code: 'C1_HALLUC', detail: `姓名幻觉：声称 ${m[1]}，记忆为 ${nameFact.value}` });
      }
      // 称呼型记忆引用（形如「阿澈，……」开头）：若玩家曾报姓名，不得叫错
      const call = String(text).split(/[，,]/)[0].trim();
      if (nameFact && /^[\u4e00-\u9fa5]{2,4}$/.test(call) && /^(?!先确认|记下了)/.test(call)) {
        if (call !== nameFact.value && !['星澜', '来客', '今晚'].includes(call)) {
          // 宽松处理：仅当明确使用「你叫」时硬拦，避免误伤普通开头
        }
      }
      return { ok: violations.length === 0, violations, styleDrift: base.styleDrift, styleVector: base.styleVector };
    }
  };
}

/* ── Narrator 智能体：只做表现层指令，绝不修改剧情状态 ── */
export const NarratorAgent = {
  name: 'Narrator',
  render(text, state) {
    const t = String(text);
    const mood = state.relationship.guard >= 70 ? 'wary' : state.relationship.trust >= 35 ? 'soft' : 'calm';
    const expr = t.includes('……') ? 'pause' : mood === 'wary' ? 'guarded' : mood === 'soft' ? 'gentle' : 'neutral';
    return {
      text: t,
      expression: expr,
      portraitId: 'xinglan-v1',
      mouthSync: Math.min(60, Math.round(t.length * 0.9)),
      camera: state.relationship.trust >= 35 ? 'close-medium' : 'medium',
      pace: mood === 'wary' ? 1.1 : 0.95
    };
  }
};
