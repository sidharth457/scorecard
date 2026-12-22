import * as S from "../stats";
import { addBusinessDays, businessDaysFrom, businessDaysTo, daysIn, monthEnd } from "../dates";
import { type Compute, type Frame, MONTHS, type Row, WEEKS } from "../frame";
import { addTo, empty, getOr, noMcaDebits, result, zeros } from "./helpers";

/** Working days assumed in a month. */
const ASSUMED_BUSINESS_DAYS = 20;

/** Active Funder Count */
const activeFunderCount: Compute = (frame) => {
  const last30Start = frame.windowEnd - 29; // 30 days inclusive
  const funders: Set<string> = new Set();
  for (const r of frame.rows) {
    if (r.mcaOutflow && r.date >= last30Start && r.mcaFunder !== null) {
      funders.add(r.mcaFunder);
    }
  }
  return result(funders.size,
    frame.idsWhere((r) => r.mcaOutflow && r.date >= last30Start));
};

function prevDayBalance(frame: Frame, eod: number[], date: number) {
  const idx = frame.dayIndexOf(date - 1);
  return idx < 0 ? NaN : eod[idx];
}

function toArray(values: number[]) {
  const out = values;
  return out;
}

/** Balance-Sensitive Extraction Behavior */
const balanceSensitiveExtractionBehavior: Compute = (frame) => {
  const eod = frame.dailyEodBalance;

  const byFunder: Map<string, Row[]> = new Map();
  for (const r of frame.rowsWhere((r) => r.mcaOutflow)) {
    getOr(byFunder, r.mcaFunder, () => []).push(r);
  }

  const perFunder: number[] = [];
  for (const rows of byFunder.values()) {
    const prevBalances: number[] = [];
    const absAmounts: number[] = [];
    for (const r of rows) {
      const prevBal = prevDayBalance(frame, eod, r.date);
      if (Number.isNaN(prevBal)) continue; // dropna(subset=['prev_day_balance'])
      prevBalances.push(prevBal);
      absAmounts.push(r.absAmount);
    }
    if (prevBalances.length < 2) continue;

    const balArr = prevBalances;
    const threshold = S.quantile(balArr, 0.75);
    let highSum = 0;
    let highN = 0;
    let normalSum = 0;
    let normalN = 0;
    for (let i = 0; i < balArr.length; i++) {
      if (balArr[i] >= threshold) {
        highSum += absAmounts[i];
        highN++;
      } else {
        normalSum += absAmounts[i];
        normalN++;
      }
    }
    const avgHigh = highN === 0 ? NaN : highSum / highN;
    const avgNormal = normalN === 0 ? NaN : normalSum / normalN;
    if (Number.isNaN(avgNormal) || avgNormal === 0) continue;
    perFunder.push((avgHigh - avgNormal) / avgNormal);
  }

  return result(S.mean(perFunder),
    frame.idsWhere((r) => r.mcaOutflow));
};

/** Balance Shock After Deposits */
const balanceShockAfterDeposits: Compute = (frame) => {
  // Per-date deposit sums of large non-MCA inflows, chronological
  // (frame rows are date-ascending, so insertion order is sorted).
  const largeInflowDays: Map<number, number> = new Map();
  const mcaOutflowsByDay: Map<number, number> = new Map();
  for (const r of frame.rows) {
    if (r.largeNonMcaInflow) {
      addTo(largeInflowDays, r.date, r.amount);
    }
    if (r.mcaOutflow) {
      addTo(mcaOutflowsByDay, r.date, r.absAmount);
    }
  }

  let value: number;
  if (empty(largeInflowDays)) {
    value = 0; // notebook: metric_02b_h = 0 when no large-inflow days
  } else {
    const pctRemoved = zeros(largeInflowDays.size);
    let i = 0;
    for (const e of largeInflowDays.entries()) {
      const depositDate = e[0];
      const depositAmount = e[1];
      const totalMca = (mcaOutflowsByDay.get(depositDate) ?? 0)
        + (mcaOutflowsByDay.get(addBusinessDays(depositDate, 1)) ?? 0);
      pctRemoved[i++] = depositAmount === 0
        ? NaN
        : Math.min(totalMca / depositAmount, 1); // cap at 100%
    }
    value = S.ewmMean(pctRemoved, pctRemoved.length);
  }
  return result(value,
    frame.idsWhere((r) => r.largeNonMcaInflow || r.mcaOutflow));
};

/** Concurrent Daily Debit Overlap Rate */
const concurrentDailyDebitOverlapRate: Compute = (frame) => {
  const last30Start = frame.windowEnd - 29; // 30 days inclusive
  const fundersPerDay: Map<number, Set<string>> = new Map();
  for (const r of frame.rows) {
    if (r.mcaOutflow && r.date >= last30Start && r.mcaFunder !== null) {
      getOr(fundersPerDay, r.date, () => new Set()).add(r.mcaFunder);
    }
  }
  const overlapDays = [...fundersPerDay.values()].filter((s) => s.size >= 2).length;
  return result(overlapDays / ASSUMED_BUSINESS_DAYS,
    frame.idsWhere((r) => r.mcaOutflow && r.date >= last30Start));
};

/** Average Daily Lender Density */
const dailyLenderDensity: Compute = (frame) => {
  if (empty(frame.rowsWhere((r) => r.mcaOutflow))) {
    // every month NaN → ewm NaN in the notebook. We diverge: no MCA
    // debt → zero lender debits per day (best bin).
    return noMcaDebits(frame, 0);
  }
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.mcaOutflow);
  const density = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    density[m] = empty(rows) ? NaN : rows.length / ASSUMED_BUSINESS_DAYS;
  }
  const value = S.ewmMean(density, 3);
  return result(value, frame.idsWhere((r) => r.mcaOutflow));
};

/** Daily Remittance Burden Ratio */
const dailyRemittanceBurdenRatio: Compute = (frame) => {
  // monthly core revenue [M3, M2, M1]; notebook reindex(..., fill_value=0)
  const monthlyCore = S.fillNaN(frame.monthlySum((r) => r.coreRevenue), 0);

  const weeks: Row[][] = frame.rowsByWeek((r) => true);
  const burden = zeros(WEEKS);
  for (let w = 0; w < WEEKS; w++) {
    const rows: Row[] = weeks[w];
    if (empty(rows)) {
      burden[w] = NaN; // no txns in this week at all
      continue;
    }
    let mcaAbs = 0;
    const monthsInWindow: Set<number> = new Set();
    for (const r of rows) {
      if (r.mcaOutflow) mcaAbs += r.absAmount;
      monthsInWindow.add(r.monthIndex);
    }
    const avgDailyMca = mcaAbs / 7;

    let totalCoreRevenue = 0;
    let totalDays = 0;
    for (const mi of monthsInWindow) {
      totalCoreRevenue += monthlyCore[MONTHS - mi];
      totalDays += daysIn(frame.month(mi));
    }
    const avgDailyCore = totalDays > 0 ? totalCoreRevenue / totalDays : NaN;
    burden[w] = (avgDailyCore === 0 || Number.isNaN(avgDailyCore))
      ? 1 // 100% daily remittance burden
      : avgDailyMca / avgDailyCore;
  }
  const value = S.ewmMean(burden, 13);
  return result(value,
    frame.idsWhere((r) => r.mcaOutflow || r.coreRevenue));
};

/** Debit Amount Volatility by Lender */
const debitAmountVolatilityByLender: Compute = (frame) => {
  const byFunder: Map<string, number[]> = new Map();
  for (const r of frame.rowsWhere((r) => r.mcaOutflow)) {
    getOr(byFunder, r.mcaFunder, () => []).push(r.absAmount);
  }

  const perFunder: number[] = [];
  for (const amounts of byFunder.values()) {
    if (amounts.length < 6) continue; // excludes e.g. monthly-repaying MCAs
    const arr = zeros(amounts.length);
    for (let i = 0; i < arr.length; i++) arr[i] = amounts[i];
    const mean = S.mean(arr);
    if (mean === 0) continue;
    perFunder.push(S.std(arr) / mean);
  }

  const values = perFunder;
  return result(S.mean(values),
    frame.idsWhere((r) => r.mcaOutflow));
};

/** Debit Clustering Pressure Index */
const debitClusteringPressureIndex: Compute = (frame) => {
  const fundersByDate: Map<number, Set<string>> = new Map();
  for (const r of frame.rowsWhere((r) => r.mcaOutflow)) {
    getOr(fundersByDate, r.date, () => new Set()).add(r.mcaFunder);
  }
  if (empty(fundersByDate)) {
    // no MCA debt → no clustering pressure (best bin)
    return noMcaDebits(frame, 0);
  }

  let clusteringDays = 0;
  for (const debitDate of fundersByDate.keys()) {
    const combined: Set<string> = new Set(fundersByDate.get(debitDate));
    const next = fundersByDate.get(addBusinessDays(debitDate, 1));
    if (next) for (const x of next) combined.add(x);
    if (combined.size >= 2) clusteringDays++;
  }

  const value = clusteringDays / fundersByDate.size;
  return result(value, frame.idsWhere((r) => r.mcaOutflow));
};

/** Payment Frequency Intensity */
const debtPaymentFrequencyIntensity: Compute = (frame) => {
  const mcaDaysM1: Set<number> = new Set();
  for (const r of frame.rows) {
    if (r.mcaOutflow && r.monthIndex === 1) mcaDaysM1.add(r.date);
  }
  const value = mcaDaysM1.size / 20;
  return result(value, frame.idsWhere((r) => r.mcaOutflow));
};

/** Payment Irregularity Score */
const debtPaymentIrregularityScore: Compute = (frame) => {
  // unique (date, funder) pairs — TreeSet dedups and sorts per funder
  const datesByFunder: Map<string, Set<number>> = new Map();
  for (const r of frame.rows) {
    if (r.mcaOutflow) {
      getOr(datesByFunder, r.mcaFunder, () => new Set()).add(r.date);
    }
  }

  const funderCvs: number[] = [];
  for (const dates of datesByFunder.values()) {
    const gaps = zeros(dates.size - 1);
    let prev = null;
    let i = 0;
    for (const d of dates) {
      if (prev !== null) gaps[i++] = (d - prev);
      prev = d;
    }
    if (gaps.length < 7) continue; // need at least 7 gaps to compute CV
    const meanGap = S.mean(gaps);
    if (meanGap === 0) continue;
    funderCvs.push(S.std(gaps) / meanGap);
  }

  const cvs = funderCvs;
  const value = S.mean(cvs); // NaN (unavailable) when no funder qualifies
  return result(value, frame.idsWhere((r) => r.mcaOutflow));
};

/** Debt Payoff Spike After Large MCA Inflows */
const debtPayoffSpikeAfterMcaInflowRatio: Compute = (frame) => {
  const inflowDates: Set<number> = new Set();
  const outflows: Row[] = [];
  for (const r of frame.rows) {
    if (r.mcaOrLoanInflow) inflowDates.add(r.date);
    if (r.mcaOutflow) outflows.push(r);
  }

  let totalSpikes = 0;
  for (const inflowDate of inflowDates) {
    const bdays: number[] = businessDaysFrom(inflowDate, 6);
    const next5Bdays: Set<number> = new Set(bdays.slice(1));
    const priorStart = inflowDate - 15;
    const priorEnd = inflowDate - 1;

    const maxPost: Map<string, number> = new Map();
    const priorByFunder: Map<string, number[]> = new Map();
    for (const o of outflows) {
      if (next5Bdays.has(o.date)) {
        maxPost.set(o.mcaFunder, Math.max(maxPost.get(o.mcaFunder) ?? -Infinity, o.absAmount));
      }
      if (o.date >= priorStart && o.date <= priorEnd) {
        getOr(priorByFunder, o.mcaFunder, () => []).push(o.absAmount);
      }
    }

    for (const e of maxPost.entries()) {
      const prior = priorByFunder.get(e[0]);
      if (!prior) continue; // funder not active before funding
      const amounts = zeros(prior.length);
      for (let i = 0; i < amounts.length; i++) amounts[i] = prior[i];
      const medianPrior = S.median(amounts);
      if (e[1] >= 7 * medianPrior) totalSpikes++;
    }
  }
  return result(totalSpikes,
    frame.idsWhere((r) => r.mcaOrLoanInflow || r.mcaOutflow));
};

/** Debt Related NSF or Returned Payment Rate */
const debtRelatedNsfRate: Compute = (frame) => {
  if (empty(frame.rowsWhere((r) => r.mcaOutflow))) {
    // every month NaN → ewm NaN in the notebook. We diverge: no MCA
    // debt → no debt payment can bounce (best bin).
    return noMcaDebits(frame, 0);
  }
  const byMonth: Row[][] = frame.rowsByMonth((r) => true);
  const monthlyNsfRate = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    let totalMcaTxns = 0;
    let failedMcaTxns = 0;
    for (const r of byMonth[m]) {
      if (r.mcaOutflow) totalMcaTxns++;
      if (r.mcaOrLoanFailedOutflow) failedMcaTxns++;
    }
    monthlyNsfRate[m] = totalMcaTxns === 0
      ? NaN
      : failedMcaTxns / totalMcaTxns;
  }
  const value = S.ewmMean(monthlyNsfRate, 3);
  return result(value, frame.idsWhere((r) => r.mcaOutflow));
};

/** End-of-Month Extraction Spike */
const endOfMonthExtractionSpike: Compute = (frame) => {
  const eomDays: Set<number> = new Set();
  for (let m = 1; m <= MONTHS; m++) {
    for (const x of businessDaysTo(monthEnd(frame.month(m)), 5)) eomDays.add(x);
  }

  const byFunder: Map<string, Row[]> = new Map();
  for (const r of frame.rowsWhere((r) => r.mcaOutflow)) {
    getOr(byFunder, r.mcaFunder, () => []).push(r);
  }

  const perFunder: number[] = [];
  for (const rows of byFunder.values()) {
    let eomSum = 0;
    let eomN = 0;
    let restSum = 0;
    let restN = 0;
    for (const r of rows) {
      if (eomDays.has(r.date)) {
        eomSum += r.absAmount;
        eomN++;
      } else {
        restSum += r.absAmount;
        restN++;
      }
    }
    const avgEom = eomN === 0 ? NaN : eomSum / eomN;
    const avgRest = restN === 0 ? NaN : restSum / restN;
    if (Number.isNaN(avgRest) || avgRest === 0) continue;
    if (Number.isNaN(avgEom)) continue;
    perFunder.push((avgEom - avgRest) / avgRest);
  }

  const values = perFunder;
  return result(S.mean(values),
    frame.idsWhere((r) => r.mcaOutflow));
};

/** Net New Debt Flow Ratio */
const netNewDebtFlowRatio: Compute = (frame) => {
  let totalInflows = 0;
  let totalOutflows = 0;
  for (const r of frame.rows) {
    if (r.mcaOrLoanInflow) totalInflows += r.amount;
    if (r.mcaOutflow) totalOutflows += r.absAmount;
  }
  const value = totalOutflows === 0 ? NaN : totalInflows / totalOutflows;
  return result(value,
    frame.idsWhere((r) => r.mcaOrLoanInflow || r.mcaOutflow));
};

/** New Funder Entry */
const newFunderEntryCount: Compute = (frame) => {
  const end = frame.windowEnd;
  const recentStart = end - 29;
  const priorStart = end - 59;
  const priorEnd = end - 30;

  const recent: Set<string> = new Set();
  const prior: Set<string> = new Set();
  for (const r of frame.rows) {
    if (!r.mcaOutflow || r.mcaFunder === null) continue;
    const d = r.date;
    if (d >= recentStart && d <= end) recent.add(r.mcaFunder);
    if (d >= priorStart && d <= priorEnd) prior.add(r.mcaFunder);
  }
  return result([...recent].filter((f) => !prior.has(f)).length,
    frame.idsWhere((r) => r.mcaOutflow && r.date >= priorStart));
};

/** New MCA Positions Count */
const newMcaPositionsCount: Compute = (frame) => {
  let count = 0;
  for (const r of frame.rows) {
    if (r.mcaOrLoanInflow) count++;
  }
  return result(count, frame.idsWhere((r) => r.mcaOrLoanInflow));
};

function isNegative(frame: Frame, eod: number[], d: number) {
  const idx = frame.dayIndexOf(d);
  if (idx < 0) return false; // outside window → notebook dict miss → NaN → not negative
  const bal = eod[idx];
  return !Number.isNaN(bal) && bal < 0;
}

/** Overdraft-Triggering Behavior */
const overdraftTriggeringDebitCount: Compute = (frame) => {
  const eod = frame.dailyEodBalance;

  const mcaDebitDates: Set<number> = new Set();
  for (const r of frame.rowsWhere((r) => r.mcaOutflow)) {
    mcaDebitDates.add(r.date);
  }
  if (empty(mcaDebitDates)) {
    // no MCA debt → no lender debit can trigger an overdraft (best bin)
    return noMcaDebits(frame, 0);
  }

  let overdraftCount = 0;
  for (const debitDate of mcaDebitDates) {
    if (isNegative(frame, eod, debitDate)
        || isNegative(frame, eod, addBusinessDays(debitDate, 1))) {
      overdraftCount++;
    }
  }

  const value = overdraftCount / mcaDebitDates.size;
  return result(value, frame.idsWhere((r) => r.mcaOutflow));
};

/** Partial Payment Behavior */
const partialPaymentBehaviorCount: Compute = (frame) => {
  const debitsByFunder: Map<string, number[]> = new Map();
  for (const r of frame.rows) {
    if (r.mcaOutflow) {
      getOr(debitsByFunder, r.mcaFunder, () => []).push(r.absAmount);
    }
  }

  const funderPcts = zeros(debitsByFunder.size);
  let f = 0;
  for (const debits of debitsByFunder.values()) {
    const amounts = zeros(debits.length);
    for (let i = 0; i < amounts.length; i++) amounts[i] = debits[i];
    const medianDebit = S.median(amounts);
    let partialTxns = 0;
    for (const a of amounts) {
      if (a < 0.6 * medianDebit) partialTxns++;
    }
    funderPcts[f++] = partialTxns / amounts.length;
  }

  const value = S.mean(funderPcts); // NaN (unavailable) when no funders
  return result(value, frame.idsWhere((r) => r.mcaOutflow));
};

/** Payment Channel Diversity */
const paymentChannelDiversity: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.mcaOutflow);
  const diversity = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      diversity[m] = NaN;
      continue;
    }
    const channels: Set<string> = new Set();
    for (const r of rows) {
      if (r.mcaOutflowChannel !== null) channels.add(r.mcaOutflowChannel);
    }
    diversity[m] = channels.size;
  }
  const value = S.ewmMean(diversity, 3);
  return result(value, frame.idsWhere((r) => r.mcaOutflow));
};

/** Payment Timing Dispersion */
const paymentTimingDispersion: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.mcaOutflow);
  const dispersion = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      dispersion[m] = NaN;
      continue;
    }
    const weekdays: Set<number> = new Set();
    for (const r of rows) {
      weekdays.add(r.date % 7);
    }
    dispersion[m] = weekdays.size;
  }
  const value = S.ewmMean(dispersion, 3);
  return result(value, frame.idsWhere((r) => r.mcaOutflow));
};

function hasRapidLargePull(depositDate: number, mcaOutflowsByDate: Map<number, number[]>) {
  const prior30Start = depositDate - 30;
  const prior30End = depositDate - 1;
  const priorAmounts: number[] = [];
  for (const e of mcaOutflowsByDate.entries()) {
    const d = e[0];
    if (d >= prior30Start && d <= prior30End) {
      for (const x of e[1]) priorAmounts.push(x);
    }
  }
  if (empty(priorAmounts)) return false;

  const prior = priorAmounts;
  const largeMcaThreshold = 3 * S.median(prior);

  const nextBday = addBusinessDays(depositDate, 1);
  for (const checkDate of [depositDate, nextBday]) {
    const amounts = mcaOutflowsByDate.get(checkDate);
    if (!amounts) continue;
    for (const amt of amounts) {
      if (amt >= largeMcaThreshold) return true;
    }
  }
  return false;
}

/** Post-Deposit Rapid Pull Behavior */
const postDepositRapidPullBehavior: Compute = (frame) => {
  const mcaOutflows: Row[] = frame.rowsWhere((r) => r.mcaOutflow);
  if (empty(mcaOutflows)) {
    // notebook: date >= NaT is all-False → no deposit days → NaN. We
    // diverge: no MCA debt → no lender can pull a deposit (best bin).
    return noMcaDebits(frame, 0);
  }
  const firstMcaDebitDate = mcaOutflows[0].date; // rows are date-ascending

  // Non-MCA inflow day sums, on/after the first MCA debit, M1/M2 only
  const nonMcaInflows: Map<number, number> = new Map();
  for (const r of frame.rows) {
    if (r.amount > 0 && !r.mcaOrLoanInflow
        && r.date >= firstMcaDebitDate
        && r.monthIndex <= 2) {
      addTo(nonMcaInflows, r.date, r.amount);
    }
  }
  const daySums = zeros(nonMcaInflows.size);
  let i = 0;
  for (const v of nonMcaInflows.values()) daySums[i++] = v;
  const inflowThreshold = S.quantile(daySums, 0.75);

  const largeDepositDays: number[] = [];
  for (const e of nonMcaInflows.entries()) {
    if (e[1] >= inflowThreshold) largeDepositDays.push(e[0]); // NaN → false
  }
  if (empty(largeDepositDays)) {
    return null;
  }

  const mcaOutflowsByDate: Map<number, number[]> = new Map();
  for (const r of mcaOutflows) {
    getOr(mcaOutflowsByDate, r.date, () => []).push(r.absAmount);
  }

  let rapidPullCount = 0;
  for (const depositDate of largeDepositDays) {
    if (hasRapidLargePull(depositDate, mcaOutflowsByDate)) rapidPullCount++;
  }

  const value = rapidPullCount / largeDepositDays.length;
  return result(value, frame.idsWhere((r) => r.mcaOutflow));
};

/** Post-Funding Balance Lift Durability */
const postFundingBalanceLiftDurability: Compute = (frame) => {
  const eod = frame.dailyEodBalance;

  const durabilities: number[] = [];
  for (const r of frame.rows) { // rows are date-ascending
    if (!r.mcaOrLoanInflow) continue;
    const inflowAmount = r.amount;
    const balanceAfterFunding = r.balance;
    if (inflowAmount <= 0 || Number.isNaN(balanceAfterFunding)) {
      durabilities.push(NaN);
      continue;
    }
    const day10 = businessDaysFrom(r.date, 11)[10];
    const idx = frame.dayIndexOf(day10);
    // beyond windowEnd → closest prior date = last window day (notebook fallback)
    const balanceDay10 = idx >= 0 ? eod[idx] : eod[eod.length - 1];
    const balanceLift = balanceDay10 - (balanceAfterFunding - inflowAmount);
    durabilities.push(Math.max(balanceLift, 0) / inflowAmount); // NaN propagates
  }

  const values = durabilities;
  const value = S.mean(values);
  return result(value, frame.idsWhere((r) => r.mcaOrLoanInflow));
};

/** Remaining Payback to Revenue */
const remainingPaybackToRevenueRatio: Compute = (frame) => {
  const endDate = frame.windowEnd;
  const last15Start = endDate - 14; // 15 days inclusive

  let mcaLast15 = 0;
  let coreTotal = 0;
  for (const r of frame.rows) {
    if (r.mcaOutflow
      && r.date >= last15Start && r.date <= endDate) {
      mcaLast15 += r.absAmount;
    }
    if (r.coreRevenue) coreTotal += r.amount;
  }
  const avgDailyMca = mcaLast15 / 15;
  const estimatedRemainingPayback = avgDailyMca * 60;
  const avgMonthlyCoreRevenue = coreTotal / 3;

  const value = avgMonthlyCoreRevenue === 0
    ? 10 // no core revenue in the last 3 months
    : estimatedRemainingPayback / avgMonthlyCoreRevenue;
  return result(value,
    frame.idsWhere((r) => r.mcaOutflow || r.coreRevenue));
};

/** Same-Day Funding and Debt Activity Indicator */
const sameDayFundingDebtActivityIndicator: Compute = (frame) => {
  // Two identical amounts on one day count once.
  const fundingEvents = new Map<string, { date: number; amount: number }>();
  const dailyMcaOutflows: Map<number, number> = new Map();
  for (const r of frame.rows) {
    if (r.mcaOrLoanInflow) fundingEvents.set(`${r.date}|${r.amount}`, r);
    if (r.mcaOutflow) addTo(dailyMcaOutflows, r.date, r.absAmount);
  }

  let count = 0;
  for (const e of fundingEvents.values()) {
    const nextBday = addBusinessDays(e.date, 1);
    const outflowSameDay = (dailyMcaOutflows.get(e.date) ?? 0);
    const outflowNextDay = (dailyMcaOutflows.get(nextBday) ?? 0);
    if (Math.max(outflowSameDay, outflowNextDay) >= 0.9 * e.amount) count++;
  }
  return result(count,
    frame.idsWhere((r) => r.mcaOrLoanInflow || r.mcaOutflow));
};

/** Same-Day Multi-Debit Behavior */
const sameDayMultiDebitCount: Compute = (frame) => {
  const countsByFunder: Map<string, Map<number, number>> = new Map();
  for (const r of frame.rowsWhere((r) => r.mcaOutflow)) {
    addTo(getOr(countsByFunder, r.mcaFunder, () => new Map<number, number>()), r.date, 1);
  }

  const perFunder: number[] = [];
  for (const debitsPerDay of countsByFunder.values()) {
    const totalDebitDays = debitsPerDay.size;
    if (totalDebitDays === 0) continue;
    let multiDebitDays = 0;
    for (const count of debitsPerDay.values()) {
      if (count >= 2) multiDebitDays++;
    }
    perFunder.push(multiDebitDays / totalDebitDays);
  }

  const values = perFunder;
  return result(S.mean(values),
    frame.idsWhere((r) => r.mcaOutflow));
};

/** Split Funding Presence */
const splitFundingPresence: Compute = (frame) => {
  const ids = frame.idsWhere(
    (r) => r.splitFundingProcessorTxn && r.monthIndex === 1);
  return result(ids.length, ids);
};

/** Time-to-Debit Compression After MCA Inflows */
const timeToDebitAfterMcaInflow: Compute = (frame) => {
  const dailyMcaOutflows: Map<number, number> = new Map();
  for (const r of frame.rows) {
    if (r.mcaOutflow) addTo(dailyMcaOutflows, r.date, r.absAmount);
  }

  const pctConsumed: number[] = [];
  for (const r of frame.rows) {
    if (!r.mcaOrLoanInflow) continue;
    if (r.amount <= 0) {
      pctConsumed.push(NaN);
      continue;
    }
    // pandas bdate_range(start, periods=6)[1:] — excludes the inflow
    // date itself (or, for a weekend inflow, the following Monday)
    const bdays: number[] = businessDaysFrom(r.date, 6);
    let outflows = 0;
    for (let i = 1; i < bdays.length; i++) {
      outflows += (dailyMcaOutflows.get(bdays[i]) ?? 0);
    }
    pctConsumed.push(Math.min(outflows / r.amount, 1));
  }

  const pcts = pctConsumed;
  const value = S.mean(pcts);
  return result(value,
    frame.idsWhere((r) => r.mcaOrLoanInflow || r.mcaOutflow));
};

/** Weekly Payment Volatility */
const weeklyDebtPaymentVolatility: Compute = (frame) => {
  const weekly = S.fillNaN(frame.weeklyAbsSum((r) => r.mcaOutflow), 0);
  const std = S.std(weekly);
  const mean = S.mean(weekly);
  const value = mean > 0 ? std / mean : 0;
  return result(value, frame.idsWhere((r) => r.mcaOutflow));
};

export const debt: Record<string, Compute> = {
  active_funder_count: activeFunderCount,
  balance_sensitive_extraction_behavior: balanceSensitiveExtractionBehavior,
  balance_shock_after_deposits: balanceShockAfterDeposits,
  concurrent_daily_debit_overlap_rate: concurrentDailyDebitOverlapRate,
  daily_lender_density: dailyLenderDensity,
  daily_remittance_burden_ratio: dailyRemittanceBurdenRatio,
  debit_amount_volatility_by_lender: debitAmountVolatilityByLender,
  debit_clustering_pressure_index: debitClusteringPressureIndex,
  debt_payment_frequency_intensity: debtPaymentFrequencyIntensity,
  debt_payment_irregularity_score: debtPaymentIrregularityScore,
  debt_payoff_spike_after_mca_inflow_ratio: debtPayoffSpikeAfterMcaInflowRatio,
  debt_related_nsf_rate: debtRelatedNsfRate,
  end_of_month_extraction_spike: endOfMonthExtractionSpike,
  net_new_debt_flow_ratio: netNewDebtFlowRatio,
  new_funder_entry_count: newFunderEntryCount,
  new_mca_positions_count: newMcaPositionsCount,
  overdraft_triggering_debit_count: overdraftTriggeringDebitCount,
  partial_payment_behavior_count: partialPaymentBehaviorCount,
  payment_channel_diversity: paymentChannelDiversity,
  payment_timing_dispersion: paymentTimingDispersion,
  post_deposit_rapid_pull_behavior: postDepositRapidPullBehavior,
  post_funding_balance_lift_durability: postFundingBalanceLiftDurability,
  remaining_payback_to_revenue_ratio: remainingPaybackToRevenueRatio,
  same_day_funding_debt_activity_indicator: sameDayFundingDebtActivityIndicator,
  same_day_multi_debit_count: sameDayMultiDebitCount,
  split_funding_presence: splitFundingPresence,
  time_to_debit_after_mca_inflow: timeToDebitAfterMcaInflow,
  weekly_debt_payment_volatility: weeklyDebtPaymentVolatility,
};
