/** A posting in the shape every source produces, ready to store. */
export type NormalizedPosting = {
  externalId: string;
  url: string;
  /** The application form, when the board gives a separate link for it. */
  applyUrl?: string | null;
  title: string;
  company: string;
  location: string | null;
  descriptionText: string;
  sourceUpdatedAt: Date | null;
  firstPublishedAt: Date | null;
  /** The validated source payload, kept so postings can be reprocessed without refetching. */
  raw: unknown;
};

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;
