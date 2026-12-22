/** Statistics that skip missing values (NaN), the way a dataframe library does. */
const valid = (values: readonly number[]) => values.filter((v) => !Number.isNaN(v));

export const dropNaN = valid;
export const fillNaN = (values: readonly number[], fill: number) => values.map((v) => (Number.isNaN(v) ? fill : v));
export const sum = (values: readonly number[]) => valid(values).reduce((a, b) => a + b, 0);

export function mean(values: readonly number[]): number {
  const v = valid(values);
  return v.length ? sum(v) / v.length : NaN;
}

/** Sample standard deviation. */
export function std(values: readonly number[]): number {
  const v = valid(values);
  if (v.length < 2) return NaN;
  const m = mean(v);
  return Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0) / (v.length - 1));
}

export function quantile(values: readonly number[], q: number): number {
  const v = valid(values).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const pos = (v.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos), frac = pos - lo;
  return lo === hi ? v[lo] : v[lo] * (1 - frac) + v[hi] * frac;
}

export const median = (values: readonly number[]) => quantile(values, 0.5);
export const max = (values: readonly number[]) => valid(values).reduce((a, b) => (Number.isNaN(a) || b > a ? b : a), NaN);
export const min = (values: readonly number[]) => valid(values).reduce((a, b) => (Number.isNaN(a) || b < a ? b : a), NaN);

/** Exponentially weighted mean, newest value last. A gap ages the older values. */
export function ewmMean(values: readonly number[], span: number): number {
  const alpha = 2 / (span + 1);
  let result = NaN, gap = 0;
  for (const x of values) {
    if (Number.isNaN(x)) {
      gap++;
      continue;
    }
    const old = (1 - alpha) ** (gap + 1);
    result = Number.isNaN(result) ? x : (old * result + alpha * x) / (old + alpha);
    gap = 0;
  }
  return result;
}

export function pearson(x: readonly number[], y: readonly number[]): number {
  if (x.length < 2) return NaN;
  const mx = mean(x), my = mean(y);
  let sxy = 0, sxx = 0, syy = 0;
  x.forEach((v, i) => {
    sxy += (v - mx) * (y[i] - my);
    sxx += (v - mx) ** 2;
    syy += (y[i] - my) ** 2;
  });
  return sxx === 0 || syy === 0 ? NaN : sxy / Math.sqrt(sxx * syy);
}

export function autocorr1(values: readonly number[]): number {
  const pairs = values.slice(1).map((v, i) => [values[i], v]).filter(([a, b]) => !Number.isNaN(a) && !Number.isNaN(b));
  return pearson(pairs.map((p) => p[0]), pairs.map((p) => p[1]));
}

export function linearSlope(values: readonly number[]): number {
  if (values.length < 2) return NaN;
  const xMean = (values.length - 1) / 2, yMean = mean(values);
  let num = 0, den = 0;
  values.forEach((v, i) => {
    num += (i - xMean) * (v - yMean);
    den += (i - xMean) ** 2;
  });
  return num / den;
}

export function rollingSum(values: readonly number[], window: number): number[] {
  let running = 0;
  return values.map((v, i) => {
    running += v;
    if (i >= window) running -= values[i - window];
    return i >= window - 1 ? running : NaN;
  });
}

export const rollingMean = (values: readonly number[], window: number) => rollingSum(values, window).map((v) => v / window);

export const rollingVar = (values: readonly number[], window: number) =>
  values.map((_, i) => {
    if (window < 2 || i < window - 1) return NaN;
    const part = values.slice(i - window + 1, i + 1);
    const m = part.reduce((a, b) => a + b, 0) / window;
    return part.reduce((a, x) => a + (x - m) ** 2, 0) / (window - 1);
  });

export const diff = (values: readonly number[]) => values.slice(1).map((v, i) => v - values[i]);
export const pctChange = (values: readonly number[]) =>
  values.slice(1).map((v, i) => (Number.isNaN(values[i]) || values[i] === 0 ? NaN : (v - values[i]) / values[i]));
export const logs = (values: readonly number[]) => values.map((v) => (v > 0 ? Math.log(v) : NaN));
export const logs1p = (values: readonly number[]) => values.map((v) => Math.log1p(v));
