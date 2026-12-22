"use client";
import { useMemo, useState } from "react";
import type { Run } from "@/lib/run";
import { CATEGORIES, count, formatValue, type Library } from "@/lib/view";

export default function Metrics({ run, library, onPick }: { run: Run; library: Library; onPick: (code: string) => void }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const values = useMemo(() => new Map(run.found.measures!.metrics.map((m) => [m.code, m.value])), [run]);
  const onCard = new Set(run.found.card!.map((m) => m.code));
  const words = query.trim().toLowerCase();
  const rows = [...library.values()].filter((m) => (!category || m.category === category) && (!words || `${m.name} ${m.description}`.toLowerCase().includes(words)));
  const missing = [...values.values()].filter((v) => v === null).length;
  return (
    <section>
      <h1>All {library.size} metrics</h1>
      <p className="lede">Every one was measured on this ledger, whether or not it made the card.{missing > 0 && ` ${count(missing, "metric")} had too little to go on.`}</p>
      <div className="filters">
        <div className="pick" role="group" aria-label="Category">
          {[["", "All"], ...Object.entries(CATEGORIES)].map(([key, label]) => <button key={key} aria-pressed={category === key} onClick={() => setCategory(key)}>{label}</button>)}
        </div>
        <input type="search" aria-label="Search metrics" placeholder="Search metrics" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {rows.length ? (
        <table className="rows">
          <thead><tr><th>Metric</th><th className="wide">Category</th><th className="num">Value</th></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.code} onClick={() => onPick(m.code)}>
                <td><button className="row">{m.name}</button> {onCard.has(m.code) && <span className="tag">On the card</span>}<span className="sub">{m.description}</span></td>
                <td className="wide">{CATEGORIES[m.category]}</td>
                <td className={values.get(m.code) === null ? "num muted" : "num"}>{formatValue(values.get(m.code) ?? null, m.unit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="empty">No metric matches. Try another word.</p>}
    </section>
  );
}
