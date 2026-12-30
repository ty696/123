/* LOOM-0 M4 · 真实接口持久化层
 * 纪律：src/ 纯协议模块保持零 I/O；所有文件系统与并发事务封装在 server/。
 * 落盘策略：临时文件 + 原子重命名；启动时对全榜/全库按 M0 内核重放复核，损坏文件隔离不服务。
 */
import fs from 'node:fs';
import path from 'node:path';
import { Leaderboard } from '../src/leaderboard.js';
import { CommunityHub } from '../src/community.js';
import { stableStringify, dailyChallenge } from '../src/daily.js';
import { RULE_VERSION } from '../src/fingerprint.js';

export const STORE_VERSION = 1;

function atomicWriteJson(file, obj) {
  const tmp = file + '.tmp';
  const body = JSON.stringify(obj, null, 2) + '\n';
  fs.writeFileSync(tmp, body, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    // Windows 下若目标被其他进程短暂占用，退回复制覆盖并清理临时文件
    if (e.code !== 'EPERM' && e.code !== 'EACCES') throw e;
    fs.copyFileSync(tmp, file);
    fs.unlinkSync(tmp);
  }
}

export class M4Store {
  constructor({ dataDir, campaign, boardMode = 'campaign' }) {
    if (!dataDir || !campaign) throw new Error('M4Store 需要 dataDir 与 campaign');
    this.dataDir = path.resolve(dataDir);
    this.campaign = campaign;
    this.boardMode = boardMode;
    this.board = new Leaderboard({ campaign, mode: boardMode });
    this.hub = new CommunityHub();
    this.recovery = [];
    this.queue = Promise.resolve();
    this.loaded = false;
  }

  _quarantine(name, reason) {
    const src = path.join(this.dataDir, name);
    const dst = path.join(this.dataDir, name.replace(/\.json$/, '') + '.quarantine-' +
      (this.recovery.length + 1) + '.json');
    fs.renameSync(src, dst);
    this.recovery.push({ file: name, quarantine: path.basename(dst), reason });
  }

  _readState(name, expectedKeys) {
    const file = path.join(this.dataDir, name);
    if (!fs.existsSync(file)) return null;
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      this._quarantine(name, 'BAD_JSON');
      return null;
    }
    if (!data || data.version !== STORE_VERSION || data.ruleVersion !== RULE_VERSION ||
        expectedKeys.some(k => !Array.isArray(data[k]))) {
      this._quarantine(name, 'BAD_SCHEMA');
      return null;
    }
    return data;
  }

  load() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.recovery = [];
    const b = this._readState('board.json', ['rows']);
    if (b) {
      if (b.mode !== this.boardMode) {
        this._quarantine('board.json', 'MODE_MISMATCH');
      } else {
        const board = new Leaderboard({ campaign: this.campaign, mode: this.boardMode, store: b.rows });
        const check = board.verifyAll();
        if (!check.ok) this._quarantine('board.json', 'FAIL_BOARD_INTEGRITY:' + JSON.stringify(check.bad));
        else this.board = board;
      }
    }
    const c = this._readState('community.json', ['records']);
    if (c) {
      const hub = new CommunityHub({ store: c.records });
      const check = hub.verifyAll();
      if (!check.ok) this._quarantine('community.json', 'FAIL_COMMUNITY_INTEGRITY:' + JSON.stringify(check.bad));
      else this.hub = hub;
    }
    this.loaded = true;
    return this.status({ verify: false });
  }

  _saveBoard() {
    atomicWriteJson(path.join(this.dataDir, 'board.json'), {
      version: STORE_VERSION,
      ruleVersion: RULE_VERSION,
      mode: this.boardMode,
      rows: this.board.rows
    });
  }

  _saveCommunity() {
    atomicWriteJson(path.join(this.dataDir, 'community.json'), {
      version: STORE_VERSION,
      ruleVersion: RULE_VERSION,
      records: this.hub.records
    });
  }

  /* 串行化所有写事务，防止并发提交造成 seq 竞争或写覆盖 */
  withLock(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  submitBoard(payload) {
    return this.withLock(async () => {
      const len = this.board.rows.length;
      const r = this.board.submit(payload);
      if (!r.ok) return r;
      try {
        this._saveBoard();
      } catch (e) {
        this.board.rows.length = len; // 事务回滚，保持内存与磁盘一致
        throw e;
      }
      return r;
    });
  }

  publishCommunity(payload) {
    return this.withLock(async () => {
      const len = this.hub.records.length;
      const r = this.hub.publish(payload);
      if (!r.ok) return r;
      try {
        this._saveCommunity();
      } catch (e) {
        this.hub.records.length = len;
        throw e;
      }
      return r;
    });
  }

  status({ verify = true } = {}) {
    const boardCheck = verify ? this.board.verifyAll() : { ok: true, checked: this.board.rows.length, bad: [] };
    const communityCheck = verify ? this.hub.verifyAll() : { ok: true, checked: this.hub.records.length, bad: [] };
    return {
      ok: boardCheck.ok && communityCheck.ok,
      board: { mode: this.boardMode, rows: this.board.rows.length, integrity: boardCheck },
      community: { records: this.hub.records.length, integrity: communityCheck },
      recovery: this.recovery.map(r => ({ ...r }))
    };
  }

  /* 当前规则的每日挑战摘要（供健康检查与客户端对齐） */
  todaySample(date) {
    const c = dailyChallenge(date, this.campaign);
    const { level, ...meta } = c;
    void level;
    return meta;
  }
}

export function canonicalBoardPayload(body, campaign) {
  const pid = String(body.playerId || '');
  if (!pid || pid.trim() !== pid || /[\u0000-\u001f\u007f<>]/.test(pid))
    return { ok: false, reason: 'FAIL_PLAYER', detail: 'playerId 含非法字符' };
  /* 服务端权威：关卡只能来自 campaign；客户端 level 仅允许与权威关卡完全一致 */
  if (body.level !== undefined && body.level !== null) {
    const hashOf = (o) => stableStringify(o);
    const canonical = campaign.levels.find(l => l.id === body.levelId);
    if (!canonical || hashOf(body.level) !== hashOf(canonical))
      return { ok: false, reason: 'FAIL_LEVEL_HASH', detail: '关卡体与权威关卡池不一致' };
  }
  const canonical = campaign.levels.find(l => l.id === body.levelId);
  if (!canonical) return { ok: false, reason: 'FAIL_LEVEL_HASH', detail: '关卡不在权威关卡池中' };
  const date = body.date === undefined ? null : body.date;
  let challenge = body.challenge === undefined ? null : body.challenge;
  if (date !== null) {
    let want;
    try { want = dailyChallenge(date, campaign); }
    catch (e) { return { ok: false, reason: 'FAIL_DAILY', detail: String(e.message || e) }; }
    if (challenge && stableStringify(challenge) !== stableStringify(want))
      return { ok: false, reason: 'FAIL_DAILY', detail: '挑战摘要与服务端复算不一致' };
    challenge = want; // 以服务端复算结果为准，客户端无法注入伪造字段
  }
  return {
    ok: true,
    payload: {
      playerId: body.playerId,
      date,
      levelId: body.levelId,
      level: canonical,
      instrs: body.instrs,
      claimed: body.claimed === undefined ? null : body.claimed,
      challenge
    }
  };
}
