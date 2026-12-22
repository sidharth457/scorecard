import { type Bin, findBin } from "./bins";
import { type Grade, gradeFor } from "./grades";

export type Source = "agent" | "knowledge" | "deals";
export type Direction = "HIGHER_IS_RISKIER" | "HIGHER_IS_SAFER" | "UNKNOWN";

/** One line of the finished scorecard. */
export interface CardMetric {
  code: string;
  weightPct: number;
  tier: "PRIMARY" | "SECONDARY";
  bins: Bin[];
}

/** A metric's value for this merchant, or why there is none. */
export interface Measurement {
  code: string;
  value: number | null;
  transactions: number;
}

export interface ScoredMetric {
  code: string;
  /** Null when the metric could not be measured on this ledger. */
  value: number | null;
  score: number | null;
  bin: Bin | null;
  /** Share of the score after unmeasured metrics hand their weight to the rest. */
  weight: number;
  cardWeight: number;
  tier: CardMetric["tier"];
  transactions: number;
  /** Points this metric took off a perfect 100. */
  lost: number;
}

export interface Result {
  score: number | null;
  grade: Grade | null;
  metrics: ScoredMetric[];
}

const round = (v: number, places: number) => Math.round(v * 10 ** places + 1e-9) / 10 ** places;

export function scoreCard(card: readonly CardMetric[], measured: readonly Measurement[]): Result {
  const byCode = new Map(measured.map((m) => [m.code, m]));
  const rows = card.map((c) => {
    const m = byCode.get(c.code);
    const value = m?.value ?? null;
    const bin = value === null ? null : findBin(value, c.bins) ?? null;
    return { c, value, bin, transactions: m?.transactions ?? 0 };
  });
  const usable = rows.reduce((a, r) => a + (r.bin ? r.c.weightPct : 0), 0);
  const metrics = rows.map(({ c, value, bin, transactions }): ScoredMetric => {
    const weight = bin ? round((c.weightPct * 100) / usable, 4) : 0;
    return {
      code: c.code, value, bin, score: bin?.score ?? null, weight, cardWeight: c.weightPct, tier: c.tier,
      transactions, lost: bin ? (weight * (100 - bin.score)) / 100 : 0,
    };
  });
  const total = metrics.reduce((a, m) => a + m.weight, 0);
  const score = total ? Math.round(metrics.reduce((a, m) => a + m.weight * (m.score ?? 0), 0) / total + 1e-9) : null;
  return { score, grade: score === null ? null : gradeFor(score), metrics };
}
