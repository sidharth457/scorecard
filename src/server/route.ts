import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import { AnswerError, ApiError } from "./anthropic";

/** Vercel rejects larger bodies before they reach us, so fail with a clear message first. */
const MAX_BODY = 4_400_000;

/** Parses the body, runs the handler and turns every failure into a readable message. */
export function route<S extends z.ZodType>(
  schema: S, handler: (body: z.infer<S>, request: Request) => Promise<unknown>,
) {
  return async (request: Request): Promise<Response> => {
    try {
      const text = await request.text();
      if (text.length > MAX_BODY) throw new ApiError(413, "That is too much data for one request. Use a smaller ledger or fewer documents.");
      const parsed = schema.safeParse(parseJson(text));
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new ApiError(400, `Invalid request: ${issue?.path.join(".") || "body"} ${issue?.message ?? ""}`.trim());
      }
      return json(200, await handler(parsed.data, request));
    } catch (error) {
      const { status, message } = describe(error);
      return json(status, {
        error: message,
        ...(error instanceof AnswerError && { retry: { answer: error.answer, problem: error.problem }, usage: error.usage }),
      });
    }
  };
}

const json = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "The request body is not valid JSON.");
  }
}

export function describe(error: unknown): { status: number; message: string } {
  if (error instanceof ApiError) return { status: error.status, message: error.message };
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return { status: 401, message: "Anthropic rejected that API key. Check it and try again." };
  }
  if (error instanceof Anthropic.RateLimitError) {
    return { status: 429, message: "Your Anthropic account hit its rate limit. Wait a minute and try again." };
  }
  if (error instanceof Anthropic.APIUserAbortError || (error instanceof Error && /Abort|Timeout/.test(error.name))) {
    return { status: 504, message: "This step took too long. Try again." };
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return { status: 502, message: "Could not reach Anthropic. Try again." };
  }
  if (error instanceof Anthropic.BadRequestError && /credit balance/i.test(error.message)) {
    return { status: 402, message: "Your Anthropic account is out of credits." };
  }
  if (error instanceof Anthropic.APIError) {
    return { status: 502, message: `Anthropic returned an error (${error.status ?? "unknown"}). Try again.` };
  }
  // Only the error's type is logged: messages can contain transaction text.
  console.error("Unhandled error:", error instanceof Error ? error.name : typeof error);
  return { status: 500, message: "Something went wrong on our side." };
}
