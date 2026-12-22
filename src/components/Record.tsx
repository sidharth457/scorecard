"use client";
import { useState } from "react";
import { inversions, THIN, WINDOWS, type WindowKey } from "@/engine/track-record";
import type { Run } from "@/lib/run";
import { count, percent } from "@/lib/view";

/** How this card would have graded the lender's past deals. */
export default function Record({ run }: { run: Run }) {
  const [key, setKey] = useState<WindowKey>("all");
  const { record, result } = run.found;
  if (!record) return <section><h1>No track record yet</h1><p className="lede">Add your past deals when you build a scorecard, and this page shows how the card would have graded them.</p></section>;
  const cells = record.ladder.map((r) => ({ grade: r.grade, ...r.cells[key] }));
  const highest = Math.max(...cells.map((c) => (c.deals ? c.bad / c.deals : 0)), 0.01);
  const flips = inversions(record.ladder, key), filled = cells.filter((c) => c.deals > 0).length;
  const total = cells.reduce((a, c) => a + c.deals, 0);
  return (
    <>
      <section>
        <h1>Would this card have worked?</h1>
        <p className="lede">Each past deal was scored with this card, then checked against what happened. On a card that works, the share that went bad climbs from A1 down to E.</p>
        <div className="pick" role="group" aria-label="Period">{WINDOWS.map((w) => <button key={w.key} aria-pressed={key === w.key} onClick={() => setKey(w.key)}>{w.label}</button>)}</div>
        {total === 0 ? <p className="empty">No scored deals in this period.</p> : (
          <>
            <div className="ladder" role="table" aria-label="Share of deals that went bad, by grade">
              {cells.map((c) => {
                const rate = c.deals ? c.bad / c.deals : 0, here = c.grade === result!.grade;
                return (
                  <div key={c.grade} role="row" data-thin={c.deals < THIN || undefined}>
                    <strong role="rowheader" data-here={here || undefined}>{c.grade}</strong>
                    <div className="track" role="presentation">{c.deals > 0 && <span style={{ width: `${(rate / highest) * 100}%` }} />}</div>
                    <span role="cell">{c.deals ? <><strong>{percent(rate)}</strong> <span className="muted">of {count(c.deals, "deal")}</span></> : <span className="muted">No deals</span>}</span>
                  </div>
                );
              })}
            </div>
            <p className="hint">
              {filled > 1 && (flips ? `The rate drops instead of rising in ${count(flips, "place")}.` : "The rate never drops from one grade to the next.")}
              {cells.some((c) => c.deals > 0 && c.deals < THIN) && ` Pale bars hold fewer than ${THIN} deals, too few to rely on.`} This merchant's grade is highlighted.
              {record.unscored > 0 && ` ${count(record.unscored, "deal")} had no usable values.`}
            </p>
          </>
        )}
      </section>
      {record.holdout && (
        <section>
          <h2>On the newest similar deals</h2>
          <p className="big">{record.holdout.gini.toFixed(2)}</p>
          <p className="lede" style={{ marginTop: 0 }}>Separating power across {record.holdout.rule}: {count(record.holdout.deals, "deal")}, of which {record.holdout.bad} went bad. 0 is a coin flip and 1 is perfect.</p>
        </section>
      )}
      <p className="hint" style={{ marginTop: 32 }}>These deals also helped choose the metrics, so expect the card to do somewhat worse on deals it has never seen.</p>
    </>
  );
}
