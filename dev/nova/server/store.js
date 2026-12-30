/* NOVA M4 · HTTP 服务持久化层（唯一 I/O 边界，src/ 保持纯协议零 I/O）
 * 会话以「确定性输入序列 + 事件溯源链」持久化；启动/导入时按 M0/M1 内核完整重演，
 * 任何篡改、链断裂或状态分叉一律隔离，绝不把不可信数据当成剧情事实。
 */
import fs from 'node:fs';
import path from 'node:path';
import { NovaM1Engine } from '../src/engine2.js';
import { PERSONA_SPEC } from '../src/chapter.js';
import { M1_CHAPTER } from '../src/story.js';
import { EventLog } from '../src/events.js';
import { memoryDigest } from '../src/memory.js';
import { hash128 } from '../src/hash.js';
import { canonicalStringify } from '../src/card.js';

export const STORE_VERSION = 1;
export const SNAPSHOT_VERSION = 1;
export const NOVA_RULE_VERSION = 'NOVA-CARD-1';

export function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

export function sessionHash(rec) {
  return hash128(stableStringify({
    id: rec.id, seed: rec.seed, inputs: rec.inputs, events: rec.events
  }));
}

export function simulateSession({ id, seed = 20261230, inputs = [] }) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('seed 越界');
  if (!Array.isArray(inputs) || inputs.length > 400) throw new Error('输入序列非法');
  const engine = new NovaM1Engine(PERSONA_SPEC, M1_CHAPTER, seed);
  const turns = [];
  for (const raw of inputs) {
    const text = String(raw == null ? '' : raw).trim();
    const r = engine.turn(text);
    if (!r.ok) throw new Error('重演输入被拒绝: ' + (r.reason || '未知'));
    turns.push({ text, digest: r.digest, tip: r.tip, node: r.node });
  }
  return {
    engine,
    events: engine.log.serialize(),
    digest: engine.tipDigest(),
    tip: engine.log.tip(),
    turns
  };
}

export function makeSession({ id, seed = 20261230, inputs = [] }) {
  const sim = simulateSession({ id, seed, inputs });
  const rec = {
    id, seed,
    inputs: sim.turns.map(t => t.text),
    events: sim.events,
    digest: sim.digest,
    tip: sim.tip
  };
  rec.checksum = sessionHash(rec);
  return rec;
}

export function verifySession(rec) {
  if (!rec || typeof rec !== 'object') return { ok: false, reason: '会话结构非法' };
  const log = new EventLog(rec.events || []);
  const chain = log.verify();
  if (!chain.ok) return { ok: false, reason: '事件链损坏: ' + chain.reason, at: chain.at };
  if (rec.checksum && rec.checksum !== sessionHash(rec))
    return { ok: false, reason: '会话校验和不匹配' };
  let sim;
  try { sim = simulateSession(rec); }
  catch (e) { return { ok: false, reason: '确定性重演失败: ' + e.message }; }
  if (stableStringify(sim.events) !== stableStringify(rec.events))
    return { ok: false, reason: '确定性重演与落盘事件分叉' };
  if (sim.digest !== rec.digest || sim.tip !== rec.tip)
    return { ok: false, reason: '状态摘要或链尾不一致' };
  return { ok: true, events: sim.events.length, digest: sim.digest, tip: sim.tip,
    memoryDigest: memoryDigest(sim.engine.state, sim.events.length) };
}

export class NovaStore {
  constructor(dataDir) {
    this.dir = path.resolve(dataDir);
    this.file = path.join(this.dir, 'nova-store.json');
    this.queue = Promise.resolve();
    this.recovery = [];
    fs.mkdirSync(this.dir, { recursive: true });
    this.data = this.load();
  }

  blank() {
    return { storeVersion: STORE_VERSION, sessions: {}, audit: [] };
  }

  load() {
    if (!fs.existsSync(this.file)) return this.blank();
    let raw;
    try { raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch (e) {
      this.recovery.push({ file: path.basename(this.file), reason: 'JSON 解析失败' });
      return this.blank();
    }
    if (!raw || raw.storeVersion !== STORE_VERSION || !raw.sessions || typeof raw.sessions !== 'object') {
      this.recovery.push({ file: path.basename(this.file), reason: '存储版本或结构非法' });
      return this.blank();
    }
    const sessions = {};
    for (const [id, rec] of Object.entries(raw.sessions)) {
      const v = verifySession(rec);
      if (!v.ok) {
        this.recovery.push({ id, reason: v.reason });
        continue;
      }
      if (rec.id !== id) {
        this.recovery.push({ id, reason: '会话 ID 与键不一致' });
        continue;
      }
      sessions[id] = rec;
    }
    const audit = Array.isArray(raw.audit) ? raw.audit.filter(a =>
      a && typeof a.seq === 'number' && typeof a.action === 'string') : [];
    return { storeVersion: STORE_VERSION, sessions, audit };
  }

  async write(fn) {
    const job = this.queue.then(() => {
      const out = fn(this.data);
      const next = out && out.data && out.data.storeVersion === STORE_VERSION ? out.data : out;
      const tmp = this.file + '.tmp-' + process.pid;
      const text = JSON.stringify(next, null, 1) + '\n';
      fs.writeFileSync(tmp, text, 'utf8');
      fs.renameSync(tmp, this.file);
      this.data = next;
      return out;
    });
    this.queue = job.catch(() => {});
    return job;
  }

  list() {
    return Object.values(this.data.sessions).map(r => ({
      id: r.id, seed: r.seed, turns: r.inputs.length, events: r.events.length,
      digest: r.digest, tip: r.tip, checksum: r.checksum
    })).sort((a, b) => a.id.localeCompare(b.id));
  }

  get(id) {
    const rec = this.data.sessions[id];
    if (!rec) return null;
    const v = verifySession(rec);
    if (!v.ok) return { error: v.reason };
    const engine = simulateSession(rec).engine;
    return { record: rec, verify: v, engine };
  }

  async create({ id, seed = 20261230, inputs = [], action = 'CREATE' }) {
    if (!/^[A-Za-z0-9_-]{1,48}$/.test(String(id || ''))) throw new Error('会话 ID 非法');
    return this.write(data => {
      if (data.sessions[id]) throw new Error('会话已存在: ' + id);
      const rec = makeSession({ id, seed, inputs });
      data.sessions[id] = rec;
      data.audit.push({ seq: data.audit.length + 1, action, targetId: id, checksum: rec.checksum });
      return { data, record: rec };
    });
  }

  async turn(id, text) {
    const cur = this.get(id);
    if (!cur) throw new Error('会话不存在或损坏');
    if (cur.error) throw new Error('会话校验失败: ' + cur.error);
    const clean = String(text == null ? '' : text).trim();
    const r = cur.engine.turn(clean);
    if (!r.ok) throw new Error('输入被拒绝: ' + (r.reason || '非法输入'));
    return this.write(data => {
      const rec = data.sessions[id];
      if (!rec || rec.tip !== cur.record.tip) throw new Error('会话并发变更，请重试');
      const inputs = rec.inputs.concat(clean);
      const next = makeSession({ id, seed: rec.seed, inputs });
      data.sessions[id] = next;
      data.audit.push({ seq: data.audit.length + 1, action: 'TURN', targetId: id, checksum: next.checksum });
      return { data, result: r, record: next };
    });
  }

  async rollback(id, seq) {
    const cur = this.get(id);
    if (!cur) throw new Error('会话不存在或损坏');
    if (cur.error) throw new Error('会话校验失败: ' + cur.error);
    if (!Number.isInteger(seq) || seq < 0 || seq > cur.record.inputs.length)
      throw new Error('回滚轮次越界');
    return this.write(data => {
      const rec = data.sessions[id];
      if (!rec || rec.tip !== cur.record.tip) throw new Error('会话并发变更，请重试');
      const next = makeSession({ id, seed: rec.seed, inputs: rec.inputs.slice(0, seq) });
      data.sessions[id] = next;
      data.audit.push({ seq: data.audit.length + 1, action: 'ROLLBACK', targetId: id, checksum: next.checksum });
      return { data, record: next };
    });
  }

  integrity() {
    const bad = [];
    for (const [id, rec] of Object.entries(this.data.sessions)) {
      const v = verifySession(rec);
      if (!v.ok) bad.push({ id, reason: v.reason });
    }
    return { ok: bad.length === 0, sessions: Object.keys(this.data.sessions).length,
      bad, recovery: this.recovery.slice() };
  }
}

export function createSnapshot(store) {
  const body = {
    snapshotVersion: SNAPSHOT_VERSION,
    storeVersion: STORE_VERSION,
    ruleVersion: NOVA_RULE_VERSION,
    sessions: Object.values(store.data.sessions)
      .map(r => ({ ...structuredClone(r) }))
      .sort((a, b) => a.id.localeCompare(b.id))
  };
  return { ...body, checksum: hash128(stableStringify(body)) };
}

export async function importSnapshot(store, snap) {
  if (!snap || snap.snapshotVersion !== SNAPSHOT_VERSION ||
      snap.storeVersion !== STORE_VERSION || snap.ruleVersion !== NOVA_RULE_VERSION)
    throw new Error('快照版本或规则版本不匹配');
  const { checksum, ...body } = snap;
  if (checksum !== hash128(stableStringify(body))) throw new Error('快照校验和不匹配');
  if (!Array.isArray(snap.sessions)) throw new Error('快照会话列表非法');
  const valid = [];
  for (const rec of snap.sessions) {
    const v = verifySession(rec);
    if (!v.ok) throw new Error('快照会话未通过确定性重演: ' + rec.id + ' — ' + v.reason);
    valid.push(rec);
  }
  const imported = await store.write(data => {
    let added = 0, skipped = 0;
    for (const rec of valid) {
      if (data.sessions[rec.id]) { skipped++; continue; }
      data.sessions[rec.id] = structuredClone(rec);
      data.audit.push({ seq: data.audit.length + 1, action: 'IMPORT', targetId: rec.id, checksum: rec.checksum });
      added++;
    }
    return { data, added, skipped };
  });
  return { ok: true, total: valid.length, added: imported.added, skipped: imported.skipped };
}
