import type { Compute } from "../frame";
import { balances } from "./balances";
import { debt } from "./debt";
import { inflows } from "./inflows";
import { outflows } from "./outflows";
import { revenue } from "./revenue";

/** Every metric that can be scored, by code. */
export const COMPUTE: Record<string, Compute> = { ...revenue, ...debt, ...inflows, ...outflows, ...balances };
