import * as S from "../stats";
import { type Compute, MONTHS, type Row, WEEKS } from "../frame";
import { addTo, empty, getOr, result, zeros } from "./helpers";

/** Consecutive Shortfall Run Length */
const consecutiveShortfallRunLength: Compute = (frame) => {
  const ma21Revenue = S.rollingMean(
    frame.dailySum((r) => r.coreRevenue), 21);
  const dailyMca = frame.dailyAbsSum((r) => r.mcaOutflow);

  const n = ma21Revenue.length;
  const from = Math.max(0, n - 60);
  let maxRun = 0;
  let currentRun = 0;
  for (let i = from; i < n; i++) {
    // NaN MA compares false → not a shortfall, matching pandas
    if (ma21Revenue[i] < dailyMca[i]) {
      currentRun++;
      maxRun = Math.max(maxRun, currentRun);
    } else {
      currentRun = 0;
    }
  }
  return result(maxRun,
    frame.idsWhere((r) => r.coreRevenue || r.mcaOutflow));
};

/** Core Revenue Replacement Ratio */
const coreRevenueReplacementRatio: Compute = (frame) => {
  const core = frame.monthlySum((r) => r.coreRevenue); // [M3, M2, M1]
  const mca = S.fillNaN(frame.monthlySum((r) => r.mcaOrLoanInflow), 0);

  const crrr = zeros(MONTHS);
  crrr[0] = NaN; // diff() has no value for M3
  for (let i = 1; i < MONTHS; i++) {
    const deltaCr = core[i] - core[i - 1];
    if (Number.isNaN(deltaCr)) {
      crrr[i] = NaN;
    } else if (deltaCr >= 0) {
      crrr[i] = 0; // no revenue decay to replace
    } else {
      const revenueShortfall = Math.abs(deltaCr);
      crrr[i] = revenueShortfall !== 0 ? mca[i] / revenueShortfall : NaN;
    }
  }

  const values = S.dropNaN(crrr);
  const value = values.length === 0
    ? NaN
    : S.ewmMean(values, values.length); // dynamic span = len(series)
  return result(value,
    frame.idsWhere((r) => r.coreRevenue || r.mcaOrLoanInflow));
};

function retentionRate(revenueT: number, revenueTMinus1: number) {
  if (revenueTMinus1 === 0) return NaN;
  return revenueT / revenueTMinus1; // NaN inputs propagate, as in pandas
}

/** Core Revenue Retention Rate */
const coreRevenueRetentionRate: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.coreRevenue);

  // globally recurring sources (>= 2 distinct months)
  const monthsBySource: Map<string, Set<number>> = new Map();
  for (let m = 0; m < MONTHS; m++) {
    for (const r of byMonth[m]) {
      getOr(monthsBySource, r.coreRevenueSource, () => new Set()).add(m);
    }
  }
  const repeatSources: Set<string> = new Set();
  for (const e of monthsBySource.entries()) {
    if (e[1].size >= 2) repeatSources.add(e[0]);
  }

  // monthly revenue from repeat sources; NaN when a month has none
  // (pandas groupby + reindex semantics)
  const repeatRevenue = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    let sum = 0;
    let any = false;
    for (const r of byMonth[m]) {
      if (repeatSources.has(r.coreRevenueSource)) {
        sum += r.amount;
        any = true;
      }
    }
    repeatRevenue[m] = any ? sum : NaN;
  }

  const retention = [
    retentionRate(repeatRevenue[1], repeatRevenue[0]), // M3 to M2
    retentionRate(repeatRevenue[2], repeatRevenue[1]), // M2 to M1
  ];
  const value = S.ewmMean(retention, 2);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Coverage Volatility */
const coverageVolatility: Compute = (frame) => {
  const revRaw = frame.weeklySum((r) => r.coreRevenue);
  const mcaRaw = frame.weeklyAbsSum((r) => r.mcaOutflow);

  const rev = zeros(WEEKS);
  const mca = zeros(WEEKS);
  for (let w = 0; w < WEEKS; w++) {
    const hasRev = !Number.isNaN(revRaw[w]);
    const hasMca = !Number.isNaN(mcaRaw[w]);
    if (!hasRev && !hasMca) {
      // week missing from the union index → reindex fill_value=0
      rev[w] = 0;
      mca[w] = 0;
    } else {
      rev[w] = revRaw[w];
      mca[w] = mcaRaw[w];
    }
  }

  const floor = S.mean(rev) * 0.01;
  const coverage = zeros(WEEKS);
  for (let w = 0; w < WEEKS; w++) {
    let denominator = mca[w];
    if (!Number.isNaN(denominator) && denominator < floor) denominator = floor;
    const numerator = Number.isNaN(rev[w]) ? 0 : rev[w];
    coverage[w] = numerator / denominator;
  }
  const value = S.std(coverage) / S.mean(coverage);
  return result(value,
    frame.idsWhere((r) => r.coreRevenue || r.mcaOutflow));
};

/** Monthly Coverage Ratio */
const monthlyCoverageRatio: Compute = (frame) => {
  const revenue = frame.monthlySum((r) => r.coreRevenue);
  const mca = S.fillNaN(frame.monthlyAbsSum((r) => r.mcaOutflow), 0);
  const floor = S.mean(revenue) * 0.01;

  const coverage = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    // python max(mca, floor): floor wins only when strictly greater
    const denominator = floor > mca[m] ? floor : mca[m];
    coverage[m] = revenue[m] / denominator;
  }
  const value = S.ewmMean(coverage, 3);
  return result(value,
    frame.idsWhere((r) => r.coreRevenue || r.mcaOutflow));
};

function carryoverRate(monthT: Row[], monthTMinus1: Row[]) {
  const sourcesT: Set<string> = sourcesOf(monthT);
  const activeInBoth = new Set([...sourcesOf(monthTMinus1)].filter((s) => sourcesT.has(s)));
  if (empty(activeInBoth)) return NaN;

  const revenueT = sumFromSources(monthT, activeInBoth);
  const revenueTMinus1 = sumFromSources(monthTMinus1, activeInBoth);
  if (revenueTMinus1 === 0) return NaN;
  return revenueT / revenueTMinus1;
}

function sourcesOf(rows: Row[]) {
  const sources: Set<string> = new Set();
  for (const r of rows) sources.add(r.coreRevenueSource);
  return sources;
}

function sumFromSources(rows: Row[], sources: Set<string>) {
  let sum = 0;
  for (const r of rows) {
    if (sources.has(r.coreRevenueSource)) sum += r.amount;
  }
  return sum;
}

/** Month-to-Month Core Revenue Carryover */
const monthlyRevenueCarryover: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.coreRevenue);

  const carryover = [
    carryoverRate(byMonth[1], byMonth[0]), // M3 to M2
    carryoverRate(byMonth[2], byMonth[1]), // M2 to M1
  ];
  const value = S.ewmMean(carryover, 2);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Monthly Revenue Gap Index */
const monthlyRevenueGapIndex: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.coreRevenue);
  const gapIndex = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m]; // date-ascending
    if (rows.length < 2) {
      gapIndex[m] = NaN;
      continue;
    }
    const gaps = zeros(rows.length - 1);
    for (let i = 1; i < rows.length; i++) {
      gaps[i - 1] = rows[i].date - rows[i - 1].date;
    }
    gapIndex[m] = S.max(gaps) / S.median(gaps);
  }
  const value = S.ewmMean(gapIndex, 3);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Monthly Volatility Ratio (Max / Min) */
const monthlyVolatilityMaxMinRatio: Compute = (frame) => {
  const monthly = S.fillNaN(frame.monthlySum((r) => r.coreRevenue), 1);
  const value = S.max(monthly) / S.min(monthly);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

function newSourceDependence(monthT: Row[], monthTMinus1: Row[]) {
  if (empty(monthT)) return NaN; // reindexed monthly core revenue is NaN

  const priorSources: Set<string> = new Set();
  for (const r of monthTMinus1) priorSources.add(r.coreRevenueSource);

  let totalCoreRevenue = 0;
  let firstTimeRevenue = 0;
  for (const r of monthT) {
    totalCoreRevenue += r.amount;
    if (!priorSources.has(r.coreRevenueSource)) firstTimeRevenue += r.amount;
  }
  if (totalCoreRevenue === 0) return NaN;
  return firstTimeRevenue / totalCoreRevenue;
}

/** New-Source Dependence Ratio */
const newSourceDependenceRatio: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.coreRevenue);

  const nsdr = [
    newSourceDependence(byMonth[1], byMonth[0]), // M2 vs M3
    newSourceDependence(byMonth[2], byMonth[1]), // M1 vs M2
  ];
  const value = S.ewmMean(nsdr, 2);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Payment Coverage Days Ratio */
const paymentCoverageDaysRatio: Compute = (frame) => {
  const ma30Revenue = S.rollingMean(
    frame.dailySum((r) => r.coreRevenue), 30);
  const dailyMca = frame.dailyAbsSum((r) => r.mcaOutflow);

  const n = ma30Revenue.length;
  const from = Math.max(0, n - 60);
  let coverageDays = 0;
  let totalDays = 0;
  for (let i = from; i < n; i++) {
    if (!Number.isNaN(ma30Revenue[i])) totalDays++;
    // NaN comparisons are false, matching pandas
    if (ma30Revenue[i] >= dailyMca[i]) coverageDays++;
  }
  const value = coverageDays / totalDays;
  return result(value,
    frame.idsWhere((r) => r.coreRevenue || r.mcaOutflow));
};

/** % MCA Deposits */
const pctMcaDeposits: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.inflow);
  const pct = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      pct[m] = NaN;
      continue;
    }
    let total = 0;
    let mca = 0;
    for (const r of rows) {
      total += r.amount;
      if (r.mcaOrLoanInflow) mca += r.amount;
    }
    pct[m] = total === 0 ? NaN : mca / total;
  }
  const value = S.ewmMean(pct, 3);
  return result(value, frame.idsWhere((r) => r.mcaOrLoanInflow));
};

/** % Non-Operating Deposits */
const pctNonOperatingDeposits: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.inflow);
  const pct = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      pct[m] = NaN;
      continue;
    }
    let total = 0;
    let nonOperating = 0;
    for (const r of rows) {
      total += r.amount;
      if (r.nonOperatingDeposit) nonOperating += r.amount;
    }
    pct[m] = total === 0 ? NaN : nonOperating / total;
  }
  const value = S.ewmMean(pct, 3);
  return result(value, frame.idsWhere((r) => r.nonOperatingDeposit));
};

/** Repeat-Source Revenue Ratio */
const repeatSourceRevenueRatio: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.coreRevenue);

  // sources appearing in >= 2 distinct months
  const monthsBySource: Map<string, Set<number>> = new Map();
  for (let m = 0; m < MONTHS; m++) {
    for (const r of byMonth[m]) {
      getOr(monthsBySource, r.coreRevenueSource, () => new Set()).add(m);
    }
  }
  const recurringSources: Set<string> = new Set();
  for (const e of monthsBySource.entries()) {
    if (e[1].size >= 2) recurringSources.add(e[0]);
  }

  const rsrr = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      rsrr[m] = NaN;
      continue;
    }
    let total = 0;
    let recurring = 0;
    for (const r of rows) {
      total += r.amount;
      if (recurringSources.has(r.coreRevenueSource)) recurring += r.amount;
    }
    rsrr[m] = total === 0 ? NaN : recurring / total;
  }
  const value = S.ewmMean(rsrr, 3);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Direction Index of Core-Revenue */
const revenueDirectionIndex: Compute = (frame) => {
  const core = frame.monthlySum((r) => r.coreRevenue); // [M3, M2, M1]
  const signM2M1 = Math.sign(core[2] - core[1]);
  const signM3M2 = Math.sign(core[1] - core[0]);
  const value = (signM2M1 + signM3M2) / 2;
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Downside Momentum Severity of Core-Revenue */
const revenueDownsideMomentumSeverity: Compute = (frame) => {
  const core = frame.monthlySum((r) => r.coreRevenue); // [M3, M2, M1]
  const deltas = [core[1] - core[0], core[2] - core[1]];

  let sumNegativeDeltas = 0;
  let sumAbsoluteDeltas = 0;
  for (const d of deltas) {
    if (Number.isNaN(d)) continue; // pandas sums skip NaN
    if (d < 0) sumNegativeDeltas += d;
    sumAbsoluteDeltas += Math.abs(d);
  }
  const value = sumAbsoluteDeltas === 0
    ? 0
    : Math.abs(sumNegativeDeltas) / sumAbsoluteDeltas;
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

const PRE_GAP_DAYS = 15;
const FLOOR_FRACTION_OF_MEAN_REVENUE = 0.01;


const NO_GAP_COVERAGE = PRE_GAP_DAYS / FLOOR_FRACTION_OF_MEAN_REVENUE;

/** Revenue Gap Coverage */
const revenueGapCoverage: Compute = (frame) => {
  const revenue = frame.dailySum((r) => r.coreRevenue);
  const mca = frame.dailyAbsSum((r) => r.mcaOutflow);

  // longest consecutive zero-revenue run; first one wins on ties (idxmax)
  let bestStart = -1;
  let bestLen = 0;
  let runStart = -1;
  let runLen = 0;
  for (let i = 0; i < revenue.length; i++) {
    if (revenue[i] === 0) {
      if (runLen === 0) runStart = i;
      runLen++;
      if (runLen > bestLen) {
        bestLen = runLen;
        bestStart = runStart;
      }
    } else {
      runLen = 0;
    }
  }
  if (bestLen === 0) {
    // no revenue gap in the window (core revenue every day) → full coverage
    return result(NO_GAP_COVERAGE, frame.idsWhere((r) => r.coreRevenue));
  }
  const gapStart = bestStart;
  const gapEnd = bestStart + bestLen - 1;

  // revenue over the 15 days preceding the gap (clamped to the window,
  // pandas .loc slice semantics)
  let preGapRevenue = 0;
  for (let i = Math.max(0, gapStart - PRE_GAP_DAYS); i <= gapStart - 1; i++) {
    preGapRevenue += revenue[i];
  }
  let mcaDuringGap = 0;
  for (let i = gapStart; i <= gapEnd; i++) {
    mcaDuringGap += mca[i];
  }

  const floor = S.mean(revenue) * FLOOR_FRACTION_OF_MEAN_REVENUE;
  // python max(mca_during_gap, floor)
  const denominator = floor > mcaDuringGap ? floor : mcaDuringGap;
  const value = preGapRevenue / denominator;
  return result(value,
    frame.idsWhere((r) => r.coreRevenue || r.mcaOutflow));
};

/** Core-Revenue Growth Consistency Ratio */
const revenueGrowthConsistencyRatio: Compute = (frame) => {
  const core = frame.monthlySum((r) => r.coreRevenue); // [M3, M2, M1]
  let positiveGrowthCount = 0;
  if (core[1] - core[0] > 0) positiveGrowthCount++; // NaN comparison is false
  if (core[2] - core[1] > 0) positiveGrowthCount++;
  const value = positiveGrowthCount / 2;
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Core-Revenue HHI */
const revenueHhi: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.coreRevenue);
  const hhi = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    let total = 0;
    const bySource: Map<string, number> = new Map();
    for (const r of rows) {
      total += r.amount;
      addTo(bySource, r.coreRevenueSource, r.amount);
    }
    if (empty(rows) || total === 0) {
      hhi[m] = NaN;
      continue;
    }
    let sumSq = 0;
    for (const v of bySource.values()) {
      const share = v / total;
      sumSq += share * share;
    }
    hhi[m] = sumSq;
  }
  const value = S.ewmMean(hhi, 3);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Revenue Payment Stress Ratio */
const revenuePaymentStressRatio: Compute = (frame) => {
  const ma30Revenue = S.rollingMean(
    frame.dailySum((r) => r.coreRevenue), 30);
  const ma30Mca = S.rollingMean(
    frame.dailyAbsSum((r) => r.mcaOutflow), 30);

  const n = ma30Revenue.length;
  const from = Math.max(0, n - 60);
  let stressDays = 0;
  let totalDays = 0;
  for (let i = from; i < n; i++) {
    if (!Number.isNaN(ma30Revenue[i])) totalDays++;
    // NaN comparisons are false, matching pandas
    if (ma30Revenue[i] < ma30Mca[i]) stressDays++;
  }
  const value = stressDays / totalDays;
  return result(value,
    frame.idsWhere((r) => r.coreRevenue || r.mcaOutflow));
};

/** Core-Revenue Concentration Index */
const revenueTemporalConcentrationIndex: Compute = (frame) => {
  const monthly = frame.monthlySum((r) => r.coreRevenue);
  const value = S.max(monthly) / S.sum(monthly);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Rolling 30-Day Revenue Variance */
const rolling30dRevenueVariance: Compute = (frame) => {
  const daily = frame.dailySum((r) => r.coreRevenue);
  const rollingVariance = S.rollingVar(daily, 30);
  const smoothed = S.ewmMean(rollingVariance, 60);

  // median of positive-revenue days only (notebook Step 3)
  const positives = daily.filter((v) => v > 0);
  const median = S.median(positives);

  const value = smoothed / (median * median);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Source Churn Concentration */
const sourceChurnConcentration: Compute = (frame) => {
  // distinct months per source across the full window (pandas nunique)
  const monthsBySource: Map<string, Set<number>> = new Map();
  for (const r of frame.rowsWhere((r) => r.coreRevenue)) {
    getOr(monthsBySource, r.coreRevenueSource, () => new Set()).add(r.monthIndex);
  }
  const oneMonthOnly: Set<string> = new Set();
  for (const e of monthsBySource.entries()) {
    if (e[1].size === 1) oneMonthOnly.add(e[0]);
  }

  const byMonth: Row[][] = frame.rowsByMonth((r) => r.coreRevenue);
  const churn = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    let total = 0;
    let oneOff = 0;
    for (const r of rows) {
      total += r.amount;
      if (oneMonthOnly.has(r.coreRevenueSource)) oneOff += r.amount;
    }
    churn[m] = (empty(rows) || total === 0) ? NaN : oneOff / total;
  }
  const value = S.ewmMean(churn, 3);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

function survivalRate(sourcesTMinus1: Set<string>, sourcesT: Set<string>) {
  if (empty(sourcesTMinus1)) return NaN;
  let activeInBoth = 0;
  for (const s of sourcesTMinus1) {
    if (sourcesT.has(s)) activeInBoth++;
  }
  return activeInBoth / sourcesTMinus1.size;
}

function sourcesPerMonth(byMonth: Row[][]) {
  const out: Array<Set<string>> = [];
  for (const rows of byMonth) {
    const sources: Set<string> = new Set();
    for (const r of rows) sources.add(r.coreRevenueSource);
    out.push(sources);
  }
  return out;
}

/** Source Survival Rate */
const sourceSurvivalRate: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.coreRevenue);
  const sources: Array<Set<string>> = sourcesPerMonth(byMonth);

  const survival = [
    survivalRate(sources[0], sources[1]), // M3 to M2
    survivalRate(sources[1], sources[2]), // M2 to M1
  ];
  const value = S.ewmMean(survival, 2);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Spike Ratio */
const spikeRatio: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.coreRevenue);
  const spikeRatio = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    const amounts = zeros(rows.length);
    let total = 0;
    for (let i = 0; i < rows.length; i++) {
      amounts[i] = rows[i].amount;
      total += amounts[i];
    }
    if (total === 0 || empty(rows)) {
      spikeRatio[m] = NaN;
      continue;
    }
    const threshold = S.quantile(amounts, 0.90);
    let top = 0;
    for (const a of amounts) {
      if (a >= threshold) top += a;
    }
    spikeRatio[m] = top / total;
  }
  const value = S.ewmMean(spikeRatio, 3);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Top Core-Revenue Source Share */
const topRevenueSourceShare: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth((r) => r.coreRevenue);
  const topShare = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    let total = 0;
    const bySource: Map<string, number> = new Map();
    for (const r of rows) {
      total += r.amount;
      addTo(bySource, r.coreRevenueSource, r.amount);
    }
    if (empty(rows) || total === 0) {
      topShare[m] = NaN;
      continue;
    }
    let largest = NaN;
    for (const v of bySource.values()) {
      if (Number.isNaN(largest) || v > largest) largest = v;
    }
    topShare[m] = largest / total;
  }
  const value = S.ewmMean(topShare, 3);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Weekly IQR to Median Revenue */
const weeklyIqrToMedianRevenue: Compute = (frame) => {
  const weekly = S.fillNaN(frame.weeklySum((r) => r.coreRevenue), 0);
  const value = (S.quantile(weekly, 0.75) - S.quantile(weekly, 0.25))
    / S.median(weekly);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Weekly Log-Volatility */
const weeklyLogVolatility: Compute = (frame) => {
  const weekly = S.fillNaN(frame.weeklySum((r) => r.coreRevenue), 0);
  const value = S.std(S.logs1p(weekly));
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Weekly MAD to Median Revenue */
const weeklyMadToMedianRevenue: Compute = (frame) => {
  const weekly = S.fillNaN(frame.weeklySum((r) => r.coreRevenue), 0);
  const median = S.median(weekly);
  const absDeviation = zeros(weekly.length);
  for (let i = 0; i < weekly.length; i++) {
    absDeviation[i] = Math.abs(weekly[i] - median);
  }
  const value = S.median(absDeviation) / median;
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Week-over-Week Persistence */
const weeklyPersistence: Compute = (frame) => {
  const weekly = S.fillNaN(frame.weeklySum((r) => r.coreRevenue), 0);
  const value = S.autocorr1(S.logs1p(weekly));
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Weekly CV */
const weeklyRevenueCv: Compute = (frame) => {
  const weekly = S.fillNaN(frame.weeklySum((r) => r.coreRevenue), 0);
  const value = S.std(weekly) / S.mean(weekly);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Weekly Sign-Change Frequency */
const weeklySignChangeFrequency: Compute = (frame) => {
  const weekly = S.fillNaN(frame.weeklySum((r) => r.coreRevenue), 0);
  const deltas = S.diff(weekly);
  const signs = zeros(deltas.length);
  for (let i = 0; i < deltas.length; i++) {
    signs[i] = Math.sign(deltas[i]);
  }
  const signDeltas = S.diff(signs);
  if (signDeltas.length === 0) {
    return null;
  }
  let changed = 0;
  for (const d of signDeltas) {
    if (d !== 0) changed++;
  }
  const value = changed / signDeltas.length;
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Weighted Slope of Log Core-Revenue */
const weightedLogRevenueSlope: Compute = (frame) => {
  const core = frame.monthlySum((r) => r.coreRevenue); // [M3, M2, M1]
  const logRevenue = zeros(MONTHS);
  for (let i = 0; i < MONTHS; i++) {
    logRevenue[i] = Math.log(core[i]); // np.log: (NaN) => NaN, (0) => -Inf
  }
  const slopes = [
    logRevenue[1] - logRevenue[0], // M3 to M2
    logRevenue[2] - logRevenue[1], // M2 to M1
  ];
  const value = S.ewmMean(slopes, 2);
  return result(value, frame.idsWhere((r) => r.coreRevenue));
};

/** Worst 30-Day Coverage */
const worst30dCoverageRatio: Compute = (frame) => {
  const rollingRev = S.rollingSum(
    frame.dailySum((r) => r.coreRevenue), 30);
  const rollingMca = S.rollingSum(
    frame.dailyAbsSum((r) => r.mcaOutflow), 30);
  const floor = S.mean(rollingRev) * 0.01;

  const n = rollingRev.length;
  const coverage = zeros(n);
  for (let i = 0; i < n; i++) {
    let denominator = rollingMca[i];
    // pandas clip(lower=floor): NaN entries stay NaN, NaN floor is a no-op
    if (!Number.isNaN(denominator) && denominator < floor) denominator = floor;
    coverage[i] = rollingRev[i] / denominator;
  }
  const last60 = coverage.slice(Math.max(0, n - 60), n);
  const value = S.min(last60);
  return result(value,
    frame.idsWhere((r) => r.coreRevenue || r.mcaOutflow));
};

export const revenue: Record<string, Compute> = {
  consecutive_shortfall_run_length: consecutiveShortfallRunLength,
  core_revenue_replacement_ratio: coreRevenueReplacementRatio,
  core_revenue_retention_rate: coreRevenueRetentionRate,
  coverage_volatility: coverageVolatility,
  monthly_coverage_ratio: monthlyCoverageRatio,
  monthly_revenue_carryover: monthlyRevenueCarryover,
  monthly_revenue_gap_index: monthlyRevenueGapIndex,
  monthly_volatility_max_min_ratio: monthlyVolatilityMaxMinRatio,
  new_source_dependence_ratio: newSourceDependenceRatio,
  payment_coverage_days_ratio: paymentCoverageDaysRatio,
  pct_mca_deposits: pctMcaDeposits,
  pct_non_operating_deposits: pctNonOperatingDeposits,
  repeat_source_revenue_ratio: repeatSourceRevenueRatio,
  revenue_direction_index: revenueDirectionIndex,
  revenue_downside_momentum_severity: revenueDownsideMomentumSeverity,
  revenue_gap_coverage: revenueGapCoverage,
  revenue_growth_consistency_ratio: revenueGrowthConsistencyRatio,
  revenue_hhi: revenueHhi,
  revenue_payment_stress_ratio: revenuePaymentStressRatio,
  revenue_temporal_concentration_index: revenueTemporalConcentrationIndex,
  rolling_30d_revenue_variance: rolling30dRevenueVariance,
  source_churn_concentration: sourceChurnConcentration,
  source_survival_rate: sourceSurvivalRate,
  spike_ratio: spikeRatio,
  top_revenue_source_share: topRevenueSourceShare,
  weekly_iqr_to_median_revenue: weeklyIqrToMedianRevenue,
  weekly_log_volatility: weeklyLogVolatility,
  weekly_mad_to_median_revenue: weeklyMadToMedianRevenue,
  weekly_persistence: weeklyPersistence,
  weekly_revenue_cv: weeklyRevenueCv,
  weekly_sign_change_frequency: weeklySignChangeFrequency,
  weighted_log_revenue_slope: weightedLogRevenueSlope,
  worst_30d_coverage_ratio: worst30dCoverageRatio,
};
