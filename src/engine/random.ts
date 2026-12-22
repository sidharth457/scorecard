/** A repeatable 48-bit random generator: the same seed always gives the same draws. */
export class SeededRandom {
  private hi: number;
  private lo: number;

  constructor(seed: number, salt = "") {
    let hash = 0;
    for (let i = 0; i < salt.length; i++) hash = (Math.imul(31, hash) + salt.charCodeAt(i)) | 0;
    const start = BigInt.asUintN(48, BigInt(seed) ^ BigInt(hash) ^ 0x5deece66dn);
    this.hi = Number(start >> 24n);
    this.lo = Number(start & 0xffffffn);
  }

  /** The multiplier 0x5DEECE66D is split in two so no product leaves the safe integer range. */
  private next31(): number {
    const low = this.lo * 0xece66d + 0xb;
    this.hi = (this.hi * 0xece66d + this.lo * 0x5de + Math.floor(low / 0x1000000)) % 0x1000000;
    this.lo = low % 0x1000000;
    return this.hi * 128 + (this.lo >>> 17);
  }

  /** A whole number from 0 up to, not including, bound. */
  nextInt(bound: number): number {
    if ((bound & -bound) === bound) return Math.floor((bound * this.next31()) / 0x80000000);
    for (;;) {
      const bits = this.next31(), value = bits % bound;
      if (bits - value + (bound - 1) <= 0x7fffffff) return value;
    }
  }
}
