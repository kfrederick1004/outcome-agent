import { existsSync } from "node:fs";
import path from "node:path";
import { createDb, loadRootEnv, repoRoot } from "./client";
import { FileValidationError, readProfileFile, readSourcesFile } from "./profile-file";
import { seed } from "./seed";

loadRootEnv();
const root = repoRoot();
const profilePath = path.resolve(root, process.env.PROFILE_PATH ?? "profile.yaml");
const sourcesPath = path.resolve(root, process.env.SOURCES_PATH ?? "sources.yaml");

if (!existsSync(profilePath)) {
  console.error(`No profile found at ${profilePath}.\nCopy profile.example.yaml to profile.yaml and fill it in.`);
  process.exit(1);
}

try {
  const profile = readProfileFile(profilePath);
  const sourceFile = existsSync(sourcesPath) ? readSourcesFile(sourcesPath) : undefined;
  const { db, close } = createDb();
  try {
    const r = await seed(db, profile, sourceFile);
    console.log(
      `Seeded ${r.facts} facts (${r.factsRemoved} removed), ${r.resumeVersions} resume versions, ${r.sources} sources.`,
    );
  } finally {
    await close();
  }
} catch (err) {
  if (err instanceof FileValidationError) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}
