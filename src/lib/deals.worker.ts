import { analyzeDeals, type LiveMerchant, type PastDeal } from "@/engine/deals";
import type { CardMetric } from "@/engine/scorecard";
import { trackRecord } from "@/engine/track-record";
import { readDealBook } from "./deal-book";

export type DealsRequest =
  | { type: "load"; text: string; codes: string[] }
  | { type: "analyze"; live: LiveMerchant }
  | { type: "track"; card: CardMetric[]; live: LiveMerchant };

let deals: PastDeal[] = [], columns: string[] = [];

function answer(request: DealsRequest): unknown {
  if (request.type === "analyze") return analyzeDeals(request.live, deals, columns);
  if (request.type === "track") return trackRecord(request.card, deals, request.live);
  const book = readDealBook(request.text, new Set(request.codes));
  ({ deals, metricColumns: columns } = book);
  return { deals: deals.length, bad: deals.filter((d) => d.bad).length, metrics: columns.length, skipped: book.skipped };
}

self.onmessage = ({ data }: MessageEvent<DealsRequest>) => {
  try {
    self.postMessage({ value: answer(data) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : "That file could not be read." });
  }
};
