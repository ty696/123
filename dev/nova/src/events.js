/* NOVA · 事件溯源日志：确定性指纹链 / 回放 / 回滚 / 篡改检测 */
import { hash128 } from './hash.js';
import { createMemoryState, applyMemoryEvent, memoryDigest } from './memory.js';

const GENESIS = '0'.repeat(32);

export function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

export function eventHash(ev, prevHash) {
  return hash128(prevHash + '|' + ev.seq + '|' + ev.type + '|' + stableStringify(ev.payload));
}

export class EventLog {
  constructor(events = []) {
    this.events = events.map(e => structuredClone(e));
  }
  append(type, payload) {
    const seq = this.events.length + 1;
    const prevHash = this.tip();
    const ev = { seq, type, payload: structuredClone(payload), prevHash };
    ev.hash = eventHash(ev, prevHash);
    this.events.push(ev);
    return ev;
  }
  tip() { return this.events.length ? this.events[this.events.length - 1].hash : GENESIS; }
  verify() {
    let prev = GENESIS;
    for (let i = 0; i < this.events.length; i++) {
      const ev = this.events[i];
      if (ev.seq !== i + 1) return { ok: false, at: i + 1, reason: '序号不连续' };
      if (ev.prevHash !== prev) return { ok: false, at: ev.seq, reason: '前序指纹不匹配' };
      if (ev.hash !== eventHash(ev, prev)) return { ok: false, at: ev.seq, reason: '事件指纹不匹配' };
      prev = ev.hash;
    }
    return { ok: true, length: this.events.length, tip: prev };
  }
  replayTo(seq = this.events.length) {
    let state = createMemoryState();
    const limit = Math.max(0, Math.min(seq, this.events.length));
    for (let i = 0; i < limit; i++) {
      state = applyMemoryEvent(state, this.events[i]);
    }
    return { state, digest: memoryDigest(state, limit), tip: this.events[limit - 1]?.hash || GENESIS };
  }
  rollbackTo(seq) {
    const check = this.verify();
    if (!check.ok) throw new Error('日志校验失败，禁止回滚: ' + check.reason);
    const archived = this.events.slice(Math.max(0, seq));
    this.events = this.events.slice(0, Math.max(0, seq));
    return { archived, tip: this.tip() };
  }
  serialize() { return this.events.map(e => structuredClone(e)); }
}
