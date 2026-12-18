import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolveSettings, type Settings } from "@outcome/core";

export const SETTINGS_PATH = fileURLToPath(new URL("../../outcome.settings.json", import.meta.url));

/** outcome.settings.json at the repo root, with environment overrides; defaults if it's missing. */
export function loadSettings(path = SETTINGS_PATH, env: NodeJS.ProcessEnv = process.env): Settings {
  const raw = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  return resolveSettings(raw, env);
}
