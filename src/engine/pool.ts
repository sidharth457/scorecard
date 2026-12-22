import type { Bin } from "./bins";
import { CONFIG, type DealAnalysis } from "./deals";
import type { Direction, Source } from "./scorecard";
import { capAndFloor, toPercents } from "./weights";

/** A metric the lender's own documents single out, with the words that do it. */
export interface KnowledgeNomination {
  code: string;
  importance: number;
  confidence: number;
  direction: Direction;
  bins: Bin[] | null;
  citations: { document: string; quote: string; specificity: string; rationale: string }[];
}

export interface KnowledgeRule { rule: string; condition: string; code: string | null; document: string; quote: string }

export interface KnowledgeFindings {
  abstained: string | null;
  confidence: number;
  nominations: KnowledgeNomination[];
  rules: KnowledgeRule[];
  dropped: { code: string; why: string }[];
}

/** A metric the research agent linked to a way this merchant could fail. */
export interface AgentPick { code: string; nodes: string[]; expectedWeightPct: number }

export interface PoolMetric {
  code: string;
  sources: Source[];
  /** Share of the evidence behind this metric, in percent. */
  importancePct: number;
  /** How much of that share each source gave. */
  parts: Record<Source, number>;
  /** Backed by enough evidence that later steps may not drop it. */
  protected: boolean;
  protectedBecause: string | null;
  direction: Direction;
  agent: AgentPick | null;
  knowledge: KnowledgeNomination | null;
  deals: DealAnalysis["nominations"][number] | null;
}

export interface Pool {
  /** How much each source is trusted. Sums to 1. */
  trust: Record<Source, number>;
  metrics: PoolMetric[];
}

const AGENT_MINIMUM = 0.15;
const PROTECT_CONFIDENCE = 0.75;
const PROTECT_TRUST = 0.15;
const MOST_IMPORTANT = 0.3;
const NAMES: Record<Source, string> = { agent: "research", knowledge: "your documents", deals: "your past deals" };

/** Past deals earn trust with bad outcomes, documents with cited confidence. Research takes the rest. */
export function trustIn(deals: DealAnalysis | null, knowledge: KnowledgeFindings | null): Pool["trust"] {
  const useDeals = !!deals?.nominations.length && deals.effectiveBads >= CONFIG.minBads;
  const d = useDeals ? deals.effectiveBads / (deals.effectiveBads + CONFIG.credibility) : 0;
  const confidence = knowledge?.nominations.length ? Math.max(0, Math.min(1, knowledge.confidence)) : 0;
  const k = Math.min(confidence, 1 - AGENT_MINIMUM) * (1 - d);
  return { deals: d, knowledge: k, agent: 1 - d - k };
}

/** Blends the three sources into one ranked list. Plain arithmetic, no AI. */
export function poolMetrics(agent: AgentPick[], knowledge: KnowledgeFindings | null, deals: DealAnalysis | null): Pool {
  const trust = trustIn(deals, knowledge);
  const lanes: Record<Source, Map<string, number>> = {
    agent: shares(agent.map((a) => [a.code, a.expectedWeightPct])),
    knowledge: shares((knowledge?.nominations ?? []).map((k) => [k.code, k.importance])),
    deals: shares((deals?.nominations ?? []).map((d) => [d.code, d.importance])),
  };
  const sources: Source[] = ["agent", "knowledge", "deals"];
  const codes = [...new Set(sources.flatMap((s) => [...lanes[s].keys()]))];
  const blended = codes.map((code) => ({ code, value: sources.reduce((a, s) => a + trust[s] * (lanes[s].get(code) ?? 0), 0) }))
    .sort((a, b) => b.value - a.value || (a.code < b.code ? -1 : 1));
  const pct = toPercents(capAndFloor(blended.map((b) => b.value), MOST_IMPORTANT, 0));
  const onlyResearch = !lanes.knowledge.size && !lanes.deals.size;

  const metrics = blended.map(({ code, value }, i): PoolMetric => {
    const from = sources.filter((s) => lanes[s].has(code));
    const k = knowledge?.nominations.find((x) => x.code === code) ?? null;
    const d = deals?.nominations.find((x) => x.code === code) ?? null;
    const because = onlyResearch ? null : protection(from, trust, k?.confidence ?? 0, d?.confidence ?? 0);
    return {
      code, sources: from, importancePct: pct[i],
      parts: Object.fromEntries(sources.map((s) => [s, value ? (pct[i] * trust[s] * (lanes[s].get(code) ?? 0)) / value : 0])) as Record<Source, number>,
      protected: because !== null, protectedBecause: because,
      direction: [d?.direction, k?.direction].find((x) => x && x !== "UNKNOWN") ?? "UNKNOWN",
      agent: agent.find((x) => x.code === code) ?? null, knowledge: k, deals: d,
    };
  });
  return { trust, metrics };
}

function protection(from: Source[], trust: Pool["trust"], knowledge: number, deals: number): string | null {
  if (from.length > 1) return `Backed by ${from.map((s) => NAMES[s]).join(" and ")}`;
  const only = from[0];
  if (only === "agent") return null;
  const confidence = only === "deals" ? deals : knowledge;
  return confidence >= PROTECT_CONFIDENCE && trust[only] >= PROTECT_TRUST ? `Strong evidence from ${NAMES[only]}` : null;
}

function shares(rows: [string, number][]): Map<string, number> {
  const total = rows.reduce((a, [, v]) => a + Math.max(0, v), 0);
  return new Map(rows.map(([code, v]) => [code, total > 0 ? Math.max(0, v) / total : 1 / rows.length]));
}
