"use server";

import { addContact, draftOutreach, markApplied, recordOpened, unmarkApplied, type PacketAnswer } from "@outcome/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "../../../../lib/db";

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
  const id = Id.parse(postingId);
  await markApplied(getDb(), id, { resumeVersionId: ResumeId.parse(resumeVersionId), answers: Answers.parse(answers) });
  // The agent's next step: an outreach draft for your Outbox. Nothing is sent.
  await draftOutreach(getDb(), id);
  revalidatePath("/", "layout");
}

export async function undoSubmitted(postingId: number): Promise<void> {
  await unmarkApplied(getDb(), Id.parse(postingId));
  revalidatePath(`/match/${postingId}`);
  revalidatePath("/");
}

const Contact = z.object({ name: z.string().max(200).nullable(), email: z.string().max(320) });

export async function addContactAction(postingId: number, contact: { name: string | null; email: string }): Promise<{ ok: boolean; error?: string }> {
  try {
    const c = Contact.parse(contact);
    await addContact(getDb(), Id.parse(postingId), c);
    revalidatePath(`/match/${postingId}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
