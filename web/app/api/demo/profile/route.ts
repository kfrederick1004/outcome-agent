import { NextResponse } from "next/server";
import { z } from "zod";
import { clientKey, failure, getDemo, readBody } from "../../../../lib/demo";

const Body = z.strictObject({ text: z.string().min(1).max(20_000) });

/** Turns a pasted resume into a profile. The resume isn't stored; the profile goes back to the browser. */
export async function POST(req: Request) {
  const body = await readBody(req, Body);
  if (body instanceof NextResponse) return body;
  try {
    return NextResponse.json(await getDemo().resumeToProfile({ client: clientKey(req), text: body.text }));
  } catch (err) {
    return failure(err);
  }
}
