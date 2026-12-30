/* LOOM-0 确定性内核 · 分流 PRNG
 * 纪律：不同用途（测量 / 关卡 / 表现）使用独立流，任一处改动随机数不会引起全局重演分叉。
 * SplitMix64：状态仅 64 bit，可精确序列化，跨平台逐位一致。
 */

const MASK64 = 0xffffffffffffffffn;
const GOLDEN = 0x9e3779b97f4a7c15n;

export function fnv1a64(str) {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < str.length; i++) {
    h ^= BigInt(str.charCodeAt(i));
    h = (h * 0x100000001b3n) & MASK64;
  }
  return h;
}

export function mixSeed(seed, label) {
  let s = (BigInt(seed) ^ fnv1a64(String(label))) & MASK64;
  s = (s + GOLDEN) & MASK64;
  s = ((s ^ (s >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  s = ((s ^ (s >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return s ^ (s >> 31n);
}

export class StreamPRNG {
  constructor(seed, label = 'default') {
    this.label = String(label);
    this.state = mixSeed(seed, this.label);
  }
  nextU64() {
    this.state = (this.state + GOLDEN) & MASK64;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
    return z ^ (z >> 31n);
  }
  nextBit() { return Number(this.nextU64() & 1n); }
  nextInt(maxExclusive) {
    if (maxExclusive <= 1) return 0;
    // 拒绝采样，避免取模偏差
    const n = BigInt(maxExclusive);
    const limit = (1n << 64n) - ((1n << 64n) % n);
    let x;
    do { x = this.nextU64(); } while (x >= limit);
    return Number(x % n);
  }
  snapshot() { return this.state.toString(16); }
  restore(hex) { this.state = BigInt('0x' + hex) & MASK64; }
}

export class PRNGHub {
  constructor(seed) {
    this.seed = BigInt(seed) & MASK64;
    this.streams = new Map();
  }
  stream(label) {
    if (!this.streams.has(label)) this.streams.set(label, new StreamPRNG(this.seed, label));
    return this.streams.get(label);
  }
  snapshot() {
    const out = {};
    for (const [k, v] of this.streams) out[k] = v.snapshot();
    return out;
  }
  restore(snap) {
    this.streams.clear();
    for (const [k, v] of Object.entries(snap)) this.stream(k).restore(v);
  }
}
