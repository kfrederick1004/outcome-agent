import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "./client";
import {
  APPLICANT_SETTINGS_KEY,
  ApplicantSchema,
  PREFERENCES_FACT_KEY,
  PreferencesSchema,
  type Applicant,
  type Preferences,
} from "./profile-file";
import {
  LOCAL_MODEL_PREFIX,
  applications,
  events,
  postings,
  profileFacts,
  resumeVersions,
  scores,
  settings,
  sources,
  type PacketAnswer,
  type SourceType,
} from "./schema";

/**
 * The apply flow. The app never submits anything: it opens the company's own application form
 * and gives you a packet (resume, contact details, drafted answers) to copy from. You submit,
 * then mark it applied here.
 */

export type MatchDetail = {
  posting: {
    id: number;
    title: string;
    company: string;
    location: string | null;
    url: string;
    /** Where the Apply button goes: the form itself when known, else the posting. */
    applyUrl: string;
    sourceType: SourceType;
    firstSeenAt: Date;
    descriptionText: string;
  };
  score: typeof scores.$inferSelect | null;
  resume: { id: number; label: string; filePath: string | null } | null;
  /** Content of every profile fact, by key, for the facts the score cites. */
  facts: Map<string, { kind: string; content: string }>;
  preferences: Preferences | null;
  applicant: Applicant | null;
  application: typeof applications.$inferSelect | null;
};

export async function getMatch(db: Db, postingId: number): Promise<MatchDetail | null> {
  const [row] = await db
    .select({ posting: postings, sourceType: sources.type })
    .from(postings)
    .innerJoin(sources, eq(postings.sourceId, sources.id))
    .where(eq(postings.id, postingId));
  if (!row) return null;

  // Newest Claude score if there is one, else the newest local rank (as on Today).
  const scoreRows = await db.select().from(scores).where(eq(scores.postingId, postingId)).orderBy(desc(scores.createdAt));
  const score = scoreRows.find((s) => !s.model.startsWith(LOCAL_MODEL_PREFIX)) ?? scoreRows[0] ?? null;

  const resumeRows = await db.select().from(resumeVersions).orderBy(desc(resumeVersions.isDefault), asc(resumeVersions.id));
  const resumeRow =
    resumeRows.find((r) => r.id === score?.recommendedResumeVersionId) ?? resumeRows.find((r) => r.isDefault) ?? resumeRows[0];

  const factRows = await db.select().from(profileFacts);
  const prefRow = factRows.find((f) => f.key === PREFERENCES_FACT_KEY);
  const prefs = prefRow ? PreferencesSchema.safeParse(prefRow.metadata) : null;

  const [applicantRow] = await db.select().from(settings).where(eq(settings.key, APPLICANT_SETTINGS_KEY));
  const applicant = applicantRow ? ApplicantSchema.safeParse(applicantRow.value) : null;

  const [application] = await db.select().from(applications).where(eq(applications.postingId, postingId));

  const p = row.posting;
  return {
    posting: {
      id: p.id,
      title: p.title,
      company: p.company,
      location: p.location,
      url: p.url,
      applyUrl: p.applyUrl ?? p.url,
      sourceType: row.sourceType,
      firstSeenAt: p.firstSeenAt,
      descriptionText: p.descriptionText,
    },
    score,
    resume: resumeRow ? { id: resumeRow.id, label: resumeRow.label, filePath: resumeRow.filePath } : null,
    facts: new Map(factRows.map((f) => [f.key, { kind: f.kind, content: f.content }])),
    preferences: prefs?.success ? prefs.data : null,
    applicant: applicant?.success ? applicant.data : null,
    application: application ?? null,
  };
}

export type Packet = {
  contact: { label: string; value: string }[];
  answers: PacketAnswer[];
  /** applicant: fields that would fill more of the packet, as named in profile.yaml. */
  missing: string[];
};

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;

/** "x" or "x." → "x." */
export const sentence = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);
/** A posting line quoted at the end of a sentence: one period, inside the quotes. */
export const quotedEnd = (q: string) => `"${q.trim().replace(/[.,;:!?]+$/, "")}."`;

/**
 * What the posting asks for, paired with your facts that show it: from the score's strengths
 * about experience (skills, domain, seniority), not preferences like location or pay.
 */
export function evidencePairs(m: Pick<MatchDetail, "score" | "facts">): { quote: string; facts: string[] }[] {
  return (m.score?.reasons ?? [])
    .filter((r) => r.polarity === "strength" && ["skills", "domain", "seniority"].includes(r.dimension))
    .map((r) => ({
      quote: r.postingQuote,
      facts: r.factKeys.map((k) => m.facts.get(k)).filter((f) => f && f.kind !== "preference").map((f) => f!.content),
    }))
    .filter((e) => e.facts.length);
}

/** Drafts to copy into the company's form. Built from your profile and the score; nothing is sent anywhere. */
export function buildPacket(m: MatchDetail): Packet {
  const a = m.applicant;
  const { title, company } = m.posting;
  const contact = (
    [
      ["Name", a?.name],
      ["Email", a?.email],
      ["Phone", a?.phone],
      ["Location", a?.location],
      ["LinkedIn", a?.linkedin],
      ["GitHub", a?.github],
      ["Website", a?.website],
    ] as const
  )
    .filter(([, v]) => !!v)
    .map(([label, value]) => ({ label, value: value! }));

  const missing = (["name", "email", "phone", "location", "linkedin", "work_authorization", "requires_sponsorship"] as const).filter(
    (k) => a?.[k] === undefined,
  );

  const evidence = evidencePairs(m);
  const pairs = evidence.slice(0, 3);
  const experience = [...new Set(evidence.flatMap((e) => e.facts))].slice(0, 4);

  const answers: PacketAnswer[] = [];
  if (pairs.length) {
    answers.push({
      id: "why",
      question: `Why are you interested in ${company}? / Why are you a good fit?`,
      answer: [
        `The ${title} role lines up closely with work I've already done:`,
        ...pairs.map((p) => `- You're looking for ${quotedEnd(p.quote)} ${sentence(p.facts[0]!)}`),
      ].join("\n"),
    });
  }
  if (experience.length) {
    answers.push({ id: "experience", question: "Relevant experience", answer: experience.map((f) => `- ${f}`).join("\n") });
  }

  const pay = payAnswer(m);
  if (pay) answers.push({ id: "pay", question: "Salary or rate expectations", answer: pay });

  if (a?.work_authorization || a?.requires_sponsorship !== undefined) {
    answers.push({
      id: "authorization",
      question: "Are you authorized to work in the US? Will you need sponsorship?",
      answer: [
        a.work_authorization && sentence(a.work_authorization),
        a.requires_sponsorship === undefined
          ? null
          : a.requires_sponsorship
            ? "I will need visa sponsorship."
            : "I don't need visa sponsorship.",
      ]
        .filter(Boolean)
        .join(" "),
    });
  }
  if (a?.location || a?.willing_to_relocate !== undefined) {
    answers.push({
      id: "location",
      question: "Where are you located? Are you open to relocating?",
      answer: [
        a.location ? `I'm based in ${a.location}.` : null,
        a.willing_to_relocate === undefined ? null : a.willing_to_relocate ? "I'm open to relocating." : "I'm not looking to relocate.",
      ]
        .filter(Boolean)
        .join(" "),
    });
  }
  if (a?.earliest_start) answers.push({ id: "start", question: "When can you start?", answer: a.earliest_start });
  for (const [question, answer] of Object.entries(a?.answers ?? {})) {
    answers.push({ id: `saved:${question}`, question, answer });
  }

  answers.push({
    id: "cover",
    question: "Cover letter / note to the hiring team",
    answer: [
      `Hi ${company} team,`,
      "",
      `I'm applying for the ${title} role.` +
        (pairs.length
          ? ` ${pairs
              .slice(0, 2)
              .map((p) => `You're looking for ${quotedEnd(p.quote)} ${sentence(p.facts[0]!)}`)
              .join(" ")}`
          : ""),
      "",
      "I'd welcome the chance to talk about how I can help.",
      "",
      a?.name ?? "",
    ]
      .join("\n")
      .trim(),
  });

  return { contact, answers, missing };
}

function payAnswer(m: MatchDetail): string | null {
  const prefs = m.preferences;
  if (!prefs) return null;
  const contract = m.score?.employmentType === "contract";
  const payReason = m.score?.reasons.find((r) => r.dimension === "pay");
  const meetsYourFloor = (m.score?.subScores.pay ?? 0) >= 70;
  const posted = payReason && meetsYourFloor ? ` The posted range ("${payReason.postingQuote}") works for me.` : "";
  if (contract && prefs.min_hourly_usd) return `My rate is ${usd(prefs.min_hourly_usd)}/hour or more, depending on scope.${posted}`;
  if (prefs.min_base_pay_usd) {
    return `I'm looking for a base salary of ${usd(prefs.min_base_pay_usd)} or more, depending on the full package.${posted}`;
  }
  if (prefs.min_hourly_usd) return `My rate is ${usd(prefs.min_hourly_usd)}/hour or more, depending on scope.${posted}`;
  return null;
}

/** You opened the application form from the app. Doesn't change an application already marked applied. */
export async function recordOpened(db: Db, postingId: number, resumeVersionId: number | null): Promise<void> {
  await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(applications).where(eq(applications.postingId, postingId));
    const app =
      existing ??
      (await tx.insert(applications).values({ postingId, status: "opened", resumeVersionId }).returning())[0]!;
    await tx.insert(events).values({ applicationId: app.id, kind: "application_opened", detail: { resumeVersionId } });
  });
}

/** You submitted the form on the company's site. Keeps the answers as you had them. */
export async function markApplied(
  db: Db,
  postingId: number,
  opts: { resumeVersionId: number | null; answers: PacketAnswer[] },
): Promise<void> {
  await db.transaction(async (tx) => {
    const [app] = await tx
      .insert(applications)
      .values({ postingId, status: "applied", resumeVersionId: opts.resumeVersionId, answers: opts.answers, appliedAt: sql`now()` })
      .onConflictDoUpdate({
        target: applications.postingId,
        set: {
          status: "applied",
          resumeVersionId: opts.resumeVersionId,
          answers: opts.answers,
          appliedAt: sql`now()`,
          updatedAt: sql`now()`,
        },
      })
      .returning();
    await tx.insert(events).values({ applicationId: app!.id, kind: "application_submitted", detail: { resumeVersionId: opts.resumeVersionId } });
  });
}

/** Undo "applied" (clicked by mistake). The history stays in events. */
export async function unmarkApplied(db: Db, postingId: number): Promise<void> {
  await db.transaction(async (tx) => {
    const [app] = await tx
      .update(applications)
      .set({ status: "opened", appliedAt: null, updatedAt: sql`now()` })
      .where(and(eq(applications.postingId, postingId), eq(applications.status, "applied")))
      .returning();
    if (app) await tx.insert(events).values({ applicationId: app.id, kind: "application_unsubmitted" });
  });
}

/** Application status by posting, for badges on Today. */
export async function applicationStatuses(db: Db): Promise<Map<number, { status: string; appliedAt: Date | null }>> {
  const rows = await db
    .select({ postingId: applications.postingId, status: applications.status, appliedAt: applications.appliedAt })
    .from(applications);
  return new Map(rows.map((r) => [r.postingId, { status: r.status, appliedAt: r.appliedAt }]));
}

export async function getResumeVersion(db: Db, id: number) {
  const [row] = await db.select().from(resumeVersions).where(eq(resumeVersions.id, id));
  return row ?? null;
}
