import * as S from "../stats";
import { dayOfMonth, businessDaysTo, daysIn, monthEnd } from "../dates";
import { type Compute, MONTHS, type Row } from "../frame";
import { addTo, empty, result, zeros } from "./helpers";

/** Cash Withdrawal Escalation Ratio */
const cashWithdrawalEscalationRatio: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.outflow && !r.mcaOutflow);
  const monthly = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    let total = 0;
    let cash = 0;
    for (const r of byMonth[m]) {
      total += r.absAmount;
      if (r.cashWithdrawal) cash += r.absAmount;
    }
    monthly[m] = (empty(byMonth[m]) || total === 0)
      ? NaN
      : cash / total;
  }
  const value = S.linearSlope(S.dropNaN(monthly));
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** Early-Month Outflow Front-Loading Ratio */
const earlyMonthOutflowFrontLoadingRatio: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.outflow && !r.mcaOutflow);
  const monthly = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    let total = 0;
    let early = 0;
    for (const r of byMonth[m]) {
      total += r.absAmount;
      if (dayOfMonth(r.date) <= 10) early += r.absAmount;
    }
    monthly[m] = (empty(byMonth[m]) || total === 0)
      ? NaN
      : early / total;
  }
  const value = S.ewmMean(monthly, 3);
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** End-of-Month Expense Compression Ratio */
const endOfMonthExpenseCompressionRatio: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.outflow && !r.mcaOutflow);
  const monthly = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      monthly[m] = NaN;
      continue;
    }
    const lastDay = monthEnd(frame.month(MONTHS - m));
    const last7Weekdays: Set<number> = new Set(businessDaysTo(lastDay, 7));
    let total = 0;
    let late = 0;
    for (const r of rows) {
      total += r.absAmount;
      if (last7Weekdays.has(r.date)) late += r.absAmount;
    }
    monthly[m] = total === 0 ? NaN : late / total;
  }
  const value = S.ewmMean(monthly, 3);
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** Expense Acceleration Index */
const expenseAccelerationIndex: Compute = (frame) => {
  const monthlyTotals = frame.monthlyAbsSum((r) => r.outflow && !r.mcaOutflow);
  const growthRates = S.dropNaN(S.pctChange(monthlyTotals));
  const value = S.ewmMean(growthRates, 2);
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** Expense Concentration Stability Ratio */
const expenseConcentrationStabilityRatio: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.outflow && !r.mcaOutflow);
  const ecsr = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    ecsr[m] = topNConcentration(byMonth[m], 3);
  }
  const value = S.max(ecsr) - S.min(ecsr);
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** Expense Counterparty Entropy Index */
const expenseCounterpartyEntropyIndex: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.outflow && !r.mcaOutflow);
  const ecei = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      ecei[m] = NaN;
      continue;
    }
    const counterparties: Set<string> = new Set();
    for (const r of rows) counterparties.add(r.counterparty);
    ecei[m] = counterparties.size / rows.length;
  }
  const value = S.ewmMean(ecei, 3);
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** Transaction Size Dispersion Index */
const expenseTransactionSizeDispersionIndex: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.outflow && !r.mcaOutflow);
  const tsdi = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (rows.length < 8) {
      tsdi[m] = NaN;
      continue;
    }
    const amounts = zeros(rows.length);
    for (let i = 0; i < rows.length; i++) amounts[i] = rows[i].absAmount;
    const mean = S.mean(amounts);
    tsdi[m] = mean === 0 ? NaN : S.std(amounts) / mean;
  }
  const value = S.ewmMean(tsdi, 3);
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** Fixed Cost Intensity Ratio */
const fixedCostIntensityRatio: Compute = (frame) => {
  const outflows = frame.monthlyAbsSum((r) => r.outflow && !r.mcaOutflow);
  const recurringProxy = S.mean(outflows); // pandas mean skips NaN months
  const fci = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    fci[m] = (Number.isNaN(outflows[m]) || outflows[m] === 0)
      ? NaN
      : recurringProxy / outflows[m];
  }
  const value = S.ewmMean(fci, 3);
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** Intra-Month Expense Concentration Ratio */
const intraMonthExpenseConcentrationRatio: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.outflow && !r.mcaOutflow);
  const monthly = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    let total = 0;
    const daily: Map<number, number> = new Map();
    for (const r of rows) {
      total += r.absAmount;
      addTo(daily, r.date, r.absAmount);
    }
    if (empty(rows) || total === 0) {
      monthly[m] = NaN;
      continue;
    }
    const dayTotals: number[] = [...daily.values()];
    dayTotals.sort((a, b) => b - a);
    let top5 = 0;
    for (let i = 0; i < Math.min(5, dayTotals.length); i++) {
      top5 += dayTotals[i];
    }
    monthly[m] = top5 / total;
  }
  const value = S.ewmMean(monthly, 3);
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** Large Expense Ratio */
const largeExpenseRatio: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.outflow && !r.mcaOutflow);
  const ler = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      ler[m] = NaN;
      continue;
    }
    let total = 0;
    for (const r of rows) total += r.absAmount;
    if (total === 0) {
      ler[m] = NaN;
      continue;
    }
    const threshold = total * 0.10;
    let large = 0;
    for (const r of rows) {
      if (r.absAmount > threshold) large += r.absAmount;
    }
    ler[m] = large / total;
  }
  const value = S.ewmMean(ler, 3);
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** Large Transaction Shock Frequency */
const largeTransactionShockFrequency: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.outflow && !r.mcaOutflow);
  const monthly = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      monthly[m] = NaN;
      continue;
    }
    const daysInMonth = daysIn(frame.month(MONTHS - m));
    let total = 0;
    const daily: Map<number, number> = new Map();
    for (const r of rows) {
      total += r.absAmount;
      addTo(daily, r.date, r.absAmount);
    }
    const avgDaily = total / daysInMonth;
    if (avgDaily === 0) {
      monthly[m] = NaN;
      continue;
    }
    let shockDays = 0;
    for (const dayTotal of daily.values()) {
      if (dayTotal >= 3 * avgDaily) shockDays++;
    }
    monthly[m] = shockDays;
  }
  const value = S.ewmMean(monthly, 3);
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** MCA Cost Intensity Ratio */
const mcaCostIntensityRatio: Compute = (frame) => {
  const mcaOutflows = frame.monthlyAbsSum((r) => r.mcaOutflow);
  const totalOutflows = frame.monthlyAbsSum((r) => r.outflow);
  const intensity = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    intensity[m] = mcaOutflows[m] / totalOutflows[m]; // NaN propagates
  }
  const value = S.ewmMean(intensity, 3);
  return result(value, frame.idsWhere((r) => r.outflow));
};

const DAYS = 31;

function normalizedDailyDistribution(rows: Row[]) {
  const arr = zeros(DAYS);
  let total = 0;
  for (const r of rows) {
    arr[dayOfMonth(r.date) - 1] += r.absAmount;
    total += r.absAmount;
  }
  if (total === 0) return arr; // all-zero month stays all-zero
  for (let i = 0; i < DAYS; i++) arr[i] /= total;
  return arr;
}

function madDistance(pi: number[], pj: number[]) {
  let sum = 0;
  for (let i = 0; i < DAYS; i++) sum += Math.abs(pi[i] - pj[i]);
  return sum / DAYS;
}

/** Monthly Expense Distribution Stability Index */
const monthlyExpenseDistributionStabilityIndex: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.outflow && !r.mcaOutflow);
  // byMonth is oldest-first: p[0] = M3, p[1] = M2, p[2] = M1
  const p = [] as number[][];
  for (let m = 0; m < MONTHS; m++) {
    p[m] = normalizedDailyDistribution(byMonth[m]);
  }
  const d12 = madDistance(p[2], p[1]); // M1 vs M2
  const d23 = madDistance(p[1], p[0]); // M2 vs M3
  const d13 = madDistance(p[2], p[0]); // M1 vs M3
  const value = (d12 + d23 + d13) / 3;
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** Expense-to-Deposit Ratio */
const nonMcaExpenseToDepositRatio: Compute = (frame) => {
  const outflows = frame.monthlyAbsSum((r) => r.outflow && !r.mcaOutflow);
  const inflows = frame.monthlySum((r) => r.inflow && !r.mcaOrLoanInflow);
  const edr = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    edr[m] = (Number.isNaN(inflows[m]) || inflows[m] === 0)
      ? NaN
      : outflows[m] / inflows[m];
  }
  const value = S.ewmMean(edr, 3);
  return result(value, frame.idsWhere(
    (r) => (r.outflow && !r.mcaOutflow) || (r.inflow && !r.mcaOrLoanInflow)));
};

/** Expense Volatility Ratio */
const nonMcaExpenseVolatilityRatio: Compute = (frame) => {
  const outflows = frame.monthlyAbsSum((r) => r.outflow && !r.mcaOutflow);
  const max = S.max(outflows);
  const min = S.min(outflows);
  const value = min > 0 ? max / min : NaN; // NaN min → false → NaN
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** Risky Expense Escalation Index */
const riskyExpenseEscalationIndex: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.outflow && !r.mcaOutflow);
  const monthly = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    let total = 0;
    let nonCore = 0;
    for (const r of byMonth[m]) {
      total += r.absAmount;
      if (!r.coreExpenseCategory) nonCore += r.absAmount;
    }
    monthly[m] = (empty(byMonth[m]) || total === 0)
      ? NaN
      : nonCore / total;
  }
  const value = S.linearSlope(S.dropNaN(monthly));
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** Same-Day Multi-Debit Frequency */
const sameDayMultiDebitFrequency: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.outflow && !r.mcaOutflow);
  const monthly = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    let total = 0;
    for (const r of rows) total += r.absAmount;
    if (empty(rows) || total === 0) {
      monthly[m] = NaN;
      continue;
    }
    const threshold = 0.05 * total;
    const significantPerDay: Map<number, number> = new Map();
    for (const r of rows) {
      if (r.absAmount > threshold) {
        addTo(significantPerDay, r.date, 1);
      }
    }
    let multiDebitDays = 0;
    for (const count of significantPerDay.values()) {
      if (count >= 2) multiDebitDays++;
    }
    monthly[m] = multiDebitDays;
  }
  const value = S.ewmMean(monthly, 3);
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** Structural Expense Coverage Ratio */
const structuralExpenseCoverageRatio: Compute = (frame) => {
  const coreRevenue = frame.monthlySum((r) => r.coreRevenue);
  const outflows = frame.monthlyAbsSum((r) => r.outflow && !r.mcaOutflow);
  const recurringProxy = S.mean(outflows); // pandas mean skips NaN months
  const secr = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    secr[m] = (Number.isNaN(coreRevenue[m]) || coreRevenue[m] === 0)
      ? NaN
      : (coreRevenue[m] - recurringProxy) / coreRevenue[m];
  }
  const value = S.ewmMean(secr, 3);
  return result(value, frame.idsWhere(
    (r) => r.coreRevenue || (r.outflow && !r.mcaOutflow)));
};

function topNConcentration(rows: Row[], n: number) {
  if (empty(rows)) return NaN;
  let total = 0;
  const byCounterparty: Map<string, number> = new Map();
  for (const r of rows) {
    total += r.absAmount;
    addTo(byCounterparty, r.counterparty, r.absAmount);
  }
  if (total === 0) return NaN;
  const sums: number[] = [...byCounterparty.values()];
  sums.sort((a, b) => b - a);
  let top = 0;
  for (let i = 0; i < Math.min(n, sums.length); i++) {
    top += sums[i];
  }
  return top / total;
}

/** Top-5 Expense Concentration Ratio */
const top5ExpenseConcentrationRatio: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.outflow && !r.mcaOutflow);
  const ecr5 = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    ecr5[m] = topNConcentration(byMonth[m], 5);
  }
  const value = S.ewmMean(ecr5, 3);
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

/** Unclassified Expense Ratio */
const unclassifiedExpenseRatio: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.outflow && !r.mcaOutflow);
  const monthly = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    let total = 0;
    let unclassified = 0;
    for (const r of byMonth[m]) {
      total += r.absAmount;
      if (r.unclassifiedExpense) unclassified += r.absAmount;
    }
    monthly[m] = (empty(byMonth[m]) || total === 0)
      ? NaN
      : unclassified / total;
  }
  const value = S.ewmMean(monthly, 3);
  return result(value, frame.idsWhere((r) => r.outflow && !r.mcaOutflow));
};

export const outflows: Record<string, Compute> = {
  cash_withdrawal_escalation_ratio: cashWithdrawalEscalationRatio,
  early_month_outflow_front_loading_ratio: earlyMonthOutflowFrontLoadingRatio,
  end_of_month_expense_compression_ratio: endOfMonthExpenseCompressionRatio,
  expense_acceleration_index: expenseAccelerationIndex,
  expense_concentration_stability_ratio: expenseConcentrationStabilityRatio,
  expense_counterparty_entropy_index: expenseCounterpartyEntropyIndex,
  expense_transaction_size_dispersion_index: expenseTransactionSizeDispersionIndex,
  fixed_cost_intensity_ratio: fixedCostIntensityRatio,
  intra_month_expense_concentration_ratio: intraMonthExpenseConcentrationRatio,
  large_expense_ratio: largeExpenseRatio,
  large_transaction_shock_frequency: largeTransactionShockFrequency,
  mca_cost_intensity_ratio: mcaCostIntensityRatio,
  monthly_expense_distribution_stability_index: monthlyExpenseDistributionStabilityIndex,
  non_mca_expense_to_deposit_ratio: nonMcaExpenseToDepositRatio,
  non_mca_expense_volatility_ratio: nonMcaExpenseVolatilityRatio,
  risky_expense_escalation_index: riskyExpenseEscalationIndex,
  same_day_multi_debit_frequency: sameDayMultiDebitFrequency,
  structural_expense_coverage_ratio: structuralExpenseCoverageRatio,
  top_5_expense_concentration_ratio: top5ExpenseConcentrationRatio,
  unclassified_expense_ratio: unclassifiedExpenseRatio,
};
