import Papa from "papaparse";
import categories from "@/data/categories.json";

/** One ledger line as the metrics read it. Money in is positive. */
export interface LedgerLine {
  date: string;
  description: string;
  amount: number;
  balance: number | null;
  counterparty: string | null;
  category: string;
  channel: string | null;
}

export interface Mapping {
  date: string;
  description: string;
  /** One signed column, or separate money-out / money-in columns. */
  amount: string;
  debit: string;
  credit: string;
  /** Column saying debit or credit, for files whose amounts carry no sign. */
  type: string;
  counterparty: string;
  category: string;
  balance: string;
  channel: string;
  /** True when positive amounts mean money leaving the account. */
  flip: boolean;
}

export interface Sheet {
  headers: string[];
  rows: Record<string, string>[];
}

export function readCsv(text: string): Sheet {
  const parsed = Papa.parse<Record<string, string>>(text.replace(/^\uFEFF/, ""), {
    header: true, skipEmptyLines: "greedy", transformHeader: (h) => h.trim(),
  });
  return { headers: (parsed.meta.fields ?? []).filter(Boolean), rows: parsed.data };
}

const GUESSES: Record<Exclude<keyof Mapping, "flip">, RegExp[]> = {
  date: [/^(posted|posting|transaction|trans)?\s*date$/i, /date/i],
  description: [/^(original\s+)?description$/i, /descr|memo|narrat|details|particulars/i],
  amount: [/^amount$/i, /^(?!.*(debit|credit|balance)).*amount/i],
  debit: [/^(debits?|withdrawals?|money out|paid out)( amount)?$/i],
  credit: [/^(credits?|deposits?|money in|paid in)( amount)?$/i],
  type: [/^(type|transaction type|direction|dr\/?cr|debit\/credit|credit\/debit)$/i],
  category: [/^category[ _]?code$/i, /^(category|tag)$/i, /categor|\btag\b/i],
  balance: [/balance/i],
  channel: [/channel/i],
  counterparty: [/^(counterparty|merchant|merchant name|payee|vendor)$/i],
};

export function guessMapping(headers: string[]): Mapping {
  const find = (key: keyof typeof GUESSES) => {
    for (const re of GUESSES[key]) {
      const hit = headers.find((h) => re.test(h));
      if (hit) return hit;
    }
    return "";
  };
  const amount = find("amount");
  return {
    date: find("date"), description: find("description"), amount,
    debit: amount ? "" : find("debit"), credit: amount ? "" : find("credit"),
    type: find("type"), counterparty: find("counterparty"),
    category: find("category"), balance: find("balance"), channel: find("channel"), flip: false,
  };
}

/** Reads "$1,234.50", "(12.00)", "12.00-", "12.00 DR". Null when there is no number. */
export function parseAmount(raw: string | undefined): number | null {
  const s = (raw ?? "").trim();
  if (!/\d/.test(s)) return null;
  const negative = /^\(.*\)$/.test(s) || /-/.test(s) || /\bdr\b/i.test(s);
  const n = Number(s.replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) ? (negative ? -n : n) : null;
}

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

/** Accepts ISO, US month-first and "5 Jan 2026" style dates. */
export function parseDate(raw: string | undefined): string | null {
  const s = (raw ?? "").trim();
  let y = 0, m = 0, d = 0;
  let hit: RegExpMatchArray | null;
  if ((hit = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?!\d)/))) [y, m, d] = [+hit[1], +hit[2], +hit[3]];
  else if ((hit = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4}|\d{2})(?!\d)/))) [m, d, y] = [+hit[1], +hit[2], +hit[3]];
  else if ((hit = s.match(/^([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/i))) [m, d, y] = [month(hit[1]), +hit[2], +hit[3]];
  else if ((hit = s.match(/^(\d{1,2})[\s-]([a-z]{3})[a-z]*[\s-](\d{4})/i))) [d, m, y] = [+hit[1], month(hit[2]), +hit[3]];
  if (y < 100 && y > 0) y += 2000;
  const date = new Date(Date.UTC(y, m - 1, d));
  return m && d && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : null;
}

const month = (name: string) => MONTHS.indexOf(name.toLowerCase()) + 1;

export interface Converted {
  lines: LedgerLine[];
  skipped: number;
  /** Lines whose category is not one the metrics know. */
  uncategorized: number;
}

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const CODES = new Map(categories.flatMap((c) => [[key(c.code), c.code], [key(c.name), c.code]]));

/**
 * Turns the sheet into dated lines, oldest first. When the file has no balance column,
 * an opening balance lets every later balance be worked out.
 */
export function toLedger(sheet: Sheet, map: Mapping, opening: number | null = null): Converted {
  const lines: LedgerLine[] = [];
  let skipped = 0, uncategorized = 0;
  for (const row of sheet.rows) {
    const amount = signedAmount(row, map), date = parseDate(row[map.date]);
    if (!amount || !date) {
      skipped++;
      continue;
    }
    const category = CODES.get(key(row[map.category] ?? "")) ?? "";
    if (!category) uncategorized++;
    lines.push({
      date, amount, category, description: (row[map.description] ?? "").trim().slice(0, 1_000),
      balance: map.balance ? parseAmount(row[map.balance]) : null,
      counterparty: row[map.counterparty]?.trim().slice(0, 200) || null,
      channel: row[map.channel]?.trim().slice(0, 60) || null,
    });
  }
  // A statement listed newest first is turned around, so lines within a day keep their real order.
  if (lines.length && lines[0].date > lines[lines.length - 1].date) lines.reverse();
  lines.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (!map.balance && opening !== null) {
    let cents = Math.round(opening * 100);
    for (const line of lines) line.balance = (cents += Math.round(line.amount * 100)) / 100;
  }
  return { lines, skipped, uncategorized };
}

function signedAmount(row: Record<string, string>, map: Mapping): number | null {
  if (!map.amount) {
    const out = Math.abs(parseAmount(row[map.debit]) ?? 0);
    const into = Math.abs(parseAmount(row[map.credit]) ?? 0);
    return into - out || null;
  }
  const amount = parseAmount(row[map.amount]);
  if (amount === null) return null;
  const type = map.type ? (row[map.type] ?? "") : "";
  if (/^\s*(credit|cr|deposit|inflow)\b/i.test(type)) return Math.abs(amount);
  if (/^\s*(debit|dr|withdrawal|outflow)\b/i.test(type)) return -Math.abs(amount);
  return map.flip ? -amount : amount;
}

/** Quotes cells and defuses ones a spreadsheet would run as a formula. */
export function toCsv(headers: string[], rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    const s = typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v);
    return `"${s.replaceAll('"', '""')}"`;
  };
  return [headers, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
}
