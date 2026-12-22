import type { DealAnalysis, LiveMerchant } from "@/engine/deals";
import type { CardMetric } from "@/engine/scorecard";
import type { TrackRecord } from "@/engine/track-record";
import type { DealsRequest } from "./deals.worker";

export interface BookSummary { deals: number; bad: number; metrics: number; skipped: number }

export interface DealsEngine {
  analyze(live: LiveMerchant): Promise<DealAnalysis>;
  track(card: CardMetric[], live: LiveMerchant): Promise<TrackRecord>;
}

/** Past deals stay in this browser: a background worker reads and analyzes them, and nothing is uploaded. */
export class DealBookWorker implements DealsEngine {
  private worker = new Worker(new URL("./deals.worker.ts", import.meta.url), { type: "module" });
  private last: Promise<unknown> = Promise.resolve();

  private ask<T>(request: DealsRequest): Promise<T> {
    const next = this.last.catch(() => {}).then(() => new Promise<T>((resolve, reject) => {
      this.worker.onmessage = ({ data }) => ("error" in data ? reject(new Error(data.error)) : resolve(data.value));
      this.worker.onerror = () => reject(new Error("Your past deals could not be analyzed in this browser."));
      this.worker.postMessage(request);
    }));
    this.last = next;
    return next;
  }

  load(text: string, codes: string[]) {
    return this.ask<BookSummary>({ type: "load", text, codes });
  }
  analyze(live: LiveMerchant) {
    return this.ask<DealAnalysis>({ type: "analyze", live });
  }
  track(card: CardMetric[], live: LiveMerchant) {
    return this.ask<TrackRecord>({ type: "track", card, live });
  }
  close() {
    this.worker.terminate();
  }
}
