import type { CardMetric } from "./scorecard";

/** Scales weights to sum to 1 with each one inside [floor, cap]. */
export function capAndFloor(raw: number[], cap: number, floor: number): number[] {
  const n = raw.length;
  if (!n) return [];
  const sum = raw.reduce((a, v) => a + Math.max(0, v), 0);
  const w = raw.map((v) => (sum > 0 ? Math.max(0, v) / sum : 1 / n));
  if (n * floor > 1 + 1e-12 || n * cap < 1 - 1e-12) return w;
  const clamp = (v: number) => Math.max(floor, Math.min(cap, v));
  const clampedSum = (s: number) => w.reduce((a, v) => a + clamp(s * v), 0);
  let lo = 0, hi = 1;
  while (clampedSum(hi) < 1 && hi < 1e12) hi *= 2;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (clampedSum(mid) < 1) lo = mid;
    else hi = mid;
  }
  const out = w.map((v) => clamp(((lo + hi) / 2) * v));
  const inside = (v: number) => v > floor + 1e-12 && v < cap - 1e-12;
  const total = out.reduce((a, v) => a + v, 0), free = out.reduce((a, v) => a + (inside(v) ? v : 0), 0);
  return out.map((v) => (inside(v) ? v + ((1 - total) * v) / free : v));
}

/** Two-decimal percentages that add up to exactly 100. */
export function toPercents(shares: number[]): number[] {
  const units = shares.map((s) => Math.floor(s * 10_000 + 1e-9));
  const rest = shares.map((s, i) => s * 10_000 - units[i]);
  let left = 10_000 - units.reduce((a, b) => a + b, 0);
  const order = shares.map((_, i) => i).sort((a, b) => rest[b] - rest[a] || a - b);
  // A share that is already exact, such as a capped 30%, takes rounding slack last.
  for (const i of [...order.filter((i) => rest[i] >= 1e-6), ...order]) {
    if (left <= 0) break;
    units[i]++;
    left--;
  }
  return units.map((u) => u / 100);
}

export interface Anchor { code: string; anchorPct: number; protected: boolean }

export interface Weighted {
  code: string;
  tier: CardMetric["tier"];
  tierReason: string;
  weightPct: number;
  weightReason: string;
}

export const FLOOR = { PRIMARY: 8, SECONDARY: 4 } as const;
export const CAP = 30;
const cents = (v: number) => Math.round(v * 100 + 1e-9);

/** How far evidence lets a protected weight move from its starting point. */
export function band({ anchorPct }: Anchor): [number, number] {
  const room = Math.max(5, anchorPct * 0.5);
  return [Math.max(0, anchorPct - room), anchorPct + room];
}

/** Moves `delta` cents onto the largest weight that can take it. False when none can. */
function absorb(rows: Weighted[], delta: number, allowed: (r: Weighted, next: number) => boolean): boolean {
  const target = rows.filter((r) => allowed(r, r.weightPct + delta / 100)).sort((a, b) => b.weightPct - a.weightPct)[0];
  if (target) target.weightPct = (cents(target.weightPct) + delta) / 100;
  return !!target;
}

const within = (r: Weighted, next: number) => next >= FLOOR[r.tier] && next <= CAP;

/** Brings the agent's weights to exactly 100 inside the floors and cap, or throws what to fix. */
export function normalizeWeights(input: Weighted[]): Weighted[] {
  if (!input.length) throw new Error("No metrics were weighted.");
  const least = input.reduce((a, m) => a + FLOOR[m.tier], 0);
  if (least > 100) {
    throw new Error(`The minimum weights add up to ${least}, over 100. Make the least important PRIMARY metrics SECONDARY, or eliminate the least important unprotected metrics, until (primary * 8) + (secondary * 4) is at most 100.`);
  }
  const sum = input.reduce((a, m) => a + m.weightPct, 0);
  if (!(sum >= 50 && sum <= 200)) throw new Error(`The weights add up to ${sum}, but must add up to 100.`);

  let rows = input.map((m) => ({ ...m, weightPct: cents(m.weightPct) / 100 }));
  if (Math.abs(100 - sum) > 5) {
    // Too far off to patch: start from the floors and share out what is left.
    rows = input.map((m) => ({
      ...m, weightPct: cents(FLOOR[m.tier] + ((100 - least) * Math.max(0, m.weightPct)) / sum) / 100,
    }));
  }
  for (const r of rows) r.weightPct = Math.min(CAP, Math.max(FLOOR[r.tier], r.weightPct));
  return settle(rows, within);
}

/** Closes the gap to 100 in as few moves as possible. */
function settle(rows: Weighted[], allowed: (r: Weighted, next: number) => boolean): Weighted[] {
  let gap = 10_000 - rows.reduce((a, r) => a + cents(r.weightPct), 0);
  if (gap && absorb(rows, gap, allowed)) return rows;
  // No single metric can take it all, so spread it a cent at a time.
  while (gap) {
    const step = Math.sign(gap);
    const open = rows.filter((r) => allowed(r, r.weightPct + step / 100));
    if (!open.length) throw new Error("The weights cannot reach 100 within the floors and the cap of 30.");
    for (const r of open) {
      if (!gap) break;
      r.weightPct = (cents(r.weightPct) + step) / 100;
      gap -= step;
    }
  }
  return rows;
}

/** Checks that evidence-backed metrics survived near their starting weight. */
export function anchorProblem(rows: Weighted[], anchors: Anchor[]): string | null {
  const byCode = new Map(rows.map((r) => [r.code, r]));
  const guarded = anchors.filter((a) => a.protected);
  const missing = guarded.filter((a) => !byCode.has(a.code));
  if (missing.length) {
    return `Protected metrics were eliminated: ${missing.map((a) => a.code).join(", ")}. Put them back near their anchors and eliminate unprotected metrics instead.`;
  }
  const off = guarded.filter((a) => {
    const [low, high] = band(a), w = byCode.get(a.code)!.weightPct;
    return w < low || w > high;
  });
  return off.length ? `Protected weights are outside their allowed range: ${off.map((a) => {
    const [low, high] = band(a);
    return `${a.code} is ${byCode.get(a.code)!.weightPct}, allowed ${low.toFixed(2)} to ${high.toFixed(2)}`;
  }).join("; ")}. Move them inside and rebalance on unprotected metrics.` : null;
}

/** Last resort after the agent's second try: pulls protected weights into range and rebalances the rest. */
export function pullIntoBands(rows: Weighted[], anchors: Anchor[]): Weighted[] {
  const bands = new Map(anchors.filter((a) => a.protected).map((a) => [a.code, band(a)]));
  const out = rows.map((r) => {
    const b = bands.get(r.code);
    return b ? { ...r, weightPct: cents(Math.min(CAP, Math.max(FLOOR[r.tier], b[0], Math.min(b[1], r.weightPct)))) / 100 } : { ...r };
  });
  const inBand = (r: Weighted, next: number) => {
    const b = bands.get(r.code);
    return within(r, next) && (!b || (next >= b[0] && next <= b[1]));
  };
  try {
    return settle(out.map((r) => ({ ...r })), inBand);
  } catch {
    return settle(out, within);
  }
}

/** Starting weights for the surviving metrics, from the pool's shares. */
export function anchorsFor(codes: string[], pool: { code: string; importancePct: number; protected: boolean }[]): Anchor[] {
  const rows = codes.flatMap((c) => pool.find((p) => p.code === c) ?? []);
  const pct = toPercents(capAndFloor(rows.map((r) => r.importancePct), CAP / 100, 0));
  return rows.map((r, i) => ({ code: r.code, anchorPct: pct[i], protected: r.protected }));
}
