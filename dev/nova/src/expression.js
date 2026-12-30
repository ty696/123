/* NOVA M3 · Live2D/2D 表情与口型协议（纯协议 + 确定性映射，不绑定任何渲染器）
 * 情绪标签 -> 表情键与参数；台词 -> 口型帧序列；全部离线可复算。
 */
import { hash128 } from './hash.js';
import { canonicalStringify } from './card.js';

export const EXPRESSION_PROTOCOL = 'nova-expression-v1';

/* 情绪 -> 表情键（Live2D 参数名与取值范围均在协议层固定） */
export const EMOTION_MAP = Object.freeze({
  calm:      { key: 'neutral_soft',   params: { brow: 0.00, eye: 0.15, mouth: 0.10 }, priority: 1 },
  curious:   { key: 'curious_raise',  params: { brow: 0.35, eye: 0.20, mouth: 0.05 }, priority: 2 },
  guarded:   { key: 'guarded_narrow', params: { brow: -0.20, eye: -0.35, mouth: -0.15 }, priority: 2 },
  relieved:  { key: 'relieved_warm',  params: { brow: 0.10, eye: 0.25, mouth: 0.30 }, priority: 2 },
  resolute:  { key: 'resolute_steady',params: { brow: -0.10, eye: -0.10, mouth: -0.20 }, priority: 2 },
  sorrowful: { key: 'sorrow_down',    params: { brow: -0.30, eye: -0.25, mouth: -0.35 }, priority: 2 },
  stern:     { key: 'stern_firm',     params: { brow: -0.35, eye: -0.40, mouth: -0.25 }, priority: 3 }
});

export const VISEME_DURATION = Object.freeze({ A: 90, I: 70, U: 80, E: 80, O: 90, N: 60, CLOSE: 120 });
const VISEME_CYCLE = ['A', 'I', 'U', 'E', 'O', 'N'];
const PUNCT = /[。！？!?；;，,、：:…—\-\s\n]/;
const HARD_PUNCT = /[。！？!?；;]/;

const clamp3 = (v) => Math.max(-1, Math.min(1, Math.round(v * 1000) / 1000));

/* 由已受 Critic 校验的状态与台词推导情绪标签；只读，不产生新事实 */
export function inferEmotion(state, text = '', opts = {}) {
  const s = String(text || '');
  const candidates = [];
  if (/第七档案令|不得口头透露|先确认一件事|坐标/.test(s)) candidates.push('guarded');
  if (/记下了|归档/.test(s)) candidates.push('calm');
  if (/为什么|来历|\?|？/.test(s)) candidates.push('curious');
  if (/风灯|送信人|潮汐夜/.test(s)) candidates.push('sorrowful');
  if (/不会|不轻易|守住/.test(s)) candidates.push('resolute');
  if (/谢谢|放下|安/.test(s)) candidates.push('relieved');
  if (opts.emotion && EMOTION_MAP[opts.emotion]) return opts.emotion;
  if (candidates.length) {
    // 取协议优先级最高者；同优先级取先出现者，避免情感抖动
    return candidates.reduce((best, cur) =>
      EMOTION_MAP[cur].priority > EMOTION_MAP[best].priority ? cur : best, candidates[0]);
  }
  const guard = state?.relationship?.guard ?? 50;
  if (guard >= 60) return 'guarded';
  if (guard <= 25) return 'relieved';
  return 'calm';
}

/* 台词 -> 口型帧序列：逐码点确定性映射；标点产生停顿帧；长度有上限 */
export function lipFrames(text, opts = {}) {
  const maxFrames = opts.maxFrames ?? 160;
  const s = Array.from(String(text || ''));
  const frames = [];
  let totalMs = 0;
  for (let i = 0; i < s.length && frames.length < maxFrames - 1; i++) {
    const ch = s[i];
    let viseme, durationMs;
    if (PUNCT.test(ch)) {
      viseme = 'CLOSE';
      durationMs = HARD_PUNCT.test(ch) ? 240 : VISEME_DURATION.CLOSE;
    } else if (/[A-Za-z0-9]/.test(ch)) {
      viseme = VISEME_CYCLE[ch.charCodeAt(0) % VISEME_CYCLE.length];
      durationMs = VISEME_DURATION[viseme];
    } else {
      // 汉字按 Unicode 码点确定性分配口型，避免依赖外部词典或随机数
      viseme = VISEME_CYCLE[(ch.codePointAt(0) + i) % VISEME_CYCLE.length];
      durationMs = VISEME_DURATION[viseme];
    }
    frames.push({ index: frames.length, viseme, durationMs });
    totalMs += durationMs;
  }
  if (!frames.length || frames[frames.length - 1].viseme !== 'CLOSE') {
    const durationMs = VISEME_DURATION.CLOSE;
    frames.push({ index: frames.length, viseme: 'CLOSE', durationMs });
    totalMs += durationMs;
  }
  return { frames, totalMs, textHash: hash128(String(text || '')) };
}

/* 生成表情 + 口型协议包；参数受羁绊/防备微调但严格 clamp 在 [-1,1] */
export function expressionProtocol({ state, text, emotion, opts = {} }) {
  const tag = inferEmotion(state, text, { emotion });
  const e = EMOTION_MAP[tag];
  const guard = state?.relationship?.guard ?? 50;
  const trust = state?.relationship?.trust ?? 0;
  const adj = (guard - 50) / 500; // [-0.1, 0.1]
  const parameters = {
    brow: clamp3(e.params.brow - adj * 0.5),
    eye: clamp3(e.params.eye - adj),
    mouth: clamp3(e.params.mouth + (trust / 1000))
  };
  const lip = lipFrames(text, opts);
  const blinkAt = String(text || '').length > 0 ? [Math.floor(lip.frames.length / 3), Math.floor(lip.frames.length * 2 / 3)] : [];
  const payload = {
    protocol: EXPRESSION_PROTOCOL,
    emotion: tag,
    expressionKey: e.key,
    parameters,
    blinkFrames: blinkAt.filter((v, i, a) => v > 0 && v < lip.frames.length && a.indexOf(v) === i),
    lip
  };
  return { ...payload, protocolHash: hash128(canonicalStringify(payload)) };
}
