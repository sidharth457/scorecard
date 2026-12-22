import { expect, it } from "vitest";
import { Frame } from "@/engine/frame";
import { COMPUTE } from "@/engine/metrics";
import catalog from "@/data/catalog.json";
import golden from "./golden/metrics.json";

it("has a calculation for every metric in the library", () => {
  expect(Object.keys(COMPUTE).sort()).toEqual(catalog.map((m) => m.code).sort());
});

// Invented ledgers with the answers of the engine these metrics were ported from.
it.each(golden.map((g, i) => [i, g] as const))("matches the reference engine on ledger %i", (_, { lines, want }) => {
  const frame = Frame.build(lines.map(([date, description, amount, balance, counterparty, category, channel], i) => ({
    id: String(i + 1), date, description, amount: Number(amount), balance: balance === "" ? null : Number(balance),
    counterparty: counterparty || null, category, channel: channel || null,
  })));
  for (const [code, compute] of Object.entries(COMPUTE)) {
    const expected = (want as unknown as Record<string, [number, number] | undefined>)[code], got = frame && compute(frame);
    if (!expected) expect(got, code).toBeNull();
    else {
      expect(Math.abs(got!.value - expected[0]), code).toBeLessThanOrEqual(2e-6 * Math.max(1, Math.abs(expected[0])));
      expect(got!.ids.length, code).toBe(expected[1]);
    }
  }
});
