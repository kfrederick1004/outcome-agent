/**
 * pnpm run init: builds your profile from your resume and a few questions, then writes
 * profile.json (the portable profile) and profile.yaml (what the daily worker reads). Both are
 * gitignored. Uses Claude to read the resume if you have credentials; a basic reader otherwise.
 *
 *   pnpm run init                       # interactive
 *   pnpm run init --resume resume.txt   # start from a text file
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  anthropicCaller,
  ClaudeCallError,
  parseProfile,
  profileFromResume,
  profileFromResumeText,
  REMOTE_PREFERENCES,
  toProfileFile,
  type Profile,
} from "@outcome/core";
import { stringify } from "yaml";
import { loadSettings } from "../src/settings";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const { values } = parseArgs({ options: { resume: { type: "string" }, yes: { type: "boolean", default: false } } });
const rl = createInterface({ input: process.stdin, output: process.stdout });

async function ask(question: string, fallback = ""): Promise<string> {
  if (values.yes) return fallback;
  const answer = (await rl.question(`${question}${fallback ? ` [${fallback}]` : ""}: `)).trim();
  return answer || fallback;
}

async function readResume(): Promise<string> {
  const path = values.resume ?? (await ask("Path to your resume as plain text (.txt or .md), or press Enter to paste it"));
  // pnpm runs this in worker/; resolve a relative path from where the command was typed.
  if (path) return readFileSync(resolvePath(process.env.INIT_CWD ?? process.cwd(), path), "utf8");
  console.log("Paste your resume, then type END on a line of its own:");
  const lines: string[] = [];
  for await (const line of rl) {
    if (line.trim() === "END") break;
    lines.push(line);
  }
  return lines.join("\n");
}

const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

async function main() {
  console.log("Outcome Agent setup: your profile stays on this machine, in gitignored files.\n");
  const resume = await readResume();
  const settings = loadSettings();
  let profile: Profile;
  const hasKey = Boolean(process.env.ANTHROPIC_API_KEY);
  const useClaude = (await ask(`Read it with Claude (${settings.models.resume}, about a cent)? y/n`, hasKey ? "y" : "n")).toLowerCase().startsWith("y");
  try {
    profile = useClaude
      ? await profileFromResume(resume, anthropicCaller(), { model: settings.models.resume, maxTokens: settings.demo.maxOutputTokens.resume })
      : profileFromResumeText(resume);
  } catch (err) {
    if (!(err instanceof ClaudeCallError)) throw err;
    console.log(`${err.message} Using the basic reader instead.`);
    profile = profileFromResumeText(resume);
  }
  console.log(`\nRead ${profile.experience.length} jobs and ${profile.skills.length} skills for ${profile.name}.\n`);

  const name = await ask("Your name", profile.name);
  const roles = list(await ask("Roles to search for (comma-separated)", profile.targetRoles.join(", ")));
  const cities = list(await ask("Cities you'd work from in person (comma-separated, or blank)", profile.locations.preferred.join(", ")));
  let remote = await ask(`Remote work: ${REMOTE_PREFERENCES.join(" / ")}`, profile.locations.remote);
  if (!(REMOTE_PREFERENCES as readonly string[]).includes(remote)) remote = "open";
  const types = list(await ask("Job types: full_time, contract, part_time (comma-separated)", profile.employmentTypes.join(", ")));
  const annual = Number(await ask("Lowest base salary you'd take, in USD a year (blank to skip)", String(profile.salaryFloor.annualUsd ?? "")));
  const hourly = Number(await ask("Lowest contract rate, in USD an hour (blank to skip)", String(profile.salaryFloor.hourlyUsd ?? "")));
  const email = await ask("Email (for application forms only; never sent to Claude)", profile.contact.email ?? "");

  const final = parseProfile({
    ...profile,
    name,
    targetRoles: roles.length ? roles : profile.targetRoles,
    locations: { preferred: cities, remote },
    employmentTypes: types.length ? types : profile.employmentTypes,
    salaryFloor: { ...(annual > 0 ? { annualUsd: Math.round(annual) } : {}), ...(hourly > 0 ? { hourlyUsd: hourly } : {}) },
    contact: { ...profile.contact, ...(email ? { email } : {}) },
  });

  const yamlPath = `${ROOT}profile.yaml`;
  if (existsSync(yamlPath) && !(await ask("profile.yaml exists. Replace it? y/n", "n")).toLowerCase().startsWith("y")) {
    writeFileSync(`${ROOT}profile.json`, `${JSON.stringify(final, null, 2)}\n`);
    console.log("Kept profile.yaml. Wrote profile.json only.");
    return;
  }
  writeFileSync(`${ROOT}profile.json`, `${JSON.stringify(final, null, 2)}\n`);
  writeFileSync(
    yamlPath,
    `# Written by pnpm run init from profile.json. Edit either; re-run init to regenerate.\n${stringify(toProfileFile(final))}`,
  );
  console.log("\nWrote profile.json and profile.yaml (both gitignored).");
  console.log("Next: docker compose up -d && pnpm db:migrate && pnpm db:seed && pnpm worker:run");
}

main()
  .catch((err) => {
    console.error((err as Error).message);
    process.exitCode = 1;
  })
  .finally(() => rl.close());
