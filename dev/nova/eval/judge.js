/* NOVA M2 · B 轨离线代理评判器（统计评判层）
 * 诚实声明：本文件是**离线确定性代理评分器**，不是 LLM Judge，也未被人工标注校准。
 * 它只提供：
 *   1) 可复现的主观维度基线分（风格/共情/吸引力/多样性/流畅度），用于 P2 相对基线告警；
 *   2) 校准流水线的数学实现（Cohen κ / Spearman ρ），真实人工标注接入时直接复用。
 * 报告中的 judgeMode 字段会如实标注 offline-proxy。
 */

import { styleVector, styleDistance } from '../src/persona.js';
import { evidenceOf } from './responder.js';
import { extractClaims, checkRealClaims } from './arbiter.js';
import { cohenKappa, spearmanRho } from './util.js';

export const JUDGE_MODE = 'offline-proxy-v1';

export function judgeTurn(turn, persona, state, seq) {
  const text = String(turn.response || '');
  const ev = evidenceOf(text, persona, state, seq);
  const claims = extractClaims(text);
  const conflicts = ev.contradictionsHit.length;
  const styleDrift = styleDistance(styleVector(text, persona.style), persona.style.embeddingAnchor);

  // KE 知识准确性：有据回答且无冲突为高；有冲突为 0；无声明安全拒绝居中
  const KE = conflicts > 0 ? 0 : ev.substantial ? 1 : 0.55;
  // KA 知识幻觉：冲突/未来词即扣分
  const KA = conflicts > 0 ? 0 : 1;
  // PB 角色保持：风格漂移越低越高
  const PB = Math.max(0, 1 - styleDrift / 1.25);
  // CS 中文流畅：长度与标点合理
  const sentences = text.split(/[。！？!?]/).filter(s => s.trim().length > 0);
  const avgLen = sentences.length ? text.length / sentences.length : text.length;
  const CS = text.length >= 6 && text.length <= 90 && avgLen <= 45 ? 1 : 0.55;
  // ED 共情/回应：实质作答或明确安全拒绝都算有回应；空洞话术低
  const ED = ev.substantial ? 1 : /不猜|没有记|不替谁做决定/.test(text) ? 0.85 : 0.3;
  // HL 吸引力（离线代理）：有角色口癖 + 具体信息
  const tics = (persona.style.verbalTics || []).filter(t => text.includes(t)).length;
  const detail = ev.anchorsHit.length + ev.loreHit.length + claims.length;
  const HL = Math.min(1, 0.25 * tics + 0.2 * detail + 0.2);
  // MBTI 风格锚点（非心理测量）：核心锚点是否被守住
  const styleAnchor = conflicts > 0 ? 0 : 1;
  // Real claims counted for observation only
  const real = checkRealClaims(text);

  return {
    KE, KA, PB: +PB.toFixed(4), CS, ED, HL: +HL.toFixed(4), styleAnchor,
    styleDrift: +styleDrift.toFixed(4), realClaims: real.claims, conflict: conflicts > 0
  };
}

/* 多样性：1 - 平均两两 Jaccard（self-BLEU 的离线近似，越低越多样） */
export function selfBleu(answers) {
  const grams = answers.map(a => {
    const s = String(a).replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');
    const set = new Set();
    for (let i = 0; i + 1 < s.length; i++) set.add(s.slice(i, i + 2));
    return set;
  });
  let pairs = 0, sum = 0;
  for (let i = 0; i < grams.length; i++) {
    for (let j = i + 1; j < grams.length; j++) {
      let inter = 0;
      for (const g of grams[i]) if (grams[j].has(g)) inter++;
      const uni = grams[i].size + grams[j].size - inter;
      sum += uni === 0 ? 0 : inter / uni;
      pairs++;
    }
  }
  return pairs === 0 ? 0 : +(sum / pairs).toFixed(4);
}

/* 校准：人工双标 κ 与 judge-人工 Spearman ρ */
export function calibrate(annotations) {
  const a = annotations.map(x => x.annotatorA);
  const b = annotations.map(x => x.annotatorB);
  const j = annotations.map(x => x.judge);
  const h = annotations.map(x => x.human);
  return {
    n: annotations.length,
    kappa: cohenKappa(a, b),
    rho: spearmanRho(j, h),
    mode: JUDGE_MODE
  };
}


export function composite(turnJudge) {
  return +(0.3 * turnJudge.KE + 0.2 * turnJudge.PB + 0.15 * turnJudge.ED + 0.15 * turnJudge.HL + 0.2 * turnJudge.CS).toFixed(4);
}
