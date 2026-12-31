/* LOOM-0 可玩客户端 · 音效（WebAudio 程序化合成，消费内核 audio.js 的 cue 协议） */
import { AUDIO_CUES, cueForGate } from '../kernel/audio.js';

let ctx = null;
let enabled = true;

export function setSound(on) { enabled = !!on; }

function getCtx() {
  if (!enabled) return null;
  try {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  } catch { return null; }
}

function tone(cue, delay = 0, gainScale = 1) {
  const ac = getCtx();
  if (!ac) return;
  const t0 = ac.currentTime + delay;
  const dur = Math.max(0.05, (cue.ms || 150) / 1000);
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = (cue.sound === 'collapse' || cue.sound === 'phase-down') ? 'triangle' : 'sine';
  const f = cue.freq || 440;
  osc.frequency.setValueAtTime(f, t0);
  if (cue.sound === 'shimmer') osc.frequency.exponentialRampToValueAtTime(f * 1.5, t0 + dur);
  const peak = Math.max(0.001, (cue.gain || 0.3) * 0.42 * gainScale);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  let tail = gain;
  if (ac.createStereoPanner && typeof cue.pan === 'number') {
    const pan = ac.createStereoPanner();
    pan.pan.value = Math.max(-1, Math.min(1, cue.pan));
    gain.connect(pan);
    tail = pan;
  }
  osc.connect(gain);
  tail.connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.04);
}

export function playGateCue(g) {
  if (!enabled) return;
  tone(cueForGate(g));
}

export function playNamed(name) {
  if (!enabled) return;
  const c = AUDIO_CUES[name];
  if (!c) return;
  if (name === 'success') {
    tone(c, 0, 1);
    tone(c, 0.11, 0.8);
    tone(c, 0.22, 0.65);
  } else {
    tone(c);
  }
}

/* 成就点亮：上行四音琶音（程序化合成，不依赖内核 cue 表） */
export function playAchievement() {
  if (!enabled) return;
  const seq = [523.25, 659.25, 783.99, 1046.5];
  seq.forEach((freq, i) => tone({ sound: 'shimmer', freq, ms: 190, gain: 0.26 }, i * 0.09, 1));
}
