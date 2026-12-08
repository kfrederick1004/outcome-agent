import type { sources } from "@outcome/db";
import { z } from "zod";
import { fetchGreenhouseBoard } from "./greenhouse";
import type { FetchFn, NormalizedPosting } from "./types";

type SourceRow = typeof sources.$inferSelect;

const GreenhouseConfig = z.object({ boardToken: z.string().min(1) });

export type SourceFetch = { postings: NormalizedPosting[]; invalid: { id: unknown; issues: string[] }[] };

export async function fetchSource(source: SourceRow, fetchFn?: FetchFn): Promise<SourceFetch> {
  switch (source.type) {
    case "greenhouse": {
      const config = GreenhouseConfig.parse(source.config);
      return fetchGreenhouseBoard(config.boardToken, { fetchFn, companyFallback: source.name });
    }
    default:
      throw new Error(`Unknown source type "${source.type satisfies never}"`);
  }
}
