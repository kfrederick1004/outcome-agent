"use client";

import Link from "next/link";
import { useDemoState } from "../../lib/demo-store";

export function TrackerLink() {
  const { state } = useDemoState();
  const approved = Object.values(state.decisions).filter((d) => d.status === "approved").length;
  return (
    <Link href="/demo/tracker" data-testid="nav-tracker">
      Tracker{approved > 0 && <span className="pill">{approved}</span>}
    </Link>
  );
}
