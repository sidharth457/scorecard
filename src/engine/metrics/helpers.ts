import { type Frame, type MetricResult } from "../frame";
import { monthEnd, monthStart } from "../dates";

/** Rounded to 6 decimals, halves away from zero. Null when there is no usable number. */
export function result(value: number, ids: string[]): MetricResult | null {
  if (!Number.isFinite(value)) return null;
  return { value: round6(value), ids };
}

export function round6(value: number): number {
  const [digits, exponent = "0"] = String(Math.abs(value)).split("e");
  const rounded = Number(`${Math.round(Number(`${digits}e${Number(exponent) + 6}`))}e-6`);
  return value < 0 ? -rounded || 0 : rounded;
}

/** With no advance debits a metric reads as clean, but only if the account had any spending at all. */
export const noMcaDebits = (frame: Frame, clean: number) =>
  frame.rows.some((r) => r.outflow) ? result(clean, []) : null;

export const zeros = (n: number): number[] => Array<number>(n).fill(0);
export const empty = (c: { length: number } | { size: number }) => ("length" in c ? c.length : c.size) === 0;

export function getOr<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  if (!map.has(key)) map.set(key, make());
  return map.get(key)!;
}

export const addTo = <K>(map: Map<K, number>, key: K, n: number) => void map.set(key, (map.get(key) ?? 0) + n);

/** The daily values of one month. Month 1 is the newest, month 3 the oldest. */
export function monthSlice(frame: Frame, daily: number[], monthIndex: number): number[] {
  const month = frame.month(monthIndex);
  return daily.slice(frame.dayIndexOf(monthStart(month)), frame.dayIndexOf(monthEnd(month)) + 1);
}
