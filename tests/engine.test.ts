import { describe, expect, it } from "vitest";
import { binProblem, findBin } from "@/engine/bins";
import { gini, industryLevel } from "@/engine/deals";
import { GRADES, gradeFor } from "@/engine/grades";
import { SeededRandom } from "@/engine/random";
import { scoreCard } from "@/engine/scorecard";
import { anchorProblem, capAndFloor, normalizeWeights, pullIntoBands, toPercents, type Weighted } from "@/engine/weights";
import { guessMapping, readCsv, toLedger } from "@/lib/csv";
import { readDealBook } from "@/lib/deal-book";
import { checkPicks } from "@/server/steps/knowledge";

const bin = (boundary: string, score = 50) => ({ boundary, score, description: "x" });
const weighted = (code: string, tier: Weighted["tier"], weightPct: number): Weighted => ({ code, tier, weightPct, tierReason: "", weightReason: "" });
const sum = (rows: Weighted[]) => Math.round(rows.reduce((a, r) => a + r.weightPct, 0) * 100) / 100;

describe("bands", () => {
  it("accepts bands that cover every number once", () => {
    expect(binProblem([bin("< 1"), bin(">= 1 AND < 2.5"), bin(">= 2.5")])).toBeNull();
    expect(binProblem([bin("= 0"), bin("< 0"), bin("> 0")])).toBeNull();
  });
  it("names gaps, overlaps and words", () => {
    expect(binProblem([bin("< 1"), bin("> 1")])).toMatch(/no bin covers the value 1/);
    expect(binProblem([bin("<= 1"), bin(">= 1")])).toMatch(/overlap at the value 1/);
    expect(binProblem([bin(">= 0")])).toMatch(/no bin covers/);
    expect(binProblem([bin("between 1 and 2")])).toMatch(/not made only of/);
  });
  it("finds the band for a value", () => expect(findBin(1, [bin("< 1", 10), bin(">= 1", 90)])?.score).toBe(90));
});

describe("score", () => {
  const card = [{ code: "a", weightPct: 60, tier: "PRIMARY" as const, bins: [bin("< 1", 100), bin(">= 1", 20)] }, { code: "b", weightPct: 40, tier: "PRIMARY" as const, bins: [bin("< 1", 50), bin(">= 1", 0)] }];
  it("weighs the band scores", () => {
    const r = scoreCard(card, [{ code: "a", value: 0, transactions: 1 }, { code: "b", value: 0, transactions: 1 }]);
    expect([r.score, r.grade]).toEqual([80, "A3"]);
    expect(r.metrics.reduce((a, m) => a + m.lost, 0)).toBeCloseTo(20);
  });
  it("shares the weight of a metric it could not measure", () => {
    const r = scoreCard(card, [{ code: "a", value: 0, transactions: 1 }, { code: "b", value: null, transactions: 0 }]);
    expect([r.score, r.metrics[0].weight, r.metrics[1].score]).toEqual([100, 100, null]);
  });
  it("gives no score when nothing was measured", () => expect(scoreCard(card, []).score).toBeNull());
  it("grades every score from 0 to 100, never improving as it falls", () => {
    const ranks = Array.from({ length: 101 }, (_, s) => GRADES.indexOf(gradeFor(100 - s)));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect([gradeFor(90), gradeFor(89), gradeFor(30), gradeFor(29)]).toEqual(["A1", "A2", "D3", "E"]);
  });
});

describe("weights", () => {
  it("caps, floors and rounds to exactly 100", () => {
    const pct = toPercents(capAndFloor([90, 5, 3, 2, 1], 0.3, 0));
    expect(Math.max(...pct)).toBe(30);
    expect(Math.round(pct.reduce((a, b) => a + b, 0) * 100)).toBe(10_000);
  });
  it("repairs small and large misses", () => {
    expect(sum(normalizeWeights([weighted("a", "PRIMARY", 30), weighted("b", "PRIMARY", 30), weighted("c", "PRIMARY", 20), weighted("d", "SECONDARY", 18)]))).toBe(100);
    const far = normalizeWeights([weighted("a", "PRIMARY", 50), weighted("b", "PRIMARY", 40), weighted("c", "PRIMARY", 30), weighted("d", "SECONDARY", 20)]);
    expect(sum(far)).toBe(100);
    expect(Math.max(...far.map((r) => r.weightPct))).toBeLessThanOrEqual(30);
  });
  it("refuses a card whose floors cannot fit", () => {
    expect(() => normalizeWeights(Array.from({ length: 13 }, (_, i) => weighted(String(i), "PRIMARY", 7.7)))).toThrow(/over 100/);
    expect(() => normalizeWeights([weighted("a", "PRIMARY", 60), weighted("b", "PRIMARY", 40)])).toThrow(/cannot reach 100/);
  });
  it("holds protected metrics near their evidence", () => {
    const anchors = [{ code: "a", anchorPct: 30, protected: true }, ...["b", "c", "d", "e"].map((code) => ({ code, anchorPct: 17.5, protected: false }))];
    const rows = [weighted("a", "PRIMARY", 10), ...["b", "c", "d", "e"].map((c) => weighted(c, "PRIMARY", 22.5))];
    expect(anchorProblem(rows, anchors)).toMatch(/a is 10, allowed 15.00 to 45.00/);
    const pulled = pullIntoBands(rows, anchors);
    expect(anchorProblem(pulled, anchors)).toBeNull();
    expect(sum(pulled)).toBe(100);
    expect(anchorProblem(rows.slice(1), anchors)).toMatch(/eliminated: a/);
  });
});

describe("past deals", () => {
  it("measures separating power", () => {
    expect(gini([1, 2, 3, 4], [false, false, true, true], [1, 1, 1, 1])).toBe(1);
    expect(gini([4, 3, 2, 1], [false, false, true, true], [1, 1, 1, 1])).toBe(-1);
    expect(gini([1, 1, 1, 1], [false, true, false, true], [1, 1, 1, 1])).toBe(0);
  });
  it("compares industries by shared digits", () => {
    expect(["722515", "722513", "722410", "721110", "484121"].map((c) => industryLevel("722515", c))).toEqual([1, 0.6, 0.3, 0.15, 0]);
  });
  it("draws the same numbers for the same seed", () => {
    const a = new SeededRandom(42), first = Array.from({ length: 5 }, () => a.nextInt(100));
    expect(first).toEqual([30, 63, 48, 84, 70]);
  });
  it("reads both file layouts and explains bad files", () => {
    const codes = new Set(["survival_horizon_days"]);
    const { deals, skipped } = readDealBook("merchant_id,naics,funding_date,performance_flag,survival_horizon_days\na,722515,2025-01-02,1,3\nb,722515,2025-01-02,,3\n", codes);
    expect([deals.length, skipped, deals[0].industries[0].code, deals[0].bad]).toEqual([1, 1, "722515", true]);
    expect(() => readDealBook("a,b\n1,2\n", codes)).toThrow(/performance_flag/);
    expect(() => readDealBook("performance_flag,b\n1,2\n", codes)).toThrow(/No column/);
  });
});

describe("ledger", () => {
  const load = (csv: string, opening: number | null = null) => {
    const sheet = readCsv(csv);
    return toLedger(sheet, guessMapping(sheet.headers), opening);
  };
  it("reads category codes and names, and works out balances", () => {
    const { lines, uncategorized } = load("Date,Description,Amount,Category,Category code\n2026-01-03,B,-40,Expense - Rent,\n2026-01-02,A,100,x,INC_SALE_OF_GOODS\n", 10);
    expect(lines.map((l) => [l.description, l.balance])).toEqual([["A", 110], ["B", 70]]);
    expect([lines[0].category, uncategorized]).toEqual(["INC_SALE_OF_GOODS", 1]);
    expect(load("Date,Description,Amount,Category\n2026-01-03,B,-40,Expense - Rent\n").lines[0].category).toBe("EXP_RENT");
  });
  it("keeps the real order of a statement listed newest first", () => {
    expect(load("Date,Description,Amount\n2026-01-03,C,1\n2026-01-02,B,1\n2026-01-02,A,1\n").lines.map((l) => l.description)).toEqual(["A", "B", "C"]);
  });
});

describe("documents", () => {
  const context = { forPicker: "- Watch **days of cash** closely for cafés. [doc:d1] policy.md", notes: "", cited: ["d1"] };
  const pick = (quote: string, documentId = "d1", code = "survival_horizon_days") => checkPicks({
    nominations: [{ code, importance: 1, confidence: 0.9, direction: "HIGHER_IS_SAFER", specificity: "", rationale: "", documentId, quote }], gates: [], exclusions: [],
  }, context, { d1: "policy.md", d2: "other.md" });
  it("keeps only quotes that are really there", () => {
    expect(pick("Watch days of cash closely").nominations).toHaveLength(1);
    expect(pick("Watch the weather closely").dropped[0].why).toMatch(/quote/);
    expect(pick("Watch days of cash closely", "d2").dropped[0].why).toMatch(/not cited/);
    expect(pick("Watch days of cash closely", "d1", "made_up").dropped[0].why).toMatch(/library/);
  });
});
