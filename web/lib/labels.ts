import type { ApplicationStatus, ReplyKind } from "@outcome/db";

export const REPLY_LABEL: Record<ReplyKind, string> = {
  interview: "Interview request",
  question: "Question",
  rejection: "Rejection",
  acknowledgment: "Received",
  other: "Email",
};

export const STATUS_LABEL: Record<ApplicationStatus, string> = {
  opened: "Started",
  applied: "Applied",
  interviewing: "Interviewing",
  rejected: "Closed",
};
