import { JobInputError, JobPostingSchema, PastedJobSource, ProfileSchema, SAMPLE_JOBS } from "@outcome/core";
import { guardedFetch } from "@outcome/core/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { clientKey, failure, getDemo, readBody } from "../../../../lib/demo";

const Body = z.strictObject({
  profileId: z.string().max(64).optional(),
  profile: ProfileSchema,
  jobs: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("sample") }),
    z.strictObject({ kind: z.literal("pasted"), url: z.string().max(2000).optional(), text: z.string().max(20_000).optional() }),
  ]),
});

export async function POST(req: Request) {
  const body = await readBody(req, Body);
  if (body instanceof NextResponse) return body;
  try {
    const jobs =
      body.jobs.kind === "sample" ? SAMPLE_JOBS : await new PastedJobSource({ url: body.jobs.url, text: body.jobs.text }, guardedFetch()).fetchJobs();
    if (jobs.length === 0) throw new JobInputError("No postings to match.");
    const result = await getDemo().matchJobs({ client: clientKey(req), profileId: body.profileId, profile: body.profile, jobs: jobs.map((j) => JobPostingSchema.parse(j)) });
    return NextResponse.json(result);
  } catch (err) {
    return failure(err);
  }
}
