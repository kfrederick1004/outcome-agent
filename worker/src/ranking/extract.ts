import type { SeniorityLevel } from "@outcome/db";
import type { EmploymentType } from "../scoring/schema";

/** One line (or sentence of a long line) of a posting, kept verbatim so it can be quoted. */
export type Chunk = {
  text: string;
  /** "requirement": under a qualifications heading; "bonus": under a nice-to-have heading. */
  role: "requirement" | "bonus" | "other";
  bullet: boolean;
};

const REQUIREMENT_HEADING =
  /requirement|qualification|good fit|you (have|bring|are|will need)|about you|what we('|’)re looking for|looking for|must have|who you are|your (background|experience|skills)|what you('|’)ll need|ideal candidate/i;
const BONUS_HEADING = /nice to have|bonus|preferred|plus if|strong candidates may|even better|extra credit/i;
const MAX_CHUNK = 300;

/** "You might be a good fit if you:" or "Preferred qualifications": short, no figures, no sentence end. */
function isHeading(line: string): boolean {
  if (line.startsWith("- ") || line.length > 80 || /[.!?]$/.test(line) || /[$£€\d]/.test(line)) return false;
  return line.endsWith(":") || line.split(/\s+/).length <= 8;
}

/** Every non-empty line, bullet markers dropped: for extractors that must not miss heading-like lines. */
export function postingLines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.trim().replace(/^- /, ""))
    .filter(Boolean);
}

/**
 * Splits posting text into quotable chunks and tags the ones under qualifications
 * headings. Bullet markers are dropped from the chunk text so quotes match the line body.
 */
export function chunkPosting(text: string): Chunk[] {
  const chunks: Chunk[] = [];
  let section: Chunk["role"] = "other";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (isHeading(line)) {
      // Bonus is checked first: "Preferred qualifications" is a bonus heading, not a requirement one.
      section = BONUS_HEADING.test(line) ? "bonus" : REQUIREMENT_HEADING.test(line) ? "requirement" : "other";
      continue;
    }
    const bullet = line.startsWith("- ");
    const body = bullet ? line.slice(2) : line;
    for (const piece of splitLong(body)) {
      if (piece.length >= 15) chunks.push({ text: piece, role: section, bullet });
    }
  }
  return chunks;
}

function splitLong(line: string): string[] {
  if (line.length <= MAX_CHUNK) return [line];
  const out: string[] = [];
  let current = "";
  for (const sentence of line.split(/(?<=[.!?])\s+/)) {
    if (current && current.length + sentence.length + 1 > MAX_CHUNK) {
      out.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) out.push(current);
  return out;
}

/** The chunks that state what the job needs: requirements, else bullets, else everything. */
export function requirementChunks(chunks: Chunk[]): Chunk[] {
  const tagged = chunks.filter((c) => c.role !== "other");
  if (tagged.length) return tagged;
  const bullets = chunks.filter((c) => c.bullet);
  return bullets.length ? bullets : chunks;
}

// ---------------------------------------------------------------- seniority

export const LEVEL_ORDER: Record<Exclude<SeniorityLevel, "manager">, number> = {
  intern: 0,
  junior: 1,
  mid: 2,
  senior: 3,
  staff: 4,
  principal: 5,
};

export type SeniorityFinding = { level: SeniorityLevel; evidence: string; from: "title" | "years" };

const TITLE_LEVELS: [RegExp, SeniorityLevel][] = [
  [/\b(manager|director|head of|vp|vice president)\b/i, "manager"],
  [/\b(principal|distinguished|fellow)\b/i, "principal"],
  [/\b(staff|lead)\b/i, "staff"],
  [/\b(senior|sr\.?)\b/i, "senior"],
  [/\b(intern|internship)\b/i, "intern"],
  [/\b(junior|jr\.?|entry[- ]level|graduate|new grad|associate)\b/i, "junior"],
  [/\b(mid[- ]level|ii)\b/i, "mid"],
];

/** Level from the title first ("Senior Staff" reads as staff), else from "N+ years". */
export function detectSeniority(title: string, chunks: Chunk[]): SeniorityFinding | null {
  for (const [re, level] of TITLE_LEVELS) if (re.test(title)) return { level, evidence: title, from: "title" };
  for (const c of chunks) {
    const m = c.text.match(/\b(\d{1,2})\s*\+?\s*(?:-\s*\d{1,2}\s*)?years?\b/i);
    if (!m) continue;
    const years = Number(m[1]);
    const level: SeniorityLevel = years >= 10 ? "principal" : years >= 7 ? "staff" : years >= 4 ? "senior" : years >= 2 ? "mid" : "junior";
    return { level, evidence: c.text, from: "years" };
  }
  return null;
}

// ---------------------------------------------------------------- location

/** Places that put a remote role outside the US. */
const NON_US_REGION =
  /\b(europe|european|eu|emea|uk|united kingdom|england|germany|france|spain|netherlands|poland|portugal|ireland|sweden|india|apac|asia|australia|new zealand|canada|canadian|latam|latin america|brazil|mexico|argentina|japan|singapore|israel|africa|ontario|toronto|ottawa|calgary|vancouver|montreal|london|berlin|paris|amsterdam|cet|gmt|bst)\b/i;
/** Signs a role is open to someone in the US. */
const US_OPEN =
  /\b(us|usa|u\.s\.a?\.?|united states|north america|americas|amer|anywhere|worldwide|world-wide|global|globally|est|edt|cst|cdt|mst|pst|pdt|et|ct|pt)\b|,\s*(A[LKZR]|C[AOT]|D[EC]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\b/i;

/**
 * For a remote posting, the non-US region it's limited to ("Europe", "Canada"), or null when
 * it's open to the US. Listing the US anywhere ("Canada, USA") makes it open.
 */
export function remoteRegionLock(texts: (string | null | undefined)[]): string | null {
  const text = texts.filter(Boolean).join(" | ");
  if (US_OPEN.test(text)) return null;
  return text.match(NON_US_REGION)?.[0] ?? null;
}

export type LocationFinding = { remote: boolean; hybrid: boolean; evidence: string | null };

export function detectWorkplace(location: string | null, lines: string[]): LocationFinding {
  const where = location ?? "";
  if (/\bremote\b/i.test(where)) return { remote: true, hybrid: /\bhybrid\b/i.test(where), evidence: where };
  for (const line of lines) {
    if (/\b(not|no|isn't|is not)\b[^.]{0,20}\bremote\b/i.test(line)) continue;
    if (/\b(fully remote|remote[- ](first|friendly|ok|eligible)|work (from home|remotely)|this (role|position) is remote|remote within|location: remote)\b/i.test(line)) {
      return { remote: true, hybrid: false, evidence: line };
    }
  }
  const hybrid = lines.find((l) => /\bhybrid\b/i.test(l));
  return { remote: false, hybrid: !!hybrid, evidence: hybrid ?? null };
}

/**
 * Pref "Austin, TX" matches a posting location containing the whole word "austin".
 * Whole words, so a stray "LA" can't match "Dallas" or "Atlanta".
 */
export function matchLocation(postingLocation: string | null, wanted: string[]): string | null {
  if (!postingLocation) return null;
  const where = postingLocation.toLowerCase();
  for (const w of wanted) {
    const city = w.split(",")[0]!.trim().toLowerCase();
    if (city.length < 3) continue; // too short to be a city on its own
    const escaped = city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(^|[^a-z])${escaped}([^a-z]|$)`).test(where)) return w;
  }
  return null;
}

// ---------------------------------------------------------------- pay

export type PayFinding = { kind: "annual" | "hourly"; low: number; high: number; evidence: string };

const AMOUNT = String.raw`\$\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s?([kK])?`;
const RANGE = new RegExp(`${AMOUNT}\\s*(?:-|–|—|to)\\s*${AMOUNT}`);
const SINGLE = new RegExp(AMOUNT);

function amount(digits: string, k: string | undefined): number {
  return Number(digits.replace(/,/g, "")) * (k ? 1000 : 1);
}

/** Lines a job board wrote from its own pay field ("Salary: …", "Compensation: …"). */
const PAY_LABEL = /^(salary|compensation|pay|annual salary|base pay|pay range)\s*:/i;

/**
 * First US-dollar pay figure in the posting, preferring labelled pay lines over figures in
 * the prose. Non-USD amounts (£, €, "CAD") are ignored.
 */
export function parsePay(lines: string[]): PayFinding | null {
  const ordered = [...lines.filter((l) => PAY_LABEL.test(l)), ...lines.filter((l) => !PAY_LABEL.test(l))];
  for (const text of ordered) {
    if (!text.includes("$") || /\b(CAD|AUD|SGD|NZD|HKD|MXN)\b|C\$|A\$/.test(text)) continue;
    const range = text.match(RANGE);
    const single = range ? null : text.match(SINGLE);
    let low: number, high: number;
    if (range) {
      low = amount(range[1]!, range[2]);
      high = amount(range[3]!, range[4]);
    } else if (single) {
      low = high = amount(single[1]!, single[2]);
    } else continue;
    const hourly = /\/\s?h(ou)?r|per hour|an hour|hourly/i.test(text) || high < 1000;
    // Skip stray small figures ("$5M ARR" without k, "$100 stipend") that aren't pay.
    if (!hourly && high < 20_000) continue;
    if (hourly && high < 15) continue;
    return { kind: hourly ? "hourly" : "annual", low: Math.min(low, high), high: Math.max(low, high), evidence: text };
  }
  return null;
}

// ---------------------------------------------------------------- employment type

export function detectEmploymentType(title: string, lines: string[], pay: PayFinding | null): EmploymentType {
  const all = [title, ...lines];
  if (/\b(intern|internship)\b/i.test(title)) return "internship";
  if (/\b(contract|contractor|freelance)\b/i.test(title)) return "contract";
  if (all.some((t) => /\b(contract (role|position|engagement)|contract-to-hire|1099|c2c|corp[- ]to[- ]corp)\b/i.test(t))) {
    return "contract";
  }
  if (all.some((t) => /\bpart[- ]time\b/i.test(t))) return "part_time";
  if (all.some((t) => /\bfull[- ]time\b/i.test(t)) || pay?.kind === "annual") return "full_time";
  return "unknown";
}
