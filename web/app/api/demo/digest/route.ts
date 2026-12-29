import { DigestPreview, demoDigest, JobPostingSchema, MatchResultSchema } from "@outcome/core";
import { NextResponse } from "next/server";
import { z } from "zod";
import { failure, readBody } from "../../../../lib/demo";

const Body = z.strictObject({ items: z.array(z.strictObject({ job: JobPostingSchema, match: MatchResultSchema })).max(50) });

/** Renders the morning email for approved jobs and returns it for display. The preview notifier never sends. */
export async function POST(req: Request) {
  const body = await readBody(req, Body);
  if (body instanceof NextResponse) return body;
  try {
    const origin = new URL(req.url).origin;
    const delivery = await new DigestPreview().deliver(demoDigest(body.items, origin));
    return NextResponse.json(delivery.preview);
  } catch (err) {
    return failure(err);
  }
}
