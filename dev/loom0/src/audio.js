/* LOOM-0 M3 · 音效提示表（纯数据协议，不依赖任何音频资源/随机源）
 * 表现层只消费 cue 参数；不影响模拟与指纹（与 M0 SIM_STREAMS 纪律一致）。
 */

export const AUDIO_CUES = {
  H: { sound: 'shimmer', freq: 528, ms: 140, gain: 0.35, pan: 0 },
  S: { sound: 'phase', freq: 392, ms: 120, gain: 0.3, pan: 0.1 },
  SDG: { sound: 'phase-down', freq: 294, ms: 120, gain: 0.3, pan: -0.1 },
  CNOT: { sound: 'link', freq: 660, ms: 180, gain: 0.4, pan: 0 },
  M: { sound: 'collapse', freq: 220, ms: 220, gain: 0.45, pan: 0 },
  success: { sound: 'resolve', freq: 784, ms: 480, gain: 0.5, pan: 0 },
  fail: { sound: 'muted', freq: 150, ms: 200, gain: 0.35, pan: 0 }
};

export function cueForGate(gate) {
  return { ...(AUDIO_CUES[gate] || AUDIO_CUES.fail), gate };
}

/* 指令序列 → cue 列表（tick 对齐） */
export function cuesForInstrs(instrs) {
  return instrs.map((instr, i) => ({
    tick: i + 1,
    gate: instr.g,
    cue: cueForGate(instr.g),
    qubits: instr.g === 'CNOT' ? [instr.c, instr.t] : (instr.q !== undefined ? [instr.q] : [])
  }));
}

/* 结算音：成功/失败 */
export function resultCue(ok) {
  return { tick: 0, gate: ok ? 'success' : 'fail', cue: { ...(ok ? AUDIO_CUES.success : AUDIO_CUES.fail) } };
}

/* 音量归一化（0..1），防止叠加削波 */
export function mixGain(cues) {
  const total = cues.reduce((a, c) => a + (c.cue?.gain || 0), 0);
  return total > 0 ? +(1 / Math.max(1, total)).toFixed(4) : 1;
}
