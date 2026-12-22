import type { Source } from "@/engine/scorecard";
import type { PublicMetric } from "@/server/catalog";
import type { Stage } from "./run";

export type Library = Map<string, PublicMetric>;

export const SOURCES: Record<Source, string> = { agent: "Agent research", knowledge: "Your documents", deals: "Your past deals" };

export const CATEGORIES: Record<string, string> = {
  revenue_quality: "Revenue", debt_impact: "Debt", inflows: "Deposits", outflows: "Spending", net_cashflows_balances: "Cash and balances",
};

export const STAGE_NAMES: Record<Stage, string> = {
  measure: "Measure the ledger", research: "Research the merchant", risks: "Work out how it could fail", relevance: "Pick metrics that would show it",
  documents: "Read your documents", citations: "Pick metrics they point to", deals: "Compare similar deals", pool: "Blend the evidence",
  groups: "Merge look-alikes", weights: "Set weights", bands: "Set scoring bands", score: "Score the merchant",
};

export function formatValue(value: number | null, unit: string): string {
  if (value === null) return "Not measured";
  const digits = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 3;
  const text = value.toLocaleString("en-US", { maximumFractionDigits: unit === "count" ? 0 : unit === "days" ? 1 : digits });
  return unit === "days" ? `${text} ${text === "1" ? "day" : "days"}` : text;
}

/** ">= 3 AND < 7" becomes "3 to under 7". */
export function boundaryText(boundary: string): string {
  const parts = boundary.split(/\s+AND\s+/i).map((c) => /^(>=|<=|=|>|<)\s*(.+)$/.exec(c.trim()) ?? ["", "", c]);
  const number = (s: string) => (Number.isFinite(Number(s)) ? Number(s).toLocaleString("en-US", { maximumSignificantDigits: 4 }) : s);
  const words: Record<string, string> = { ">=": "", "<": "under ", ">": "over ", "<=": "up to ", "=": "exactly " };
  if (parts.length === 2) return parts.map(([, op, n]) => `${words[op]}${number(n)}`).join(" to ");
  const [, op, n] = parts[0];
  return op === ">=" ? `${number(n)} or more` : `${words[op] ?? ""}${number(n)}`;
}

export const points = (n: number) => `${n.toFixed(1)} ${n.toFixed(1) === "1.0" ? "point" : "points"}`;
export const percent = (share: number, digits = 0) => `${(share * 100).toFixed(digits)}%`;
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
export const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
