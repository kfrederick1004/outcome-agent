"use client";

import { useState, useTransition } from "react";
import { addContactAction } from "./actions";

export function AddContact({ postingId }: { postingId: number }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <form
      className="add-contact"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          const r = await addContactAction(postingId, { name: name.trim() || null, email });
          setError(r.ok ? null : (r.error ?? "Couldn't add that"));
          if (r.ok) {
            setName("");
            setEmail("");
          }
        });
      }}
    >
      <input placeholder="Name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
      <input type="email" required placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
      <button type="submit" className="button" disabled={pending}>
        Add contact
      </button>
      {error && <span className="error"> {error}</span>}
    </form>
  );
}
