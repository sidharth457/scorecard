export interface Bin {
  /** Such as ">= 0.05 AND < 0.1". */
  boundary: string;
  /** 1 is the highest risk, 100 the lowest. */
  score: number;
  description: string;
}

const CLAUSE = /^\s*(>=|<=|=|>|<)\s*(-?\d+(?:\.\d+)?)\s*$/;

function clauses(boundary: string): { op: string; edge: number }[] | null {
  const parsed = boundary.split(/\s+AND\s+/i).map((c) => CLAUSE.exec(c));
  return parsed.every((m) => m !== null) ? parsed.map((m) => ({ op: m[1], edge: Number(m[2]) })) : null;
}

export function matches(value: number, boundary: string): boolean {
  return clauses(boundary)?.every(({ op, edge }) =>
    op === ">=" ? value >= edge : op === "<=" ? value <= edge : op === ">" ? value > edge
      : op === "<" ? value < edge : value === edge) ?? false;
}

export const findBin = (value: number, bins: readonly Bin[]): Bin | undefined => bins.find((b) => matches(value, b.boundary));

/** Null when every possible number lands in exactly one bin, otherwise what is wrong. */
export function binProblem(bins: readonly Bin[]): string | null {
  const edges: number[] = [];
  for (const b of bins) {
    const parts = clauses(b.boundary);
    if (!parts) return `the boundary "${b.boundary}" is not made only of operators, AND and plain numbers`;
    edges.push(...parts.map((p) => p.edge));
  }
  const sorted = [...new Set(edges)].sort((a, b) => a - b);
  const points = [sorted[0] - 1, ...sorted, ...sorted.slice(1).map((e, i) => (e + sorted[i]) / 2), sorted.at(-1)! + 1];
  for (const p of points) {
    const hits = bins.filter((b) => matches(p, b.boundary)).length;
    if (hits === 0) return `no bin covers the value ${p}`;
    if (hits > 1) return `${hits} bins overlap at the value ${p}`;
  }
  return null;
}
