"use server";

import { markApplied, recordOpened, unmarkApplied, type PacketAnswer } from "@outcome/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "../../../lib/db";

// Server actions answer any POST to this app, which only listens on 127.0.0.1 (see package.json).
// Inputs are still validated: they come from the browser.
const Id = z.coerce.number().int().positive();
const ResumeId = z.coerce.number().int().positive().nullable();
const Answers = z.array(z.object({ id: z.string().max(300), question: z.string().max(500), answer: z.string().max(20_000) })).max(50);

export async function openedApplication(postingId: number, resumeVersionId: number | null): Promise<void> {
  await recordOpened(getDb(), Id.parse(postingId), ResumeId.parse(resumeVersionId));
  revalidatePath(`/match/${postingId}`);
  revalidatePath("/");
}

export async function submittedApplication(
  postingId: number,
  resumeVersionId: number | null,
  answers: PacketAnswer[],
): Promise<void> {
  await markApplied(getDb(), Id.parse(postingId), { resumeVersionId: ResumeId.parse(resumeVersionId), answers: Answers.parse(answers) });
  revalidatePath(`/match/${postingId}`);
  revalidatePath("/");
}

export async function undoSubmitted(postingId: number): Promise<void> {
  await unmarkApplied(getDb(), Id.parse(postingId));
  revalidatePath(`/match/${postingId}`);
  revalidatePath("/");
}
