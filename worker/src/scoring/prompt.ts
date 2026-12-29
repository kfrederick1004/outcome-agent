import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The fit-score prompt in use. Bump by adding a new file in worker/prompts/, never by editing an old one. */
export const FIT_SCORE_PROMPT = "fit-score.v1";

export type Prompt = { version: string; template: string };

export function loadPrompt(version = FIT_SCORE_PROMPT): Prompt {
  const file = fileURLToPath(new URL(`../../prompts/${version}.md`, import.meta.url));
  return { version, template: readFileSync(file, "utf8") };
}

export type ProfileForScoring = {
  facts: { key: string; kind: string; content: string }[];
  resumes: { label: string; notes: string | null; isDefault: boolean }[];
};

export function renderSystemPrompt(prompt: Prompt, profile: ProfileForScoring): string {
  const facts = profile.facts.map((f) => `- [${f.key}] (${f.kind}) ${oneLine(f.content)}`).join("\n");
  const resumes = profile.resumes.length
    ? profile.resumes
        .map((r) => `- ${r.label}${r.isDefault ? " (default)" : ""}${r.notes ? `: ${oneLine(r.notes)}` : ""}`)
        .join("\n")
    : "(none listed)";
  return prompt.template.replace("{{profile_facts}}", facts).replace("{{resume_versions}}", resumes);
}

/** Changes whenever a fact or resume version changes, so stale scores can be found later. */
export function profileHash(profile: ProfileForScoring): string {
  const facts = [...profile.facts]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((f) => [f.key, f.kind, f.content]);
  const resumes = [...profile.resumes]
    .sort((a, b) => a.label.localeCompare(b.label))
    .map((r) => [r.label, r.notes, r.isDefault]);
  return createHash("sha256").update(JSON.stringify({ facts, resumes })).digest("hex");
}

export type PostingForScoring = {
  title: string;
  company: string;
  location: string | null;
  descriptionText: string;
};

export function renderPosting(p: PostingForScoring): string {
  return [
    "<posting>",
    `Title: ${p.title}`,
    `Company: ${p.company}`,
    `Location: ${p.location ?? "not stated"}`,
    "",
    p.descriptionText,
    "</posting>",
  ].join("\n");
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
