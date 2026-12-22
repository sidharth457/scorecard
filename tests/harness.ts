import { readFileSync } from "node:fs";
import catalog from "@/data/catalog.json";
import { POST as metrics } from "@/app/api/metrics/route";
import { POST as step } from "@/app/api/steps/[step]/route";
import { analyzeDeals } from "@/engine/deals";
import { trackRecord } from "@/engine/track-record";
import { guessMapping, readCsv, toLedger } from "@/lib/csv";
import { readDealBook } from "@/lib/deal-book";
import type { DealsEngine } from "@/lib/deals";
import type { Input } from "@/lib/run";

const file = (name: string) => readFileSync(new URL(`../public/${name}`, import.meta.url), "utf8");

export function sampleInput(): Input {
  const sheet = readCsv(file("sample-ledger.csv"));
  const { deals, metricColumns } = readDealBook(file("sample-past-deals.csv"), new Set(catalog.map((m) => m.code)));
  const engine: DealsEngine = {
    analyze: async (live) => analyzeDeals(live, deals, metricColumns),
    track: async (card, live) => trackRecord(card, deals, live),
  };
  return {
    merchant: { name: "Juniper Street Coffee", website: "" }, ledger: toLedger(sheet, guessMapping(sheet.headers)).lines, deals: engine,
    docs: ["sample-credit-policy.md", "sample-deal-notes.md"].map((title, i) => ({ id: `d${i + 1}`, title, text: file(title) })),
  };
}

/** Sends the app's own requests straight to its route handlers. */
export function serveLocally(): string[] {
  const calls: string[] = [], real = globalThis.fetch;
  globalThis.fetch = (async (path: string | URL | Request, init?: RequestInit) => {
    if (typeof path !== "string" || !path.startsWith("/api/")) return real(path, init);
    calls.push(path);
    const request = new Request(`http://app.test${path}`, init);
    return path === "/api/metrics" ? metrics(request) : step(request, { params: Promise.resolve({ step: path.split("/").pop()! }) });
  }) as typeof fetch;
  return calls;
}
