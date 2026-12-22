import "server-only";
import { z } from "zod";
import type { Question } from "../anthropic";
import { METRICS } from "../catalog";
import { groupMetrics, setBins, weighMetrics } from "./card";
import { pickFromDocuments, profile, readDocuments } from "./knowledge";
import { brief, research } from "./research";
import { findRisks, pickRelevant, risks } from "./risks";

const text = (max: number) => z.string().max(max);
const code = text(80).refine((c) => METRICS.has(c), "unknown metric");
const merchant = z.object({ name: text(200).min(1), website: text(300) });
const bins = z.array(z.object({ boundary: text(120), score: z.number(), description: text(600) })).max(10).nullable();
const context = z.object({ forPicker: text(60_000), notes: text(60_000), cited: z.array(text(40)).max(20) });

/** Each step checks its own input, asks one question and checks the answer. */
export const STEPS = {
  research: step(z.object({ merchant }), (q, b) => research(q, b.merchant)),
  risks: step(z.object({ brief }), (q, b) => findRisks(q, b.brief)),
  relevance: step(z.object({ risks }), (q, b) => pickRelevant(q, b.risks)),
  documents: step(z.object({
    merchant, brief,
    docs: z.array(z.object({
      id: z.string().regex(/^d\d+$/), title: text(200), text: text(120_000).optional(), pdf: z.string().regex(/^[A-Za-z0-9+/=]*$/).optional(),
    })).min(1).max(20),
  }), (q, b) => readDocuments(q, profile(b.merchant.name, b.merchant.website, b.brief), b.docs)),
  citations: step(z.object({ merchant, brief, context, titles: z.record(z.string(), text(200)) }), (q, b) =>
    pickFromDocuments(q, profile(b.merchant.name, b.merchant.website, b.brief), b.context, b.titles)),
  groups: step(z.object({
    risks, pool: z.array(z.object({ code, importancePct: z.number(), protected: z.boolean(), evidence: z.array(text(2_000)).max(3) })).min(1).max(120),
  }), (q, b) => groupMetrics(q, b.risks, b.pool)),
  weights: step(z.object({ risks, anchors: z.array(z.object({ code, anchorPct: z.number(), protected: z.boolean() })).min(1).max(20) }), (q, b) =>
    weighMetrics(q, b.risks, b.anchors)),
  bands: step(z.object({
    risks, business: text(2_000), metrics: z.array(z.object({ code, weightPct: z.number(), tier: text(20), fixed: bins, hint: bins })).min(1).max(25),
  }), (q, b) => setBins(q, b.risks, b.business, b.metrics)),
};
export type StepName = keyof typeof STEPS;
export type StepValue<S extends StepName> = Awaited<ReturnType<(typeof STEPS)[S]["run"]>>["value"];

function step<S extends z.ZodType, T>(input: S, run: (q: Omit<Question, "system" | "user">, body: z.infer<S>) => Promise<T>) {
  return { input, run };
}
