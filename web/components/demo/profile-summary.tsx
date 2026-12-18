"use client";

import type { Profile } from "@outcome/core";

export function ProfileSummary({ profile, sample, onChange }: { profile: Profile; sample?: string; onChange: () => void }) {
  const latest = profile.experience[0];
  return (
    <div className="card profile-summary" data-testid="profile-summary">
      <div>
        <span className="tag">{sample ?? "From your resume"}</span>
        <strong>{profile.name}</strong>
        <p className="muted">{profile.headline}</p>
        <p className="small">
          <b>Looking for:</b> {profile.targetRoles.join(", ")}
          {latest && (
            <>
              {" "}
              · <b>Latest:</b> {latest.title} at {latest.company}
            </>
          )}
        </p>
        <p className="chips">
          {profile.skills.slice(0, 12).map((s) => (
            <span key={s} className="chip">
              {s}
            </span>
          ))}
        </p>
      </div>
      <button type="button" className="button ghost" onClick={onChange} data-testid="change-profile">
        Change
      </button>
    </div>
  );
}
