"use server";

import { APPLICATION_STATUSES, setApplicationStatus } from "@outcome/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "../../../lib/db";

const Input = z.object({ applicationId: z.number().int().positive(), status: z.enum(APPLICATION_STATUSES) });

/** You moved an application yourself (the watcher missed an email, or you heard by phone). */
export async function changeStatus(applicationId: number, status: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const input = Input.safeParse({ applicationId, status });
  if (!input.success) return { ok: false, error: "That isn't a stage." };
  try {
    await setApplicationStatus(getDb(), input.data.applicationId, input.data.status, { by: "you" });
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
