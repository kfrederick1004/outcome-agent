import "server-only";
import { anthropicCaller, DemoCacheSchema, DemoLimitError, DemoService, JobInputError, ResumeParseError, resolveSettings, ProfileValidationError } from "@outcome/core";
import cacheJson from "@outcome/core/demo-cache.json";
import { NextResponse } from "next/server";
import type { z } from "zod";
import settingsJson from "../../outcome.settings.json";

export const isDemoMode = () => process.env.OUTCOME_MODE === "demo";

const globalForDemo = globalThis as unknown as { outcomeDemo?: DemoService };

/** One DemoService per server instance: it holds the per-IP limits and the live-result cache. */
export function getDemo(): DemoService {
  globalForDemo.outcomeDemo ??= new DemoService({
    settings: resolveSettings(settingsJson, process.env),
    cache: DemoCacheSchema.parse(cacheJson),
    // Bring your own key: without ANTHROPIC_API_KEY the demo runs entirely on the free engines.
    caller: process.env.ANTHROPIC_API_KEY ? anthropicCaller() : null,
  });
  return globalForDemo.outcomeDemo;
}

/** The visitor's IP, as the platform reports it, for rate limits only. Never stored or logged. */
export function clientKey(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || req.headers.get("x-real-ip") || "local";
}

const MAX_BODY = 200_000;

/** Reads and validates a JSON body, refusing oversized requests before parsing them. */
export async function readBody<T>(req: Request, schema: z.ZodType<T>): Promise<T | NextResponse> {
  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_BODY) return NextResponse.json({ error: "That request is too large." }, { status: 413 });
  const text = await req.text();
  if (text.length > MAX_BODY) return NextResponse.json({ error: "That request is too large." }, { status: 413 });
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Expected a JSON body." }, { status: 400 });
  }
  const result = schema.safeParse(data);
  if (!result.success) return NextResponse.json({ error: "The request was missing something.", issues: result.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`) }, { status: 400 });
  return result.data;
}

/** Turns expected failures into friendly JSON; anything else is a 500 with a generic message. */
export function failure(err: unknown): NextResponse {
  if (err instanceof DemoLimitError) return NextResponse.json({ error: err.message }, { status: 429 });
  if (err instanceof JobInputError || err instanceof ResumeParseError) return NextResponse.json({ error: err.message }, { status: 422 });
  if (err instanceof ProfileValidationError) return NextResponse.json({ error: "That profile isn't valid.", issues: err.issues.slice(0, 5) }, { status: 422 });
  console.error("demo request failed", err instanceof Error ? err.name : "unknown");
  return NextResponse.json({ error: "Something went wrong on our side. Try a sample profile, which always works." }, { status: 500 });
}
