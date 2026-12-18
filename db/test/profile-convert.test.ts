import { SAMPLE_PROFILES, toProfileFile } from "@outcome/core";
import { describe, expect, it } from "vitest";
import { ProfileFileSchema } from "../src/profile-file";

describe("core profile → profile.yaml", () => {
  it("produces a file the worker's loader accepts, for every sample profile", () => {
    for (const p of Object.values(SAMPLE_PROFILES)) {
      const parsed = ProfileFileSchema.safeParse(toProfileFile(p));
      expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    }
  });
});
