import type { sources } from "@outcome/db";
import { z } from "zod";
import { fetchAshbyBoard } from "./ashby";
import { fetchGreenhouseBoard } from "./greenhouse";
import { fetchHnWhosHiring } from "./hn";
import type { SourceResult } from "./http";
import { fetchLeverSite } from "./lever";
import { fetchHimalayas } from "./himalayas";
import { fetchJobicy } from "./jobicy";
import { fetchRemoteOk } from "./remoteok";
import { fetchRemotive } from "./remotive";
import type { FetchFn } from "./types";

type SourceRow = typeof sources.$inferSelect;

export type SourceFetch = SourceResult;

const common = { company: z.string().nullish() };
const GreenhouseConfig = z.object({ boardToken: z.string().min(1), ...common });
const AshbyConfig = z.object({ board: z.string().min(1), ...common });
const LeverConfig = z.object({ site: z.string().min(1), ...common });
const HimalayasConfig = z.object({ queries: z.array(z.string()).nullish() });

export async function fetchSource(source: SourceRow, fetchFn?: FetchFn): Promise<SourceFetch> {
  switch (source.type) {
    case "greenhouse": {
      const c = GreenhouseConfig.parse(source.config);
      const result = await fetchGreenhouseBoard(c.boardToken, { fetchFn, companyFallback: c.company ?? source.name });
      // A company name set in sources.yaml wins over the board's own.
      if (c.company) for (const p of result.postings) p.company = c.company;
      return result;
    }
    case "ashby": {
      const c = AshbyConfig.parse(source.config);
      return fetchAshbyBoard(c.board, { fetchFn, company: c.company ?? source.name });
    }
    case "lever": {
      const c = LeverConfig.parse(source.config);
      return fetchLeverSite(c.site, { fetchFn, company: c.company ?? source.name });
    }
    case "hn_whos_hiring":
      return fetchHnWhosHiring({ fetchFn });
    case "remotive":
      return fetchRemotive({ fetchFn });
    case "remoteok":
      return fetchRemoteOk({ fetchFn });
    case "jobicy":
      return fetchJobicy({ fetchFn });
    case "himalayas":
      return fetchHimalayas({ fetchFn, queries: HimalayasConfig.parse(source.config).queries ?? undefined });
    default:
      throw new Error(`Unknown source type "${source.type satisfies never}"`);
  }
}
