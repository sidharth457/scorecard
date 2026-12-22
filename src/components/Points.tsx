"use client";
import { useState } from "react";
import type { Result, ScoredMetric } from "@/engine/scorecard";
import { CATEGORIES, type Library, points } from "@/lib/view";

interface Props { result: Result; library: Library; active?: string | null; onHover?: (code: string | null) => void; onPick?: (code: string) => void }

/** The score as 100 points. Width is a metric's weight, height is its score, so the filled area is the score itself. */
export default function Points({ result, library, active, onHover, onPick }: Props) {
  const [own, setOwn] = useState<string | null>(null);
  const on = active ?? own;
  const hover = (code: string | null) => (setOwn(code), onHover?.(code));
  const columns = inOrder(result.metrics.filter((m) => m.score !== null), library);
  const groups = Object.keys(CATEGORIES)
    .map((category) => ({ category, weight: columns.filter((m) => library.get(m.code)!.category === category).reduce((a, m) => a + m.weight, 0) }))
    .filter((g) => g.weight > 0);
  const tip = columns.findIndex((m) => m.code === on);
  const middle = tip < 0 ? 0 : columns.slice(0, tip).reduce((a, m) => a + m.weight, 0) + columns[tip].weight / 2;

  return (
    <div className="points" data-active={on ?? undefined} onPointerLeave={() => hover(null)}>
      {tip >= 0 && (
        <div className="tip" style={{ left: `clamp(120px, ${middle}%, calc(100% - 120px))` }}>
          <strong>{library.get(columns[tip].code)!.name}</strong>
          <span>Scored {columns[tip].score} of 100</span>
          <span>{columns[tip].weight.toFixed(1)}% of the score, lost {points(columns[tip].lost)}</span>
        </div>
      )}
      <div className="plot">
        {columns.map((m) => (
          <button key={m.code} className="col" style={{ flexGrow: m.weight }} data-on={m.code === on || undefined} disabled={!onPick}
            aria-label={`${library.get(m.code)!.name}: scored ${m.score}, ${m.weight.toFixed(1)}% of the score`}
            onPointerEnter={() => hover(m.code)} onFocus={() => hover(m.code)} onBlur={() => hover(null)} onClick={() => onPick?.(m.code)}>
            <span style={{ height: `${m.score}%` }} />
          </button>
        ))}
        {result.score !== null && <div className="average" style={{ bottom: `${result.score}%` }}><b>{result.score} overall</b></div>}
      </div>
      <div className="groups" aria-hidden="true">
        {groups.map((g) => <span key={g.category} style={{ flex: `${g.weight} 1 0` }}>{CATEGORIES[g.category]}</span>)}
      </div>
    </div>
  );
}

/** By category, heaviest first inside each. */
function inOrder(metrics: ScoredMetric[], library: Library) {
  const rank = (m: ScoredMetric) => Object.keys(CATEGORIES).indexOf(library.get(m.code)!.category);
  return [...metrics].sort((a, b) => rank(a) - rank(b) || b.weight - a.weight);
}
