import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import catalog from "@/data/catalog.json";
import { runScorecard, type Run } from "@/lib/run";
import { startFake } from "./fake-anthropic.mjs";
import { sampleInput, serveLocally } from "./harness";

let server: { close(): void };
const calls = serveLocally();
const go = (apiKey: string, earlier?: Run) =>
  runScorecard(sampleInput(), { apiKey, model: "claude-sonnet-5-5", signal: new AbortController().signal }, () => {}, earlier);

beforeAll(async () => {
  process.env.ANTHROPIC_TEST_URL = "http://127.0.0.1:4011";
  server = await startFake(catalog, 4011, 0);
});
afterAll(() => server.close());

it("builds a card from all three sources and scores the ledger", async () => {
  const run = await go("sk-ant-good");
  expect(run.error).toBeNull();
  const { card, result, pool, knowledge, deals, record } = run.found;
  expect(card!.reduce((a, m) => a + m.weightPct, 0)).toBeCloseTo(100, 6);
  expect(result!.score).toBeGreaterThan(0);
  expect(new Set(pool!.metrics.flatMap((m) => m.sources))).toEqual(new Set(["agent", "knowledge", "deals"]));
  expect(knowledge!.dropped).toEqual([{ code: "revenue_hhi", why: "Its quote is not in the documents" }]);
  expect(deals!.abstained).toBeNull();
  expect(record!.scored).toBeGreaterThan(1_000);
  for (const p of pool!.metrics.filter((m) => m.protected)) {
    const group = run.found.groups!.find((g) => g.members.includes(p.code))!;
    expect(card!.some((m) => m.code === group.keeper)).toBe(true);
  }
  // Refresh the built-in example with: UPDATE_EXAMPLE=1 npx vitest run tests/run.test.ts
  if (process.env.UPDATE_EXAMPLE) writeFileSync("src/data/example.json", JSON.stringify(run));
}, 30_000);

it("corrects a cut-off answer once per step", async () => {
  calls.length = 0;
  const run = await go("sk-ant-slip");
  expect(run.error).toBeNull();
  expect(calls.length).toBe(1 + 8 * 2);
}, 30_000);

it("stops at a step that keeps failing, then resumes without repeating paid work", async () => {
  const stuck = await go("sk-ant-stuck");
  expect(stuck.stages.weights).toBe("failed");
  expect(stuck.error).toMatch(/not valid JSON/);
  calls.length = 0;
  const resumed = await go("sk-ant-good", stuck);
  expect(resumed.finished).toBe(true);
  expect(calls).toEqual(["/api/steps/weights", "/api/steps/bands"]);
}, 30_000);

it("refuses a bad key before any paid step", async () => {
  calls.length = 0;
  const run = await go("sk-ant-wrong");
  expect(run.error).toMatch(/rejected that API key/);
  expect(calls).toEqual(["/api/metrics"]);
});
