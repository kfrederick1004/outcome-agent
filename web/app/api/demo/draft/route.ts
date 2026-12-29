import { JobPostingSchema, MatchResultSchema, ProfileSchema } from "@outcome/core";
import { NextResponse } from "next/server";
import { z } from "zod";
import { clientKey, failure, getDemo, readBody } from "../../../../lib/demo";

const Body = z.strictObject({
  profileId: z.string().max(64).optional(),
  profile: ProfileSchema,
  job: JobPostingSchema,
  match: MatchResultSchema,
});

/** Drafts outreach and tailored resume bullets. Returns text only: nothing is ever sent. */
export async function POST(req: Request) {
  const body = await readBody(req, Body);
  if (body instanceof NextResponse) return body;
  try {
    return NextResponse.json(await getDemo().draft({ client: clientKey(req), ...body }));
  } catch (err) {
    return failure(err);
  }
}
