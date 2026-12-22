import "server-only";
import { toDay } from "@/engine/dates";
import { coveredMonths, Frame, MONTHS } from "@/engine/frame";
import { COMPUTE } from "@/engine/metrics";
import type { Measurement } from "@/engine/scorecard";
import type { LedgerLine } from "@/lib/csv";
import { ApiError } from "./anthropic";

export interface Measured extends Measurement {
  /** Positions of the transactions behind the value, at most 100. */
  lines: number[];
}
export interface Measures { months: string[]; metrics: Measured[] }

const monthName = (m: number) => new Date(Date.UTC(Math.floor(m / 12), m % 12)).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

export function measure(ledger: LedgerLine[]): Measures {
  const days = ledger.map((t) => toDay(t.date)).sort((a, b) => a - b);
  const months = coveredMonths(days[0], days[days.length - 1]);
  const frame = Frame.build(ledger.map((t, i) => ({ ...t, id: String(i) })));
  if (!frame) {
    const found = months.length ? `This one has ${months.length} (${months.map(monthName).join(", ")}).` : "This one has none.";
    throw new ApiError(422, `A score needs at least ${MONTHS} full calendar months of transactions. ${found}`);
  }
  return {
    months: frame.months.map(monthName),
    metrics: Object.entries(COMPUTE).map(([code, compute]): Measured => {
      const result = compute(frame);
      const ok = result && Number.isFinite(result.value);
      return { code, value: ok ? result.value : null, transactions: ok ? result.ids.length : 0, lines: ok ? result.ids.slice(0, 100).map(Number) : [] };
    }),
  };
}
