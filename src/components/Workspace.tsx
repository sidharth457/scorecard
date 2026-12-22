"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Result } from "@/engine/scorecard";
import { guessMapping, type LedgerLine, readCsv, toCsv, toLedger } from "@/lib/csv";
import { type Input, type Run, runScorecard } from "@/lib/run";
import { SOURCES } from "@/lib/view";
import type { PublicMetric } from "@/server/catalog";
import Build from "./Build";
import Detail from "./Detail";
import Metrics from "./Metrics";
import Record from "./Record";
import Score from "./Score";
import Setup from "./Setup";

type Tab = "score" | "build" | "record" | "metrics";
interface Job { input: Input; apiKey: string; model: string }

export default function Workspace({ metrics, preview }: { metrics: PublicMetric[]; preview: Result }) {
  const library = useMemo(() => new Map(metrics.map((m) => [m.code, m])), [metrics]);
  const [run, setRun] = useState<Run | null>(null);
  const [merchant, setMerchant] = useState("");
  const [ledger, setLedger] = useState<LedgerLine[]>([]);
  const [tab, setTab] = useState<Tab>("build");
  const [picked, setPicked] = useState<string | null>(null);
  const [isExample, setIsExample] = useState(false);
  const job = useRef<Job | null>(null);
  const stop = useRef<AbortController | null>(null);
  const running = !!run && !run.finished && !run.error;

  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [running]);

  async function start(next: Job, earlier?: Run) {
    job.current = next;
    const controller = (stop.current = new AbortController());
    setMerchant(next.input.merchant.name);
    setLedger(next.input.ledger);
    setIsExample(false);
    setTab("build");
    scrollTo({ top: 0 });
    try {
      const done = await runScorecard(next.input, { ...next, signal: controller.signal }, (r) => !controller.signal.aborted && setRun(r), earlier);
      if (done.finished) setTab("score");
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    }
  }

  async function openExample() {
    const [example, csv] = await Promise.all([fetch("/example").then((r) => r.json() as Promise<Run>), fetch("/sample-ledger.csv").then((r) => r.text())]);
    const sheet = readCsv(csv);
    setLedger(toLedger(sheet, guessMapping(sheet.headers)).lines);
    setMerchant("Juniper Street Coffee");
    setIsExample(true);
    setRun(example);
    setTab("score");
    scrollTo({ top: 0 });
  }

  function leave() {
    stop.current?.abort();
    setRun(null);
    setPicked(null);
  }

  function download() {
    const { result, pool } = run!.found;
    const csv = toCsv(["Metric", "Value", "Band", "Score", "Weight %", "Points lost", "What it means", "Backed by"], result!.metrics.map((m) => [
      library.get(m.code)!.name, m.value ?? "", m.bin?.boundary ?? "", m.score ?? "Not measured", m.weight, Number(m.lost.toFixed(2)), m.bin?.description ?? "",
      pool!.metrics.find((p) => p.code === m.code)!.sources.map((s) => SOURCES[s]).join(", "),
    ]).concat([["Total", "", result!.grade ?? "", result!.score ?? "", 100, "", "", ""]]));
    const url = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv" }));
    Object.assign(document.createElement("a"), { href: url, download: "scorecard.csv" }).click();
    URL.revokeObjectURL(url);
  }

  const tabs: [Tab, string][] = [["score", "Score"], ["build", "How it was built"], ["record", "Track record"], ["metrics", "All metrics"]];
  return (
    <>
      <header>
        <span className="brand">Scorecard</span>
        {run && (
          <div className="buttons">
            {run.finished && <button className="quiet" onClick={download}>Download</button>}
            <button className={run.finished ? "primary" : "quiet"} onClick={leave}>{running ? "Stop" : "New scorecard"}</button>
          </div>
        )}
      </header>
      <main>
        {!run ? <Setup library={library} preview={preview} onStart={(input, apiKey, model) => start({ input, apiKey, model })} onExample={openExample} /> : (
          <>
            {run.finished && (
              <nav className="tabs" aria-label="Results">
                {tabs.map(([key, label]) => <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>)}
              </nav>
            )}
            {run.finished && isExample && <p className="hint" style={{ margin: "-12px 0 20px" }}>This is an example. The merchant, lender, documents, past deals and agent answers are all invented.</p>}
            {run.finished && tab === "score" && <Score run={run} merchant={merchant} library={library} onPick={setPicked} />}
            {(!run.finished || tab === "build") && (
              <Build run={run} merchant={merchant} library={library} onPick={setPicked} onRetry={(key) => start({ ...job.current!, ...(key && { apiKey: key }) }, run)} />
            )}
            {run.finished && tab === "record" && <Record run={run} />}
            {run.finished && tab === "metrics" && <Metrics run={run} library={library} onPick={setPicked} />}
          </>
        )}
      </main>
      {run && picked && <Detail code={picked} run={run} library={library} ledger={ledger} onClose={() => setPicked(null)} />}
    </>
  );
}
