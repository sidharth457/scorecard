"use client";
import { useState } from "react";
import type { Source } from "@/engine/scorecard";
import type { Run, Stage } from "@/lib/run";
import { count, type Library, percent, SOURCES, STAGE_NAMES } from "@/lib/view";
import Sources from "./Sources";

interface Props { run: Run; merchant: string; library: Library; onPick: (code: string) => void; onRetry: (newKey: string) => void }

const LANES: { source: Source; stages: Stage[]; off: string }[] = [
  { source: "agent", stages: ["risks", "relevance"], off: "" },
  { source: "knowledge", stages: ["documents", "citations"], off: "No documents were added." },
  { source: "deals", stages: ["deals"], off: "No past deals were added." },
];

/** The whole build, filling in as each step finishes. */
export default function Build({ run, merchant, library, onPick, onRetry }: Props) {
  const [key, setKey] = useState("");
  const { found, stages } = run;
  const name = (code: string) => library.get(code)!.name;
  const picks: Record<Source, number | undefined> = {
    agent: found.relevance?.include.length, knowledge: found.knowledge?.nominations.length, deals: found.deals?.nominations.length,
  };
  const abstained: Record<Source, string | null | undefined> = { agent: null, knowledge: found.knowledge?.abstained, deals: found.deals?.abstained };
  return (
    <>
      <section aria-live="polite">
        <h1>{run.finished ? `How ${merchant}'s card was built` : `Building a card for ${merchant}`}</h1>
        <p className="lede">Three sources each put metrics forward. The stronger a source's evidence, the more its picks count.{!run.finished && " This can take several minutes. Keep this tab open."}</p>
        {run.error && (
          <div className="trouble" role="alert">
            <p>{run.error}<span className="sub">What finished is kept, so only the failed step runs again.</span></p>
            <form className="again" onSubmit={(e) => (e.preventDefault(), onRetry(key.trim()))}>
              <input type="password" aria-label="Use a different API key" placeholder="Different API key (optional)" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
              <button className="primary">Try again</button>
            </form>
          </div>
        )}
        <Stages of={["measure", "research"]} stages={stages} across />
        <div className="lanes">
          {LANES.map(({ source, stages: steps, off }) => (
            <div key={source} className="lane" data-off={stages[steps[0]] === "skipped" || undefined}>
              <h3><span className="swatch" data-source={source} />{SOURCES[source]}</h3>
              {stages[steps[0]] === "skipped" ? <p className="muted">{off}</p> : <Stages of={steps} stages={stages} />}
              {picks[source] !== undefined && <span className="figure">{count(picks[source], "metric")}</span>}
              {abstained[source] && <p className="hint">{abstained[source]}</p>}
            </div>
          ))}
        </div>
        <Stages of={["pool", "groups", "weights", "bands", "score"]} stages={stages} across />
        <p className="hint">{(run.usage.inputTokens + run.usage.outputTokens).toLocaleString("en-US")} tokens and {count(run.usage.searches, "web search", "web searches")} used{run.finished ? "." : " so far."}</p>
      </section>
      {found.weights && found.pool && <Weights run={run} name={name} onPick={onPick} />}
      {found.pool && <Blend run={run} name={name} onPick={onPick} />}
      {found.brief && <Merchant brief={found.brief} />}
      {found.risks && <Failures risks={found.risks} />}
      {found.knowledge && <Knowledge run={run} name={name} />}
      {found.deals && <PastDeals run={run} name={name} />}
      {found.relevance && (
        <section>
          <h2>What the research agent left out</h2>
          <details className="fold">
            <summary>{count(found.relevance.exclude.length, "metric")} and why</summary>
            <table><tbody>{found.relevance.exclude.map((x) => <tr key={x.code}><td>{name(x.code)}</td><td className="muted">{x.reason}</td></tr>)}</tbody></table>
          </details>
        </section>
      )}
    </>
  );
}

function Stages({ of, stages, across }: { of: Stage[]; stages: Run["stages"]; across?: boolean }) {
  return (
    <ol className={across ? "stages across" : "stages"}>
      {of.map((s) => (
        <li key={s} data-state={stages[s]}>
          <span className="dot" aria-hidden="true">{stages[s] === "done" ? "✓" : stages[s] === "failed" ? "!" : ""}</span>
          <span>{STAGE_NAMES[s]}<span className="sr">, {stages[s]}</span></span>
        </li>
      ))}
    </ol>
  );
}

type Part = { run: Run; name: (code: string) => string; onPick?: (code: string) => void };

function Weights({ run, name, onPick }: Part) {
  const { weights, groups, anchors } = run.found;
  return (
    <section>
      <h2>The finished card</h2>
      <p className="lede">Look-alike metrics were merged, so each line measures something different. Weights start from the evidence and move only for a stated reason.</p>
      <table className="rows">
        <thead><tr><th>Metric</th><th className="wide">Measures</th><th className="num wide">From evidence</th><th className="num">Weight</th></tr></thead>
        <tbody>
          {[...weights!.metrics].sort((a, b) => b.weightPct - a.weightPct).map((m) => {
            const group = groups!.find((g) => g.keeper === m.code)!;
            const merged = group.members.filter((c) => c !== m.code);
            return (
              <tr key={m.code} onClick={() => onPick!(m.code)}>
                <td>
                  <button className="row">{name(m.code)}</button>
                  <span className="sub">{m.tierReason} {m.weightReason}</span>
                  {merged.length > 0 && <span className="sub">Stands in for {merged.map(name).join(", ")}.</span>}
                </td>
                <td className="wide">{group.measures}</td>
                <td className="num wide muted">{anchors!.find((a) => a.code === m.code)!.anchorPct.toFixed(1)}%</td>
                <td className="num"><strong>{m.weightPct.toFixed(1)}%</strong></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {weights!.eliminated.length > 0 && <p className="hint">Dropped to keep the card readable: {weights!.eliminated.map((e) => `${name(e.code)} (${e.why})`).join(" ")}</p>}
    </section>
  );
}

function Blend({ run, name, onPick }: Part) {
  const [all, setAll] = useState(false);
  const { trust, metrics } = run.found.pool!;
  const rows = all ? metrics : metrics.slice(0, 12), widest = metrics[0].importancePct;
  const given = (Object.keys(SOURCES) as Source[]).filter((s) => trust[s] > 0);
  return (
    <section>
      <h2>How much each source counts</h2>
      <p className="lede">Past deals earn trust with every bad outcome they hold. Documents earn it with quotes that check out. Research takes what is left.</p>
      <div className="trust">{given.map((s) => <span key={s} data-source={s} style={{ flex: `${trust[s]} 1 0` }} aria-hidden="true">{trust[s] >= 0.09 && percent(trust[s])}</span>)}</div>
      <ul className="key">{given.map((s) => <li key={s}><span className="swatch" data-source={s} />{SOURCES[s]} {percent(trust[s], 1)}</li>)}</ul>
      <h3>What each metric earned</h3>
      <table className="rows">
        <thead><tr><th>Metric</th><th className="wide" style={{ width: "42%" }}>Share of the evidence</th><th className="num">Share</th></tr></thead>
        <tbody>
          {rows.map((m) => (
            <tr key={m.code} onClick={() => onPick!(m.code)}>
              <td><button className="row">{name(m.code)}</button> <Sources of={m.sources} />{m.protectedBecause && <span className="sub">{m.protectedBecause}, so it cannot be dropped</span>}</td>
              <td className="wide"><div className="bar" style={{ marginTop: 7 }}>{m.sources.map((s) => <span key={s} data-source={s} style={{ width: `${(m.parts[s] / widest) * 100}%` }} />)}</div></td>
              <td className="num">{m.importancePct.toFixed(1)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!all && metrics.length > rows.length && <button className="text" style={{ marginTop: 14 }} onClick={() => setAll(true)}>Show all {metrics.length}</button>}
    </section>
  );
}

function Merchant({ brief: b }: { brief: NonNullable<Run["found"]["brief"]> }) {
  const facts: [string, string | false][] = [
    ["Industry", b.industries.map((i) => `${i.title} (${i.code}, ${percent(i.confidence)} sure)`).join("; ")],
    ["In business", b.yearsInBusiness !== null && count(b.yearsInBusiness, "year")], ["Where", [b.states.join(", "), b.geography].filter(Boolean).join(". ")],
    ["How it earns", [b.revenue.payer, b.revenue.structure, b.revenue.range].filter(Boolean).join(". ")], ["Cash flow", b.cashFlow.note],
    ["Gross margin", b.margin.lowPct !== null && b.margin.highPct !== null && `${b.margin.lowPct}% to ${b.margin.highPct}%`],
    ["Can carry", b.margin.sustainableRemittancePct !== null && `About ${b.margin.sustainableRemittancePct}% of daily revenue in payments. ${b.margin.calculation}`],
    ["Pressures", b.macro.slice(0, 3).map((m) => m.mechanism || m.factor).join(" ")],
  ];
  return (
    <section>
      <h2>What the research found</h2>
      <p className="lede">{b.summary}</p>
      <dl className="facts">{facts.filter(([, v]) => v).map(([k, v]) => <div key={k} style={{ display: "contents" }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {b.sources.length > 0 && <p className="hint">Read: {b.sources.map((s, i) => <span key={s}>{i > 0 && ", "}<a href={s} target="_blank" rel="noreferrer nofollow">{host(s)}</a></span>)}</p>}
    </section>
  );
}

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

function Failures({ risks }: { risks: NonNullable<Run["found"]["risks"]> }) {
  return (
    <section>
      <h2>How it could miss a payment</h2>
      <p className="lede">Every metric the research agent picks has to show up in one of these steps.</p>
      <div className="pair">
        {risks.failures.map((f) => (
          <div key={f.name}>
            <h3 style={{ marginTop: 0 }}>{f.name}</h3>
            <ol className="story">{f.steps.map((s, i) => <li key={i}><b>{i + 1}</b><div>{s.what}<span className="sub">{s.signal}</span></div></li>)}</ol>
          </div>
        ))}
      </div>
      <h3>What makes it worse</h3>
      <dl className="facts">{risks.amplifiers.map((a) => <div key={a.name} style={{ display: "contents" }}><dt>{a.name}</dt><dd>{a.how}</dd></div>)}</dl>
    </section>
  );
}

function Knowledge({ run, name }: Part) {
  const { knowledge, context } = run.found;
  const { nominations, rules, dropped } = knowledge!;
  return (
    <section>
      <h2>What your documents say</h2>
      <p className="lede">Every quote was checked word for word against what the reading agent wrote down. A quote that did not match was thrown out.</p>
      {nominations.length > 0 && (
        <table>
          <thead><tr><th>Metric</th><th>Quote</th></tr></thead>
          <tbody>
            {nominations.map((n) => (
              <tr key={n.code}>
                <td><strong>{name(n.code)}</strong><span className="sub">{n.citations[0].rationale}</span></td>
                <td>{n.citations.map((c, i) => <blockquote key={i}>{c.quote}<span className="sub">{c.document}</span></blockquote>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rules.length > 0 && (
        <>
          <h3>Hard limits to check yourself</h3>
          <p className="muted">These are pass or fail rules, so they do not change the score.</p>
          <ul>{rules.map((r) => <li key={r.rule + r.condition}><strong>{r.rule}:</strong> {r.condition} <span className="muted">({r.document})</span></li>)}</ul>
        </>
      )}
      {dropped.length > 0 && <p className="hint">{count(dropped.length, "suggestion")} thrown out: {[...new Set(dropped.map((d) => d.why.toLowerCase()))].join("; ")}.</p>}
      {context && (
        <details className="fold" style={{ marginTop: 20 }}>
          <summary>Read the full notes</summary>
          <pre className="notes">{context.forPicker}{context.notes && `\n\n${context.notes}`}</pre>
        </details>
      )}
    </section>
  );
}

function PastDeals({ run, name }: Part) {
  const d = run.found.deals!;
  return (
    <section>
      <h2>What your past deals show</h2>
      <p className="lede">
        {count(d.similar, "deal")} of {d.total.toLocaleString("en-US")} were in a similar industry, and {d.similarBad.toLocaleString("en-US")} of them went bad. Closer and newer deals count more. {d.abstained}
      </p>
      {d.nominations.length > 0 && (
        <>
          <table>
            <thead><tr><th>Metric</th><th>Risk rises as it</th><th className="wide" style={{ width: "34%" }}>Separating power, with its likely range</th><th className="num">Power</th></tr></thead>
            <tbody>
              {d.nominations.map((n) => {
                const [low, high] = [Math.abs(n.low), Math.abs(n.high)].sort((a, b) => a - b);
                return (
                  <tr key={n.code}>
                    <td><strong>{name(n.code)}</strong></td>
                    <td>{n.direction === "HIGHER_IS_RISKIER" ? "goes up" : "goes down"}</td>
                    <td className="wide"><div className="range" style={{ marginTop: 6 }}><i style={{ left: `${low * 100}%`, width: `${(high - low) * 100}%` }} /><b style={{ left: `${Math.abs(n.gini) * 100}%` }} /></div></td>
                    <td className="num">{Math.abs(n.gini).toFixed(2)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="hint">Power runs from 0, no better than a coin flip, to 1, which separates every good deal from every bad one.</p>
        </>
      )}
      {d.closest.length > 0 && (
        <details className="fold" style={{ marginTop: 20 }}>
          <summary>The {Math.min(10, d.closest.length)} closest deals</summary>
          <table>
            <thead><tr><th>Deal</th><th className="wide">Industry</th><th>Outcome</th><th className="num">Match</th></tr></thead>
            <tbody>{d.closest.slice(0, 10).map((c) => <tr key={c.id}><td>{c.name || c.id}</td><td className="wide">{c.industry}</td><td>{c.bad ? "Went bad" : "Paid"}</td><td className="num">{percent(c.match)}</td></tr>)}</tbody>
          </table>
        </details>
      )}
    </section>
  );
}
