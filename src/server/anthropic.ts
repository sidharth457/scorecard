import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

export const MODELS = ["claude-sonnet-5-5", "claude-sonnet-5-6", "claude-opus-5-6"] as const;
export type Model = (typeof MODELS)[number];

export interface Usage { inputTokens: number; outputTokens: number; searches: number }

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** The answer failed a check. The caller may ask once more, showing the agent what was wrong. */
export class AnswerError extends ApiError {
  constructor(readonly problem: string, readonly answer: string, readonly usage: Usage) {
    super(422, `The agent's answer did not pass its checks: ${problem}`);
  }
}

export interface Retry { answer: string; problem: string }

/** Reads the caller's own key from the request. It is used for this request only, never stored or logged. */
export function clientFor(request: Request): Anthropic {
  const apiKey = request.headers.get("x-anthropic-key")?.trim();
  if (!apiKey) throw new ApiError(401, "Add your Anthropic API key to run this.");
  // Tests point this at a local stand-in; it is unset in production.
  return new Anthropic({ apiKey, authToken: null, baseURL: process.env.ANTHROPIC_TEST_URL ?? "https://api.anthropic.com" });
}

/** Lists models, which costs nothing, to prove the key is live before doing any work. */
export async function requireValidKey(client: Anthropic): Promise<void> {
  await client.models.list({ limit: 1 }, { timeout: 15_000 });
}

export interface Question {
  client: Anthropic;
  model: Model;
  signal: AbortSignal;
  system: string;
  user: string | Anthropic.ContentBlockParam[];
  retry?: Retry;
  searches?: number;
}

/** Longest a step may take: the host stops a request at 300 seconds. */
const TIME_LIMIT = 280_000;

/** Asks one question and returns the text of the answer. */
export async function askText(q: Question): Promise<{ text: string; usage: Usage }> {
  const usage: Usage = { inputTokens: 0, outputTokens: 0, searches: 0 };
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: q.user }];
  if (q.retry) {
    messages.push(
      { role: "assistant", content: q.retry.answer.trim() || "(no answer)" },
      { role: "user", content: `That answer failed validation: ${q.retry.problem}\n\nReturn the complete corrected answer in the same format. Fix the problem and keep everything else.` },
    );
  }
  const signal = AbortSignal.any([q.signal, AbortSignal.timeout(TIME_LIMIT)]);
  for (let turn = 0; ; turn++) {
    const reply = await q.client.messages.stream({
      model: q.model,
      max_tokens: 32_000,
      output_config: { effort: "medium" },
      system: q.system,
      messages,
      ...(q.searches && !q.retry && {
        tools: [{ type: "web_search_20250305" as const, name: "web_search" as const, max_uses: q.searches }],
      }),
    }, { signal, maxRetries: 1 }).finalMessage();
    addUsage(usage, reply.usage);
    const text = finalText(reply.content);
    if (reply.stop_reason === "refusal") throw new ApiError(422, "Claude declined to answer this step. Try again or pick another model.");
    if (reply.stop_reason === "max_tokens") throw new AnswerError("the answer was cut off for length, so it must be shorter", text, usage);
    // A long search can pause the turn; sending the content back resumes it.
    if (reply.stop_reason !== "pause_turn" || turn >= 3) return { text, usage };
    messages.push({ role: "assistant", content: reply.content });
  }
}

/** Asks for JSON, then checks its shape and its meaning. `check` returns the finished value or throws what is wrong. */
export async function askJson<S extends z.ZodType, T>(
  q: Question, schema: S, check: (value: z.infer<S>) => T,
): Promise<{ value: T; usage: Usage }> {
  const { text, usage } = await askText(q);
  const fail = (problem: string) => new AnswerError(problem, text, usage);
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  } catch {
    throw fail("it was not valid JSON. Return only the JSON object");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw fail(parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "answer"}: ${i.message}`).join("; "));
  }
  try {
    return { value: check(parsed.data), usage };
  } catch (error) {
    throw fail(error instanceof Error ? error.message : "it broke a rule");
  }
}

/** Text after the last tool block, so notes written between web searches are dropped. */
function finalText(content: Anthropic.ContentBlock[]): string {
  let text = "";
  for (const block of content) text = block.type === "text" ? text + block.text : "";
  return text;
}

function addUsage(total: Usage, u: Anthropic.Usage): void {
  total.inputTokens += u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  total.outputTokens += u.output_tokens;
  total.searches += u.server_tool_use?.web_search_requests ?? 0;
}
