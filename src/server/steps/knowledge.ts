import "server-only";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { binProblem } from "@/engine/bins";
import type { KnowledgeFindings, KnowledgeNomination } from "@/engine/pool";
import { AnswerError, askJson, askText, type Question } from "../anthropic";
import { inventory, METRICS } from "../catalog";
import { CONTEXT_PROMPT, PICK_PROMPT } from "./knowledge-prompts";
import type { Brief } from "./research";

export interface KnowledgeDoc { id: string; title: string; text?: string; pdf?: string }

/** What the documents say about this merchant, with the ids of the documents it cites. */
export interface Context { forPicker: string; notes: string; cited: string[] }

/** The merchant as the documents step needs it: what kind of business it is and how money reaches it. */
export function profile(name: string, website: string, b: Brief): string {
  const inferred = (label: string, parts: string[]) => {
    const text = parts.filter(Boolean).join("; ");
    return text && `${label}: ${text} (inferred from web research)`;
  };
  return [
    `name: ${name}`, website && `website: ${website}`, b.states.length === 1 && b.states[0] !== "ALL" && `location: ${b.states[0]}`,
    `business_type: ${b.industries[0].title}`,
    `naics: ${b.industries.map((i) => `${i.code} ${i.title} (confidence ${i.confidence.toFixed(2)})`).join("; ")}`,
    `description: ${b.summary}`, b.businessModel && `industry: ${b.businessModel}`,
    inferred("revenue_model", [b.revenue.payer, b.revenue.trigger, b.revenue.structure, b.revenue.range]),
    inferred("payment_mix", [b.cashFlow.pattern, b.cashFlow.note, ...b.cashFlow.components.map((c) => `${c.name}${c.trigger && ` (${c.trigger})`}`)]),
  ].filter(Boolean).join("\n");
}

const BEGIN = "<!-- BEGIN PART A: FOR METRIC PICKER -->", END = "<!-- END PART A -->";
const citations = (text: string) => [...text.matchAll(/\[doc:([\w-]+)\]/g)].map((m) => m[1]);

export async function readDocuments(q: Omit<Question, "system" | "user">, merchant: string, docs: KnowledgeDoc[]) {
  const user: Anthropic.ContentBlockParam[] = [
    { type: "text", text: `# Merchant profile\n${merchant}\n\n# Metric inventory\n${inventory()}\n\n# Knowledge pack (${docs.length} documents)` },
  ];
  for (const d of docs) {
    user.push({ type: "text", text: `[doc:${d.id}] ${d.title}` });
    user.push(d.pdf
      ? { type: "document", title: d.title, source: { type: "base64", media_type: "application/pdf", data: d.pdf } }
      : { type: "text", text: d.text || "(empty)" });
  }
  const { text, usage } = await askText({ ...q, system: CONTEXT_PROMPT, user });
  const from = text.indexOf(BEGIN), to = text.indexOf(END);
  if (from < 0 || to < from) throw new AnswerError("the Part A delimiters are missing or out of order", text, usage);
  const forPicker = text.slice(from + BEGIN.length, to).trim();
  const known = new Set(docs.map((d) => d.id));
  const value: Context = {
    forPicker, notes: text.slice(to + END.length).replace(/<!--.*?-->/g, "").trim(),
    cited: [...new Set(citations(forPicker))].filter((id) => known.has(id)),
  };
  return { value, usage };
}

const quoted = { documentId: z.string(), quote: z.string() };
const picks = z.object({
  nominations: z.array(z.object({
    code: z.string(), importance: z.number(), confidence: z.number(),
    direction: z.enum(["HIGHER_IS_RISKIER", "HIGHER_IS_SAFER", "UNKNOWN"]).catch("UNKNOWN"),
    specificity: z.string().catch(""), rationale: z.string().catch(""), ...quoted,
    bins: z.array(z.object({ boundary: z.string(), score: z.number(), description: z.string().catch("") })).nullish(),
  })),
  gates: z.array(z.object({ rule: z.string(), condition: z.string(), metricCode: z.string().nullish(), ...quoted })).default([]),
  exclusions: z.array(z.object({ code: z.string(), reason: z.string().catch(""), ...quoted })).default([]),
});

const fold = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―]/g, "-").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();

export async function pickFromDocuments(
  q: Omit<Question, "system" | "user">, merchant: string, context: Context, titles: Record<string, string>,
) {
  const user = `# Merchant\n${merchant}\n\n# Institutional Knowledge Context\n${context.forPicker}\n\n# Metric inventory\n${inventory()}`;
  return askJson({ ...q, system: PICK_PROMPT, user }, picks, (p) => checkPicks(p, context, titles));
}

/** Keeps only what the context really says. A quote that cannot be found word for word is dropped. */
export function checkPicks(p: z.infer<typeof picks>, context: Context, titles: Record<string, string>): KnowledgeFindings {
  const source = fold(context.forPicker);
  const cited = new Set(context.cited);
  const why = (x: { documentId: string; quote: string }) => {
    const id = x.documentId.replace(/^\[?doc:|\]$/g, "");
    if (!titles[id] || !cited.has(id)) return "It names a document that is not cited";
    const quote = fold(x.quote);
    return quote.length < 12 || !source.includes(quote) ? "Its quote is not in the documents" : null;
  };
  const title = (id: string) => titles[id.replace(/^\[?doc:|\]$/g, "")];
  const kept = new Map<string, KnowledgeNomination>();
  const dropped: KnowledgeFindings["dropped"] = [];
  for (const n of p.nominations) {
    const problem = METRICS.has(n.code) ? (n.importance > 0 ? why(n) : "It carries no importance") : "It is not in the metric library";
    if (problem) {
      dropped.push({ code: n.code, why: problem });
      continue;
    }
    const confidence = Math.max(0, Math.min(1, n.confidence));
    const citation = { document: title(n.documentId), quote: n.quote.trim(), specificity: n.specificity, rationale: n.rationale };
    const bins = n.bins?.length && n.bins.every((b) => b.score >= 1 && b.score <= 100) && !binProblem(n.bins) ? n.bins : null;
    const before = kept.get(n.code);
    kept.set(n.code, before ? {
      ...before, importance: before.importance + n.importance, confidence: Math.max(before.confidence, confidence),
      bins: before.bins ?? bins, citations: [...before.citations, citation],
    } : { code: n.code, importance: n.importance, confidence, direction: n.direction, bins, citations: [citation] });
  }
  const nominations = [...kept.values()];
  const total = nominations.reduce((a, n) => a + n.importance, 0);
  for (const n of nominations) n.importance /= total;
  const mean = nominations.reduce((a, n) => a + n.confidence, 0) / (nominations.length || 1);
  return {
    abstained: nominations.length ? null : "Your documents do not point to any metric for this merchant.",
    confidence: nominations.length ? mean * Math.min(1, nominations.length / 3) : 0,
    nominations, dropped,
    rules: p.gates.filter((g) => !why(g)).map((g) => ({
      rule: g.rule, condition: g.condition, code: g.metricCode && METRICS.has(g.metricCode) ? g.metricCode : null, document: title(g.documentId), quote: g.quote,
    })),
  };
}
