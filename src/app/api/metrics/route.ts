import { z } from "zod";
import { measure } from "@/server/measure";
import { clientFor, requireValidKey } from "@/server/anthropic";
import { route } from "@/server/route";

export const maxDuration = 60;

const text = (max: number) => z.string().max(max);
const body = z.object({
  transactions: z.array(z.object({
    date: z.iso.date(), description: text(1_000), amount: z.number(), balance: z.number().nullable(),
    counterparty: text(200).nullable(), category: text(60), channel: text(60).nullable(),
  })).min(1).max(15_000),
});

/** Measures every metric in the library on one ledger. No AI. */
export const POST = route(body, async ({ transactions }, request) => {
  await requireValidKey(clientFor(request));
  return measure(transactions);
});
