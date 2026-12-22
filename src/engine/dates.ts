/** Dates are whole days since 1970-01-01, so comparing and adding days is plain arithmetic. */
export type Day = number;

const MS = 86_400_000;

export const toDay = (iso: string): Day => Date.parse(`${iso}T00:00:00Z`) / MS;
export const toIso = (day: Day): string => new Date(day * MS).toISOString().slice(0, 10);

/** Months counted from year 0, so month arithmetic is plain arithmetic too. */
export const monthOf = (day: Day): number => {
  const d = new Date(day * MS);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
};
export const monthStart = (month: number): Day => Date.UTC(Math.floor(month / 12), month % 12, 1) / MS;
export const monthEnd = (month: number): Day => monthStart(month + 1) - 1;

export const daysIn = (month: number): number => monthEnd(month) - monthStart(month) + 1;

export const dayOfMonth = (day: Day): number => new Date(day * MS).getUTCDate();

/** 0 is Sunday. 1970-01-01 was a Thursday. */
const weekday = (day: Day) => (((day + 4) % 7) + 7) % 7;
export const isBusinessDay = (day: Day): boolean => weekday(day) !== 0 && weekday(day) !== 6;

export function onOrAfter(day: Day): Day {
  while (!isBusinessDay(day)) day++;
  return day;
}

export function onOrBefore(day: Day): Day {
  while (!isBusinessDay(day)) day--;
  return day;
}

/** Rolling off a weekend uses up one of the n days. */
export function addBusinessDays(day: Day, n: number): Day {
  if (!isBusinessDay(day)) {
    day = onOrAfter(day);
    n--;
  }
  while (n > 0) {
    day++;
    if (isBusinessDay(day)) n--;
  }
  return day;
}

export function businessDaysFrom(start: Day, count: number): Day[] {
  const out: Day[] = [];
  for (let d = onOrAfter(start); out.length < count; d = onOrAfter(d + 1)) out.push(d);
  return out;
}

export function businessDaysTo(end: Day, count: number): Day[] {
  const out: Day[] = [];
  for (let d = onOrBefore(end); out.length < count; d = onOrBefore(d - 1)) out.push(d);
  return out.reverse();
}
