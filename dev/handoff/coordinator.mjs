#!/usr/bin/env node
/**
 * 协作协调器（A 协调者署名，loom0-dispatch-1.0.0）
 *
 * 用法：
 *   node handoff/coordinator.mjs status [--out <md路径>] [--json]
 *   node handoff/coordinator.mjs verify <任务ID>
 *   node handoff/coordinator.mjs next --actor <A|C|E|F>
 *   node handoff/coordinator.mjs check
 *
 * 约定：
 *   - 任务卡在 handoff/dispatch.json；状态不手填，全部由磁盘实况派生。
 *   - 只读：不写 dev/、不发网络请求、不打印任何密钥。
 *   - --root 省略时自动识别：根下有 handoff/roles.json 用根，否则用根下 dev/。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const CMD = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'status';
function opt(name, dflt) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
}
function has(name) { return argv.includes(name); }

function detectRoot() {
  const given = opt('--root', null);
  if (given) return path.resolve(given);
  if (fs.existsSync(path.join(process.cwd(), 'handoff', 'roles.json'))) return process.cwd();
  if (fs.existsSync(path.join(process.cwd(), 'dev', 'handoff', 'roles.json'))) return path.resolve(process.cwd(), 'dev');
  return process.cwd();
}
const ROOT = detectRoot();
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readJson = (p) => { try { return JSON.parse(read(p)); } catch { return null; } };

function loadDispatch() {
  const p = path.join(ROOT, 'handoff', 'dispatch.json');
  const d = readJson(p);
  if (!d || !Array.isArray(d.cards)) {
    console.error('FAIL: 无法读取 ' + p);
    process.exit(2);
  }
  return d;
}

function loadRoles() {
  const r = readJson(path.join(ROOT, 'handoff', 'roles.json'));
  return r || {};
}

function probeCredentials() {
  const envFile = process.env.NOVA_LLM_ENV_FILE || path.join(os.homedir(), '.codebuddy', 'nova-llm.env');
  let txt = read(envFile) || '';
  const pick = (k) => {
    const fromEnv = process.env[k];
    if (fromEnv && String(fromEnv).trim()) return String(fromEnv).trim();
    const m = txt.match(new RegExp('^' + k + '=(.*)$', 'm'));
    return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : '';
  };
  const ok = ['NOVA_LLM_ENDPOINT', 'NOVA_LLM_API_KEY', 'NOVA_LLM_MODEL_ID'].every(k => pick(k).length > 0);
  return { ok, detail: ok ? '凭据已配置（脱敏：不输出值）' : 'NO_CREDENTIALS（三项尚缺）' };
}

function probeHumanAnnotations() {
  const cands = [
    path.join(ROOT, '.nova-annotation-exchange', 'nova-annotation-import-report.json'),
    path.join(ROOT, '..', '.nova-annotation-exchange', 'nova-annotation-import-report.json')
  ];
  for (const p of cands) {
    const r = readJson(p);
    if (r && r.realHumanData === true && (r.recordCount || 0) > 0) return { ok: true, detail: '真实人工标注报告已落地' };
  }
  return { ok: false, detail: '真实人工标注尚未录入（无 realHumanData=true 的导入报告）' };
}

function evaluateRule(rule) {
  if (rule.kind === 'file') {
    const p = path.join(ROOT, rule.path);
    const t = read(p);
    if (t == null) return { ok: false, why: '缺文件 ' + rule.path };
    if (rule.contains && !t.includes(rule.contains)) return { ok: false, why: rule.path + ' 缺署名/关键词 ' + rule.contains };
    return { ok: true };
  }
  if (rule.kind === 'regexIn') {
    const t = read(path.join(ROOT, rule.path));
    if (t == null) return { ok: false, why: '缺文件 ' + rule.path };
    const re = new RegExp(rule.regex, 'm');
    if (!re.test(t)) return { ok: false, why: rule.path + ' 未匹配 ' + rule.regex };
    return { ok: true };
  }
  if (rule.kind === 'anyFile') {
    const dir = path.join(ROOT, rule.dir);
    let names = [];
    try { names = fs.readdirSync(dir); } catch {}
    const hit = names.find(n => n.startsWith(rule.prefix) && (!rule.ext || n.endsWith(rule.ext)));
    return hit ? { ok: true, why: '命中 ' + rule.dir + '/' + hit } : { ok: false, why: '缺 ' + rule.dir + '/' + rule.prefix + '*' + (rule.ext || '') };
  }
  if (rule.kind === 'external') {
    if (rule.probe === 'credentials') { const r = probeCredentials(); return { ok: r.ok, why: r.detail }; }
    if (rule.probe === 'human_annotations') { const r = probeHumanAnnotations(); return { ok: r.ok, why: r.detail }; }
    return { ok: false, why: '未知外部探针 ' + rule.probe };
  }
  return { ok: false, why: '未知规则类型 ' + rule.kind };
}

function evaluateCard(card) {
  if (card.kind === 'watch') return { state: 'ONGOING', missing: [], detail: '持续看护（无静态完成条件）' };
  if (card.kind === 'external') {
    const rules = (card.done || []).map(evaluateRule);
    const ok = card.probe === 'credentials' ? probeCredentials().ok
      : card.probe === 'human_annotations' ? probeHumanAnnotations().ok : false;
    return { state: ok ? 'VERIFIED' : 'BLOCKED_EXTERNAL', missing: ok ? [] : ['外部输入未到位'], detail: ok ? '已到位' : '等待外部输入' };
  }
  const rules = (card.done || []).map(evaluateRule);
  const fails = rules.filter(r => !r.ok);
  if (fails.length === 0) return { state: 'VERIFIED', missing: [], detail: '验收通过' };
  const anyPass = rules.some(r => r.ok);
  return {
    state: anyPass ? 'DELIVERED' : 'OPEN',
    missing: fails.map(f => f.why),
    detail: anyPass ? '部分证据已落盘，待补齐' : '未开始/未落盘'
  };
}

function snapshot() {
  const dispatch = loadDispatch();
  const roles = loadRoles();
  const out = dispatch.cards.map(card => ({ card, ...evaluateCard(card) }));
  return { dispatch, roles, rows: out };
}

function printStatus(asJson, outPath) {
  const { dispatch, roles, rows } = snapshot();
  if (asJson) {
    console.log(JSON.stringify({ version: dispatch.version, root: ROOT, activeActors: roles.activeActors || [], rows: rows.map(r => ({ id: r.card.id, owner: r.card.owner, title: r.card.title, state: r.state, missing: r.missing, verify: r.card.verify })) }, null, 2));
    return 0;
  }
  const lines = [];
  lines.push('# 协作状态总览（自动派生，不手填）');
  lines.push('');
  lines.push('- 派单版本：`' + dispatch.version + '`（A 协调者）');
  lines.push('- 在线角色：`' + (roles.activeActors || []).join(',') + '`');
  lines.push('- 数据根：`' + ROOT + '`');
  lines.push('');
  lines.push('| 任务 | 领端 | 状态 | 缺口 / 说明 | 验收命令 |');
  lines.push('|---|---|---|---|---|');
  for (const r of rows) {
    lines.push('| ' + [r.card.id, r.card.owner, r.state, r.missing.join('；') || r.detail, '`' + (r.card.verify || '-') + '`'].join(' | ') + ' |');
  }
  lines.push('');
  lines.push('> 状态由 `node handoff/coordinator.mjs status` 从磁盘实况派生：VERIFIED / DELIVERED / OPEN / BLOCKED_EXTERNAL / ONGOING。');
  const text = lines.join('\n') + '\n';
  process.stdout.write(text);
  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, text);
  }
  return 0;
}

function cmdVerify(id) {
  if (!id) { console.error('FAIL: 用法 verify <任务ID>'); return 2; }
  const { rows } = snapshot();
  const row = rows.find(r => r.card.id === id);
  if (!row) { console.error('FAIL: 未知任务 ' + id); return 2; }
  if (row.state === 'VERIFIED' || row.state === 'ONGOING') {
    console.log(JSON.stringify({ id, owner: row.card.owner, state: row.state, OK: true, detail: row.detail }, null, 2));
    return 0;
  }
  console.log(JSON.stringify({ id, owner: row.card.owner, state: row.state, OK: false, missing: row.missing, howto: row.card.howto || [] }, null, 2));
  return 1;
}

function cmdNext(actor) {
  if (!actor) { console.error('FAIL: 用法 next --actor <角色>'); return 2; }
  const { rows } = snapshot();
  const mine = rows.filter(r => r.card.owner === actor && !['VERIFIED', 'ONGOING'].includes(r.state));
  console.log(JSON.stringify({ actor, pending: mine.map(r => ({ id: r.card.id, title: r.card.title, state: r.state, missing: r.missing, howto: r.card.howto || [], verify: r.card.verify })) }, null, 2));
  return 0;
}

function cmdCheck() {
  const dispatch = loadDispatch();
  const roles = loadRoles();
  const active = new Set([...(roles.activeActors || []), 'A']);
  const errors = [];
  if (dispatch.version !== 'loom0-dispatch-1.0.0') errors.push('version 非 loom0-dispatch-1.0.0');
  if (dispatch.by !== 'A') errors.push('by 应为 A');
  const ids = new Set();
  for (const c of dispatch.cards) {
    if (!c.id || ids.has(c.id)) errors.push('任务 id 缺失或重复: ' + c.id);
    ids.add(c.id);
    if (!active.has(c.owner)) errors.push(c.id + ' 领端 ' + c.owner + ' 不在活跃角色集');
    if (!c.title) errors.push(c.id + ' 缺 title');
    if (!Array.isArray(c.done)) errors.push(c.id + ' done 应为数组');
    for (const r of (c.done || [])) {
      if (!['file', 'regexIn', 'anyFile', 'external'].includes(r.kind)) errors.push(c.id + ' 未知规则 ' + r.kind);
      if (r.path && (path.isAbsolute(r.path) || r.path.includes('..'))) errors.push(c.id + ' 路径不得绝对或越界: ' + r.path);
      if (r.kind === 'regexIn') { try { new RegExp(r.regex, 'm'); } catch { errors.push(c.id + ' 非法 regex'); } }
    }
    if (!c.verify) errors.push(c.id + ' 缺 verify 命令');
  }
  // 代签红线：已落盘的 C/E 署名文件不得由 A/F 冒充（粗粒度静态检查：文件存在但缺署名关键字已在 evaluateCard 报出）
  for (const c of dispatch.cards) {
    if (c.kind === 'deliverable' && c.owner !== 'A') {
      const ev = evaluateCard(c);
      if (ev.state === 'DELIVERED') {
        // 部分证据存在：允许，但要求 C/E 的交付物自身含本人署名（由 done 规则里的 contains 保证）
      }
    }
  }
  if (errors.length) {
    console.error('FAIL: dispatch.json 校验不通过:\n - ' + errors.join('\n - '));
    return 1;
  }
  console.log(JSON.stringify({ OK: true, cards: dispatch.cards.length, activeActors: [...active], note: 'dispatch.json 结构与角色边界校验通过' }, null, 1));
  return 0;
}

let code = 0;
if (CMD === 'status') code = printStatus(has('--json'), opt('--out', null));
else if (CMD === 'verify') code = cmdVerify(argv[1]);
else if (CMD === 'next') code = cmdNext(opt('--actor', null));
else if (CMD === 'check') code = cmdCheck();
else {
  console.log('用法: node handoff/coordinator.mjs {status|verify <id>|next --actor <角色>|check} [--root <dir>] [--out <md>] [--json]');
  code = 2;
}
process.exit(code);
