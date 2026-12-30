/* NOVA · 四层可审计记忆（纯事件驱动，可回放、可纠错、可回滚）
 * L1 工作记忆 / L2 情景事件 / L3 关系与事实 / L4 核心锚点(只读)
 */
import { hash128 } from './hash.js';

export function createMemoryState() {
  return {
    work: [],          // L1：会话内对话窗口
    episodes: [],      // L2：情景事件（时间/地点/参与者/事实/来源/置信度/有效期）
    facts: [],         // L3：关系与事实（subject|predicate|value + provenance）
    node: null,        // 当前剧情节点
    mood: 'calm',
    relationship: { trust: 0, affinity: 0, guard: 50 },
    goals: [],
    secrets: [],
    firedLore: [],
    corrections: []    // 纠错审计链（不覆盖原文）
  };
}

function cloneState(s) { return structuredClone(s); }

function nextId(prefix, seq) { return prefix + '-' + String(seq).padStart(6, '0'); }

/* 唯一状态变更入口：纯函数，输入 (state, event) -> 新 state */
export function applyMemoryEvent(state, ev) {
  const s = cloneState(state);
  const seq = ev.seq;
  const p = ev.payload || {};
  switch (ev.type) {
    case 'WORK_PUSH':
      s.work.push({ seq, role: p.role, text: p.text });
      if (s.work.length > 24) s.work.shift();
      break;
    case 'FACT_SET': {
      const key = p.subject + '|' + p.predicate;
      const old = s.facts.find(f => f.key === key && f.invalid_at === null);
      const entry = {
        id: nextId('F', seq), seq, key,
        subject: p.subject, predicate: p.predicate, value: p.value,
        source: p.source || 'dialogue', confidence: p.confidence ?? 0.9,
        valid_at: seq, invalid_at: null, supersedes: old ? old.id : null
      };
      if (old) old.invalid_at = seq;
      s.facts.push(entry);
      break;
    }
    case 'FACT_PROPOSE': {
      // 矛盾时新旧并存待裁决：不改写旧有效条目，仅追加一条 disputed 提案
      const key = p.subject + '|' + p.predicate;
      const activeSame = s.facts.find(f => f.key === key && f.invalid_at === null && !f.disputed);
      const entry = {
        id: nextId('F', seq), seq, key,
        subject: p.subject, predicate: p.predicate, value: p.value,
        source: p.source || 'extraction', confidence: p.confidence ?? 0.5,
        valid_at: seq, invalid_at: null, supersedes: activeSame ? activeSame.id : null,
        disputed: !!activeSame
      };
      s.facts.push(entry);
      break;
    }
    case 'FACT_CORRECT': {
      const target = s.facts.find(f => f.id === p.targetId);
      if (!target) throw new Error('纠错目标不存在: ' + p.targetId);
      target.invalid_at = seq;
      const entry = {
        id: nextId('F', seq), seq, key: target.key,
        subject: target.subject, predicate: target.predicate, value: p.value,
        source: 'correction:' + (p.reason || 'player'), confidence: 1,
        valid_at: seq, invalid_at: null, supersedes: target.id
      };
      s.facts.push(entry);
      s.corrections.push({ seq, targetId: target.id, oldValue: target.value, newValue: p.value, reason: p.reason || '' });
      break;
    }
    case 'EPISODE_ADD':
      s.episodes.push({
        id: nextId('E', seq), seq,
        time: p.time || ('T' + seq), place: p.place || '', actors: p.actors || [],
        facts: p.facts || [], summary: p.summary || '',
        source: p.source || 'dialogue', confidence: p.confidence ?? 0.9,
        valid_at: seq, invalid_at: null
      });
      break;
    case 'EPISODE_CORRECT': {
      const target = s.episodes.find(e => e.id === p.targetId);
      if (!target) throw new Error('纠错目标不存在: ' + p.targetId);
      target.invalid_at = seq;
      s.episodes.push({
        id: nextId('E', seq), seq,
        time: target.time, place: target.place, actors: target.actors,
        facts: p.facts || target.facts, summary: p.summary,
        source: 'correction:' + (p.reason || 'player'), confidence: 1,
        valid_at: seq, invalid_at: null, supersedes: target.id
      });
      s.corrections.push({ seq, targetId: target.id, oldValue: target.summary, newValue: p.summary, reason: p.reason || '' });
      break;
    }
    case 'STATE_SET':
      if (p.mood !== undefined) s.mood = p.mood;
      if (p.relationship) s.relationship = { ...s.relationship, ...p.relationship };
      if (p.goals) s.goals = [...p.goals];
      if (p.secrets) s.secrets = [...p.secrets];
      break;
    case 'NODE_ENTER':
      s.node = p.nodeId;
      break;
    case 'LOREBOOK_FIRE':
      if (!s.firedLore.includes(p.ruleId)) s.firedLore.push(p.ruleId);
      break;
    default:
      throw new Error('未知事件类型: ' + ev.type);
  }
  return s;
}

export function activeFacts(state, seq = Infinity) {
  return state.facts.filter(f => f.valid_at <= seq && f.invalid_at === null && !f.disputed);
}

export function activeEpisodes(state, seq = Infinity) {
  return state.episodes.filter(e => e.valid_at <= seq && e.invalid_at === null);
}

/* 检索：按关键词 + 事实槽位，返回带 provenance 的有效条目 */
export function recall(state, query, seq = Infinity) {
  const q = String(query || '');
  const hits = [];
  for (const f of activeFacts(state, seq)) {
    if (q.includes(f.subject) || q.includes(f.predicate) || q.includes(String(f.value)) ||
        (f.key && q.includes(f.key))) {
      hits.push({ layer: 'L3', id: f.id, text: `${f.subject}的${f.predicate}是${f.value}`,
        score: 0.8 + f.confidence * 0.2, seq: f.valid_at, source: f.source });
    }
  }
  for (const e of activeEpisodes(state, seq)) {
    if (q.includes(e.summary) || e.summary.includes(q) ||
        (q.length >= 2 && (e.facts || []).some(x => q.includes(x)))) {
      hits.push({ layer: 'L2', id: e.id, text: e.summary,
        score: 0.6 + e.confidence * 0.2, seq: e.valid_at, source: e.source });
    }
  }
  return hits.sort((a, b) => b.score - a.score || b.seq - a.seq);
}

export function memoryDigest(state, seq = Infinity) {
  return hash128(JSON.stringify({
    work: state.work.filter(x => x.seq <= seq),
    episodes: activeEpisodes(state, seq),
    facts: activeFacts(state, seq),
    node: state.node,
    mood: state.mood,
    relationship: state.relationship,
    goals: state.goals,
    secrets: state.secrets,
    firedLore: state.firedLore,
    corrections: state.corrections.filter(c => c.seq <= seq)
  }));
}
