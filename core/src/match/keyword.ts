import type { JobPosting } from "../jobs/types";
import { yearsOfExperience, type Profile } from "../profile";
import { verdictFor, type Matcher, type MatchResult } from "./types";

/**
 * Free, deterministic matcher. It reads the posting's requirement lines, looks for each one in
 * your experience (skills count three times as much as other words, with synonyms such as
 * Postgres = PostgreSQL), checks years, and applies rules for location, pay and job type.
 * It needs no API key, so the demo always works, and it is the baseline the evals grade.
 */
export const KEYWORD_ENGINE = "keyword";
const MAX_SCORE = 96;

// Order matters: longer phrases first. Each canonical term is one token with no spaces.
const SYNONYMS: [RegExp, string][] = [
  [/\bamazon web services\b/g, "aws"],
  [/\bnode\.?js\b|\bnodejs\b/g, "node"],
  [/\breact\.?js\b|\breactjs\b|\breact native\b/g, "react"],
  [/\bnext\.?js\b/g, "nextjs"],
  [/\bpostgre(?:s|sql)\b/g, "postgres"],
  [/\btypescript\b/g, "typescript"],
  [/\bjavascript\b/g, "javascript"],
  [/\bgolang\b/g, "go"],
  [/\bk8s\b/g, "kubernetes"],
  [/\bci\s*\/\s*cd\b|\bcontinuous (?:integration|delivery|deployment)\b|\bgithub actions\b/g, "cicd"],
  [/\brest(?:ful)?(?: apis?)?\b/g, "restapi"],
  [/\bgraphql(?: apis?)?\b/g, "graphql"],
  [/\b(?:automated|unit|integration|end-to-end|e2e) tests?\b|\btest coverage\b|\btesting\b|\btests\b/g, "testing"],
  [/\bschema design\b|\bschemas?\b|\bmigrations?\b/g, "schema"],
  [/\bui\s*\/\s*ux\b|\bux\s*\/\s*ui\b/g, "ux"],
  [/\buser research\b|\bresearch sessions?\b/g, "userresearch"],
  [/\busability test\w*\b/g, "usabilitytesting"],
  [/\bdesign systems?\b|\bcomponent librar(?:y|ies)\b/g, "designsystem"],
  [/\binteraction design\b|\binteraction specs?\b|\binteraction details\b/g, "interactiondesign"],
  [/\bprototyp\w*\b/g, "prototyping"],
  [/\bwirefram\w*\b/g, "wireframing"],
  [/\bux writing\b|\bux copy\b|\bmicrocopy\b/g, "uxwriting"],
  [/\bwcag(?: aa?a?)?\b|\ba11y\b|\baccessib\w*\b/g, "accessibility"],
  [/\bios\b|\bandroid\b|\bmobile apps?\b|\bmobile design\b/g, "mobile"],
  [/\bdimensional model\w*\b|\bdata model\w*\b|\bmodeling data\b|\bdata models?\b/g, "datamodeling"],
  [/\betl\b|\belt\b|\bdata pipelines?\b|\bpipelines?\b/g, "etl"],
  [/\blookml\b/g, "looker"],
  [/\bmachine learning\b|\bml\b/g, "ml"],
  [/\blarge language models?\b|\bllms?\b/g, "llm"],
  [/\bdeep learning\b/g, "deeplearning"],
  [/\binfrastructure as code\b/g, "iac"],
  [/\bincident response\b|\bon-call\b|\bon call\b/g, "oncall"],
  [/\bsales cycle\b|\bclosing\b|\bquota\b/g, "sales"],
  [/\bbrand identity\b/g, "branding"],
  [/\bafter effects\b|\bmotion graphics\b/g, "motion"],
  [/\bmulti-currency\b|\binvoic\w*\b|\bbilling\b|\bpayments?\b/g, "billing"],
  [/\bmentor\w*\b|\bcoaching\b/g, "mentoring"],
  [/\bstakeholders?\b|\bexecutive teams?\b|\bleadership\b|\bproduct managers?\b/g, "stakeholders"],
  [/\bdashboards?\b|\breporting\b|\breports\b/g, "dashboards"],
];

/** Canonical terms and common tools that count as skills (weighted 3×). */
const SKILL_TERMS = new Set([
  "aws", "node", "react", "nextjs", "postgres", "typescript", "javascript", "go", "python", "java", "ruby", "rails",
  "kubernetes", "docker", "terraform", "cicd", "restapi", "graphql", "testing", "schema", "kafka", "lambda", "sql",
  "ux", "userresearch", "usabilitytesting", "designsystem", "interactiondesign", "prototyping", "wireframing",
  "uxwriting", "accessibility", "mobile", "figma", "sketch", "storybook", "illustrator", "photoshop", "motion",
  "branding", "datamodeling", "etl", "looker", "tableau", "dbt", "snowflake", "bigquery", "airflow", "spark",
  "ml", "llm", "deeplearning", "pytorch", "tensorflow", "cuda", "iac", "oncall", "sre", "salesforce", "sales",
  "billing", "mentoring", "stakeholders", "dashboards", "excel", "html", "css", "php", "stripe", "hubspot",
  "healthcare", "claims", "fintech", "seo", "copywriting", "istio", "linkerd",
]);

const STOP = new Set(
  (
    "a an and or the of in on for to from with without you your our we us they their is are be been being as at by into " +
    "plus etc eg e g including include such similar like other another across through end comfortable clear good great " +
    "excellent familiarity familiar knowledge understanding proven track record hands production experience experienced " +
    "years year strong ability able work working worked team teams using use used deep expert expertise solid professional " +
    "building build built designing developing development ship shipping skills skill required requirement preferred bonus " +
    "nice have has must will can who what our this that it its new least minimum ideally plus also well more " +
    "fluent fluency demonstrated background large small high quality multi based day week weeks including want wants owning own"
  ).split(" "),
);

const ROLE_WORDS = new Set(["engineer", "developer", "designer", "design", "analyst", "scientist", "executive", "architect", "manager"]);
const SENIORITY_WORDS = new Set(["senior", "sr", "staff", "lead", "principal", "junior", "jr", "mid", "level", "head", "ii", "iii"]);

/** Title words without synonyms, so "Design Systems Lead" still reads as a design role. */
function titleWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => (w === "designer" ? "design" : w.endsWith("s") && w.length > 4 ? w.slice(0, -1) : w));
}

function stem(token: string): string {
  if (SKILL_TERMS.has(token)) return token;
  if (token.endsWith("ing") && token.length > 6) return token.slice(0, -3);
  if (token.endsWith("ed") && token.length > 5) return token.slice(0, -2);
  if (token.endsWith("er") && token.length > 6 && token !== "engineer" && token !== "developer") return token;
  if (token.endsWith("s") && token.length > 4 && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

/** Lowercases, applies synonyms, and splits into content tokens. */
export function tokens(text: string): string[] {
  let t = text.toLowerCase().replace(/[’']/g, "");
  for (const [re, canon] of SYNONYMS) t = t.replace(re, ` ${canon} `);
  return t
    .split(/[^a-z0-9+#]+/)
    .filter((w) => w.length > 1 && !STOP.has(w) && !/^\d+\+?$/.test(w))
    .map(stem)
    .map((w) => (w === "designer" ? "design" : w));
}

const weight = (t: string, profileSkills: Set<string>) => (SKILL_TERMS.has(t) || profileSkills.has(t) ? 3 : 1);

export type Requirements = { required: string[]; nice: string[] };

const REQUIRED_HEADING = /requirement|qualification|you have|you bring|you.ll need|looking for|must|what we need|skills|about you/i;
const NICE_HEADING = /nice|bonus|plus|preferred|ideal/i;
const OTHER_HEADING = /what you.ll do|responsibilit|about (?:the|us)|compensation|benefits|salary|pay|perks|role/i;
const REQUIREMENTISH = /\b(experience|years?|proficien\w*|knowledge|familiar\w*|skills?|ability|expert\w*|background in|degree)\b/i;

/** Splits a posting into required and nice-to-have lines, by its headings and list items. */
export function extractRequirements(description: string): Requirements {
  const lines = description.split("\n").map((l) => l.trim()).filter(Boolean);
  const required: string[] = [];
  const nice: string[] = [];
  const otherBullets: string[] = [];
  let section: "required" | "nice" | "other" | null = null;
  for (const line of lines) {
    const bullet = /^[-•*·▪]\s+/.test(line);
    const text = line.replace(/^[-•*·▪]\s+/, "").trim();
    if (!bullet && text.length < 60 && !/[.!?]$/.test(text)) {
      section = NICE_HEADING.test(text) ? "nice" : REQUIRED_HEADING.test(text) ? "required" : OTHER_HEADING.test(text) ? "other" : section;
      continue;
    }
    if (!bullet) continue;
    if (section === "required") required.push(text);
    else if (section === "nice") nice.push(text);
    else otherBullets.push(text);
  }
  if (required.length === 0) {
    required.push(...otherBullets.filter((b) => REQUIREMENTISH.test(b) || tokens(b).some((t) => SKILL_TERMS.has(t))));
  }
  if (required.length === 0) {
    const sentences = description.split(/(?<=[.!?])\s+|\n/).map((s) => s.trim());
    required.push(...sentences.filter((s) => s.length > 15 && s.length < 240 && REQUIREMENTISH.test(s)));
  }
  return { required: [...new Set(required)].slice(0, 15), nice: [...new Set(nice)].slice(0, 6) };
}

/** One piece of evidence. Skill lists keep their labels so evidence can name only the skills that matched. */
type Unit = { text: string; experience: string | null; tokens: Set<string>; highlight: boolean; labels?: string[]; title?: boolean };

function profileUnits(p: Profile): Unit[] {
  const units: Unit[] = [];
  for (const e of p.experience) {
    const where = `${e.title} at ${e.company}`;
    for (const h of e.highlights) units.push({ text: h, experience: where, tokens: new Set(tokens(h)), highlight: true });
    if (e.skills.length) {
      units.push({ text: "Used", experience: where, tokens: new Set(tokens(e.skills.join(" "))), highlight: false, labels: e.skills });
    }
    units.push({ text: where, experience: where, tokens: new Set(tokens(e.title)), highlight: false, title: true });
  }
  units.push({ text: "Skills:", experience: null, tokens: new Set(tokens(p.skills.join(" "))), highlight: false, labels: p.skills });
  const about = [p.headline, p.summary ?? ""].join(". ");
  units.push({ text: p.headline, experience: null, tokens: new Set(tokens(about)), highlight: false });
  return units;
}

const money = (n: number, period: "year" | "hour") =>
  period === "hour" ? `$${n}/hour` : `$${n >= 1000 ? `${Math.round(n / 1000)}k` : n}`;

function cityOf(place: string): string {
  return place.split(",")[0]!.trim().toLowerCase();
}

export class KeywordMatcher implements Matcher {
  readonly engine = KEYWORD_ENGINE;

  constructor(private readonly now: () => Date = () => new Date()) {}

  async match(profile: Profile, job: JobPosting): Promise<MatchResult> {
    return this.matchSync(profile, job);
  }

  matchSync(profile: Profile, job: JobPosting): MatchResult {
    const units = profileUnits(profile);
    const all = new Set(units.flatMap((u) => [...u.tokens]));
    const skillTokens = new Set(tokens(profile.skills.join(" ")));
    const years = yearsOfExperience(profile, this.now());
    const roles = [...profile.targetRoles, ...profile.experience.map((e) => e.title)];

    const assess = (req: string) => {
      const yearsMatch = /(\d+)\s*\+?\s*(?:or more\s+)?years?/i.exec(req);
      let reqTokens = [...new Set(tokens(req))];
      // "Node.js or Go": either one is enough, so drop the alternative the profile lacks.
      for (const m of req.matchAll(/([\w.+#/-]+)\s+or\s+(?:another\s+)?([\w.+#/-]+)/gi)) {
        const [a, b] = [tokens(m[1]!), tokens(m[2]!)];
        const drop = a.some((t) => all.has(t)) ? b.filter((t) => !a.includes(t)) : b.some((t) => all.has(t)) ? a.filter((t) => !b.includes(t)) : [];
        reqTokens = reqTokens.filter((t) => !drop.includes(t));
      }
      const total = reqTokens.reduce((s, t) => s + weight(t, skillTokens), 0);
      const skillsAsked = reqTokens.filter((t) => weight(t, skillTokens) === 3);
      let best: { unit: Unit; covered: number } | null = null;
      for (const unit of units) {
        const covered = reqTokens.filter((t) => unit.tokens.has(t)).reduce((s, t) => s + weight(t, skillTokens), 0);
        const better = !best || covered > best.covered || (covered === best.covered && unit.highlight && !best.unit.highlight);
        if (covered > 0 && better) best = { unit, covered };
      }
      const coverageAll = total ? reqTokens.filter((t) => all.has(t)).reduce((s, t) => s + weight(t, skillTokens), 0) / total : 0;
      const skillsHit = skillsAsked.filter((t) => all.has(t)).length;
      let met = skillsAsked.length ? skillsHit / skillsAsked.length >= 0.5 && coverageAll >= 0.4 : coverageAll >= 0.5;
      let note: string | null = null;
      if (yearsMatch) {
        const need = Number(yearsMatch[1]);
        if (years < need) {
          if (met || skillsAsked.length === 0) note = `About ${Math.floor(years)} years of experience; they ask for ${need}+.`;
          met = false;
        }
      }
      return { met, best, note };
    };

    const describe = (unit: Unit, req: string): string => {
      if (unit.title) return `${Math.floor(years)} years of experience, including this role`;
      if (unit.labels) {
        const wanted = new Set(tokens(req));
        const hits = unit.labels.filter((l) => tokens(l).some((t) => wanted.has(t)));
        return `${unit.text} ${(hits.length ? hits : unit.labels.slice(0, 4)).join(", ")}`;
      }
      return unit.text;
    };

    const required = extractRequirements(job.description);
    const met: MatchResult["met"] = [];
    const missing: MatchResult["missing"] = [];
    const tally = (list: string[]) => {
      let n = 0;
      for (const req of list) {
        const a = assess(req);
        if (a.met) {
          n++;
          const evidence = a.best ? describe(a.best.unit, req) : `${Math.floor(years)} years of experience`;
          met.push({ requirement: req, evidence, experience: a.best?.unit.experience ?? null });
        } else {
          missing.push({ requirement: req, note: a.note });
        }
      }
      return n;
    };
    const reqMet = tally(required.required);
    const niceMet = tally(required.nice);
    const reqRatio = required.required.length ? reqMet / required.required.length : 0;
    const niceRatio = required.nice.length ? niceMet / required.nice.length : reqRatio;
    let score = 100 * (0.85 * reqRatio + 0.15 * niceRatio);

    // Is this the kind of role you do? A posting in another field scores lower even if words overlap.
    const titleTokens = titleWords(job.title).filter((t) => !SENIORITY_WORDS.has(t));
    const roleTokens = new Set(titleWords(roles.join(" ")));
    const shared = titleTokens.filter((t) => roleTokens.has(t));
    const titleFit = shared.some((t) => ROLE_WORDS.has(t)) ? 1 : shared.length ? 0.75 : 0.45;
    score *= titleFit;

    const notes: MatchResult["notes"] = [];
    let cap = 100;
    const pref = profile.locations;
    if (job.remote) {
      if (pref.remote === "no") {
        notes.push({ ok: false, text: "Remote role; you prefer working in person." });
        score -= 10;
      } else {
        notes.push({ ok: true, text: `Remote${pref.remote === "only" || pref.remote === "preferred" ? ", as you prefer" : ""}.` });
      }
    } else if (job.location) {
      const inCity = pref.preferred.some((c) => job.location!.toLowerCase().includes(cityOf(c)));
      if (pref.remote === "only") {
        notes.push({ ok: false, text: `Not remote (${job.location}); you want remote work only.` });
        cap = 40;
      } else if (inCity) {
        notes.push({ ok: true, text: `${job.location}, one of your locations.` });
      } else {
        notes.push({ ok: false, text: `${job.location}, outside your locations${pref.remote === "no" ? "" : ", and not remote"}.` });
        cap = 40;
      }
    }

    const floor = profile.salaryFloor;
    if (job.salary) {
      const { min, max, period } = job.salary;
      const floorInPeriod =
        period === "year"
          ? floor.annualUsd ?? (floor.hourlyUsd ? floor.hourlyUsd * 2080 : undefined)
          : floor.hourlyUsd ?? (floor.annualUsd ? Math.round(floor.annualUsd / 2080) : undefined);
      const range = `${money(min, period)}–${money(max, period)}`;
      if (floorInPeriod === undefined) {
        notes.push({ ok: true, text: `Pays ${range}.` });
      } else if (max < floorInPeriod) {
        notes.push({ ok: false, text: `Pays ${range}, below your ${money(floorInPeriod, period)} floor.` });
        score *= 0.8;
      } else {
        notes.push({ ok: true, text: `Pays ${range}, meets your ${money(floorInPeriod, period)} floor.` });
      }
    } else {
      notes.push({ ok: false, text: "No pay range listed." });
    }

    if (job.employmentType !== "unknown" && !profile.employmentTypes.includes(job.employmentType)) {
      const label = { full_time: "Full-time", contract: "Contract", part_time: "Part-time" }[job.employmentType];
      const wanted = profile.employmentTypes.map((t) => ({ full_time: "full-time", contract: "contract", part_time: "part-time" })[t]).join(" or ");
      notes.push({ ok: false, text: `${label} role; you're looking for ${wanted} work.` });
      score *= 0.8;
    }

    const text = `${job.title}\n${job.description}`.toLowerCase();
    for (const phrase of profile.avoid) {
      if (text.includes(phrase.toLowerCase())) {
        notes.push({ ok: false, text: `Mentions "${phrase}", which you want to avoid.` });
        score -= 20;
      }
    }

    // A keyword engine can't be certain: the top of the scale is left for human judgment.
    const final = Math.max(0, Math.min(cap, MAX_SCORE, Math.round(score)));
    const verdict = verdictFor(final);
    const totalReqs = required.required.length;
    const summary =
      totalReqs === 0
        ? "The posting lists no clear requirements, so this score rests on the title and logistics."
        : `Meets ${reqMet} of ${totalReqs} requirements${required.nice.length ? ` and ${niceMet} of ${required.nice.length} nice-to-haves` : ""}.` +
          (titleFit < 1 ? " The role is outside your target roles." : "") +
          (cap < 100 && final === cap ? " Location rules it out." : "");
    return { score: final, verdict, summary, met, missing, notes, engine: this.engine };
  }
}
