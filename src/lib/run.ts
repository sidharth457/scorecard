import type { DealAnalysis, LiveMerchant } from "@/engine/deals";
import { type KnowledgeFindings, type Pool, poolMetrics } from "@/engine/pool";
import { type CardMetric, type Result, scoreCard } from "@/engine/scorecard";
import type { TrackRecord } from "@/engine/track-record";
import { type Anchor, anchorsFor } from "@/engine/weights";
import type { Usage } from "@/server/anthropic";
import type { Measures } from "@/server/measure";
import type { StepName, StepValue } from "@/server/steps";
import type { LedgerLine } from "./csv";
import type { DealsEngine } from "./deals";

export interface Doc { id: string; title: string; text?: string; pdf?: string }
export interface Merchant { name: string; website: string }

export interface Input {
  merchant: Merchant;
  ledger: LedgerLine[];
  docs: Doc[];
  deals: DealsEngine | null;
}

/** Everything a run finds, filled in as it goes. A run that stops can pick up from here. */
export interface Findings {
  measures?: Measures;
  brief?: StepValue<"research">;
  risks?: StepValue<"risks">;
  relevance?: StepValue<"relevance">;
  context?: StepValue<"documents">;
  knowledge?: KnowledgeFindings;
  deals?: DealAnalysis;
  pool?: Pool;
  groups?: StepValue<"groups">;
  anchors?: Anchor[];
  weights?: StepValue<"weights">;
  card?: CardMetric[];
  result?: Result;
  record?: TrackRecord;
}

export type Stage = "measure" | "research" | "risks" | "relevance" | "documents" | "citations" | "deals" | "pool" | "groups" | "weights" | "bands" | "score";
export type StageState = "waiting" | "running" | "done" | "failed" | "skipped";

export interface Run {
  found: Findings;
  stages: Record<Stage, StageState>;
  usage: Usage;
  error: string | null;
  finished: boolean;
}

export interface Options { apiKey: string; model: string; signal: AbortSignal }

const STAGES: Stage[] = ["measure", "research", "risks", "relevance", "documents", "citations", "deals", "pool", "groups", "weights", "bands", "score"];

export class RequestError extends Error {
  constructor(readonly status: number, message: string, readonly retry?: { answer: string; problem: string }, readonly usage?: Usage) {
    super(message);
  }
}

export function liveMerchant(brief: StepValue<"research">, ledger: LedgerLine[]): LiveMerchant {
  const state = brief.states.length === 1 && brief.states[0] !== "ALL" ? brief.states[0] : null;
  return {
    industries: brief.industries, asOf: ledger[ledger.length - 1].date,
    attributes: { years_in_business: brief.yearsInBusiness, business_model: brief.businessModel, headquarters_state: state },
  };
}

/** Builds a scorecard and scores the ledger with it, reporting after every change. Pass an earlier run to resume it. */
export async function runScorecard(input: Input, opts: Options, report: (run: Run) => void, earlier?: Run): Promise<Run> {
  const { merchant, ledger, docs } = input;
  const run: Run = {
    found: { ...earlier?.found }, usage: { ...(earlier?.usage ?? { inputTokens: 0, outputTokens: 0, searches: 0 }) }, error: null, finished: false,
    stages: Object.fromEntries(STAGES.map((s) => [s, earlier?.stages[s] === "done" ? "done" : "waiting"])) as Run["stages"],
  };
  const { found, stages } = run;
  if (!docs.length) stages.documents = stages.citations = "skipped";
  if (!input.deals) stages.deals = "skipped";
  const emit = () => report({ ...run, found: { ...found }, stages: { ...stages }, usage: { ...run.usage } });

  const stage = async (name: Stage, work: () => Promise<void> | void) => {
    if (stages[name] === "done" || stages[name] === "skipped") return;
    opts.signal.throwIfAborted();
    stages[name] = "running";
    emit();
    try {
      await work();
      stages[name] = "done";
    } catch (error) {
      stages[name] = "failed";
      throw error;
    } finally {
      emit();
    }
  };

  /** Runs one agent step. An answer that fails its checks gets one corrected attempt. */
  const agent = async <S extends StepName>(name: S, body: unknown): Promise<StepValue<S>> => {
    const send = (retry?: RequestError["retry"]) =>
      post<{ value: StepValue<S>; usage: Usage }>(`/api/steps/${name}`, { model: opts.model, input: body, retry }, opts);
    const spend = (u?: Usage) => {
      if (!u) return;
      run.usage.inputTokens += u.inputTokens;
      run.usage.outputTokens += u.outputTokens;
      run.usage.searches += u.searches;
    };
    try {
      const reply = await send();
      spend(reply.usage);
      return reply.value;
    } catch (error) {
      if (!(error instanceof RequestError) || !error.retry) throw error;
      spend(error.usage);
      try {
        const reply = await send({ ...error.retry, problem: error.retry.problem.slice(0, 4_000) });
        spend(reply.usage);
        return reply.value;
      } catch (second) {
        if (second instanceof RequestError) spend(second.usage);
        throw second;
      }
    }
  };

  try {
    // Measuring is free and catches a short ledger or a bad key before any paid step.
    await stage("measure", async () => {
      found.measures = await post<Measures>("/api/metrics", { transactions: ledger }, opts);
    });
    await stage("research", async () => {
      found.brief = await agent("research", { merchant });
    });
    const brief = found.brief!, live = liveMerchant(brief, ledger);

    await together([
      async () => {
        await stage("risks", async () => {
          found.risks = await agent("risks", { brief });
        });
        await stage("relevance", async () => {
          found.relevance = await agent("relevance", { risks: found.risks });
        });
      },
      async () => {
        await stage("documents", async () => {
          found.context = await agent("documents", { merchant, brief, docs });
        });
        await stage("citations", async () => {
          const titles = Object.fromEntries(docs.map((d) => [d.id, d.title]));
          found.knowledge = await agent("citations", { merchant, brief, context: found.context, titles });
        });
      },
      () => stage("deals", async () => {
        found.deals = await input.deals!.analyze(live);
      }),
    ]);

    await stage("pool", () => {
      const picks = found.relevance!.include.map((x) => ({ code: x.code, nodes: x.nodes, expectedWeightPct: x.weight }));
      found.pool = poolMetrics(picks, found.knowledge ?? null, found.deals ?? null);
    });
    const pool = found.pool!.metrics;
    await stage("groups", async () => {
      found.groups = await agent("groups", { risks: found.risks, pool: pool.map(evidenceFor) });
      found.anchors = anchorsFor(found.groups.map((g) => g.keeper), pool);
    });
    await stage("weights", async () => {
      found.weights = await agent("weights", { risks: found.risks, anchors: found.anchors });
    });
    await stage("bands", async () => {
      const metrics = found.weights!.metrics.map((m) => {
        const p = pool.find((x) => x.code === m.code)!;
        return { code: m.code, weightPct: m.weightPct, tier: m.tier, fixed: p.deals?.bins ?? null, hint: p.knowledge?.bins ?? null };
      });
      const bins = await agent("bands", { risks: found.risks, business: brief.summary.slice(0, 2_000), metrics });
      found.card = found.weights!.metrics.map((m) => ({ code: m.code, weightPct: m.weightPct, tier: m.tier, bins: bins[m.code] }));
    });
    await stage("score", async () => {
      found.result = scoreCard(found.card!, found.measures!.metrics);
      if (input.deals) found.record = await input.deals.track(found.card!, live);
    });
    run.finished = true;
  } catch (error) {
    if (opts.signal.aborted) throw error;
    run.error = error instanceof Error ? error.message : "Something went wrong.";
  }
  emit();
  return run;
}

/** Why each source put a metric forward, in one line per source. */
export function evidenceFor(m: Pool["metrics"][number]) {
  return {
    code: m.code, importancePct: m.importancePct, protected: m.protected,
    evidence: [
      m.agent && `research: reaches ${m.agent.nodes.join(", ")}`,
      m.knowledge && `lender's documents: cited in ${[...new Set(m.knowledge.citations.map((c) => c.document))].join(", ")}`,
      m.deals && `past deals: Gini ${m.deals.gini.toFixed(2)} on ${m.deals.n} similar deals`,
    ].filter((x): x is string => !!x).map((x) => x.slice(0, 2_000)),
  };
}

/** Lets every lane finish what it started, so a resume repeats only the lane that failed. */
async function together(lanes: (() => Promise<void>)[]) {
  const settled = await Promise.allSettled(lanes.map((lane) => lane()));
  const failed = settled.find((s) => s.status === "rejected");
  if (failed) throw failed.reason;
}

export async function post<T>(path: string, body: unknown, { apiKey, signal }: Pick<Options, "apiKey" | "signal">): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST", signal, headers: { "Content-Type": "application/json", "x-anthropic-key": apiKey }, body: JSON.stringify(body),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new RequestError(0, "The connection dropped. Check your internet and try again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new RequestError(response.status, data?.error ?? "This step took too long or the server did not answer. Try again.", data?.retry, data?.usage);
  }
  return data as T;
}
