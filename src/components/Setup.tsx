"use client";
import { useMemo, useRef, useState } from "react";
import type { Result } from "@/engine/scorecard";
import { guessMapping, type LedgerLine, type Mapping, parseAmount, readCsv, type Sheet, toLedger } from "@/lib/csv";
import { type BookSummary, DealBookWorker } from "@/lib/deals";
import type { Doc, Input } from "@/lib/run";
import { count, type Library } from "@/lib/view";
import Points from "./Points";

const MODELS = [
  ["claude-sonnet-5-5", "Claude Sonnet 5.5"], ["claude-sonnet-5-6", "Claude Sonnet 5.6"], ["claude-opus-5-6", "Claude Opus 5.6, highest cost"],
];
const FIELDS: [Exclude<keyof Mapping, "flip">, string][] = [
  ["date", "Date"], ["description", "Description"], ["amount", "Amount"], ["debit", "Money out"], ["credit", "Money in"], ["type", "Debit or credit"],
  ["category", "Category"], ["balance", "Balance"], ["counterparty", "Counterparty"], ["channel", "Channel"],
];
/** The host refuses larger requests, and a PDF grows by a third on the way. */
const MAX_DOCS = 3_000_000;

interface Props {
  library: Library;
  preview: Result;
  onStart: (input: Input, apiKey: string, model: string) => void;
  onExample: () => Promise<void>;
}

export default function Setup({ library, preview, onStart, onExample }: Props) {
  const [ledger, setLedger] = useState<{ name: string; sheet: Sheet } | null>(null);
  const [map, setMap] = useState<Mapping | null>(null);
  const [opening, setOpening] = useState("");
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  const [docs, setDocs] = useState<(Doc & { size: number })[]>([]);
  const [book, setBook] = useState<{ name: string; summary: BookSummary } | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(MODELS[0][0]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const worker = useRef<DealBookWorker | null>(null);

  const converted = useMemo(
    () => (ledger && map ? toLedger(ledger.sheet, map, opening.trim() ? parseAmount(opening) : null) : null), [ledger, map, opening],
  );
  const codes = [...library.keys()];

  async function guard(label: string, work: () => Promise<void>) {
    setProblem(null);
    setBusy(label);
    try {
      await work();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That file could not be read.");
    } finally {
      setBusy(null);
    }
  }

  function takeLedger(file: string, text: string) {
    const sheet = readCsv(text);
    if (!sheet.rows.length) throw new Error("That file has no rows. Choose a CSV with one transaction per line.");
    setLedger({ name: file, sheet });
    setMap(guessMapping(sheet.headers));
  }

  async function takeDocs(files: File[]) {
    const added = await Promise.all(files.map(async (f) => {
      if (/\.pdf$/i.test(f.name)) return { title: f.name, size: f.size, pdf: await toBase64(f) };
      if (!/\.(txt|md|csv)$/i.test(f.name)) throw new Error(`${f.name} is not supported. Save it as a PDF, text or Markdown file.`);
      const text = await f.text();
      if (text.length > 120_000) throw new Error(`${f.name} is too long. Split it into files under 120,000 characters.`);
      return { title: f.name, size: f.size, text };
    }));
    const all = [...docs, ...added].map((d, i) => ({ ...d, id: `d${i + 1}` }));
    if (all.length > 20) throw new Error("Add up to 20 documents.");
    if (all.reduce((a, d) => a + d.size, 0) > MAX_DOCS) throw new Error("Your documents add up to more than 3 MB. Add only the ones that matter most.");
    setDocs(all);
  }

  async function takeBook(file: string, text: string) {
    worker.current ??= new DealBookWorker();
    setBook({ name: file, summary: await worker.current.load(text, codes) });
  }

  const useSamples = () => guard("Loading the sample files", async () => {
    const text = async (file: string) => (await fetch(`/${file}`)).text();
    const [lines, policy, notes, past] = await Promise.all(["sample-ledger.csv", "sample-credit-policy.md", "sample-deal-notes.md", "sample-past-deals.csv"].map(text));
    takeLedger("sample-ledger.csv", lines);
    setName("Juniper Street Coffee");
    setDocs([["sample-credit-policy.md", policy], ["sample-deal-notes.md", notes]].map(([title, body], i) => ({ id: `d${i + 1}`, title, text: body, size: body.length })));
    await takeBook("sample-past-deals.csv", past);
  });

  const missing = !converted ? "Choose a transaction file first."
    : !converted.lines.length ? "No line has both a date and an amount. Check the columns."
      : converted.uncategorized === converted.lines.length ? "None of the lines have a category we know. Choose the right column, or categorize the file first."
        : converted.lines.length > 15_000 ? "That file has more than 15,000 transactions. Use a shorter period."
          : !name.trim() ? "Enter the merchant's name." : !apiKey.trim() ? "Paste your Anthropic API key." : null;

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (missing) return setProblem(missing);
    onStart({
      merchant: { name: name.trim(), website: website.trim() }, ledger: converted!.lines as LedgerLine[],
      docs: docs.map(({ size: _, ...d }) => d), deals: book ? worker.current : null,
    }, apiKey.trim(), model);
  }

  return (
    <div className="start">
      <div>
        <h1>A risk score built for one merchant</h1>
        <p className="lede">Agents research the business, read your policies and study your past deals. Then they build a scorecard for this merchant alone and explain every point.</p>
        <form className="setup" onSubmit={submit} noValidate>
          {ledger && map && converted ? (
            <div className="loaded">
              <div className="loaded-head">
                <div>
                  <strong className="cut">{ledger.name}</strong>
                  <span className="muted">
                    {count(converted.lines.length, "transaction")}
                    {converted.skipped > 0 && `, ${count(converted.skipped, "line")} skipped for no date or amount`}
                  </span>
                </div>
                <button type="button" className="text" onClick={() => setLedger(null)}>Change</button>
              </div>
              {converted.uncategorized > 0 && (
                <p className="hint">
                  {converted.uncategorized === converted.lines.length ? "No line has" : `${count(converted.uncategorized, "line")} without`} a known category.{" "}
                  <a href="https://transaction-enrichment.vercel.app" target="_blank" rel="noreferrer">Transaction Enrichment</a> adds them.
                </p>
              )}
              {!map.balance && (
                <label>Opening balance
                  <input inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value)} placeholder="$0.00" autoComplete="off" />
                  <span className="hint">This file has no balance column. With the opening balance, the rest can be worked out. Without it, cash metrics are left out.</span>
                </label>
              )}
              <details open={!converted.lines.length || converted.uncategorized === converted.lines.length || undefined}>
                <summary>Check the columns</summary>
                <div className="columns">
                  {FIELDS.map(([key, label]) => (
                    <label key={key}>{label}
                      <select value={map[key]} onChange={(e) => setMap({ ...map, [key]: e.target.value })}>
                        <option value="">Not in this file</option>
                        {ledger.sheet.headers.map((h) => <option key={h}>{h}</option>)}
                      </select>
                    </label>
                  ))}
                  <label className="check"><input type="checkbox" checked={map.flip} onChange={(e) => setMap({ ...map, flip: e.target.checked })} />Positive amounts are money going out</label>
                </div>
              </details>
            </div>
          ) : (
            <Drop title="Transactions" note="A CSV with a category on each line, covering three full months" accept=".csv,text/csv"
              onFiles={([f]) => guard("Reading the ledger", async () => takeLedger(f.name, await f.text()))} />
          )}
          <div className="columns" style={{ paddingTop: 0 }}>
            <label>Merchant name<input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" maxLength={200} /></label>
            <label>Website (optional)<input value={website} onChange={(e) => setWebsite(e.target.value)} autoComplete="off" inputMode="url" maxLength={300} /></label>
          </div>
          <div className="columns" style={{ paddingTop: 0 }}>
            {docs.length ? (
              <div className="loaded">
                <strong>{count(docs.length, "document")}</strong>
                {docs.map((d) => <span key={d.id} className="muted cut">{d.title}</span>)}
                <button type="button" className="text" style={{ justifySelf: "start" }} onClick={() => setDocs([])}>Remove</button>
              </div>
            ) : (
              <Drop title="Your policies" note="Optional. PDF, text or Markdown" accept=".pdf,.txt,.md,.csv" multiple onFiles={(f) => guard("Reading your documents", () => takeDocs(f))} />
            )}
            {book ? (
              <div className="loaded">
                <strong>{count(book.summary.deals, "past deal")}</strong>
                <span className="muted">{count(book.summary.bad, "went bad", "went bad")}, {count(book.summary.metrics, "metric")}</span>
                <span className="muted">Stays in this browser</span>
                <button type="button" className="text" style={{ justifySelf: "start" }} onClick={() => setBook(null)}>Remove</button>
              </div>
            ) : (
              <Drop title="Your past deals" note="Optional. CSV, never uploaded" accept=".csv,text/csv"
                onFiles={([f]) => guard("Reading your past deals", async () => takeBook(f.name, await f.text()))} />
            )}
          </div>
          <label>Anthropic API key
            <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" spellCheck={false} placeholder="sk-ant-..." />
            <span className="hint" style={{ fontWeight: 400, marginTop: 0 }}>Used for this run only. It is never saved. Anthropic bills your account.</span>
          </label>
          <details>
            <summary>Choose a model</summary>
            <div className="columns one">
              <label>Model<select value={model} onChange={(e) => setModel(e.target.value)}>{MODELS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
            </div>
          </details>
          {problem && <p className="bad" role="alert">{problem}</p>}
          <button className="primary" disabled={!!busy}>{busy ? `${busy}...` : "Build the scorecard"}</button>
        </form>
        <p className="hint">
          No files handy? <button className="text" onClick={useSamples} disabled={!!busy}>Fill in the samples</button>.
          {" "}Past deals need one row per deal: <a href="/sample-past-deals.csv" download>see the format</a>.
        </p>
      </div>
      <div className="preview">
        <Points result={preview} library={library} />
        <p className="caption">An invented café that scores {preview.score}, grade {preview.grade}. Each column is a metric: its width is how much it counts, its height is how well the café did. The pale part is what it lost.</p>
        <button className="quiet" style={{ marginTop: 18 }} onClick={() => guard("Opening the example", onExample)} disabled={!!busy}>Explore this example</button>
      </div>
    </div>
  );
}

function Drop({ title, note, accept, multiple, onFiles }: { title: string; note: string; accept: string; multiple?: boolean; onFiles: (files: File[]) => void }) {
  const [over, setOver] = useState(false);
  const take = (list: FileList | null) => list?.length && onFiles([...list]);
  return (
    <label className="drop" data-over={over || undefined} onDragOver={(e) => (e.preventDefault(), setOver(true))} onDragLeave={() => setOver(false)}
      onDrop={(e) => (e.preventDefault(), setOver(false), take(e.dataTransfer.files))}>
      <strong>{title}</strong><span className="muted">{note}</span>
      <input type="file" accept={accept} multiple={multiple} onChange={(e) => (take(e.target.files), (e.target.value = ""))} />
    </label>
  );
}

const toBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
  reader.onerror = () => reject(new Error(`${file.name} could not be read.`));
  reader.readAsDataURL(file);
});
