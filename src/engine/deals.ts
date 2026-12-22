import type { Bin } from "./bins";
import { toDay } from "./dates";
import { SeededRandom } from "./random";
import type { Direction } from "./scorecard";

export interface IndustryCode { code: string; title: string; confidence: number }

/** One deal the lender already funded. */
export interface PastDeal {
  id: string;
  name: string;
  industries: IndustryCode[];
  attributes: Record<string, unknown>;
  funded: string | null;
  bad: boolean;
  metrics: Record<string, number>;
}

/** What we know about the new merchant, for finding similar deals. */
export interface LiveMerchant {
  industries: IndustryCode[];
  attributes: Record<string, unknown>;
  asOf: string;
}

export const CONFIG = {
  /** A deal funded this many months ago counts half as much as one funded today. */
  halfLifeMonths: 12,
  minBads: 10, credibility: 30, giniFloor: 0.05, topK: 15, resamples: 200, stability: 0.7,
  minRowsForBins: 200, binCount: 5, correlation: 0.7, minIndustryMatch: 0.15, seed: 42,
};

export interface DealStat {
  code: string;
  /** Minus 1 to 1: how well the metric alone ranks bad deals above good ones. */
  gini: number;
  low: number;
  high: number;
  /** Share of resamples in which the metric made the shortlist. */
  stability: number;
  n: number;
  direction: Direction;
  picked: boolean;
  why: string | null;
}

export interface DealNomination {
  code: string;
  importance: number;
  confidence: number;
  direction: Direction;
  gini: number;
  low: number;
  high: number;
  n: number;
  bins: Bin[] | null;
  /** Share of similar deals in each bin that went bad. */
  badRates: number[] | null;
}

export interface DealAnalysis {
  abstained: string | null;
  confidence: number;
  total: number;
  similar: number;
  similarBad: number;
  effectiveDeals: number;
  effectiveBads: number;
  nominations: DealNomination[];
  stats: DealStat[];
  clusters: string[][];
  closest: { id: string; name: string; bad: boolean; match: number; industry: string }[];
}

// Similarity

export function industryLevel(a: string, b: string): number {
  const x = a.trim(), y = b.trim();
  if (!x || !y) return 0;
  if (x === y) return 1;
  const same = (n: number) => x.length >= n && y.length >= n && x.slice(0, n) === y.slice(0, n);
  return same(4) ? 0.6 : same(3) ? 0.3 : same(2) ? 0.15 : 0;
}

function industryMatch(a: IndustryCode[], b: IndustryCode[]): number {
  let num = 0, den = 0;
  for (const x of a) for (const y of b) {
    const pair = Math.max(0, x.confidence) * Math.max(0, y.confidence);
    num += pair * industryLevel(x.code, y.code);
    den += pair;
  }
  return den > 0 ? num / den : 0;
}

const unknown = (v: unknown) => v === null || v === undefined || (typeof v === "string" && /^\s*(not found)?\s*$/i.test(v));

function agree(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) / Math.max(1, Math.abs(a), Math.abs(b)) <= 0.25;
  }
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

/** From 0.5, when nothing shared agrees, to 1. */
function attributeMatch(a: Record<string, unknown>, b: Record<string, unknown>): number {
  const shared = Object.keys(a).filter((k) => !unknown(a[k]) && !unknown(b[k]));
  return shared.length ? 0.5 + (0.5 * shared.filter((k) => agree(a[k], b[k])).length) / shared.length : 1;
}

/** Whole calendar months between two dates, plus the leftover days. */
function ageMonths(funded: string, asOf: string): number {
  const [y1, m1, d1] = funded.split("-").map(Number), [y2, m2, d2] = asOf.split("-").map(Number);
  let months = (y2 - y1) * 12 + (m2 - m1), days = d2 - d1;
  if (months > 0 && days < 0) {
    months--;
    const at = y1 * 12 + (m1 - 1) + months;
    const lastDay = new Date(Date.UTC(Math.floor(at / 12), (at % 12) + 1, 0)).getUTCDate();
    const back = Date.UTC(Math.floor(at / 12), at % 12, Math.min(d1, lastDay)) / 86_400_000;
    days = toDay(asOf) - back;
  } else if (months < 0 && days > 0) {
    months++;
    days -= new Date(Date.UTC(y2, m2, 0)).getUTCDate();
  }
  return months + days / 30.4375;
}

function weigh(live: LiveMerchant, deal: PastDeal): { industry: number; weight: number } {
  const industry = industryMatch(live.industries, deal.industries);
  const age = deal.funded ? ageMonths(deal.funded, live.asOf) : 0;
  const recency = age <= 0 ? 1 : 0.5 ** (age / CONFIG.halfLifeMonths);
  return { industry, weight: industry * attributeMatch(live.attributes, deal.attributes) * recency };
}

/** How many equally weighted rows these weights are worth. */
function effectiveCount(weights: number[]): number {
  let sum = 0, squares = 0;
  for (const w of weights) if (w > 0) {
    sum += w;
    squares += w * w;
  }
  return squares > 0 ? (sum * sum) / squares : 0;
}

// Ranking power

/** Rows with a value and some weight, lowest value first. */
function sortedRows(values: Float64Array, weights: Float64Array): Int32Array {
  const rows: number[] = [];
  for (let i = 0; i < values.length; i++) if (!Number.isNaN(values[i]) && weights[i] > 0) rows.push(i);
  return Int32Array.from(rows.sort((a, b) => values[a] - values[b]));
}

/** Weighted Gini. `times` says how often each row was drawn, so resampling needs no new sort. */
function giniOf(order: Int32Array, values: Float64Array, bad: Uint8Array, weights: Float64Array, times?: Int32Array): number {
  let totalBad = 0, totalGood = 0;
  for (const i of order) {
    const w = times ? weights[i] * times[i] : weights[i];
    if (bad[i]) totalBad += w;
    else totalGood += w;
  }
  if (totalBad === 0 || totalGood === 0) return 0;
  let below = 0, area = 0;
  for (let k = 0; k < order.length;) {
    const v = values[order[k]];
    let tieBad = 0, tieGood = 0;
    for (; k < order.length && values[order[k]] === v; k++) {
      const i = order[k], w = times ? weights[i] * times[i] : weights[i];
      if (bad[i]) tieBad += w;
      else tieGood += w;
    }
    area += tieBad * (below + 0.5 * tieGood);
    below += tieGood;
  }
  return (2 * area) / (totalBad * totalGood) - 1;
}

export function gini(values: number[], bad: boolean[], weights: number[]): number {
  const v = Float64Array.from(values), w = Float64Array.from(weights);
  return giniOf(sortedRows(v, w), v, Uint8Array.from(bad, Number), w);
}

function drawInto(times: Int32Array, rng: SeededRandom) {
  times.fill(0);
  for (let i = 0; i < times.length; i++) times[rng.nextInt(times.length)]++;
}

function percentile(sorted: number[], q: number): number {
  const pos = q * (sorted.length - 1), lo = Math.floor(pos);
  return sorted[lo] + (pos - lo) * (sorted[Math.min(sorted.length - 1, lo + 1)] - sorted[lo]);
}

// Metrics that move together

function correlation(a: Float64Array, b: Float64Array, w: Float64Array): number {
  let sw = 0, ma = 0, mb = 0;
  const use = (i: number) => !Number.isNaN(a[i]) && !Number.isNaN(b[i]) && w[i] > 0;
  for (let i = 0; i < a.length; i++) if (use(i)) {
    sw += w[i];
    ma += w[i] * a[i];
    mb += w[i] * b[i];
  }
  if (sw <= 0) return 0;
  ma /= sw;
  mb /= sw;
  let cov = 0, va = 0, vb = 0;
  for (let i = 0; i < a.length; i++) if (use(i)) {
    const da = a[i] - ma, db = b[i] - mb;
    cov += w[i] * da * db;
    va += w[i] * da * da;
    vb += w[i] * db * db;
  }
  return va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : 0;
}

function clustersOf(columns: Map<string, Float64Array>, w: Float64Array): string[][] {
  const codes = [...columns.keys()].sort();
  const group = codes.map((_, i) => i);
  const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
  for (let i = 0; i < codes.length; i++) for (let j = i + 1; j < codes.length; j++) {
    if (root(i) !== root(j) && Math.abs(correlation(columns.get(codes[i])!, columns.get(codes[j])!, w)) >= CONFIG.correlation) {
      group[Math.max(root(i), root(j))] = Math.min(root(i), root(j));
    }
  }
  const out = new Map<number, string[]>();
  codes.forEach((c, i) => out.set(root(i), [...(out.get(root(i)) ?? []), c]));
  return [...out.values()].filter((c) => c.length > 1);
}

// Bins at even slices of the similar deals

function quantile(order: Int32Array, values: Float64Array, w: Float64Array, q: number): number {
  let total = 0, sum = 0;
  for (const i of order) total += w[i];
  for (const i of order) {
    sum += w[i];
    if (sum >= q * total) return values[i];
  }
  return values[order[order.length - 1]];
}

const plain = (v: number) => {
  const s = String(v);
  return s.includes("e") ? v.toFixed(20).replace(/\.?0+$/, "") : s;
};

function binsFor(order: Int32Array, values: Float64Array, bad: Uint8Array, w: Float64Array, direction: Direction) {
  const lowest = values[order[0]], highest = values[order[order.length - 1]];
  const edges: number[] = [];
  for (let k = 1; k < CONFIG.binCount; k++) {
    const e = Number(quantile(order, values, w, k / CONFIG.binCount).toPrecision(6));
    if (e > lowest && e <= highest && (!edges.length || e > edges[edges.length - 1])) edges.push(e);
  }
  const count = edges.length + 1;
  const badWeight = Array<number>(count).fill(0), allWeight = Array<number>(count).fill(0);
  for (const i of order) {
    const b = edges.filter((e) => values[i] >= e).length;
    allWeight[b] += w[i];
    if (bad[i]) badWeight[b] += w[i];
  }
  const badRates = allWeight.map((a, b) => (a > 0 ? badWeight[b] / a : NaN));
  const bins = badRates.map((rate, b): Bin => {
    const fromSafest = direction === "HIGHER_IS_SAFER" ? count - 1 - b : b;
    const score = count === 1 ? 50 : Math.round(100 - (100 * (fromSafest + 0.5)) / count);
    const boundary = !edges.length ? ">= -1000000000000" : b === 0 ? `< ${plain(edges[0])}`
      : b === edges.length ? `>= ${plain(edges[b - 1])}` : `>= ${plain(edges[b - 1])} AND < ${plain(edges[b])}`;
    const share = Number.isNaN(rate) ? "" : ` ${(rate * 100).toFixed(1)}% of similar deals here went bad.`;
    return { boundary, score: Math.max(1, Math.min(100, score)), description: `Band ${b + 1} of ${count} among similar deals.${share}` };
  });
  return { bins, badRates };
}

/** Similar deals with the weight each one carries. */
export function findSimilar(live: LiveMerchant, deals: PastDeal[]) {
  const similar: PastDeal[] = [], weights: number[] = [];
  for (const deal of deals) {
    const { industry, weight } = weigh(live, deal);
    if (industry < CONFIG.minIndustryMatch || weight <= 0) continue;
    similar.push(deal);
    weights.push(weight);
  }
  return { similar, weights };
}

/** Finds which metrics separated good deals from bad among deals like this one. Pure statistics, no AI. */
export function analyzeDeals(live: LiveMerchant, deals: PastDeal[], codes: string[]): DealAnalysis {
  const { similar, weights } = findSimilar(live, deals);
  const n = similar.length;
  const w = Float64Array.from(weights), bad = Uint8Array.from(similar, (d) => Number(d.bad));
  const effectiveBads = effectiveCount(weights.filter((_, i) => bad[i]));
  const base: DealAnalysis = {
    abstained: null, confidence: 0, total: deals.length, similar: n, similarBad: similar.filter((d) => d.bad).length,
    effectiveDeals: effectiveCount(weights), effectiveBads, nominations: [], stats: [], clusters: [],
    closest: similar.map((d, i) => ({
      id: d.id, name: d.name, bad: d.bad, match: weights[i],
      industry: [...d.industries].sort((a, b) => b.confidence - a.confidence)[0]?.title ?? "",
    })).sort((a, b) => b.match - a.match || (a.id < b.id ? -1 : 1)).slice(0, 25),
  };
  if (!n) return { ...base, abstained: "None of the past deals are in a similar industry." };
  if (effectiveBads < CONFIG.minBads) {
    return {
      ...base,
      abstained: `Similar past deals hold only ${effectiveBads.toFixed(1)} bad outcomes' worth of evidence. At least ${CONFIG.minBads} are needed to rank metrics.`,
    };
  }

  const columns = new Map(codes.map((c) => [c, Float64Array.from(similar, (d) => d.metrics[c] ?? NaN)]));
  const orders = new Map(codes.map((c) => [c, sortedRows(columns.get(c)!, w)]));
  const times = new Int32Array(n);

  const chosen = new Map(codes.map((c) => [c, 0]));
  const rng = new SeededRandom(CONFIG.seed);
  for (let r = 0; r < CONFIG.resamples; r++) {
    drawInto(times, rng);
    codes.map((c) => ({ c, g: Math.abs(giniOf(orders.get(c)!, columns.get(c)!, bad, w, times)) }))
      .filter((x) => x.g >= CONFIG.giniFloor)
      .sort((a, b) => b.g - a.g || (a.c < b.c ? -1 : 1))
      .slice(0, CONFIG.topK)
      .forEach((x) => chosen.set(x.c, chosen.get(x.c)! + 1));
  }

  const stats = codes.map((code): DealStat => {
    const order = orders.get(code)!, values = columns.get(code)!;
    const point = giniOf(order, values, bad, w);
    let low = point, high = point;
    if (order.length) {
      const own = new SeededRandom(CONFIG.seed, code);
      const boot = Array.from({ length: CONFIG.resamples }, () => {
        drawInto(times, own);
        return giniOf(order, values, bad, w, times);
      }).sort((a, b) => a - b);
      low = Math.min(percentile(boot, 0.025), point);
      high = Math.max(percentile(boot, 0.975), point);
    }
    const stability = chosen.get(code)! / CONFIG.resamples;
    const clears = point > 0 ? low > CONFIG.giniFloor : point < 0 && high < -CONFIG.giniFloor;
    const why = !order.length ? "No values among similar deals"
      : Math.abs(point) < CONFIG.giniFloor ? "Barely separates good deals from bad"
        : stability < CONFIG.stability ? "Shortlisted too rarely when deals are resampled"
          : !clears ? "Could be chance" : null;
    return {
      code, gini: point, low, high, stability, n: order.length, picked: why === null, why,
      direction: point > 0 ? "HIGHER_IS_RISKIER" : point < 0 ? "HIGHER_IS_SAFER" : "UNKNOWN",
    };
  });

  const clusters = clustersOf(columns, w);
  const picked = stats.filter((s) => s.picked)
    .sort((a, b) => Math.abs(b.gini) - Math.abs(a.gini) || (a.code < b.code ? -1 : 1)).slice(0, CONFIG.topK);
  if (!picked.length) return { ...base, stats, clusters, abstained: "No metric separated good from bad deals reliably." };

  const total = picked.reduce((a, s) => a + Math.abs(s.gini), 0);
  return {
    ...base, stats, clusters, confidence: effectiveBads / (effectiveBads + CONFIG.credibility),
    nominations: picked.map((s): DealNomination => ({
      code: s.code, importance: Math.abs(s.gini) / total, confidence: s.stability, direction: s.direction,
      gini: s.gini, low: s.low, high: s.high, n: s.n,
      ...(n >= CONFIG.minRowsForBins
        ? binsFor(orders.get(s.code)!, columns.get(s.code)!, bad, w, s.direction) : { bins: null, badRates: null }),
    })),
  };
}
