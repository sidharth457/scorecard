import { z } from "zod";
import { ApiError, clientFor, MODELS } from "@/server/anthropic";
import { route } from "@/server/route";
import { STEPS, type StepName } from "@/server/steps";

export const maxDuration = 300;

const envelope = z.object({
  model: z.enum(MODELS), input: z.unknown(), retry: z.object({ answer: z.string().max(400_000), problem: z.string().max(4_000) }).optional(),
});

type Step = { input: z.ZodType; run: (question: object, body: unknown) => Promise<unknown> };

export async function POST(request: Request, { params }: { params: Promise<{ step: string }> }) {
  const { step: name } = await params;
  return route(envelope, async ({ model, input, retry }, req) => {
    if (!Object.hasOwn(STEPS, name)) throw new ApiError(404, "There is no such step.");
    const client = clientFor(req);
    const { input: schema, run } = STEPS[name as StepName] as unknown as Step;
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ApiError(400, `Invalid request: ${issue.path.join(".")} ${issue.message}`);
    }
    return run({ client, model, retry, signal: req.signal }, parsed.data);
  })(request);
}
