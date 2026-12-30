/* NOVA M5 · 人工标注与 B 轨评分校准（离线可复算，明确来源披露） */
import { hash128 } from '../src/hash.js';
import { canonicalStringify } from '../src/card.js';
import { JUDGE_DISCLOSURE } from '../src/judge.js';
import { cohenKappa, spearmanRho, round } from './util.js';

export const CALIBRATION_VERSION = 'nova-calibration-1.0.0';
export const TREND_KAPPA_MIN = 0.6;
export const TREND_AGREEMENT_MIN = 0.8;

export function calibrate(pairs, { threshold = 0.5 } = {}) {
  if (!Array.isArray(pairs) || pairs.length < 2) throw new Error('校准样本至少需要 2 条');
  const clean = [];
  for (const p of pairs) {
    if (p.human !== 0 && p.human !== 1) throw new Error('人工标注必须为 0/1');
    if (typeof p.score !== 'number' || !Number.isFinite(p.score) || p.score < 0 || p.score > 1)
      throw new Error('待校准分数必须位于 [0,1]');
    clean.push({ caseId: String(p.caseId || ''), human: p.human, score: p.score });
  }
  let tp = 0, fp = 0, fn = 0, tn = 0;
  const human = [], pred = [], scores = [];
  for (const p of clean) {
    const y = p.score >= threshold ? 1 : 0;
    if (p.human === 1 && y === 1) tp++;
    else if (p.human === 0 && y === 1) fp++;
    else if (p.human === 1 && y === 0) fn++;
    else tn++;
    human.push(p.human); pred.push(y); scores.push(p.score);
  }
  const n = clean.length;
  const kResult = cohenKappa(human, pred);
  const kappa = round(typeof kResult === 'number' ? kResult : kResult.kappa, 4);
  const rho = new Set(scores).size > 1 ? round(spearmanRho(human, scores), 4) : null;
  const pos = clean.filter(p => p.human === 1);
  const neg = clean.filter(p => p.human === 0);
  const mean = xs => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
  const directionOk = pos.length > 0 && neg.length > 0 && mean(pos.map(p => p.score)) > mean(neg.map(p => p.score));
  const agreement = round((tp + tn) / n, 4);
  const precision = tp + fp ? round(tp / (tp + fp), 4) : null;
  const recall = tp + fn ? round(tp / (tp + fn), 4) : null;
  const usableForTrendOnly = kappa >= TREND_KAPPA_MIN && agreement >= TREND_AGREEMENT_MIN && directionOk;
  return {
    version: CALIBRATION_VERSION, samples: n, threshold,
    matrix: { tp, fp, fn, tn }, agreement, precision, recall,
    kappa, rho, directionOk,
    status: usableForTrendOnly ? 'TREND_ONLY' : 'SUSPEND_TREND_ALERT',
    realLLM: false, disclosure: JUDGE_DISCLOSURE.statement
  };
}

/* 把「已达成共识的人工标注」与「B 轨评分」按 caseId 对拍，生成可复算公开报告 */
export function buildCalibrationReport({ consensus, scores, threshold = 0.5, source = 'offline-proxy-v1' }) {
  const pairs = [];
  for (const c of consensus) {
    if (c.consensus === null || c.consensus === undefined) continue;
    const s = scores[c.caseId];
    if (s === undefined) continue;
    pairs.push({ caseId: c.caseId, human: c.consensus, score: s });
  }
  const stats = calibrate(pairs, { threshold });
  const body = {
    version: CALIBRATION_VERSION, source,
    realLLM: false, judgeMode: source,
    disclosure: JUDGE_DISCLOSURE.statement,
    consensusCases: pairs.length,
    excludedDisputed: consensus.filter(c => c.consensus === null).length,
    stats
  };
  return { ...body, digest: hash128(canonicalStringify(body)), reproducible: true };
}

export function verifyCalibrationReport(report) {
  const { digest, reproducible, ...body } = report;
  if (reproducible !== true) return false;
  return hash128(canonicalStringify(body)) === digest;
}
