import "server-only";
import catalog from "@/data/catalog.json";

export type Metric = (typeof catalog)[number];
export const METRICS = new Map(catalog.map((m) => [m.code, m]));

/** What the pages may know about a metric. Formulas stay on the server. */
export const publicMetrics = catalog.map(({ code, name, description, category, unit, type }) => ({ code, name, description, category, unit, type }));
export type PublicMetric = (typeof publicMetrics)[number];

/** Metric descriptions for a prompt. */
export const inventory = (codes: Iterable<string> = METRICS.keys(), withUnits = false) =>
  JSON.stringify([...codes].map((code) => {
    const m = METRICS.get(code)!;
    return { code, name: m.name, description: m.description, ...(withUnits && { type: m.type, unit: m.unit, typicalRange: m.range }) };
  }));
