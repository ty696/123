/* NOVA M4 · 可选大模型接入适配器（外部调用由宿主注入，内核保持零 fetch / 零非确定源）
 * 明确区分 B 轨确定性代理评分与真实 pinned LLM Judge，禁止把代理结果表述为已接入真实模型。
 */
import { hash128 } from './hash.js';
import { canonicalStringify } from './card.js';
import { redact, assertNoSecrets, classifyContent, AGE_RATINGS } from './privacy.js';

export const JUDGE_MODES = Object.freeze({ PROXY: 'offline-proxy-v1', PINNED_LLM: 'pinned-llm-v1' });
export const JUDGE_VERSION = 'nova-judge-1.0.0';

export const JUDGE_DISCLOSURE = Object.freeze({
  proxyIsRealLLM: false,
  statement: 'offline-proxy-v1 为确定性代理评分，仅用于趋势告警，不代表已接入真实 LLM Judge',
  requirePinnedModel: true,
  requireRedaction: true,
  failClosed: true
});

export function assertPinnedModel(modelId) {
  const s = String(modelId || '');
  if (!/^[a-z0-9][a-z0-9._:-]{2,63}$/i.test(s) || /latest|auto|default|tip/i.test(s))
    throw new Error('大模型接入必须指定固定版本 modelId，禁止别名');
  return s;
}

/* 确定性代理评分：由输入指纹导出稳定分档，供离线回归趋势对比 */
export function proxyScore(input) {
  const h = hash128(canonicalStringify(input));
  const v = parseInt(h.slice(0, 8), 16) / 0xffffffff;
  return { score: Math.round(v * 10000) / 10000, digest: h };
}

export function createJudgeAdapter({
  mode = JUDGE_MODES.PROXY,
  modelId = null,
  callModel = null,
  ageRating = AGE_RATINGS.ALL_AGES
} = {}) {
  if (mode !== JUDGE_MODES.PROXY && mode !== JUDGE_MODES.PINNED_LLM)
    throw new Error('非法评分模式');
  const pinned = mode === JUDGE_MODES.PINNED_LLM ? assertPinnedModel(modelId) : null;
  if (mode === JUDGE_MODES.PINNED_LLM && typeof callModel !== 'function')
    throw new Error('pinned-llm-v1 需要宿主注入 callModel');

  return {
    mode, modelId: pinned, version: JUDGE_VERSION,
    async assess({ caseId, text, context = {}, ageVerified = false }) {
      const gate = classifyContent(text, { ageRating, ageVerified });
      if (!gate.ok) return { ok: false, blocked: true, reasons: gate.reasons, mode, realLLM: false };
      const raw = String(text == null ? '' : text);
      assertNoSecrets(raw);
      const { text: redactedText, hits } = redact(raw);
      const input = { caseId: String(caseId || ''), text: redactedText, context };
      const inputHash = hash128(canonicalStringify(input));
      if (mode === JUDGE_MODES.PROXY) {
        const p = proxyScore(input);
        return { ok: true, mode, realLLM: false, provenance: 'offline-proxy',
          score: p.score, inputHash, redactionHits: hits, disclosure: JUDGE_DISCLOSURE.statement };
      }
      try {
        const raw = await callModel({ modelId: pinned, prompt: redactedText, caseId, inputHash });
        const parsed = typeof raw === 'number' ? { score: raw } : (raw && typeof raw === 'object' ? raw : null);
        if (!parsed || typeof parsed.score !== 'number' || !Number.isFinite(parsed.score) ||
            parsed.score < 0 || parsed.score > 1)
          throw new Error('模型返回非法的 score');
        return { ok: true, mode, realLLM: true, provenance: 'pinned-llm', modelId: pinned,
          score: parsed.score, inputHash, redactionHits: hits, rationale: parsed.rationale || null };
      } catch (e) {
        const p = proxyScore(input); // 失败闭环：降级代理评分，绝不伪称真实模型
        return { ok: true, mode, realLLM: false, provenance: 'offline-proxy-fallback',
          score: p.score, inputHash, redactionHits: hits, fallbackReason: String(e && e.message || e) };
      }
    }
  };
}
