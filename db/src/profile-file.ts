import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";
import { PROFILE_FACT_KINDS, SOURCE_TYPES } from "./schema";

const slug = z
  .string()
  .regex(/^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/, "use lowercase letters, digits and - _ . (for example role-acme-2022)");

export const ProfileFileSchema = z.strictObject({
  facts: z
    .array(
      z.strictObject({
        key: slug,
        kind: z.enum(PROFILE_FACT_KINDS),
        content: z.string().trim().min(1),
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .min(1, "add at least one fact"),
  resume_versions: z
    .array(
      z.strictObject({
        label: slug,
        file: z.string().optional(),
        notes: z.string().optional(),
        default: z.boolean().optional(),
      }),
    )
    .default([]),
}).superRefine((profile, ctx) => {
  const dupes = (values: string[]) => values.filter((v, i) => values.indexOf(v) !== i);
  for (const key of new Set(dupes(profile.facts.map((f) => f.key)))) {
    ctx.addIssue({ code: "custom", path: ["facts"], message: `duplicate fact key "${key}"` });
  }
  for (const label of new Set(dupes(profile.resume_versions.map((r) => r.label)))) {
    ctx.addIssue({ code: "custom", path: ["resume_versions"], message: `duplicate resume label "${label}"` });
  }
  if (profile.resume_versions.filter((r) => r.default).length > 1) {
    ctx.addIssue({ code: "custom", path: ["resume_versions"], message: "only one resume version can be default" });
  }
});
export type ProfileFile = z.infer<typeof ProfileFileSchema>;

export const SourcesFileSchema = z.strictObject({
  sources: z.array(
    z.strictObject({
      type: z.enum(SOURCE_TYPES),
      name: slug,
      board_token: z.string().min(1),
      enabled: z.boolean().default(true),
    }),
  ),
});
export type SourcesFile = z.infer<typeof SourcesFileSchema>;

export class FileValidationError extends Error {
  constructor(file: string, issues: string[]) {
    super(`${file} is not valid:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    this.name = "FileValidationError";
  }
}

export function parseYamlFile<T>(file: string, text: string, schema: z.ZodType<T>): T {
  let data: unknown;
  try {
    data = parse(text);
  } catch (err) {
    throw new FileValidationError(file, [`YAML syntax: ${(err as Error).message}`]);
  }
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new FileValidationError(
      file,
      result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    );
  }
  return result.data;
}

export function readProfileFile(file: string): ProfileFile {
  return parseYamlFile(file, readFileSync(file, "utf8"), ProfileFileSchema);
}

export function readSourcesFile(file: string): SourcesFile {
  return parseYamlFile(file, readFileSync(file, "utf8"), SourcesFileSchema);
}
