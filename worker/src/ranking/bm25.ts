/**
 * Okapi BM25 over posting texts. It rewards postings that use your skill terms, and
 * weights rare terms ("pgvector") above common ones ("software"), using document
 * frequencies from every posting in the corpus.
 */

const STOPWORDS = new Set(
  (
    "a an and are as at be been but by can do for from has have he her his i if in into is it its " +
    "of on or our she so such than that the their them then there these they this to was we were " +
    "what when where which who will with you your yours us also all any about over more most other " +
    "some very just not no nor only own same too s t don should now years year experience work working " +
    "team teams including using use used build building across within " +
    // Resume and job-ad filler: every engineering posting has these, so they say nothing about fit.
    "led lead built builds designs design designed engineer engineers engineering software senior " +
    "production products product customer customers company role roles strong ability new help time times internal"
  ).split(" "),
);

/** Lowercased terms; keeps tech tokens like "c++", "c#", "node.js" and "ci/cd" whole. */
export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9+#./-]*[a-z0-9+#]|[a-z0-9]/g) ?? [])
    .map((t) => t.replace(/\.js$/, "js"))
    .filter((t) => t.length > 1 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
}

export type Bm25Match = { score: number; terms: { term: string; weight: number }[] };

export class Bm25Index {
  private readonly df = new Map<string, number>();
  private readonly n: number;
  private readonly avgdl: number;

  constructor(
    docs: string[][],
    private readonly k1 = 1.2,
    private readonly b = 0.75,
  ) {
    this.n = docs.length;
    let total = 0;
    for (const doc of docs) {
      total += doc.length;
      for (const term of new Set(doc)) this.df.set(term, (this.df.get(term) ?? 0) + 1);
    }
    this.avgdl = this.n ? total / this.n : 1;
  }

  idf(term: string): number {
    const df = this.df.get(term) ?? 0;
    return Math.log(1 + (this.n - df + 0.5) / (df + 0.5));
  }

  /** Each distinct query term counts once. */
  score(query: Iterable<string>, doc: string[]): Bm25Match {
    const tf = new Map<string, number>();
    for (const t of doc) tf.set(t, (tf.get(t) ?? 0) + 1);
    const lengthNorm = 1 - this.b + this.b * (doc.length / this.avgdl);
    const terms: Bm25Match["terms"] = [];
    let score = 0;
    for (const term of new Set(query)) {
      const f = tf.get(term);
      if (!f) continue;
      const weight = this.idf(term) * ((f * (this.k1 + 1)) / (f + this.k1 * lengthNorm));
      terms.push({ term, weight });
      score += weight;
    }
    terms.sort((a, b) => b.weight - a.weight);
    return { score, terms };
  }
}
