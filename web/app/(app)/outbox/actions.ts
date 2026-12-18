"use server";

import {
  createGmailDraftSender,
  discardDraft,
  loadRootEnv,
  markDraftSent,
  readGmailEnv,
  sendDraft,
  updateDraft,
} from "@outcome/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "../../../lib/db";

// Server actions answer any POST to this app, which only listens on 127.0.0.1 (see package.json).
const Id = z.coerce.number().int().positive();
const Edit = z.object({
  toEmail: z.string().max(320).nullable(),
  subject: z.string().trim().min(1, "Add a subject").max(300),
  body: z.string().trim().min(1, "The email is empty").max(20_000),
});
export type DraftEdit = z.infer<typeof Edit>;
export type ActionResult = { ok: true } | { ok: false; error: string };

async function run(fn: () => Promise<void>): Promise<ActionResult> {
  try {
    await fn();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof z.ZodError ? err.issues[0]!.message : (err as Error).message };
  } finally {
    revalidatePath("/", "layout");
  }
}

export async function saveDraft(id: number, edit: DraftEdit): Promise<ActionResult> {
  return run(() => updateDraft(getDb(), Id.parse(id), Edit.parse(edit)));
}

/** You clicked Send on this one draft: save your edits, then send it through your Gmail. */
export async function sendNow(id: number, edit: DraftEdit): Promise<ActionResult> {
  return run(async () => {
    const draftId = Id.parse(id);
    await updateDraft(getDb(), draftId, Edit.parse(edit));
    loadRootEnv();
    const gmail = readGmailEnv(process.env);
    if (!gmail.ok) throw new Error("Gmail isn't set up yet (docs/gmail-setup.md). Use Open in Gmail instead.");
    await sendDraft(getDb(), draftId, createGmailDraftSender(gmail.value));
  });
}

/** You sent it yourself from the Gmail compose window. */
export async function sentManually(id: number, edit: DraftEdit): Promise<ActionResult> {
  return run(async () => {
    const draftId = Id.parse(id);
    await updateDraft(getDb(), draftId, Edit.parse(edit));
    await markDraftSent(getDb(), draftId);
  });
}

export async function discard(id: number): Promise<ActionResult> {
  return run(() => discardDraft(getDb(), Id.parse(id)));
}
