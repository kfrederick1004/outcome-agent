import type { Preferences, ScoreReason, SubScoreKey, SubScores } from "@outcome/db";
import type { EmploymentType } from "../scoring/schema";
import { Bm25Index, tokenize } from "./bm25";
import { dot, meanVector, type Embedder } from "./embedder";
import {
  LEVEL_ORDER,
  chunkPosting,
  detectEmploymentType,
  detectSeniority,
  detectWorkplace,
  matchLocation,
  parsePay,
  postingLines,
  remoteRegionLock,
  requirementChunks,
  type Chunk,
} from "./extract";

/** Bump when the ranking logic or weights change, so postings get re-ranked. */
export const RANKER_VERSION = "ranker.v3";

/** Titles that name a hands-on technical role. */
const ENGINEERING_ROLE = /\b(engineer|engineering|developer|architect|programmer|sre|devops)\b/i;

/**
 * Overall = fit × logistics. Fit (can you do this work?) sets the score; logistics
 * (level, place, pay) can only lower it, so a well-paid remote job in another field
 * doesn't rise just because the logistics line up.
 */
export const WEIGHTS = {
  fit: { skills: 0.6, domain: 0.4 },
  logistics: { seniority: 0.4, location: 0.35, pay: 0.25 },
  /** With the worst logistics, fit keeps this share of its value. */
  logisticsFloor: 0.5,
} as const;

/**
 * Raw cosine similarities from the embedding model bunch up (unrelated text still
 * scores around 0.45), so they are stretched onto 0–1 between these points.
 */
/** Fitted to bge-small-en-v1.5 on 682 live postings: lo is about the 10th percentile, hi the 99th. */
export const CALIBRATION = {
  chunk: { lo: 0.52, hi: 0.72 },
  title: { lo: 0.6, hi: 0.85 },
  content: { lo: 0.72, hi: 0.82 },
};
/** Most requirement lines embedded per posting; the rest add little and cost time. */
const MAX_REQUIREMENTS = 40;
const STRONG = 0.6;
const WEAK = 0.2;

export type RankerProfile = {
  facts: { key: string; kind: string; content: string }[];
  preferences: Preferences;
  resumes: { label: string; notes: string | null; isDefault: boolean }[];
};

export type PostingToRank = { title: string; company: string; location: string | null; descriptionText: string };

export type RankResult = {
  overall: number;
  subScores: SubScores;
  reasons: ScoreReason[];
  employmentType: EmploymentType;
  recommendedResumeLabel: string | null;
  summary: string;
  /** Raw similarities behind the scores, for calibration and debugging. Not stored. */
  signals: { semantic: number; lexical: number; titleSim: number; contentSim: number | null };
};

type Evidence = { key: string; kind: string; content: string; vector: Float32Array };

export type RankerContext = {
  embedder: Embedder;
  preferences: Preferences;
  evidence: Evidence[];
  targets: { text: string; key: string; vector: Float32Array }[];
  /** Mean of your summary and role facts: what your work is about overall. */
  profileVector: Float32Array | null;
  resumes: { label: string; isDefault: boolean; vector: Float32Array | null }[];
  bm25: Bm25Index;
  query: Set<string>;
  /** Median BM25 score in the corpus: a posting at the median gets half the lexical credit. */
  lexicalMidpoint: number;
};

const EVIDENCE_KINDS = new Set(["skill", "role", "achievement", "summary", "education"]);

/** Embeds the profile once per run and builds BM25 statistics over the corpus. */
export async function prepareRanker(
  embedder: Embedder,
  profile: RankerProfile,
  corpus: string[],
): Promise<RankerContext> {
  const evidenceFacts = profile.facts.filter((f) => EVIDENCE_KINDS.has(f.kind));
  const prefs = profile.preferences;
  const targetTexts = [
    ...prefs.titles.map((t) => ({ text: t, key: "preferences" })),
    ...profile.facts.filter((f) => f.kind === "role").map((f) => ({ text: f.content, key: f.key })),
  ];
  const resumeTexts = profile.resumes.map((r) => (r.notes ? `${r.label.replace(/[-_.]/g, " ")}: ${r.notes}` : null));

  const vectors = await embedder.embed([
    ...evidenceFacts.map((f) => f.content),
    ...targetTexts.map((t) => t.text),
    ...resumeTexts.filter((t): t is string => t !== null),
  ]);
  let i = 0;
  const evidence = evidenceFacts.map((f) => ({ ...f, vector: vectors[i++]! }));
  const targets = targetTexts.map((t) => ({ ...t, vector: vectors[i++]! }));
  const profileVector = meanVector(evidence.filter((e) => e.kind === "role" || e.kind === "summary").map((e) => e.vector));
  const resumes = profile.resumes.map((r, j) => ({
    label: r.label,
    isDefault: r.isDefault,
    vector: resumeTexts[j] ? vectors[i++]! : null,
  }));

  const docs = corpus.map(tokenize);
  const bm25 = new Bm25Index(docs);
  const query = new Set(
    tokenize(profile.facts.filter((f) => ["skill", "role", "achievement"].includes(f.kind)).map((f) => f.content).join(" ")),
  );
  const scores = docs.map((d) => bm25.score(query, d).score).sort((a, b) => a - b);
  const lexicalMidpoint = scores.length ? Math.max(scores[Math.floor(scores.length / 2)]!, 1) : 10;

  return { embedder, preferences: prefs, evidence, targets, profileVector, resumes, bm25, query, lexicalMidpoint };
}

const stretch = (sim: number, { lo, hi }: { lo: number; hi: number }) => Math.min(1, Math.max(0, (sim - lo) / (hi - lo)));
const pct = (x: number) => Math.round(Math.min(100, Math.max(0, x * 100)));

export async function rankPosting(ctx: RankerContext, posting: PostingToRank): Promise<RankResult> {
  const chunks = chunkPosting(posting.descriptionText);
  const lines = postingLines(posting.descriptionText);
  const prefs = ctx.preferences;
  const reasons: ScoreReason[] = [];
  const notes: string[] = [];

  // Only the title and requirement lines are embedded: they carry the signal, and embedding is the slow part.
  const reqs = requirementChunks(chunks).slice(0, MAX_REQUIREMENTS);
  const [titleVector, ...reqVectors] = await ctx.embedder.embed([posting.title, ...reqs.map((c) => c.text)]);
  const vectorOf = new Map<Chunk, Float32Array>(reqs.map((c, i) => [c, reqVectors[i]!]));
  const postingVector = meanVector(reqVectors);

  // --- skills: how well your facts cover each requirement, plus shared keywords.
  const coverage = reqs.map((chunk) => {
    let best: { fact: Evidence | null; sim: number } = { fact: null, sim: -1 };
    for (const fact of ctx.evidence) {
      const sim = dot(vectorOf.get(chunk)!, fact.vector);
      if (sim > best.sim) best = { fact, sim };
    }
    return { chunk, fact: best.fact, credit: stretch(best.sim, CALIBRATION.chunk), weight: chunk.role === "bonus" ? 0.5 : 1 };
  });
  const totalWeight = coverage.reduce((s, c) => s + c.weight, 0);
  const semantic = totalWeight ? coverage.reduce((s, c) => s + c.credit * c.weight, 0) / totalWeight : 0;
  const lexical = ctx.bm25.score(ctx.query, tokenize(posting.descriptionText));
  const lexicalShare = lexical.score / (lexical.score + ctx.lexicalMidpoint);
  const skills = ctx.evidence.length ? pct(0.75 * semantic + 0.25 * lexicalShare) : 50;

  const ranked = [...coverage].sort((a, b) => b.credit - a.credit);
  const usedFacts = new Set<string>();
  for (const c of ranked) {
    if (reasons.length >= 3 || c.credit < STRONG || !c.fact) break;
    if (usedFacts.has(c.fact.key)) continue;
    usedFacts.add(c.fact.key);
    reasons.push({
      polarity: "strength",
      dimension: "skills",
      claim: `Lines up with your ${c.fact.kind} fact "${c.fact.key}".`,
      postingQuote: c.chunk.text,
      factKeys: [c.fact.key],
    });
  }
  for (const c of [...coverage].sort((a, b) => a.credit - b.credit).slice(0, 2)) {
    if (c.credit > WEAK || c.chunk.role === "bonus") continue;
    reasons.push({
      polarity: "gap",
      dimension: "skills",
      claim: "None of your profile facts closely matches this requirement.",
      postingQuote: c.chunk.text,
      factKeys: [],
    });
  }
  const shared = lexical.terms.slice(0, 5).map((t) => t.term);
  if (shared.length) notes.push(`shared terms: ${shared.join(", ")}`);

  // --- domain: does the title look like the roles you want?
  const titleLower = posting.title.toLowerCase();
  const exactTitle = prefs.titles.find((t) =>
    new RegExp(`\\b${t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(titleLower),
  );
  let bestTarget = { key: "", text: "", sim: -1 };
  for (const t of ctx.targets) {
    const sim = dot(titleVector!, t.vector);
    if (sim > bestTarget.sim) bestTarget = { key: t.key, text: t.text, sim };
  }
  // Titles alone mislead ("Structural Engineer" reads close to "software engineer"), so the
  // requirements as a whole are also compared with your roles and summary.
  const titleFit = exactTitle ? 1 : ctx.targets.length ? stretch(bestTarget.sim, CALIBRATION.title) : 0.5;
  const contentSim = postingVector && ctx.profileVector ? dot(postingVector, ctx.profileVector) : null;
  const contentFit = contentSim === null ? titleFit : stretch(contentSim, CALIBRATION.content);
  let domain = pct(0.5 * titleFit + 0.5 * contentFit);
  // Meaning alone can't tell "Recruiter, Applied AI" from "AI integration engineer". If every
  // title you target is an engineering role, a posting whose title isn't one scores far lower.
  const offTrack =
    prefs.titles.length > 0 && prefs.titles.every((t) => ENGINEERING_ROLE.test(t)) && !ENGINEERING_ROLE.test(posting.title);
  if (offTrack) {
    domain = Math.round(domain * 0.4);
    reasons.push({
      polarity: "gap",
      dimension: "domain",
      claim: "Not an engineering role, and all your target titles are.",
      postingQuote: posting.title,
      factKeys: ["preferences"],
    });
  } else if (domain >= 70) {
    reasons.push({
      polarity: "strength",
      dimension: "domain",
      claim: exactTitle
        ? `Title matches your target "${exactTitle}", and the work resembles your past roles.`
        : `Title is close to "${bestTarget.text}", and the work resembles your past roles.`,
      postingQuote: posting.title,
      factKeys: [exactTitle ? "preferences" : bestTarget.key],
    });
  } else if (domain < 35 && ctx.targets.length) {
    reasons.push({
      polarity: "gap",
      dimension: "domain",
      claim: "The title and the work are far from the roles you're targeting.",
      postingQuote: posting.title,
      factKeys: ["preferences"],
    });
  }

  // --- seniority
  const seniority = scoreSeniority(posting.title, chunks, prefs, reasons);

  // --- location
  const location = scoreLocation(posting.location, lines, prefs, reasons);

  // --- pay
  const payFinding = parsePay(lines);
  const pay = scorePay(payFinding, prefs, reasons);

  // --- things you said to avoid
  const avoidHits = prefs.avoid.filter((phrase) => {
    const p = phrase.toLowerCase();
    const hit = [posting.title, ...lines].find((t) => t.toLowerCase().includes(p));
    if (hit) {
      reasons.push({ polarity: "gap", dimension: "domain", claim: `Mentions "${phrase}", which you want to avoid.`, postingQuote: hit, factKeys: ["preferences"] });
    }
    return !!hit;
  });

  const subScores: SubScores = { skills, seniority, domain, location, pay };
  const fit = weightedMean(subScores, WEIGHTS.fit);
  const logistics = weightedMean(subScores, WEIGHTS.logistics);
  let overall = Math.round(fit * (WEIGHTS.logisticsFloor + (1 - WEIGHTS.logisticsFloor) * (logistics / 100)));
  // Dealbreakers: a place you can't work, or something you said to avoid.
  if (location <= 15) overall = Math.min(overall, 35);
  overall = Math.max(0, overall - 15 * avoidHits.length);

  const employmentType = detectEmploymentType(posting.title, lines, payFinding);
  const recommendedResumeLabel = pickResume(ctx, postingVector);
  const summary = summarize(subScores, payFinding, notes);
  const signals = { semantic, lexical: lexicalShare, titleSim: bestTarget.sim, contentSim };

  return { overall, subScores, reasons, employmentType, recommendedResumeLabel, summary, signals };
}

/** Mean of the given sub-scores, skipping nulls (pay when none is listed). */
function weightedMean(s: SubScores, weights: Partial<Record<SubScoreKey, number>>): number {
  let total = 0;
  let weightSum = 0;
  for (const [key, w] of Object.entries(weights) as [SubScoreKey, number][]) {
    const v = s[key];
    if (v === null) continue;
    total += v * w;
    weightSum += w;
  }
  return weightSum ? total / weightSum : 50;
}

function scoreSeniority(title: string, chunks: Chunk[], prefs: Preferences, reasons: ScoreReason[]): number {
  const found = detectSeniority(title, chunks);
  if (!found || prefs.seniority.length === 0) return 60;
  const wanted = prefs.seniority;
  let score: number;
  if (wanted.includes(found.level)) score = 100;
  else if (found.level === "manager" || wanted.every((w) => w === "manager")) score = 20;
  else {
    const levels = wanted.filter((w) => w !== "manager").map((w) => LEVEL_ORDER[w as keyof typeof LEVEL_ORDER]);
    const at = LEVEL_ORDER[found.level as keyof typeof LEVEL_ORDER];
    const distance = Math.min(...levels.map((l) => Math.abs(l - at)));
    score = distance === 1 ? 60 : 20;
  }
  // Years are a weaker signal than the title.
  if (found.from === "years") score = Math.round(score * 0.8 + 12);
  reasons.push({
    polarity: score >= 70 ? "strength" : "gap",
    dimension: "seniority",
    claim:
      score >= 70
        ? `Reads as ${found.level} level, which you're targeting.`
        : `Reads as ${found.level} level; you're targeting ${wanted.join(" or ")}.`,
    postingQuote: found.evidence,
    factKeys: ["preferences"],
  });
  return score;
}

function scoreLocation(location: string | null, lines: string[], prefs: Preferences, reasons: ScoreReason[]): number {
  const match = matchLocation(location, prefs.locations);
  const workplace = detectWorkplace(location, lines);
  // "Remote | Europe" isn't remote for someone in the US.
  const regionLock = workplace.remote
    ? remoteRegionLock([location, workplace.evidence, ...lines.filter((l) => /^candidate location:/i.test(l))])
    : null;
  const remoteOk = workplace.remote && !regionLock && (prefs.remote || prefs.prefer_remote);
  // Remote comes first when you prefer it; otherwise a preferred city does.
  if (remoteOk && (prefs.prefer_remote || !match)) {
    reasons.push({
      polarity: "strength",
      dimension: "location",
      claim: prefs.prefer_remote ? "Remote, your first choice." : "Remote, which you're open to.",
      postingQuote: workplace.evidence!,
      factKeys: ["preferences"],
    });
    return prefs.prefer_remote ? 100 : 95;
  }
  if (match) {
    reasons.push({ polarity: "strength", dimension: "location", claim: `In ${match}.`, postingQuote: location!, factKeys: ["preferences"] });
    return prefs.prefer_remote ? 90 : 100;
  }
  const acceptable = matchLocation(location, prefs.acceptable_locations);
  if (acceptable) {
    reasons.push({
      polarity: "gap",
      dimension: "location",
      claim: `In ${acceptable}: acceptable, but not one of your preferred locations.`,
      postingQuote: location!,
      factKeys: ["preferences"],
    });
    return 65;
  }
  if (regionLock && (prefs.remote || prefs.prefer_remote)) {
    reasons.push({
      polarity: "gap",
      dimension: "location",
      claim: `Remote, but only from ${regionLock}.`,
      postingQuote: location ?? workplace.evidence!,
      factKeys: ["preferences"],
    });
    return 15;
  }
  const anyPlace = prefs.locations.length || prefs.acceptable_locations.length;
  if (!location || (!anyPlace && !prefs.remote)) return 50;
  reasons.push({
    polarity: "gap",
    dimension: "location",
    claim: workplace.hybrid ? "Hybrid, and not in a location you listed." : "On-site outside the locations you listed.",
    postingQuote: location,
    factKeys: ["preferences"],
  });
  return 15;
}

function scorePay(found: ReturnType<typeof parsePay>, prefs: Preferences, reasons: ScoreReason[]): number | null {
  if (!found) return null;
  const floor = found.kind === "annual" ? prefs.min_base_pay_usd : prefs.min_hourly_usd;
  if (!floor) return null;
  let score: number;
  if (found.low >= floor) score = 100;
  else if (found.high < floor) score = Math.round(40 * (found.high / floor) ** 4);
  else score = Math.round(50 + 50 * ((found.high - floor) / (found.high - found.low)));
  const fmt = (n: number) => (found.kind === "annual" ? `$${Math.round(n / 1000)}k` : `$${n}/hr`);
  reasons.push({
    polarity: score >= 70 ? "strength" : "gap",
    dimension: "pay",
    claim:
      score === 100
        ? `Pay starts at ${fmt(found.low)}, at or above your ${fmt(floor)} floor.`
        : found.high < floor
          ? `Pay tops out at ${fmt(found.high)}, below your ${fmt(floor)} floor.`
          : `Range ${fmt(found.low)}–${fmt(found.high)} straddles your ${fmt(floor)} floor.`,
    postingQuote: found.evidence,
    factKeys: ["preferences"],
  });
  return score;
}

function pickResume(ctx: RankerContext, postingVector: Float32Array | null): string | null {
  const fallback = ctx.resumes.find((r) => r.isDefault)?.label ?? ctx.resumes[0]?.label ?? null;
  if (!postingVector) return fallback;
  let best = { label: fallback, sim: -Infinity };
  for (const r of ctx.resumes) {
    if (!r.vector) continue;
    const sim = dot(postingVector, r.vector) + (r.isDefault ? 0.02 : 0); // ties go to the default
    if (sim > best.sim) best = { label: r.label, sim };
  }
  return best.label;
}

function summarize(s: SubScores, pay: ReturnType<typeof parsePay>, notes: string[]): string {
  const word = (v: number) => (v >= 80 ? "strong" : v >= 60 ? "good" : v >= 40 ? "partial" : "weak");
  const parts = [
    `Skills ${word(s.skills!)} (${s.skills})`,
    `title ${word(s.domain!)} (${s.domain})`,
    `seniority ${word(s.seniority!)}`,
    s.location! >= 90 ? "location fits" : s.location! <= 15 ? "location doesn't fit" : "location unclear",
    s.pay === null ? (pay ? "pay not compared" : "no pay listed") : `pay ${word(s.pay)}`,
  ];
  return `${parts.join(", ")}.${notes.length ? ` ${notes.join("; ")}.` : ""} Ranked locally, no AI review yet.`;
}
