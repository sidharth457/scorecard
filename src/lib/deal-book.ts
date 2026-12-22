import Papa from "papaparse";
import type { IndustryCode, PastDeal } from "@/engine/deals";
import { parseDate } from "./csv";

export interface DealBook { deals: PastDeal[]; metricColumns: string[]; skipped: number }

/** Reads a past-deals file: one row per funded deal, one column per metric code. */
export function readDealBook(text: string, codes: ReadonlySet<string>): DealBook {
  const { data, meta } = Papa.parse<Record<string, string>>(text.replace(/^\uFEFF/, ""), {
    header: true, skipEmptyLines: "greedy", transformHeader: (h) => h.trim(),
  });
  const headers = meta.fields ?? [];
  if (!headers.includes("performance_flag")) {
    throw new Error("That file has no performance_flag column. It should be 1 for deals that went bad and 0 for deals that paid.");
  }
  const metricColumns = headers.filter((h) => codes.has(h));
  if (!metricColumns.length) throw new Error("No column in that file matches a metric. Download the template to see the column names.");

  const deals: PastDeal[] = [];
  for (const row of data) {
    const flag = row.performance_flag?.trim();
    if (flag !== "0" && flag !== "1") continue;
    const metrics: Record<string, number> = {};
    for (const code of metricColumns) {
      const value = readNumber(row[code]);
      if (value !== null) metrics[code] = value;
    }
    deals.push({
      id: row.merchant_id?.trim() || `row ${deals.length + 1}`, name: row.merchant_name?.trim() ?? "",
      ...readProfile(row), funded: parseDate(row.funding_date), bad: flag === "1", metrics,
    });
  }
  if (!deals.length) throw new Error("No row in that file has a performance_flag of 0 or 1.");
  return { deals, metricColumns, skipped: data.length - deals.length };
}

function readNumber(raw: string | undefined): number | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  if (/^true$/i.test(s)) return 1;
  if (/^false$/i.test(s)) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Industry comes from a plain naics column or from the richer merchant_attributes JSON. */
function readProfile(row: Record<string, string>): Pick<PastDeal, "industries" | "attributes"> {
  const industries: IndustryCode[] = /^\d{2,6}$/.test(row.naics?.trim() ?? "")
    ? [{ code: row.naics.trim(), title: row.industry?.trim() ?? "", confidence: 1 }] : [];
  let attributes: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.merchant_attributes || "{}") as {
      naics_codes?: { code?: unknown; title?: unknown; confidence?: unknown }[]; attributes?: Record<string, unknown>;
    };
    for (const c of parsed.naics_codes ?? []) {
      if (c.code) industries.push({ code: String(c.code), title: String(c.title ?? ""), confidence: typeof c.confidence === "number" ? c.confidence : 1 });
    }
    attributes = parsed.attributes ?? {};
  } catch {
    // A row without readable attributes still counts, just without them.
  }
  return { industries, attributes };
}
