import { createRequire } from "node:module";
import type { IndexEntry } from "../packages/core/src/index-entry.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  compareSearches,
  plainTextSearch,
  type JobResult,
  type SampleJob,
  type SearchUnderTest,
} from "./index-comparison.ts";

const CUTOFF = 5;
const SCOPE =
  "HOLD pending #186 and #83. Offline synthetic sensitivity only. This experiment does not measure live agent behavior or real search accuracy.";

type Method = "index" | "plain";
type Tie = Method | "both";
type Result = JobResult[Method];
type Side = Result & {
  tiedIds: string[];
  outcome: "unstable" | "stable-hit" | "stable-miss";
};
type Change = Result & {
  hitChange: "same" | "gain" | "loss";
  tokenDelta: number;
};
type Trial = {
  tie: Tie;
  order: "answers-first" | "answers-last";
  remap: [string, string][];
  rightIds: string[];
  index: Change;
  plain: Change;
  worse: boolean;
};

function indexSearch(entries: readonly IndexEntry[]): SearchUnderTest {
  return async (text) => {
    const { hits } = startLocalQuery(
      { all: () => [...entries] },
      { text, limit: CUTOFF },
    ).result;
    return {
      ids: hits.map((hit) => hit.id),
      text: hits.map((hit) => hit.line).join("\n"),
    };
  };
}

// Both searches score candidates independently, then order equal scores by ID.
// In a two-entry query only a tie keeps the same winning ID after exchanging
// the IDs. This also finds matches beyond the plain search's five-result limit.
async function cutoffTie(
  entries: readonly IndexEntry[],
  query: string,
  build: typeof indexSearch,
): Promise<string[]> {
  if (entries.length <= CUTOFF) return [];
  const { ids } = await build(entries)(query);
  const fifth = entries.find((entry) => entry.id === ids[CUTOFF - 1]);
  if (!fifth) return [];

  const tied = [fifth.id];
  for (const candidate of entries) {
    if (candidate === fifth) continue;
    const pair = await build([fifth, candidate])(query);
    if (pair.ids.length !== 2) continue;
    const swapped = await build([
      { ...fifth, id: candidate.id },
      { ...candidate, id: fifth.id },
    ])(query);
    if (pair.ids[0] === swapped.ids[0]) tied.push(candidate.id);
  }
  return tied.some((id) => !ids.includes(id)) ? tied.sort() : [];
}

function change(before: Result, after: Result): Change {
  return {
    ...after,
    hitChange: before.hit === after.hit ? "same" : after.hit ? "gain" : "loss",
    tokenDelta: after.tokens - before.tokens,
  };
}

// Give acceptable candidates the smallest IDs and then the largest. These
// extremes cover both possible hit states even when several answers must move.
// Reversing the whole order also exercises ties containing only non-answers.
async function runTrials(
  entries: readonly IndexEntry[],
  job: SampleJob,
  baseline: JobResult,
  tie: Tie,
  ids: string[],
): Promise<Trial[]> {
  if (ids.length === 0) return [];
  const trials: Trial[] = [];
  const acceptable = new Set(job.rightIds);
  const first = [...ids].sort(
    (a, b) => Number(acceptable.has(b)) - Number(acceptable.has(a)),
  );
  for (const order of ["answers-first", "answers-last"] as const) {
    const candidates = order === "answers-first" ? first : [...first].reverse();
    const mapping = new Map<string, string>();
    candidates.forEach((id, i) => {
      if (id !== ids[i]) mapping.set(id, ids[i]);
    });
    if (!mapping.size) continue;

    const rename = (id: string) => mapping.get(id) ?? id;
    const copy = entries.map((entry) => ({ ...entry, id: rename(entry.id) }));
    const rightIds = job.rightIds.map(rename);
    const {
      jobs: [after],
    } = await compareSearches(
      [{ ...job, rightIds }],
      indexSearch(copy),
      plainTextSearch(copy),
    );
    trials.push({
      tie,
      order,
      remap: [...mapping].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      rightIds,
      index: change(baseline.index, after.index),
      plain: change(baseline.plain, after.plain),
      worse: after.worse,
    });
  }
  return trials;
}

function classify(
  method: Method,
  baseline: JobResult,
  tiedIds: string[],
  trials: Trial[],
): Side {
  const unstable = trials.some(
    (trial) => trial[method].hit !== baseline[method].hit,
  );
  const outcome = unstable
    ? "unstable"
    : baseline[method].hit
      ? "stable-hit"
      : "stable-miss";
  return { ...baseline[method], tiedIds, outcome };
}

function summarize(rows: Side[]) {
  return {
    cutoffTies: rows.filter((row) => row.tiedIds.length > 0).length,
    stableHits: rows.filter((row) => row.outcome === "stable-hit").length,
    stableMisses: rows.filter((row) => row.outcome === "stable-miss").length,
    unstable: rows.filter((row) => row.outcome === "unstable").length,
  };
}

export async function compareCutoffStability(
  jobs: readonly SampleJob[],
  entries: readonly IndexEntry[],
) {
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length) {
    throw new Error("Duplicate entry IDs prevent a one-to-one exchange");
  }
  const baseline = await compareSearches(
    jobs,
    indexSearch(entries),
    plainTextSearch(entries),
  );
  const rows = [];
  for (const [i, job] of jobs.entries()) {
    const before = baseline.jobs[i];
    const index = await cutoffTie(entries, job.query, indexSearch);
    const plain = await cutoffTie(entries, job.query, plainTextSearch);
    const shared =
      index.length === plain.length && index.every((id, i) => id === plain[i]);
    const trials = shared
      ? await runTrials(entries, job, before, "both", index)
      : [
          ...(await runTrials(entries, job, before, "index", index)),
          ...(await runTrials(entries, job, before, "plain", plain)),
        ];
    rows.push({
      ...before,
      index: classify("index", before, index, trials),
      plain: classify("plain", before, plain, trials),
      trials,
    });
  }
  return {
    scope: SCOPE,
    jobs: rows,
    totals: {
      baseline: baseline.totals,
      index: summarize(rows.map((row) => row.index)),
      plain: summarize(rows.map((row) => row.plain)),
    },
  };
}

export async function buildSearchCutoffStabilityReport() {
  const fixture = createRequire(import.meta.url)(
    "../test/fixtures/search-choice-samples.mjs",
  ) as {
    SYNTHETIC_INDEX_ENTRIES: IndexEntry[];
    SEARCH_CHOICE_SAMPLES: {
      id: string;
      expectedIntent: string;
      query: { text: string } | null;
      acceptableResultIds: string[];
      wording: string;
    }[];
  };
  const jobs: SampleJob[] = [];
  for (const sample of fixture.SEARCH_CHOICE_SAMPLES) {
    if (sample.expectedIntent === "no-search") continue;
    if (!sample.query) throw new Error(`Missing search query for ${sample.id}`);
    jobs.push({
      id: sample.id,
      query: sample.query.text,
      rightIds: sample.acceptableResultIds,
      wording: sample.wording === "literal" ? "same" : "different",
    });
  }
  return compareCutoffStability(jobs, fixture.SYNTHETIC_INDEX_ENTRIES);
}

export function cutoffStabilityMarkdown(
  report: Awaited<ReturnType<typeof compareCutoffStability>>,
): string {
  const { baseline } = report.totals;
  const lines = [
    "# Synthetic top-five cutoff sensitivity",
    "",
    report.scope,
    "",
    "Each copy exchanges IDs within a tie spanning fifth place for the named method. Both searches use that copy. Acceptable answers go first or last within the tie. Unchanged assignments are omitted.",
    "Unstable means at least one copy changed the top-five hit. The index fares worse when only plain search hits or when both have the same hit status and the index uses more tokens.",
    "",
    "Estimated result tokens equal the Unicode code point count divided by four and rounded up. Deltas subtract the baseline and cover only the tested copies.",
    `The baseline used ${baseline.indexTokens} estimated tokens for the index and ${baseline.plainTokens} for plain search.`,
    "",
    "| Method | Jobs | Cutoff ties | Stable hits | Stable misses | Unstable |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const method of ["index", "plain"] as const) {
    const t = report.totals[method];
    lines.push(
      `| ${method} | ${report.jobs.length} | ${t.cutoffTies} | ${t.stableHits} | ${t.stableMisses} | ${t.unstable} |`,
    );
  }
  lines.push(
    "",
    "| Job | Wording | Copy | Index hit | Index tokens (delta) | Plain hit | Plain tokens (delta) | Index worse |",
    "| --- | --- | --- | --- | ---: | --- | ---: | --- |",
  );
  const hit = (r: Result) => (r.hit ? "hit" : "miss");
  const status = (r: Side) =>
    r.outcome === "unstable" ? `${hit(r)} (unstable)` : r.outcome;
  for (const row of report.jobs) {
    const id = row.id.replaceAll("|", "\\|").replace(/\r\n?|\n/g, " ");
    const prefix = `| ${id} | ${row.wording} |`;
    lines.push(
      `${prefix} baseline | ${status(row.index)} | ${row.index.tokens} | ${status(row.plain)} | ${row.plain.tokens} | ${row.worse ? "yes" : "no"} |`,
    );
    for (const { tie, order, index, plain, worse } of row.trials) {
      lines.push(
        `${prefix} ${tie} ${order} | ${hit(index)} (${index.hitChange}) | ${index.tokens} (${index.tokenDelta}) | ${hit(plain)} (${plain.hitChange}) | ${plain.tokens} (${plain.tokenDelta}) | ${worse ? "yes" : "no"} |`,
      );
    }
  }
  return lines.join("\n") + "\n";
}

if (import.meta.main) {
  const report = await buildSearchCutoffStabilityReport();
  process.stdout.write(cutoffStabilityMarkdown(report));
}
