import { toDay } from "./dates";
import { findSimilar, gini, type LiveMerchant, type PastDeal } from "./deals";
import { GRADES, type Grade } from "./grades";
import { type CardMetric, scoreCard } from "./scorecard";

/** Fewer deals than this in a cell is too few to read much into. */
export const THIN = 30;
const MIN_HOLDOUT = 30;

export interface Cell { deals: number; bad: number }
export type WindowKey = "3" | "6" | "12" | "all";
export const WINDOWS: { key: WindowKey; label: string }[] = [
  { key: "3", label: "Last 3 months" }, { key: "6", label: "Last 6 months" },
  { key: "12", label: "Last 12 months" }, { key: "all", label: "All time" },
];

export interface TrackRecord {
  asOf: string | null;
  scored: number;
  unscored: number;
  /** Deals per grade in each window, best grade first. */
  ladder: { grade: Grade; cells: Record<WindowKey, Cell> }[];
  /** The newest similar deals, scored by the finished card. */
  holdout: { deals: number; bad: number; gini: number; rule: string } | null;
}

const scoreOf = (card: CardMetric[], deal: PastDeal) =>
  scoreCard(card, Object.entries(deal.metrics).map(([code, value]) => ({ code, value, transactions: 0 })));

export function trackRecord(card: CardMetric[], deals: PastDeal[], live: LiveMerchant): TrackRecord {
  const asOf = deals.reduce<string | null>((a, d) => (d.funded && (!a || d.funded > a) ? d.funded : a), null);
  const ladder = GRADES.map((grade) => ({
    grade, cells: Object.fromEntries(WINDOWS.map((w) => [w.key, { deals: 0, bad: 0 }])) as Record<WindowKey, Cell>,
  }));
  let scored = 0;
  for (const deal of deals) {
    const { grade } = scoreOf(card, deal);
    if (!grade) continue;
    scored++;
    const row = ladder[GRADES.indexOf(grade)];
    for (const { key } of WINDOWS) {
      if (key !== "all" && !(asOf && deal.funded && deal.funded > monthsBefore(asOf, Number(key)))) continue;
      row.cells[key].deals++;
      if (deal.bad) row.cells[key].bad++;
    }
  }
  return { asOf, scored, unscored: deals.length - scored, ladder, holdout: holdoutTest(card, deals, live) };
}

export function monthsBefore(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const at = y * 12 + (m - 1) - months;
  const last = new Date(Date.UTC(Math.floor(at / 12), (at % 12) + 1, 0)).getUTCDate();
  return new Date(Date.UTC(Math.floor(at / 12), at % 12, Math.min(d, last))).toISOString().slice(0, 10);
}

function holdoutTest(card: CardMetric[], deals: PastDeal[], live: LiveMerchant): TrackRecord["holdout"] {
  const { similar, weights } = findSimilar(live, deals);
  const rows = similar.map((deal, i) => ({ deal, weight: weights[i] })).filter((r) => r.deal.funded);
  if (!rows.length) return null;
  const year = rows.reduce((a, r) => (r.deal.funded! > a ? r.deal.funded! : a), "").slice(0, 4);
  let held = rows.filter((r) => r.deal.funded!.startsWith(year));
  let rule = `similar deals funded in ${year}`;
  if (held.length < MIN_HOLDOUT) {
    held = [...rows].sort((a, b) => toDay(b.deal.funded!) - toDay(a.deal.funded!))
      .slice(0, Math.max(MIN_HOLDOUT, Math.ceil(rows.length * 0.2)));
    rule = "the newest fifth of similar deals";
  }
  const scored = held.flatMap(({ deal, weight }) => {
    const { metrics } = scoreOf(card, deal);
    const total = metrics.reduce((a, m) => a + (m.score === null ? 0 : m.cardWeight), 0);
    return total ? [{ bad: deal.bad, weight, risk: -metrics.reduce((a, m) => a + (m.score ?? 0) * (m.score === null ? 0 : m.cardWeight), 0) / total }] : [];
  });
  return scored.length ? {
    deals: scored.length, bad: scored.filter((s) => s.bad).length, rule,
    gini: gini(scored.map((s) => s.risk), scored.map((s) => s.bad), scored.map((s) => s.weight)),
  } : null;
}

/** Grades where the bad rate falls instead of rising, comparing each to the grade above it. */
export function inversions(ladder: TrackRecord["ladder"], key: WindowKey): number {
  const rates = ladder.map((r) => r.cells[key]).filter((c) => c.deals > 0).map((c) => c.bad / c.deals);
  return rates.filter((r, i) => i > 0 && r < rates[i - 1] - 1e-12).length;
}
