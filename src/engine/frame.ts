import { type Day, monthEnd, monthOf, monthStart, toDay } from "./dates";
import { quantile } from "./stats";

export const MONTHS = 3;
export const WEEKS = 13;

export interface Txn {
  id: string;
  /** ISO date. */
  date: string;
  description: string;
  /** Money in is positive, money out negative. */
  amount: number;
  /** Balance after this transaction, when the bank gives one. */
  balance: number | null;
  counterparty: string | null;
  /** Category code, such as INC_SALE_OF_GOODS. */
  category: string;
  channel: string | null;
}

export interface Row {
  id: string;
  date: Day;
  description: string;
  amount: number;
  absAmount: number;
  /** NaN when unknown. */
  balance: number;
  /** 1 is the newest month, 3 the oldest. */
  monthIndex: number;
  /** Weeks counted from the first transaction, starting at 1. */
  weekIndex: number;
  counterparty: string;
  inflow: boolean;
  outflow: boolean;
  coreRevenue: boolean;
  coreRevenueSource: string;
  nonOperatingDeposit: boolean;
  mcaOrLoanInflow: boolean;
  mcaOutflow: boolean;
  mcaFunder: string;
  mcaOutflowChannel: string;
  splitFundingProcessorTxn: boolean;
  largeNonMcaInflow: boolean;
  mcaOrLoanFailedOutflow: boolean;
  unclassifiedExpense: boolean;
  coreExpenseCategory: boolean;
  cashWithdrawal: boolean;
}

export interface MetricResult { value: number; ids: string[] }
export type Compute = (frame: Frame) => MetricResult | null;
type Filter = (row: Row) => boolean;

export const CORE_REVENUE = new Set(["INC_SALE_OF_GOODS", "INC_SALE_OF_SERVICES", "INC_CHECK_DEPOSITS", "INC_ZELLE_RECEIVAL"]);
const CORE_EXPENSES = new Set([
  "EXP_COGS", "EXP_UTILITIES", "EXP_MARKETING_AND_ADVERTISING", "EXP_SOFTWARE_AND_SUBSCRIPTIONS",
  "EXP_INSURANCE", "EXP_CREDIT_CARD_PAYMENTS", "EXP_RENT",
]);

/** Months the data covers from (almost) the first day to (almost) the last. */
export function coveredMonths(first: Day, last: Day): number[] {
  const out: number[] = [];
  for (let m = monthOf(first); m <= monthOf(last); m++) {
    if (first <= monthStart(m) + 2 && last >= monthEnd(m) - 2) out.push(m);
  }
  return out;
}

const normalize = (name: string) => name.trim().toUpperCase().replace(/\s+/g, " ");
const nameOf = (t: Txn, fallback: string) => normalize(t.counterparty?.trim() || t.description.trim() || fallback);

/** The newest three full calendar months, laid out the way every metric reads them. */
export class Frame {
  private constructor(
    readonly rows: Row[],
    /** Oldest first. */
    readonly months: number[],
    readonly windowStart: Day,
    readonly windowEnd: Day,
    /** Last balance of each day, carried over days without one. */
    readonly dailyEodBalance: number[],
    readonly dailyMinBalance: number[],
  ) {}

  /** Null when the ledger holds fewer than three full months. */
  static build(transactions: Txn[]): Frame | null {
    const dated = transactions.map((t) => ({ t, day: toDay(t.date) })).filter((x) => Number.isFinite(x.day))
      .sort((a, b) => a.day - b.day);
    if (!dated.length) return null;
    const months = coveredMonths(dated[0].day, dated.at(-1)!.day).slice(-MONTHS);
    if (months.length < MONTHS) return null;
    const start = monthStart(months[0]), end = monthEnd(months[MONTHS - 1]);
    const inWindow = dated.filter((x) => x.day >= start && x.day <= end);
    const firstDay = inWindow[0]?.day ?? start;

    const largeInflow = quantile(inWindow.filter((x) => x.t.amount > 0).map((x) => x.t.amount), 0.75);
    const returned = new Set(inWindow.filter((x) => x.t.category === "INC_REFUNDS_RETURNS")
      .map((x) => `${x.day}|${nameOf(x.t, "UNKNOWN")}`));

    const rows = inWindow.map(({ t, day }): Row => {
      const { amount, category } = t;
      const balance = t.balance ?? NaN;
      const counterparty = nameOf(t, "UNKNOWN");
      const text = t.description.toUpperCase();
      const inflow = amount > 0, outflow = amount < 0;
      const coreRevenue = inflow && CORE_REVENUE.has(category);
      const mcaOrLoanInflow = inflow && category === "INC_LOAN_INFLOWS";
      const mcaOutflow = outflow && category === "EXP_MCA_REPAYMENT";
      return {
        id: t.id, date: day, description: t.description, amount, absAmount: Math.abs(amount), balance,
        monthIndex: MONTHS - months.indexOf(monthOf(day)),
        weekIndex: Math.floor((day - firstDay) / 7) + 1,
        counterparty, inflow, outflow, coreRevenue, coreRevenueSource: counterparty,
        nonOperatingDeposit: inflow && !coreRevenue,
        mcaOrLoanInflow, mcaOutflow, mcaFunder: nameOf(t, "UNKNOWN FUNDER"),
        mcaOutflowChannel: t.channel ?? "UNASSIGNED",
        splitFundingProcessorTxn: text.includes("SPLIT"),
        largeNonMcaInflow: inflow && amount >= largeInflow && !mcaOrLoanInflow,
        mcaOrLoanFailedOutflow: mcaOutflow && (balance <= 0 || returned.has(`${day}|${counterparty}`)),
        unclassifiedExpense: outflow && category === "EXP_BUSINESS_DEBIT_PURCHASES",
        coreExpenseCategory: outflow && CORE_EXPENSES.has(category),
        cashWithdrawal: outflow && (category === "EXP_ATM_WITHDRAWAL" || text.includes("ATM")),
      };
    });

    const eod = Array<number>(end - start + 1).fill(NaN);
    const low = [...eod];
    for (const r of rows) {
      if (Number.isNaN(r.balance)) continue;
      const i = r.date - start;
      eod[i] = r.balance;
      low[i] = Number.isNaN(low[i]) ? r.balance : Math.min(low[i], r.balance);
    }
    for (let i = 1; i < eod.length; i++) if (Number.isNaN(eod[i])) eod[i] = eod[i - 1];
    return new Frame(rows, months, start, end, eod, low.map((v, i) => (Number.isNaN(v) ? eod[i] : v)));
  }

  get days() {
    return this.dailyEodBalance.length;
  }

  /** 1 is the newest month, 3 the oldest. */
  month(index: number): number {
    return this.months[MONTHS - index];
  }

  /** -1 outside the window. */
  dayIndexOf(day: Day): number {
    return day < this.windowStart || day > this.windowEnd ? -1 : day - this.windowStart;
  }

  rowsWhere(filter: Filter): Row[] {
    return this.rows.filter(filter);
  }

  idsWhere(filter: Filter): string[] {
    return this.rows.filter(filter).map((r) => r.id);
  }

  /** Oldest month first. */
  rowsByMonth(filter: Filter): Row[][] {
    const out: Row[][] = Array.from({ length: MONTHS }, () => []);
    for (const r of this.rows) if (filter(r)) out[MONTHS - r.monthIndex].push(r);
    return out;
  }

  rowsByWeek(filter: Filter): Row[][] {
    const out: Row[][] = Array.from({ length: WEEKS }, () => []);
    for (const r of this.rows) if (r.weekIndex <= WEEKS && filter(r)) out[r.weekIndex - 1].push(r);
    return out;
  }

  monthlySum = (filter: Filter) => this.rowsByMonth(filter).map((rows) => total(rows, "amount"));
  monthlyAbsSum = (filter: Filter) => this.rowsByMonth(filter).map((rows) => total(rows, "absAmount"));
  weeklySum = (filter: Filter) => this.rowsByWeek(filter).map((rows) => total(rows, "amount"));
  weeklyAbsSum = (filter: Filter) => this.rowsByWeek(filter).map((rows) => total(rows, "absAmount"));
  dailySum = (filter: Filter) => this.daily(filter, "amount");
  dailyAbsSum = (filter: Filter) => this.daily(filter, "absAmount");

  private daily(filter: Filter, key: "amount" | "absAmount"): number[] {
    const out = Array<number>(this.days).fill(0);
    for (const r of this.rows) if (filter(r)) out[r.date - this.windowStart] += r[key];
    return out;
  }
}

/** NaN, not zero, for a period with no matching rows. */
const total = (rows: Row[], key: "amount" | "absAmount") =>
  rows.length ? rows.reduce((a, r) => a + r[key], 0) : NaN;
