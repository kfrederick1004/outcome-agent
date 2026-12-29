"use client";

import type { Draft, JobPosting, MatchResult, Profile } from "@outcome/core";
import { useCallback, useEffect, useState } from "react";

/** One visitor's demo state. It lives only in this browser (localStorage): no account, no server copy. */
export type Decision = { status: "approved" | "rejected"; job: JobPosting; match: MatchResult; draft?: Draft; decidedAt: string };
export type DemoState = {
  profileId?: string;
  profile?: Profile;
  decisions: Record<string, Decision>;
};

const KEY = "outcome-demo-v1";
const EVENT = "outcome-demo-change";

function read(): DemoState {
  if (typeof window === "undefined") return { decisions: {} };
  try {
    const parsed = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as DemoState | null;
    return parsed && typeof parsed === "object" && parsed.decisions ? parsed : { decisions: {} };
  } catch {
    return { decisions: {} };
  }
}

function write(state: DemoState) {
  window.localStorage.setItem(KEY, JSON.stringify(state));
  window.dispatchEvent(new Event(EVENT));
}

export function useDemoState() {
  const [state, setState] = useState<DemoState>({ decisions: {} });
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const sync = () => setState(read());
    sync();
    setReady(true);
    window.addEventListener(EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const update = useCallback((fn: (s: DemoState) => DemoState) => write(fn(read())), []);
  return { state, ready, update };
}
