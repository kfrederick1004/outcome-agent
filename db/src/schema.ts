import {
  boolean,
  type AnyPgColumn,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

/** Kinds of profile fact. Claude cites facts by `key`. */
export const PROFILE_FACT_KINDS = [
  "summary",
  "role",
  "skill",
  "achievement",
  "education",
  "preference",
] as const;
export type ProfileFactKind = (typeof PROFILE_FACT_KINDS)[number];

export const profileFacts = pgTable("profile_facts", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),
  kind: text("kind").$type<ProfileFactKind>().notNull(),
  content: text("content").notNull(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const resumeVersions = pgTable("resume_versions", {
  id: serial("id").primaryKey(),
  label: text("label").notNull().unique(),
  filePath: text("file_path"),
  notes: text("notes"),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const SOURCE_TYPES = ["greenhouse", "ashby", "lever", "hn_whos_hiring", "remotive", "remoteok", "himalayas", "jobicy"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];
export const SOURCE_ORIGINS = ["config", "yc"] as const;
export type SourceOrigin = (typeof SOURCE_ORIGINS)[number];

export const sources = pgTable(
  "sources",
  {
    id: serial("id").primaryKey(),
    type: text("type").$type<SourceType>().notNull(),
    name: text("name").notNull(),
    config: jsonb("config").$type<Record<string, unknown>>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    /** "config": from sources.yaml. "yc": found by YC discovery and added automatically. */
    origin: text("origin").$type<SourceOrigin>().notNull().default("config"),
    lastFetchedAt: timestamp("last_fetched_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [unique("sources_type_name_unique").on(t.type, t.name)],
);

export const postings = pgTable(
  "postings",
  {
    id: serial("id").primaryKey(),
    sourceId: integer("source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    url: text("url").notNull(),
    /** The application form itself when the board gives one (Ashby, Lever); otherwise null and `url` is used. */
    applyUrl: text("apply_url"),
    title: text("title").notNull(),
    company: text("company").notNull(),
    location: text("location"),
    descriptionText: text("description_text").notNull(),
    /** sha256 of normalized company + title + description; location is excluded on purpose. */
    contentHash: text("content_hash").notNull(),
    /** Set when another posting already has the same content hash. Duplicates are not scored. */
    duplicateOfId: integer("duplicate_of_id").references((): AnyPgColumn => postings.id, {
      onDelete: "set null",
    }),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
    firstPublishedAt: timestamp("first_published_at", { withTimezone: true }),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    contentChangedAt: timestamp("content_changed_at", { withTimezone: true }),
    raw: jsonb("raw").notNull(),
  },
  (t) => [
    unique("postings_source_external_unique").on(t.sourceId, t.externalId),
    index("postings_content_hash_idx").on(t.contentHash),
    index("postings_first_seen_idx").on(t.firstSeenAt),
  ],
);

export const RUN_STATUSES = ["running", "succeeded", "partial", "failed"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** Claude token usage and cost, recorded on every row that made a Claude call. */
const claudeUsage = () => ({
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  cacheReadInputTokens: integer("cache_read_input_tokens").notNull().default(0),
  cacheCreationInputTokens: integer("cache_creation_input_tokens").notNull().default(0),
  /** null when the model has no price entry. */
  costUsd: numeric("cost_usd", { precision: 12, scale: 6, mode: "number" }),
});

export const runs = pgTable("runs", {
  id: serial("id").primaryKey(),
  status: text("status").$type<RunStatus>().notNull().default("running"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  stats: jsonb("stats").$type<Record<string, unknown>>().notNull().default({}),
  error: text("error"),
  /** Totals across every Claude call in the run, including calls that failed validation. */
  ...claudeUsage(),
});

export const scores = pgTable(
  "scores",
  {
    id: serial("id").primaryKey(),
    postingId: integer("posting_id")
      .notNull()
      .references(() => postings.id, { onDelete: "cascade" }),
    runId: integer("run_id").references(() => runs.id, { onDelete: "set null" }),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    /** sha256 of the profile facts and resume labels the score was based on. */
    profileHash: text("profile_hash").notNull(),
    overall: integer("overall").notNull(),
    subScores: jsonb("sub_scores").$type<SubScores>().notNull(),
    reasons: jsonb("reasons").$type<ScoreReason[]>().notNull(),
    /** Reasons Claude gave whose citations did not check out. Kept for review, never shown as fact. */
    rejectedReasons: jsonb("rejected_reasons").$type<RejectedReason[]>().notNull().default([]),
    employmentType: text("employment_type").notNull(),
    recommendedResumeVersionId: integer("recommended_resume_version_id").references(
      () => resumeVersions.id,
      { onDelete: "set null" },
    ),
    summary: text("summary").notNull(),
    ...claudeUsage(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("scores_posting_prompt_profile_unique").on(t.postingId, t.promptVersion, t.profileHash),
  ],
);

/** Scores whose model starts with this came from the free local ranker, not Claude. */
export const LOCAL_MODEL_PREFIX = "local:";

export const SUB_SCORE_KEYS = ["skills", "seniority", "domain", "location", "pay"] as const;
export type SubScoreKey = (typeof SUB_SCORE_KEYS)[number];
/** 0–100 each; `null` means the posting gives nothing to judge it on (for example, no pay listed). */
export type SubScores = Record<SubScoreKey, number | null>;

export type ScoreReason = {
  polarity: "strength" | "gap";
  dimension: SubScoreKey;
  claim: string;
  /** Verbatim line from the posting. */
  postingQuote: string;
  /** Profile fact keys the claim relies on. */
  factKeys: string[];
};

export type RejectedReason = ScoreReason & { problems: string[] };

export const DIGEST_STATUSES = ["sent", "failed"] as const;
export type DigestStatus = (typeof DIGEST_STATUSES)[number];

/**
 * One morning digest email to yourself. `postingIds` lists the matches it included, so the
 * next digest only carries postings you haven't been sent. Failed sends don't count as sent.
 */
export const digests = pgTable("digests", {
  id: serial("id").primaryKey(),
  runId: integer("run_id").references(() => runs.id, { onDelete: "set null" }),
  status: text("status").$type<DigestStatus>().notNull(),
  recipient: text("recipient").notNull(),
  subject: text("subject").notNull(),
  threshold: integer("threshold").notNull(),
  postingIds: jsonb("posting_ids").$type<number[]>().notNull().default([]),
  gmailMessageId: text("gmail_message_id"),
  error: text("error"),
  createdAt: createdAt(),
});

export const DISCOVERY_OUTCOMES = ["found", "none", "error"] as const;
export type DiscoveryOutcome = (typeof DISCOVERY_OUTCOMES)[number];

/**
 * One check of one company for a public job board (YC discovery). "found" links the source it
 * added or matched; "none" and "error" are retried later. One row per company, updated in place.
 */
export const discoveryChecks = pgTable(
  "discovery_checks",
  {
    id: serial("id").primaryKey(),
    origin: text("origin").$type<SourceOrigin>().notNull(),
    key: text("key").notNull(),
    company: text("company").notNull(),
    outcome: text("outcome").$type<DiscoveryOutcome>().notNull(),
    sourceId: integer("source_id").references(() => sources.id, { onDelete: "set null" }),
    detail: text("detail"),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("discovery_checks_origin_key_unique").on(t.origin, t.key)],
);

/**
 * Small key/value settings written by `pnpm db:seed`, kept out of profile_facts so they never
 * reach ranking or Claude prompts. "applicant" holds your contact details for application forms.
 */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<Record<string, unknown>>().notNull(),
  updatedAt: updatedAt(),
});

/**
 * Where you are with each posting. "opened": you opened its application form from the app.
 * "applied": you said you submitted it. "interviewing" and "rejected": set by the inbox watcher
 * from a reply (or by you, from the Pipeline page).
 */
export const APPLICATION_STATUSES = ["opened", "applied", "interviewing", "rejected"] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

/** One question from the application packet and the answer you kept for it. */
export type PacketAnswer = { id: string; question: string; answer: string };

export const applications = pgTable("applications", {
  id: serial("id").primaryKey(),
  postingId: integer("posting_id")
    .notNull()
    .unique()
    .references(() => postings.id, { onDelete: "cascade" }),
  status: text("status").$type<ApplicationStatus>().notNull(),
  resumeVersionId: integer("resume_version_id").references(() => resumeVersions.id, { onDelete: "set null" }),
  /** The packet answers as they were when you marked it applied: a record of what you sent. */
  answers: jsonb("answers").$type<PacketAnswer[]>().notNull().default([]),
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
  appliedAt: timestamp("applied_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const EVENT_KINDS = [
  "application_opened",
  "application_submitted",
  "application_unsubmitted",
  "draft_created",
  "draft_sent",
  "draft_discarded",
  "reply_received",
  "status_changed",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** What happened to an application, in order. The inbox watcher (milestone 4) adds replies here. */
export const events = pgTable(
  "events",
  {
    id: serial("id").primaryKey(),
    applicationId: integer("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    kind: text("kind").$type<EventKind>().notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("events_application_idx").on(t.applicationId)],
);

export const CONTACT_SOURCES = ["posting", "manual"] as const;
export type ContactSource = (typeof CONTACT_SOURCES)[number];

/**
 * People to write to about a posting: only those named on the posting itself (an email or a named
 * hiring contact) or added by you. Never scraped from LinkedIn (see CLAUDE.md).
 */
export const contacts = pgTable(
  "contacts",
  {
    id: serial("id").primaryKey(),
    postingId: integer("posting_id")
      .notNull()
      .references(() => postings.id, { onDelete: "cascade" }),
    name: text("name"),
    email: text("email"),
    /** "Hiring manager", "Recruiting", or the posting line it came from. */
    note: text("note"),
    source: text("source").$type<ContactSource>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique("contacts_posting_email_unique").on(t.postingId, t.email)],
);

/** "reply": an answer to an email the inbox watcher found; its sequence is the inbox message id. */
export const DRAFT_KINDS = ["outreach", "follow_up", "reply"] as const;
export type DraftKind = (typeof DRAFT_KINDS)[number];
/** "draft": waiting in your Outbox. "sent": you clicked Send (or said you sent it yourself). */
export const DRAFT_STATUSES = ["draft", "sent", "discarded"] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

/**
 * Emails the agent drafted for you. Nothing here is sent unless you click Send on it in the
 * Outbox; a draft due later (a follow-up) only appears there once `dueAt` has passed.
 */
export const outreachDrafts = pgTable(
  "outreach_drafts",
  {
    id: serial("id").primaryKey(),
    applicationId: integer("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    kind: text("kind").$type<DraftKind>().notNull(),
    /** 1 for the first follow-up, 2 for the second; 0 for outreach. */
    sequence: integer("sequence").notNull().default(0),
    toEmail: text("to_email"),
    toName: text("to_name"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    status: text("status").$type<DraftStatus>().notNull().default("draft"),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull().defaultNow(),
    /** Which writer produced it: "template.v1" now, a Claude model and prompt version later. */
    writer: text("writer").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    /** "gmail" when sent from the app, "manual" when you sent it yourself and said so. */
    sentVia: text("sent_via"),
    gmailMessageId: text("gmail_message_id"),
    /** For a reply: set when drafted, so it is sent in the thread it answers. Else set when sent. */
    gmailThreadId: text("gmail_thread_id"),
    /** For a reply: the Message-ID header of the email it answers. */
    inReplyTo: text("in_reply_to"),
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("outreach_drafts_application_kind_seq_unique").on(t.applicationId, t.kind, t.sequence)],
);

export const REPLY_KINDS = ["interview", "question", "rejection", "acknowledgment", "other"] as const;
export type ReplyKind = (typeof REPLY_KINDS)[number];

/**
 * Emails in your inbox about an application, found by the inbox watcher. Only mail it could tie
 * to one of your applications is stored; everything else in your inbox is left unread by the app.
 */
export const inboxMessages = pgTable(
  "inbox_messages",
  {
    id: serial("id").primaryKey(),
    applicationId: integer("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    gmailMessageId: text("gmail_message_id").notNull().unique(),
    gmailThreadId: text("gmail_thread_id").notNull(),
    /** The Message-ID header, so a reply can say which email it answers. */
    messageIdHeader: text("message_id_header"),
    fromEmail: text("from_email").notNull(),
    fromName: text("from_name"),
    subject: text("subject").notNull(),
    /** The new text of the email, without the quoted conversation below it (at most 4,000 characters). */
    text: text("text").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    kind: text("kind").$type<ReplyKind>().notNull(),
    /** How it was tied to the application: thread, sender, domain or company. */
    matchedBy: text("matched_by").notNull(),
    /** Which classifier sorted it: "rules.v1" now, a Claude model and prompt version later. */
    classifier: text("classifier").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("inbox_messages_application_idx").on(t.applicationId)],
);
