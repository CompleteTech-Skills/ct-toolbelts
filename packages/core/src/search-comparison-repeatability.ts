import {
  compareSearches,
  plainTextSearch,
  type Comparison,
  type JobResult,
  type SampleJob,
  type SearchUnderTest,
} from "../../../experiments/index-comparison.ts";
import type { IndexEntry } from "./index-entry.ts";
import { startLocalQuery } from "./local-query-pages.ts";

type SearchBuilder = (entries: readonly IndexEntry[]) => SearchUnderTest;

export type RepeatabilityInput = {
  jobs: readonly SampleJob[];
  entries: readonly IndexEntry[];
  buildIndex?: SearchBuilder;
  buildPlain?: SearchBuilder;
};

type Method = "index" | "plain";
type RecordedJob = JobResult & Record<Method, { ids: string[] }>;
type RecordedRun = {
  jobs: RecordedJob[];
  totals: Comparison["totals"];
};

export type SearchChange = {
  jobId: string;
  hitChanged: boolean;
  idsChanged: boolean;
  tokensChanged: boolean;
};

export type RepeatabilityReport = {
  original: RecordedRun;
  reversed: RecordedRun;
  changes: Record<Method, SearchChange[]>;
};

const MAX_RESULTS = 5;

const localSearch: SearchBuilder = (entries) => async (text) => {
  const { result } = startLocalQuery(
    { all: () => [...entries] },
    { text, limit: MAX_RESULTS },
  );
  return {
    ids: result.hits.map((hit) => hit.id),
    text: result.hits.map((hit) => hit.line).join("\n"),
  };
};

async function run(
  jobs: readonly SampleJob[],
  entries: readonly IndexEntry[],
  buildIndex: SearchBuilder,
  buildPlain: SearchBuilder,
): Promise<RecordedRun> {
  // compareSearches calls each method once per job in order. Different jobs
  // can share a query, so capture by position instead of keying by query text.
  const ids: Record<Method, string[][]> = { index: [], plain: [] };
  function record(method: Method, build: SearchBuilder): SearchUnderTest {
    const search = build(structuredClone(entries));
    return async (query) => {
      const answer = await search(query);
      const top = answer.ids.slice(0, MAX_RESULTS);
      ids[method].push(top);
      return { ids: top, text: answer.text };
    };
  }

  const comparison = await compareSearches(
    jobs,
    record("index", buildIndex),
    record("plain", buildPlain),
  );
  return {
    totals: comparison.totals,
    jobs: comparison.jobs.map((job, i) => ({
      ...job,
      index: { ...job.index, ids: ids.index[i] },
      plain: { ...job.plain, ids: ids.plain[i] },
    })),
  };
}

/** Repeat the offline sample comparison with only the entry order reversed. */
export async function compareSearchRepeatability({
  entries,
  jobs,
  buildIndex = localSearch,
  buildPlain = plainTextSearch,
}: RepeatabilityInput): Promise<RepeatabilityReport> {
  if (entries.length < 2)
    throw new Error("need at least two entries to reorder");
  const seen = new Set<string>();
  for (const { id } of entries) {
    if (!id.trim()) throw new Error("entry id must not be blank");
    if (seen.has(id)) throw new Error(`repeated entry id: ${id}`);
    seen.add(id);
  }

  const samples = structuredClone(jobs);
  const corpus = structuredClone(entries);
  const original = await run(samples, corpus, buildIndex, buildPlain);
  const reversed = await run(
    samples,
    corpus.toReversed(),
    buildIndex,
    buildPlain,
  );

  const changes: RepeatabilityReport["changes"] = { index: [], plain: [] };
  for (const [i, job] of original.jobs.entries()) {
    for (const method of ["index", "plain"] as const) {
      const before = job[method];
      const after = reversed.jobs[i][method];
      const hitChanged = before.hit !== after.hit;
      const idsChanged =
        before.ids.length !== after.ids.length ||
        before.ids.some((id, rank) => id !== after.ids[rank]);
      const tokensChanged = before.tokens !== after.tokens;
      if (hitChanged || idsChanged || tokensChanged) {
        changes[method].push({
          jobId: job.id,
          hitChanged,
          idsChanged,
          tokensChanged,
        });
      }
    }
  }
  return { original, reversed, changes };
}
