import { describe, expect, it } from "vitest";
import { JobInputError, resolveSettings } from "../src/index";
import { guardedFetch, isPrivateAddress } from "../src/server";

describe("isPrivateAddress", () => {
  it("flags loopback, private and link-local ranges", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "::1", "fd00::1", "::ffff:10.0.0.1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });
});

describe("guardedFetch", () => {
  it("refuses private hosts and redirects into them, without fetching", async () => {
    const seen: string[] = [];
    const base = async (url: string) => {
      seen.push(url);
      return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/admin" } });
    };
    const f = guardedFetch(base);
    await expect(f("http://localhost/x")).rejects.toThrow(JobInputError);
    await expect(f("http://169.254.169.254/latest/meta-data")).rejects.toThrow(JobInputError);
    await expect(f("https://8.8.8.8/start")).rejects.toThrow(JobInputError);
    expect(seen).toEqual(["https://8.8.8.8/start"]);
  });
});

describe("settings", () => {
  it("applies defaults and environment overrides", () => {
    const s = resolveSettings({}, { MATCH_MODEL: "claude-sonnet-5-5", DEMO_LIVE_PER_HOUR: "3" });
    expect(s.models).toEqual({ matching: "claude-sonnet-5-5", drafting: "claude-opus-5-5", resume: "claude-haiku-5-5" });
    expect(s.demo.liveRequestsPerHour).toBe(3);
    expect(s.schedule).toEqual({ hour: 6, minute: 0 });
  });

  it("rejects unknown keys", () => {
    expect(() => resolveSettings({ modles: {} })).toThrow();
  });
});
