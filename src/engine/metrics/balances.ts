import * as S from "../stats";
import { daysIn, monthEnd, monthStart } from "../dates";
import { type Compute, type Frame, MONTHS, type Row, WEEKS } from "../frame";
import { addTo, empty, monthSlice, result, zeros } from "./helpers";

const monthlyAvgEodBalance = (frame: Frame, daily: number[], monthIndex: number) =>
  S.mean(monthSlice(frame, daily, monthIndex));

/** Average Effective Liquidity Buffer */
const averageEffectiveLiquidityBuffer: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => true);
  const dailyEod = frame.dailyEodBalance;
  const aelb = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      aelb[m] = NaN;
      continue;
    }
    let outflowsAbs = 0;
    for (const r of rows) {
      if (r.outflow) outflowsAbs += r.absAmount;
    }
    if (outflowsAbs === 0) {
      aelb[m] = NaN;
      continue;
    }
    aelb[m] = monthlyAvgEodBalance(frame, dailyEod, MONTHS - m) / outflowsAbs;
  }
  const value = S.ewmMean(aelb, 3);
  return result(value, frame.idsWhere((r) => true));
};

/** Balance Recovery Speed */
const balanceRecoverySpeed: Compute = (frame) => {
  const series = trimLeadingNaN(frame.dailyEodBalance);
  let totalRecoveryDays = 0;
  let recoveredEvents = 0;
  let localPeak = -Infinity;
  for (let i = 1; i < series.length; i++) {
    localPeak = Math.max(localPeak, series[i - 1]); // max of series[0..i-1]
    if (localPeak <= 0) {
      continue;
    }
    const drawdown = (localPeak - series[i]) / localPeak;
    if (drawdown > 0.30) {
      const recoveryTarget = 0.80 * localPeak;
      // first day at/after the event whose balance reaches the target
      for (let j = i; j < series.length; j++) {
        if (series[j] >= recoveryTarget) {
          totalRecoveryDays += j - i;
          recoveredEvents++;
          break;
        }
      }
    }
  }
  const value = recoveredEvents === 0 ? NaN : totalRecoveryDays / recoveredEvents;
  return result(value, frame.idsWhere((r) => true));
};

/** Burn Rate Acceleration */
const burnRateAcceleration: Compute = (frame) => {
  const monthlyBurn = frame.monthlyAbsSum((r) => r.outflow); // [M3, M2, M1]
  const accelerations = zeros(MONTHS - 1);
  for (let i = 0; i < accelerations.length; i++) {
    const prev = monthlyBurn[i];
    // NaN prev propagates NaN (Python `nan !== 0` is true), like the notebook
    accelerations[i] = prev !== 0
      ? (monthlyBurn[i + 1] - prev) / prev
      : NaN;
  }
  const value = S.ewmMean(accelerations, 2);
  return result(value, frame.idsWhere((r) => r.outflow));
};

/** Daily Balance Coefficient of Variation */
const dailyBalanceCv: Compute = (frame) => {
  const eod = frame.dailyEodBalance;
  const byMonth: Row[][] = frame.rowsByMonth((r) => true);
  const monthlyCv = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    if (empty(byMonth[m])) { // pandas groupby+reindex: no txns → NaN
      monthlyCv[m] = NaN;
      continue;
    }
    const balances = monthSlice(frame, eod, MONTHS - m);
    const mean = S.mean(balances);
    const std = S.std(balances);
    monthlyCv[m] = Math.abs(mean) < 1e-6 ? 3 : std / mean;
  }
  const value = S.ewmMean(monthlyCv, 3);
  return result(value, frame.idsWhere((r) => true));
};

function nonMca(r: Row) {
  return (r.amount > 0 && !r.mcaOrLoanInflow)
    || (r.amount < 0 && !r.mcaOutflow);
}

/** Debt-Adjusted Net Cashflow Margin */
const debtAdjustedNetCashflowMargin: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth(nonMca);
  const dancm = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      dancm[m] = NaN;
      continue;
    }
    let inflows = 0;
    let net = 0;
    for (const r of rows) {
      if (r.amount > 0) inflows += r.amount;
      net += r.amount;
    }
    dancm[m] = inflows === 0 ? NaN : net / inflows;
  }
  const value = S.ewmMean(dancm, 3);
  return result(value, frame.idsWhere(nonMca));
};

/** Deficit Severity Index */
const deficitSeverityIndex: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => true);
  const deficit = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      deficit[m] = NaN;
      continue;
    }
    let net = 0;
    let inflows = 0;
    for (const r of rows) {
      net += r.amount;
      if (r.amount > 0) inflows += r.amount;
    }
    deficit[m] = (net >= 0 || inflows === 0) ? 0 : Math.abs(net) / inflows;
  }
  const value = S.max(deficit);
  return result(value, frame.idsWhere((r) => true));
};

const SLICE_DAYS = 14;

/** End-of-Period Compression Ratio */
const endOfPeriodCompressionRatio: Compute = (frame) => {
  const eod = frame.dailyEodBalance;
  const byMonth: Row[][] = frame.rowsByMonth((r) => true);
  const monthlyCompression = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    if (empty(byMonth[m])) { // pandas groupby+reindex: no txns → NaN
      monthlyCompression[m] = NaN;
      continue;
    }
    const balances = monthSlice(frame, eod, MONTHS - m);
    const meanFirst14 = S.mean(balances.slice(0, SLICE_DAYS));
    const meanLast14 = S.mean(
      balances.slice(balances.length - SLICE_DAYS, balances.length));
    // NaN meanFirst14 fails the === 0 check (like Python) and propagates NaN
    monthlyCompression[m] = meanFirst14 === 0 ? NaN : meanLast14 / meanFirst14;
  }
  const value = S.ewmMean(monthlyCompression, 3);
  return result(value, frame.idsWhere((r) => true));
};

/** Free Cashflow Coverage of Debt */
const freeCashflowDebtCoverageRatio: Compute = (frame) => {
  const netNonMca = S.fillNaN(
    frame.monthlySum(nonMca), 0);
  const mcaOutAbs = S.fillNaN(
    frame.monthlyAbsSum((r) => r.mcaOutflow), 0);
  const fccod = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    fccod[m] = mcaOutAbs[m] === 0 ? 3 : netNonMca[m] / mcaOutAbs[m];
  }
  const value = S.ewmMean(fccod, 3);
  return result(value, frame.idsWhere(
    (r) => nonMca(r) || r.mcaOutflow));
};

/** Intramonth Peak-to-Trough Amplitude */
const intramonthPeakToTroughAmplitude: Compute = (frame) => {
  const eod = frame.dailyEodBalance;
  const byMonth: Row[][] = frame.rowsByMonth((r) => true);
  const monthlyAmplitude = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    if (empty(byMonth[m])) { // pandas groupby+reindex: no txns → NaN
      monthlyAmplitude[m] = NaN;
      continue;
    }
    const balances = monthSlice(frame, eod, MONTHS - m);
    const mean = S.mean(balances);
    monthlyAmplitude[m] = Math.abs(mean) < 1e-6
      ? 5
      : (S.max(balances) - S.min(balances)) / mean;
  }
  const value = S.ewmMean(monthlyAmplitude, 3);
  return result(value, frame.idsWhere((r) => true));
};

/** Liquidity Coverage of Fixed Debt */
const liquidityCoverageOfFixedDebt: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => true);
  const dailyEod = frame.dailyEodBalance;
  const lcfd = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      lcfd[m] = NaN;
      continue;
    }
    let mcaOutflowsAbs = 0;
    for (const r of rows) {
      if (r.mcaOutflow) mcaOutflowsAbs += r.absAmount;
    }
    if (mcaOutflowsAbs === 0) {
      lcfd[m] = 3;
      continue;
    }
    lcfd[m] = monthlyAvgEodBalance(frame, dailyEod, MONTHS - m) / mcaOutflowsAbs;
  }
  const value = S.ewmMean(lcfd, 3);
  return result(value, frame.idsWhere((r) => true));
};

function trimLeadingNaN(daily: number[]) {
  let first = 0;
  while (first < daily.length && Number.isNaN(daily[first])) first++;
  return daily.slice(first, daily.length);
}

/** Maximum Drawdown Severity */
const maxDrawdownSeverity: Compute = (frame) => {
  const series = trimLeadingNaN(frame.dailyEodBalance);
  if (series.length === 0) {
    return null;
  }
  let runningPeak = -Infinity;
  let maxDrawdown = -Infinity;
  for (const balance of series) {
    runningPeak = Math.max(runningPeak, balance);
    const drawdown = runningPeak !== 0 ? (runningPeak - balance) / runningPeak : 0;
    maxDrawdown = Math.max(maxDrawdown, drawdown);
  }
  return result(maxDrawdown, frame.idsWhere((r) => true));
};

function relativeSlopes(monthly: number[]) {
  const slopes = zeros(MONTHS - 1);
  for (let i = 0; i < slopes.length; i++) {
    const prev = monthly[i];
    slopes[i] = Math.abs(prev) !== 0
      ? (monthly[i + 1] - prev) / Math.abs(prev)
      : -1;
  }
  return slopes;
}

/** Minimum Balance Trend Slope */
const minBalanceTrendSlope: Compute = (frame) => {
  const eod = frame.dailyEodBalance;
  const byMonth: Row[][] = frame.rowsByMonth((r) => true);
  const monthlyMin = zeros(MONTHS); // [M3, M2, M1]
  for (let m = 0; m < MONTHS; m++) {
    monthlyMin[m] = empty(byMonth[m])
      ? NaN // pandas groupby+reindex: no txns → NaN
      : S.min(monthSlice(frame, eod, MONTHS - m));
  }
  const value = S.ewmMean(relativeSlopes(monthlyMin), 2);
  return result(value, frame.idsWhere((r) => true));
};

/** Minimum Rolling 7-Day Liquidity Floor */
const minRolling7dLiquidityFloor: Compute = (frame) => {
  const byWeek: Row[][] = frame.rowsByWeek((r) => true);
  const weeklyAvgBalance = zeros(WEEKS);
  for (let w = 0; w < WEEKS; w++) {
    const rows: Row[] = byWeek[w];
    const balances = zeros(rows.length);
    for (let i = 0; i < rows.length; i++) {
      balances[i] = rows[i].balance;
    }
    weeklyAvgBalance[w] = S.mean(balances);
  }
  const floor = S.min(weeklyAvgBalance);
  const avgMonthlyOutflow = S.mean(frame.monthlyAbsSum((r) => r.outflow));
  const value = avgMonthlyOutflow === 0 ? NaN : floor / avgMonthlyOutflow;
  return result(value, frame.idsWhere((r) => true));
};

/** Monthly Net Cashflow Trend */
const monthlyNetCashflowTrend: Compute = (frame) => {
  const monthlyNet = frame.monthlySum((r) => true); // [M3, M2, M1]
  const value = S.ewmMean(relativeSlopes(monthlyNet), 2);
  return result(value, frame.idsWhere((r) => true));
};

/** Near-Zero Balance Exposure */
const nearZeroBalanceExposure: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => true);
  const dailyMin = frame.dailyMinBalance;
  const nearZero = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      nearZero[m] = NaN;
      continue;
    }
    let outflowsAbs = 0;
    for (const r of rows) {
      if (r.outflow) outflowsAbs += r.absAmount;
    }
    const criticalThreshold = 0.05 * outflowsAbs;
    const ym = frame.month(MONTHS - m);
    const from = frame.dayIndexOf(monthStart(ym));
    const to = frame.dayIndexOf(monthEnd(ym));
    let nearZeroDays = 0;
    for (let i = from; i <= to; i++) {
      if (dailyMin[i] < criticalThreshold) nearZeroDays++; // NaN < x is false
    }
    nearZero[m] = nearZeroDays / daysIn(ym);
  }
  const value = S.ewmMean(nearZero, 3);
  return result(value, frame.idsWhere((r) => true));
};

/** Negative Day Acceleration Ratio */
const negativeDayAccelerationRatio: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => true);
  const monthlyRatio = zeros(MONTHS); // [M3, M2, M1]
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) { // pandas groupby+reindex: no txns → NaN
      monthlyRatio[m] = NaN;
      continue;
    }
    const dailyNet: Map<number, number> = new Map();
    for (const r of rows) {
      addTo(dailyNet, r.date, r.amount);
    }
    let negativeDays = 0;
    for (const net of dailyNet.values()) {
      if (net <= 0) negativeDays++;
    }
    monthlyRatio[m] = negativeDays / dailyNet.size;
  }
  const accelerations = [
    monthlyRatio[1] - monthlyRatio[0], // M3 to M2
    monthlyRatio[2] - monthlyRatio[1], // M2 to M1
  ];
  const value = S.ewmMean(accelerations, 2);
  return result(value, frame.idsWhere((r) => true));
};

/** Net Cashflow Stability */
const netCashflowStability: Compute = (frame) => {
  const weekly = frame.weeklySum((r) => true);
  const mean = S.mean(weekly);
  const std = S.std(weekly);
  const value = mean === 0 ? 10 : std / mean;
  return result(value, frame.idsWhere((r) => true));
};

/** Surplus Consistency Ratio */
const surplusConsistencyRatio: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth(nonMca);
  const scr = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      scr[m] = NaN;
      continue;
    }
    const dailyNet: Map<number, number> = new Map();
    for (const r of rows) {
      addTo(dailyNet, r.date, r.amount);
    }
    let surplusDays = 0;
    for (const net of dailyNet.values()) {
      if (net > 0) surplusDays++;
    }
    scr[m] = surplusDays / dailyNet.size;
  }
  const value = S.ewmMean(scr, 3);
  return result(value, frame.idsWhere(nonMca));
};

/** Survival Horizon (Days of Coverage) */
const survivalHorizonDays: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => true);
  const dailyEod = frame.dailyEodBalance;
  const survival = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      survival[m] = NaN;
      continue;
    }
    const monthIndex = MONTHS - m;
    const daysInMonth = daysIn(frame.month(monthIndex));
    let outflowsAbs = 0;
    for (const r of rows) {
      if (r.outflow) outflowsAbs += r.absAmount;
    }
    const avgDailyBurn = outflowsAbs / daysInMonth;
    if (avgDailyBurn === 0) {
      survival[m] = NaN;
      continue;
    }
    survival[m] = monthlyAvgEodBalance(frame, dailyEod, monthIndex) / avgDailyBurn;
  }
  const value = S.ewmMean(survival, 3);
  return result(value, frame.idsWhere((r) => true));
};

export const balances: Record<string, Compute> = {
  average_effective_liquidity_buffer: averageEffectiveLiquidityBuffer,
  balance_recovery_speed: balanceRecoverySpeed,
  burn_rate_acceleration: burnRateAcceleration,
  daily_balance_cv: dailyBalanceCv,
  debt_adjusted_net_cashflow_margin: debtAdjustedNetCashflowMargin,
  deficit_severity_index: deficitSeverityIndex,
  end_of_period_compression_ratio: endOfPeriodCompressionRatio,
  free_cashflow_debt_coverage_ratio: freeCashflowDebtCoverageRatio,
  intramonth_peak_to_trough_amplitude: intramonthPeakToTroughAmplitude,
  liquidity_coverage_of_fixed_debt: liquidityCoverageOfFixedDebt,
  max_drawdown_severity: maxDrawdownSeverity,
  min_balance_trend_slope: minBalanceTrendSlope,
  min_rolling_7d_liquidity_floor: minRolling7dLiquidityFloor,
  monthly_net_cashflow_trend: monthlyNetCashflowTrend,
  near_zero_balance_exposure: nearZeroBalanceExposure,
  negative_day_acceleration_ratio: negativeDayAccelerationRatio,
  net_cashflow_stability: netCashflowStability,
  surplus_consistency_ratio: surplusConsistencyRatio,
  survival_horizon_days: survivalHorizonDays,
};
