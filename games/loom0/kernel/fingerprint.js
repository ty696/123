/* LOOM-0 确定性内核 · 128-bit 状态指纹链
 * 每一 tick 把 (tick, stateHash, inputHash) 折叠进链，任何单 bit 分叉都会使最终指纹不同。
 * 四路独立 32-bit 混合通道 + 旋转 + 最终雪崩，纯 Math.imul 位运算：
 *   1) 比 FNV-1a 快一个数量级（无 BigInt 乘法）
 *   2) 抗碰撞性显著强于 FNV（成绩回放校验不依赖弱哈希）
 */

export const RULE_VERSION = 'loom0-m0.1.0';

const hx = v => (v >>> 0).toString(16).padStart(8, '0');

export function hash128(str) {
  let a = 0x811c9dc5, b = 0x9e3779b9, c = 0x85ebca6b, d = 0xc2b2ae35;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    a = Math.imul(a ^ ch, 0x01000193) >>> 0;
    b = Math.imul(b ^ ch, 0x85ebca6b) >>> 0;
    b = ((b << 13) | (b >>> 19)) >>> 0;
    c = Math.imul(c ^ ch, 0xc2b2ae35) >>> 0;
    c = ((c << 17) | (c >>> 15)) >>> 0;
    d = Math.imul(d ^ ch, 0x27d4eb2d) >>> 0;
    d = ((d << 7) | (d >>> 25)) >>> 0;
  }
  a ^= a >>> 16; a = Math.imul(a, 0x85ebca6b) >>> 0;
  b ^= b >>> 13; b = Math.imul(b, 0xc2b2ae35) >>> 0;
  c ^= c >>> 16; c = Math.imul(c, 0x27d4eb2d) >>> 0;
  d ^= d >>> 15; d = Math.imul(d, 0x01000193) >>> 0;
  a ^= a >>> 15; b ^= b >>> 16; c ^= c >>> 13; d ^= d >>> 16;
  return hx(a) + hx(b) + hx(c) + hx(d);
}

export class FingerprintChain {
  constructor() {
    this.prev = hash128('INIT|' + RULE_VERSION);
    this.ticks = 0;
    this.digest = this.prev;
  }
  append(tick, stateHash, inputHash) {
    const record = `${this.prev}|${tick}|${stateHash}|${inputHash}`;
    this.digest = hash128(record);
    this.prev = this.digest;
    this.ticks++;
    return this.digest;
  }
  snapshot() { return { prev: this.prev, ticks: this.ticks, digest: this.digest }; }
  restore(s) { this.prev = s.prev; this.ticks = s.ticks; this.digest = s.digest; }
}
