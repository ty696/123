/* NOVA M3 · 流式语音接口协议（分句 / 音色与语速 / 可替换后端 / 失败降级）
 * 默认离线字幕降级；不直接调用网络或宿主 API，后端由调用方注入。
 */
import { hash128 } from './hash.js';
import { canonicalStringify } from './card.js';
import { expressionProtocol } from './expression.js';

export const VOICE_PROTOCOL = 'nova-voice-v1';
export const DEFAULT_VOICE_PROFILE = Object.freeze({
  backend: 'offline-subtitle',
  voiceId: 'xinglan-calm-v1',
  rate: 1.0,
  pitch: 1.0,
  volume: 0.8,
  sampleRate: 24000,
  encoding: 'pcm16',
  streaming: true,
  maxSegmentChars: 24
});

const EMOTION_RATE = Object.freeze({
  calm: 1.0, curious: 1.05, guarded: 0.95, relieved: 1.0,
  resolute: 0.92, sorrowful: 0.9, stern: 0.92
});

/* 按标点分句 + 超长句定长切分；保证 segments.join('') === text（无损） */
export function segmentSpeech(text, opts = {}) {
  const s = String(text || '');
  const maxChars = Math.max(4, opts.maxSegmentChars || DEFAULT_VOICE_PROFILE.maxSegmentChars);
  const chunks = [];
  const chars = Array.from(s);
  let buf = '';
  const flush = () => { if (buf) { chunks.push(buf); buf = ''; } };
  for (const ch of chars) {
    buf += ch;
    if (/[。！？!?；;，,：:\n]/.test(ch) || Array.from(buf).length >= maxChars) flush();
  }
  flush();
  return chunks;
}

export function buildVoicePlan(text, opts = {}) {
  const profile = { ...DEFAULT_VOICE_PROFILE, ...(opts.profile || {}) };
  const state = opts.state || null;
  const segments = segmentSpeech(text, { maxSegmentChars: profile.maxSegmentChars }).map((seg, index) => {
    const expr = expressionProtocol({ state, text: seg, emotion: opts.emotion });
    const rate = Math.round(profile.rate * (EMOTION_RATE[expr.emotion] || 1) * 1000) / 1000;
    return {
      index,
      text: seg,
      textHash: hash128(seg),
      voiceId: profile.voiceId,
      rate,
      pitch: profile.pitch,
      volume: profile.volume,
      emotion: expr.emotion,
      expressionKey: expr.expressionKey,
      lipFrames: expr.lip.frames,
      durationMs: expr.lip.totalMs,
      encoding: profile.encoding,
      sampleRate: profile.sampleRate
    };
  });
  const planBody = { protocol: VOICE_PROTOCOL, profile, segments };
  return {
    ...planBody,
    planHash: hash128(canonicalStringify(planBody)),
    totalDurationMs: segments.reduce((a, b) => a + b.durationMs, 0)
  };
}

/* 后端契约：{ synthesize(segment, plan) -> Promise<{ok, audio?}> | {ok, audio?} }
 * 任一失败即降级为字幕，不改变剧情状态，不抛出到表现层。
 */
export function createVoiceGateway({ backend = null } = {}) {
  return {
    backend: backend ? backend.name || 'custom' : DEFAULT_VOICE_PROFILE.backend,
    async synthesize(plan) {
      const results = [];
      let degraded = false;
      let firstReason = null;
      for (const seg of plan.segments) {
        let res = null;
        if (backend && typeof backend.synthesize === 'function') {
          try {
            res = await backend.synthesize(seg, plan);
          } catch (e) {
            res = { ok: false, reason: String(e && e.message || e) };
          }
        } else {
          res = { ok: false, reason: 'NO_BACKEND' };
        }
        const ok = !!(res && res.ok);
        if (!ok) {
          degraded = true;
          if (!firstReason) firstReason = (res && res.reason) || 'SYNTH_FAILED';
        }
        results.push({
          index: seg.index,
          ok,
          degraded: !ok,
          reason: ok ? null : ((res && res.reason) || 'SYNTH_FAILED'),
          audio: ok ? (res.audio ?? null) : null,
          subtitle: ok ? (res.subtitle ?? seg.text) : seg.text,
          textHash: seg.textHash
        });
      }
      return {
        ok: true,
        protocol: VOICE_PROTOCOL,
        degraded,
        fallbackMode: degraded ? 'subtitle-only' : 'audio+subtitle',
        audioComplete: !degraded,
        reason: firstReason,
        planHash: plan.planHash,
        results,
        subtitle: results.map(r => r.subtitle).join('')
      };
    }
  };
}
