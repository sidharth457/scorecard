"use client";
import { useState } from "react";
import { GRADE_MEANING, GRADES } from "@/engine/grades";
import type { Run } from "@/lib/run";
import { count, formatValue, type Library } from "@/lib/view";
import Points from "./Points";
import Sources from "./Sources";

export default function Score({ run, merchant, library, onPick }: { run: Run; merchant: string; library: Library; onPick: (code: string) => void }) {
  const [active, setActive] = useState<string | null>(null);
  const { result, pool, measures } = run.found;
  const { score, grade, metrics } = result!;
  const measured = metrics.filter((m) => m.score !== null).sort((a, b) => b.lost - a.lost);
  const absent = metrics.filter((m) => m.score === null);
  const top = measured.slice(0, 2).filter((m) => m.lost >= 1);

  if (score === null || !grade) {
    return <section><h1>No score for {merchant}</h1><p className="lede">None of the metrics on this card could be measured on this ledger.</p></section>;
  }
  return (
    <>
      <div className="headline">
        <div className="grade" aria-label={`Grade ${grade}`}>{grade}</div>
        <div>
          <h1>{merchant} scores {score}</h1>
          <p className="lede">
            {GRADE_MEANING[grade]}{" "}
            {top.length > 0 && `Most of the lost points come from ${top.map((m) => library.get(m.code)!.name).join(" and ")}.`}
          </p>
          <ol className="scale" aria-label="Grades from strongest to weakest">
            {GRADES.map((g) => <li key={g} aria-current={g === grade || undefined}>{g}</li>)}
          </ol>
        </div>
      </div>
      <Points result={result!} library={library} active={active} onHover={setActive} onPick={onPick} />
      <section>
        <h2>Where the points went</h2>
        <p className="lede">Measured over {measures!.months.join(", ")}. Choose a metric to see its bands, the evidence and the transactions behind it.</p>
        <table className="rows">
          <thead><tr><th>Metric</th><th className="num wide">Value</th><th className="num wide">Weight</th><th className="num">Score</th><th className="num">Lost</th></tr></thead>
          <tbody>
            {measured.map((m) => (
              <tr key={m.code} data-on={m.code === active || undefined} onPointerEnter={() => setActive(m.code)} onPointerLeave={() => setActive(null)} onClick={() => onPick(m.code)}>
                <td>
                  <button className="row">{library.get(m.code)!.name}</button> <Sources of={pool!.metrics.find((p) => p.code === m.code)!.sources} />
                  <span className="sub">{m.bin!.description}</span>
                </td>
                <td className="num wide">{formatValue(m.value, library.get(m.code)!.unit)}</td>
                <td className="num wide">{m.weight.toFixed(1)}%</td>
                <td className="num"><strong>{m.score}</strong></td>
                <td className="num">{m.lost.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td><strong>Total</strong></td><td className="wide" /><td className="num wide">100%</td><td className="num"><strong>{score}</strong></td><td className="num">{measured.reduce((a, m) => a + m.lost, 0).toFixed(1)}</td></tr></tfoot>
        </table>
        <Sources.Key />
      </section>
      {absent.length > 0 && (
        <section>
          <h2>Left out of the score</h2>
          <p className="lede">This ledger could not measure {count(absent.length, "metric")} on the card, so {absent.length === 1 ? "its" : "their"} weight was shared among the rest.</p>
          <ul>{absent.map((m) => <li key={m.code}><button className="text" onClick={() => onPick(m.code)}>{library.get(m.code)!.name}</button>, {m.cardWeight}% of the card</li>)}</ul>
        </section>
      )}
      <p className="hint" style={{ marginTop: 40 }}>The score covers bank activity only. It does not check credit policy, fraud or identity, and it is not a funding decision.</p>
    </>
  );
}
