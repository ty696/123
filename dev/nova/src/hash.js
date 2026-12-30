/* NOVA · 确定性 128-bit 指纹（四通道混合 + 雪崩） */
export function fmix32(h) {
  h = h >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

export function hash128(input) {
  const s = String(input);
  let a = 0x811c9dc5, b = 0x9e3779b9, c = 0x243f6a88, d = 0xb7e15162;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    a = fmix32((a ^ ch) + Math.imul(i + 1, 0x01000193)) >>> 0;
    b = fmix32((b ^ ((ch << 7) | (ch >>> 9)) ^ a) >>> 0);
    c = fmix32((c + Math.imul(a ^ ch, 0x9e3779b1)) >>> 0);
    d = fmix32((d ^ (b + c + i)) >>> 0);
  }
  const h = (x) => (x >>> 0).toString(16).padStart(8, '0');
  return h(a) + h(b) + h(c) + h(d);
}

/* 确定性 PRNG（SplitMix64 的 32-bit 双字实现），禁用 Math.random */
export class DetRNG {
  constructor(seed = 1) {
    this.s0 = (seed >>> 0) || 0x9e3779b9;
    this.s1 = (fmix32(seed ^ 0x85ebca6b) >>> 0) || 0x243f6a88;
  }
  nextU32() {
    let x = this.s0 >>> 0;
    const y = this.s1 >>> 0;
    this.s0 = y;
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    this.s1 = (x ^ y) >>> 0;
    return (this.s1 + y) >>> 0;
  }
  nextInt(n) { return n <= 0 ? 0 : this.nextU32() % n; }
  pick(arr) { return arr[this.nextInt(arr.length)]; }
  snapshot() { return [this.s0, this.s1]; }
  restore(s) { this.s0 = s[0] >>> 0; this.s1 = s[1] >>> 0; }
}
