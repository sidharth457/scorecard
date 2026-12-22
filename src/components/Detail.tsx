"use client";
import { useEffect, useRef } from "react";
import type { LedgerLine } from "@/lib/csv";
import type { Run } from "@/lib/run";
import { boundaryText, count, formatValue, type Library, money, percent, points, SOURCES } from "@/lib/view";

export default function Detail({ code, run, library, ledger, onClose }: { code: string; run: Run; library: Library; ledger: LedgerLine[]; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const { found } = run;
  const metric = library.get(code)!, measured = found.measures?.metrics.find((m) => m.code === code);
  const scored = found.result?.metrics.find((m) => m.code === code), bins = found.card?.find((m) => m.code === code)?.bins;
  const pooled = found.pool?.metrics.find((m) => m.code === code);
  const group = found.groups?.find((g) => g.members.includes(code));
  const refused = found.relevance?.exclude.find((x) => x.code === code);
  const nodes = new Map(found.risks?.nodes.map((n) => [n.code, n.description]));
  const lines = (measured?.lines ?? []).flatMap((i) => ledger[i] ?? []);
  return (
    <dialog ref={dialog} className="detail" onClose={onClose} onClick={(e) => e.target === dialog.current && dialog.current?.close()} aria-label={metric.name}>
      <div className="detail-body">
        <div className="detail-head"><h2>{metric.name}</h2><button className="quiet" onClick={() => dialog.current?.close()}>Close</button></div>
        <p className="big">{formatValue(measured?.value ?? null, metric.unit)}</p>
        <p className="muted">{metric.description}</p>
        {scored?.score != null && <p style={{ marginTop: 14 }}>Scored <strong>{scored.score}</strong> of 100 at {scored.weight.toFixed(1)}% of the score, which cost {points(scored.lost)}.</p>}
        {!bins && found.groups && (
          <p style={{ marginTop: 14 }}>
            {group && group.keeper !== code ? `Not on the card. ${library.get(group.keeper)!.name} stands in for it, because both measure ${group.measures.toLowerCase()}.` : "Not on the card."}
          </p>
        )}
        {bins && (
          <>
            <h3>Scoring bands</h3>
            <ol className="bands">
              {[...bins].sort((a, b) => b.score - a.score).map((b) => (
                <li key={b.boundary} aria-current={b.boundary === scored?.bin?.boundary || undefined}>
                  <b>{b.score}</b><div><strong>{capital(boundaryText(b.boundary))}</strong><span className="sub">{b.description}</span></div>
                </li>
              ))}
            </ol>
          </>
        )}
        <h3>Why it was considered</h3>
        <ul className="evidence">
          {pooled?.agent && <li><span className="swatch" data-source="agent" /><div><strong>{SOURCES.agent}</strong><span className="sub">It would show {pooled.agent.nodes.map((n) => (nodes.get(n) ?? n).toLowerCase()).join("; ")}.</span></div></li>}
          {pooled?.knowledge && <li><span className="swatch" data-source="knowledge" /><div><strong>{SOURCES.knowledge}</strong>{pooled.knowledge.citations.map((c, i) => <span key={i} className="sub">“{c.quote}” {c.document}</span>)}</div></li>}
          {pooled?.deals && <li><span className="swatch" data-source="deals" /><div><strong>{SOURCES.deals}</strong><span className="sub">Separating power {Math.abs(pooled.deals.gini).toFixed(2)} on {count(pooled.deals.n, "similar deal")}. It made the shortlist in {percent(pooled.deals.confidence)} of resamples.</span></div></li>}
          {!pooled && <li><span className="swatch" /><div>No source put it forward.{refused && <span className="sub">{refused.reason}</span>}</div></li>}
        </ul>
        {measured && measured.transactions > 0 && (
          <>
            <h3>{count(measured.transactions, "transaction")} behind it</h3>
            <table className="lines">
              <tbody>{lines.slice(0, 25).map((l, i) => <tr key={i}><td style={{ whiteSpace: "nowrap" }}>{l.date}</td><td>{l.counterparty ?? l.description}</td><td className="num">{money(l.amount)}</td></tr>)}</tbody>
            </table>
            {measured.transactions > Math.min(25, lines.length) && <p className="hint">Showing the first {Math.min(25, lines.length)}.</p>}
          </>
        )}
      </div>
    </dialog>
  );
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
