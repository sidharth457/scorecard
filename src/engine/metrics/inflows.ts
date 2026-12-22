import * as S from "../stats";
import { businessDaysFrom, monthOf } from "../dates";
import { type Compute, type Frame, MONTHS, type Row } from "../frame";
import { empty, getOr, result, zeros } from "./helpers";

const isDeposit = (r: Row) => r.nonOperatingDeposit && !r.mcaOrLoanInflow;

/** 20th percentile of closing balances on days with activity, per month, oldest first. */
function monthlyP20(frame: Frame): number[] {
  const byMonth: number[][] = Array.from({ length: MONTHS }, () => []);
  for (const day of new Set(frame.rows.map((r) => r.date))) {
    byMonth[frame.months.indexOf(monthOf(day))].push(frame.dailyEodBalance[frame.dayIndexOf(day)]);
  }
  return byMonth.map((v) => S.quantile(v, 0.2));
}

const isLowBalanceDay = (balance: number, p20: number) => balance < 500 || balance < p20;

/** Deposit Structuring Index */
const depositStructuringIndex: Compute = (frame) => {
  const deposits: Row[] = frame.rowsWhere(isDeposit);

  const amountsByDate: Map<number, number[]> = new Map();
  for (const r of deposits) {
    getOr(amountsByDate, r.date, () => []).push(r.amount);
  }

  let structuredCount = 0;
  for (const amounts of amountsByDate.values()) {
    if (amounts.length < 2) continue; // exclude days with only one deposit
    const flagged = amounts.map(() => false);
    for (let i = 0; i < amounts.length; i++) {
      for (let j = i + 1; j < amounts.length; j++) {
        const a = amounts[i];
        const b = amounts[j];
        if (Math.abs(a - b) / Math.max(a, b) <= 0.05) {
          flagged[i] = true;
          flagged[j] = true;
        }
      }
    }
    for (const f of flagged) {
      if (f) structuredCount++;
    }
  }

  const value = empty(deposits) ? NaN : structuredCount / deposits.length;
  return result(value, frame.idsWhere(isDeposit));
};

/** End-of-Day Deposit Bias Ratio */
const endOfDayDepositBiasRatio: Compute = (frame) => {
  const eod = frame.dailyEodBalance;
  const medianBalance = S.median(eod);

  const depositDays: Set<number> = new Set();
  for (const r of frame.rowsWhere(isDeposit)) {
    depositDays.add(r.date);
  }

  let totalDepositDays = 0;
  let biasDays = 0;
  for (const d of depositDays) {
    const idx = frame.dayIndexOf(d);
    const closing = eod[idx];
    const opening = idx >= 1 ? eod[idx - 1] : NaN; // pandas shift(1)
    if (Number.isNaN(closing) || Number.isNaN(opening)) continue; // dropna
    totalDepositDays++;
    if (closing > opening && opening < medianBalance) biasDays++;
  }

  const value = totalDepositDays > 0 ? biasDays / totalDepositDays : NaN;
  return result(value, frame.idsWhere(isDeposit));
};

/** Largest Deposit Spike Ratio */
const largestDepositSpikeRatio: Compute = (frame) => {
  const byMonth: Row[][] = frame.rowsByMonth(isDeposit);
  const monthlySpikeRatio = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const rows: Row[] = byMonth[m];
    if (empty(rows)) {
      monthlySpikeRatio[m] = NaN;
      continue;
    }
    const amounts = zeros(rows.length);
    for (let i = 0; i < rows.length; i++) amounts[i] = rows[i].amount;
    const largest = S.max(amounts);
    const median = S.median(amounts);
    monthlySpikeRatio[m] = median === 0 ? NaN : largest / median;
  }

  const value = S.ewmMean(monthlySpikeRatio, 3);
  return result(value, frame.idsWhere(isDeposit));
};

/** Low-Balance Deposit Frequency */
const lowBalanceDepositFrequency: Compute = (frame) => {
  const minBal = frame.dailyMinBalance;
  const p20 = monthlyP20(frame); // [M3, M2, M1]

  const byMonth: Row[][] = frame.rowsByMonth(isDeposit);
  const monthlyFreq = zeros(MONTHS); // 0-filled
  for (let m = 0; m < MONTHS; m++) {
    const depositDays: Set<number> = new Set();
    for (const r of byMonth[m]) depositDays.add(r.date);
    for (const d of depositDays) {
      if (isLowBalanceDay(minBal[frame.dayIndexOf(d)], p20[m])) {
        monthlyFreq[m]++;
      }
    }
  }

  const value = S.ewmMean(monthlyFreq, 3);
  return result(value, frame.idsWhere(isDeposit));
};

/** Low-Balance Deposit Ratio */
const lowBalanceDepositRatio: Compute = (frame) => {
  const minBal = frame.dailyMinBalance;
  const p20 = monthlyP20(frame); // [M3, M2, M1]

  const byMonth: Row[][] = frame.rowsByMonth(isDeposit);
  const monthlyRatio = zeros(MONTHS);
  for (let m = 0; m < MONTHS; m++) {
    const depositDays: Set<number> = new Set();
    for (const r of byMonth[m]) depositDays.add(r.date);
    if (empty(depositDays)) {
      monthlyRatio[m] = NaN; // pandas reindex on absent month
      continue;
    }
    let low = 0;
    for (const d of depositDays) {
      if (isLowBalanceDay(minBal[frame.dayIndexOf(d)], p20[m])) {
        low++;
      }
    }
    monthlyRatio[m] = low / depositDays.size;
  }

  const value = S.ewmMean(monthlyRatio, 3);
  return result(value, frame.idsWhere(isDeposit));
};

const MAX_WINDOW = 14;

function daysToDecay(frame: Frame, eod: number[], deposit: Row, preDepositBalance: number) {
  if (Number.isNaN(preDepositBalance)) return MAX_WINDOW;
  for (let dayOffset = 1; dayOffset <= MAX_WINDOW; dayOffset++) {
    const idx = frame.dayIndexOf(deposit.date + dayOffset);
    if (idx < 0) continue; // beyond window → no balance, like the notebook's NaN continue
    const bal = eod[idx];
    if (Number.isNaN(bal)) continue;
    if (bal < preDepositBalance) return dayOffset;
  }
  return MAX_WINDOW; // never decays below pre-deposit level within the window
}

/** Post-Deposit Balance Decay Speed */
const postDepositBalanceDecaySpeed: Compute = (frame) => {
  const deposits: Row[] = frame.rowsWhere(isDeposit);
  const amounts = zeros(deposits.length);
  for (let i = 0; i < deposits.length; i++) amounts[i] = deposits[i].amount;
  const threshold = S.quantile(amounts, 0.90);

  const eod = frame.dailyEodBalance;
  const decayDays: number[] = [];
  for (const r of deposits) {
    if (!(r.amount >= threshold)) continue; // NaN threshold → no large deposits
    const preIdx = frame.dayIndexOf(r.date - 1);
    const preDepositBalance = preIdx < 0 ? NaN : eod[preIdx];
    decayDays.push(daysToDecay(frame, eod, r, preDepositBalance));
  }

  const arr = decayDays;
  const value = S.median(arr);
  return result(value, frame.idsWhere(isDeposit));
};

/** Rapid Deposit-Outflow Reversal Rate */
const rapidDepositOutflowReversalRate: Compute = (frame) => {
  const minBal = frame.dailyMinBalance;
  const deposits: Row[] = frame.rowsWhere(isDeposit);

  let reversals = 0;
  for (const r of deposits) {
    // next 2 weekdays after the deposit date (bdate_range(start, 3)[1:])
    const nextWeekdays: number[] = businessDaysFrom(r.date, 3).slice(1);
    let minBalAfter = NaN;
    for (const d of nextWeekdays) {
      const idx = frame.dayIndexOf(d);
      if (idx < 0) continue; // beyond window → no balance known
      const bal = minBal[idx];
      if (Number.isNaN(bal)) continue;
      if (Number.isNaN(minBalAfter) || bal < minBalAfter) minBalAfter = bal;
    }
    if (Number.isNaN(minBalAfter)) continue; // notebook: return False
    // NaN deposit balance → comparison is false, like pandas
    if (r.balance - minBalAfter >= 0.70 * r.amount) reversals++;
  }

  const value = empty(deposits) ? NaN : reversals / deposits.length;
  return result(value, frame.idsWhere(isDeposit));
};

export const inflows: Record<string, Compute> = {
  deposit_structuring_index: depositStructuringIndex,
  end_of_day_deposit_bias_ratio: endOfDayDepositBiasRatio,
  largest_deposit_spike_ratio: largestDepositSpikeRatio,
  low_balance_deposit_frequency: lowBalanceDepositFrequency,
  low_balance_deposit_ratio: lowBalanceDepositRatio,
  post_deposit_balance_decay_speed: postDepositBalanceDecaySpeed,
  rapid_deposit_outflow_reversal_rate: rapidDepositOutflowReversalRate,
};
