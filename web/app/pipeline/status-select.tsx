"use client";

import { useState, useTransition } from "react";
import { changeStatus } from "./actions";

export function StatusSelect({ applicationId, status, options }: { applicationId: number; status: string; options: { value: string; label: string }[] }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <>
      <select
        value={status}
        disabled={pending}
        aria-label="Stage"
        onChange={(e) => {
          const next = e.target.value;
          startTransition(async () => {
            const r = await changeStatus(applicationId, next);
            setError(r.ok ? null : r.error);
          });
        }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {error && <span className="error small"> {error}</span>}
    </>
  );
}
