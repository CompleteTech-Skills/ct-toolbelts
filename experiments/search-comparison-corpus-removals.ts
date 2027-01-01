import { createRequire } from "node:module";
import type { IndexEntry } from "../packages/core/src/index-entry.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  compareSearches,
  plainTextSearch,
  type Comparison,
  type JobResult,
  type SampleJob,
  type SearchAnswer,
  type SearchUnderTest,
} from "./index-comparison.ts";

type SearchSample = {
  id: string;
  expectedIntent: string;
  query: { text: string } | null;
  acceptableResultIds: string[];
  wording: string;
};

const fixture = createRequire(import.meta.url)(
  "../test/fixtures/search-choice-samples.mjs",
) as {
  SEARCH_CHOICE_SAMPLES: SearchSample[];
  SYNTHETIC_INDEX_ENTRIES: IndexEntry[];
};

const { SEARCH_CHOICE_SAMPLES, SYNTHETIC_INDEX_ENTRIES } = fixture;

const MAX_RESULTS = 5;

export type SearchBuilder = (entries: readonly IndexEntry[]) => SearchUnderTest;

export type CorpusRemovalOptions = {
  entries?: readonly IndexEntry[];
  jobs?: readonly SampleJob[];
  buildIndex?: SearchBuilder;
  buildPlain?: SearchBuilder;
};

export type MethodSnapshot = {
  hit: boolean;
  tokens: number;
  ids: string[];
  firstAcceptableRank: number | null;
};

export type MethodRemovalOutcome = {
  anotherCorrectAppeared: boolean;
  hitAfter: boolean;
  replacementIds: string[];
  tokenDelta: number;
  firstAcceptableRankBefore: number | null;
  firstAcceptableRankAfter: number | null;
};

export type RemovalCase = {
  jobId: string;
  wording: "same" | "different";
  removedId: string;
  removedFromIndexTop5: boolean;
  removedFromPlainTop5: boolean;
  baselineAcceptableInCorpusIds: string[];
  remainingAcceptableIds: string[];
  hasRemainingAcceptable: boolean;
  baseline: {
    index: MethodSnapshot;
    plain: MethodSnapshot;
    worse: boolean;
  };
  after: {
    index: MethodSnapshot;
    plain: MethodSnapshot;
    worse: boolean;
  };
  index: MethodRemovalOutcome;
  plain: MethodRemovalOutcome;
  nowFavorsPlain: boolean;
  indexHitLostWhilePlainHit: boolean;
  unrelatedJobsChecked: number;
  unrelatedJobsChanged: string[];
};

export type SkippedJob = {
  id: string;
  reason: "single-acceptable-id" | "no-baseline-top-five-hit";
};

export type CorpusRemovalSummary = {
  totalJobs: number;
  eligibleJobs: number;
  casesWithRemaining: number;
  casesWithNoRemaining: number;
  indexRecoveredCount: number;
  plainRecoveredCount: number;
  indexTokenDeltaTotal: number;
  plainTokenDeltaTotal: number;
  newlyFavorsPlainJobIds: string[];
  hitAdvantageShiftedToPlainJobIds: string[];
  unrelatedJobsChangedCount: number;
};

export type CorpusRemovalReport = {
  baselineComparison: Comparison;
  casesWithRemaining: RemovalCase[];
  casesWithNoRemaining: RemovalCase[];
  skippedJobs: SkippedJob[];
  summary: CorpusRemovalSummary;
};

function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

function sampleJobs(): SampleJob[] {
  return SEARCH_CHOICE_SAMPLES.filter(
    (sample): sample is SearchSample & { query: { text: string } } =>
      sample.expectedIntent !== "no-search" && sample.query !== null,
  )
    .map((sample) => ({
      id: sample.id,
      query: sample.query.text,
      rightIds: [...sample.acceptableResultIds],
      wording: (sample.wording === "literal" ? "same" : "different") as
        "same" | "different",
    }))
    .sort((a, b) => compareIds(a.id, b.id));
}

function indexSearch(entries: readonly IndexEntry[]): SearchUnderTest {
  return async (query: string): Promise<SearchAnswer> => {
    const session = startLocalQuery(
      { all: () => [...entries] },
      { text: query, limit: MAX_RESULTS },
    );
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };
}

function captureAnswers(build: SearchBuilder): {
  searchBuilder: SearchBuilder;
  answers: Map<string, SearchAnswer>;
} {
  const answers = new Map<string, SearchAnswer>();
  const searchBuilder: SearchBuilder = (entries) => {
    const inner = build(entries);
    return async (query: string): Promise<SearchAnswer> => {
      const answer = await inner(query);
      answers.set(query, {
        ids: [...answer.ids],
        text: answer.text,
      });
      return answer;
    };
  };
  return { searchBuilder, answers };
}

function firstAcceptableRank(
  ids: readonly string[],
  acceptable: ReadonlySet<string>,
): number | null {
  const topFive = ids.slice(0, MAX_RESULTS);
  const idx = topFive.findIndex((id) => acceptable.has(id));
  return idx < 0 ? null : idx + 1;
}

function toSnapshot(
  jobResult: JobResult,
  method: "index" | "plain",
  ids: readonly string[],
  acceptable: ReadonlySet<string>,
): MethodSnapshot {
  const topFive = ids.slice(0, MAX_RESULTS);
  return {
    hit: jobResult[method].hit,
    tokens: jobResult[method].tokens,
    ids: [...topFive],
    firstAcceptableRank: firstAcceptableRank(topFive, acceptable),
  };
}

function sameMethodSnapshot(a: MethodSnapshot, b: MethodSnapshot): boolean {
  if (a.hit !== b.hit || a.tokens !== b.tokens) return false;
  if (a.ids.length !== b.ids.length) return false;
  for (let i = 0; i < a.ids.length; i += 1) {
    if (a.ids[i] !== b.ids[i]) return false;
  }
  return true;
}

function methodOutcome(
  before: MethodSnapshot,
  after: MethodSnapshot,
  remainingAcceptable: ReadonlySet<string>,
): MethodRemovalOutcome {
  const replacementIds = after.ids.filter((id) => remainingAcceptable.has(id));
  return {
    anotherCorrectAppeared: replacementIds.length > 0,
    hitAfter: after.hit,
    replacementIds,
    tokenDelta: after.tokens - before.tokens,
    firstAcceptableRankBefore: before.firstAcceptableRank,
    firstAcceptableRankAfter: after.firstAcceptableRank,
  };
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareIds);
}

function validateEntries(entries: readonly IndexEntry[]): void {
  if (entries.length === 0) {
    throw new Error("entries must not be empty");
  }
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.id.trim().length === 0) {
      throw new Error("entry id must not be blank");
    }
    if (seen.has(entry.id)) {
      throw new Error(`repeated entry id: ${entry.id}`);
    }
    seen.add(entry.id);
  }
}

export async function runCorpusRemovalExperiment(
  options: CorpusRemovalOptions = {},
): Promise<CorpusRemovalReport> {
  const sourceEntries = options.entries ?? SYNTHETIC_INDEX_ENTRIES;
  const sourceJobs = options.jobs ?? sampleJobs();
  const buildIndex = options.buildIndex ?? indexSearch;
  const buildPlain = options.buildPlain ?? plainTextSearch;

  validateEntries(sourceEntries);

  const sortedEntries = [...sourceEntries].sort((a, b) =>
    compareIds(a.id, b.id),
  );
  const sortedJobs = [...sourceJobs].sort((a, b) => compareIds(a.id, b.id));

  const baselineIndexCapture = captureAnswers(buildIndex);
  const baselinePlainCapture = captureAnswers(buildPlain);
  const baselineComparison = await compareSearches(
    sortedJobs,
    baselineIndexCapture.searchBuilder(sortedEntries),
    baselinePlainCapture.searchBuilder(sortedEntries),
  );

  const baselineByJobId = new Map<
    string,
    {
      index: MethodSnapshot;
      plain: MethodSnapshot;
      worse: boolean;
    }
  >();

  for (let i = 0; i < sortedJobs.length; i += 1) {
    const job = sortedJobs[i]!;
    const jobResult = baselineComparison.jobs[i]!;
    const acceptable = new Set(job.rightIds);
    const indexAnswer = baselineIndexCapture.answers.get(job.query) ?? {
      ids: [],
      text: "",
    };
    const plainAnswer = baselinePlainCapture.answers.get(job.query) ?? {
      ids: [],
      text: "",
    };
    baselineByJobId.set(job.id, {
      index: toSnapshot(jobResult, "index", indexAnswer.ids, acceptable),
      plain: toSnapshot(jobResult, "plain", plainAnswer.ids, acceptable),
      worse: jobResult.worse,
    });
  }

  const corpusIds = new Set(sortedEntries.map((entry) => entry.id));
  const casesWithRemaining: RemovalCase[] = [];
  const casesWithNoRemaining: RemovalCase[] = [];
  const skippedJobs: SkippedJob[] = [];
  let eligibleJobs = 0;

  for (const job of sortedJobs) {
    const uniqueRightIds = uniqueSorted(job.rightIds);
    if (uniqueRightIds.length < 2) {
      skippedJobs.push({ id: job.id, reason: "single-acceptable-id" });
      continue;
    }

    const baseline = baselineByJobId.get(job.id)!;
    if (!baseline.index.hit && !baseline.plain.hit) {
      skippedJobs.push({ id: job.id, reason: "no-baseline-top-five-hit" });
      continue;
    }

    eligibleJobs += 1;

    const acceptableSet = new Set(uniqueRightIds);
    const indexReturnedCorrect = baseline.index.ids.filter((id) =>
      acceptableSet.has(id),
    );
    const plainReturnedCorrect = baseline.plain.ids.filter((id) =>
      acceptableSet.has(id),
    );
    const indexReturnedSet = new Set(indexReturnedCorrect);
    const plainReturnedSet = new Set(plainReturnedCorrect);

    const removableIds = uniqueSorted([
      ...indexReturnedCorrect,
      ...plainReturnedCorrect,
    ]).filter((id) => corpusIds.has(id));

    const baselineAcceptableInCorpusIds = uniqueRightIds.filter((id) =>
      corpusIds.has(id),
    );

    for (const removedId of removableIds) {
      const reducedEntries = sortedEntries.filter(
        (entry) => entry.id !== removedId,
      );
      const afterIndexCapture = captureAnswers(buildIndex);
      const afterPlainCapture = captureAnswers(buildPlain);
      const afterComparison = await compareSearches(
        sortedJobs,
        afterIndexCapture.searchBuilder(reducedEntries),
        afterPlainCapture.searchBuilder(reducedEntries),
      );

      const remainingAcceptableIds = baselineAcceptableInCorpusIds.filter(
        (id) => id !== removedId,
      );
      const remainingAcceptableSet = new Set(remainingAcceptableIds);

      const targetIndex = sortedJobs.findIndex((item) => item.id === job.id);
      const targetAfterResult = afterComparison.jobs[targetIndex]!;
      const afterIndexAnswer = afterIndexCapture.answers.get(job.query) ?? {
        ids: [],
        text: "",
      };
      const afterPlainAnswer = afterPlainCapture.answers.get(job.query) ?? {
        ids: [],
        text: "",
      };

      const afterSnapshot = {
        index: toSnapshot(
          targetAfterResult,
          "index",
          afterIndexAnswer.ids,
          acceptableSet,
        ),
        plain: toSnapshot(
          targetAfterResult,
          "plain",
          afterPlainAnswer.ids,
          acceptableSet,
        ),
        worse: targetAfterResult.worse,
      };

      let unrelatedJobsChecked = 0;
      const unrelatedJobsChanged: string[] = [];
      for (let j = 0; j < sortedJobs.length; j += 1) {
        const other = sortedJobs[j]!;
        if (other.id === job.id) continue;
        if (other.rightIds.includes(removedId)) continue;
        const otherBaseline = baselineByJobId.get(other.id)!;
        if (
          otherBaseline.index.ids.includes(removedId) ||
          otherBaseline.plain.ids.includes(removedId)
        ) {
          continue;
        }
        unrelatedJobsChecked += 1;
        const otherAcceptable = new Set(other.rightIds);
        const otherAfterResult = afterComparison.jobs[j]!;
        const otherAfterIndex = toSnapshot(
          otherAfterResult,
          "index",
          (afterIndexCapture.answers.get(other.query) ?? { ids: [] }).ids,
          otherAcceptable,
        );
        const otherAfterPlain = toSnapshot(
          otherAfterResult,
          "plain",
          (afterPlainCapture.answers.get(other.query) ?? { ids: [] }).ids,
          otherAcceptable,
        );
        if (
          otherAfterResult.worse !== otherBaseline.worse ||
          !sameMethodSnapshot(otherAfterIndex, otherBaseline.index) ||
          !sameMethodSnapshot(otherAfterPlain, otherBaseline.plain)
        ) {
          unrelatedJobsChanged.push(other.id);
        }
      }

      const indexOutcome = methodOutcome(
        baseline.index,
        afterSnapshot.index,
        remainingAcceptableSet,
      );
      const plainOutcome = methodOutcome(
        baseline.plain,
        afterSnapshot.plain,
        remainingAcceptableSet,
      );

      const removalCase: RemovalCase = {
        jobId: job.id,
        wording: job.wording,
        removedId,
        removedFromIndexTop5: indexReturnedSet.has(removedId),
        removedFromPlainTop5: plainReturnedSet.has(removedId),
        baselineAcceptableInCorpusIds,
        remainingAcceptableIds,
        hasRemainingAcceptable: remainingAcceptableIds.length > 0,
        baseline,
        after: afterSnapshot,
        index: indexOutcome,
        plain: plainOutcome,
        nowFavorsPlain: !baseline.worse && afterSnapshot.worse,
        indexHitLostWhilePlainHit:
          !(baseline.plain.hit && !baseline.index.hit) &&
          afterSnapshot.plain.hit &&
          !afterSnapshot.index.hit,
        unrelatedJobsChecked,
        unrelatedJobsChanged: unrelatedJobsChanged.sort(compareIds),
      };

      if (removalCase.hasRemainingAcceptable) {
        casesWithRemaining.push(removalCase);
      } else {
        casesWithNoRemaining.push(removalCase);
      }
    }
  }

  const newlyFavorsPlainJobIds = uniqueSorted(
    casesWithRemaining
      .filter((item) => item.nowFavorsPlain)
      .map((item) => item.jobId),
  );
  const hitAdvantageShiftedToPlainJobIds = uniqueSorted(
    casesWithRemaining
      .filter((item) => item.indexHitLostWhilePlainHit)
      .map((item) => item.jobId),
  );
  const indexRecoveredCount = casesWithRemaining.filter(
    (item) => item.index.anotherCorrectAppeared,
  ).length;
  const plainRecoveredCount = casesWithRemaining.filter(
    (item) => item.plain.anotherCorrectAppeared,
  ).length;
  const indexTokenDeltaTotal = casesWithRemaining.reduce(
    (sum, item) => sum + item.index.tokenDelta,
    0,
  );
  const plainTokenDeltaTotal = casesWithRemaining.reduce(
    (sum, item) => sum + item.plain.tokenDelta,
    0,
  );
  const unrelatedJobsChangedCount = [
    ...casesWithRemaining,
    ...casesWithNoRemaining,
  ].reduce((sum, item) => sum + item.unrelatedJobsChanged.length, 0);

  return {
    baselineComparison,
    casesWithRemaining,
    casesWithNoRemaining,
    skippedJobs,
    summary: {
      totalJobs: sortedJobs.length,
      eligibleJobs,
      casesWithRemaining: casesWithRemaining.length,
      casesWithNoRemaining: casesWithNoRemaining.length,
      indexRecoveredCount,
      plainRecoveredCount,
      indexTokenDeltaTotal,
      plainTokenDeltaTotal,
      newlyFavorsPlainJobIds,
      hitAdvantageShiftedToPlainJobIds,
      unrelatedJobsChangedCount,
    },
  };
}

function formatCaseRow(item: RemovalCase): string {
  const indexDelta =
    item.index.tokenDelta >= 0
      ? `+${item.index.tokenDelta}`
      : String(item.index.tokenDelta);
  const plainDelta =
    item.plain.tokenDelta >= 0
      ? `+${item.plain.tokenDelta}`
      : String(item.plain.tokenDelta);
  return `| ${escapeCell(item.jobId)} | ${escapeCell(item.removedId)} | ${item.index.anotherCorrectAppeared ? "yes" : "no"} | ${indexDelta} | ${item.plain.anotherCorrectAppeared ? "yes" : "no"} | ${plainDelta} | ${item.nowFavorsPlain ? "yes" : "no"} | ${item.unrelatedJobsChanged.length === 0 ? "unchanged" : escapeCell(item.unrelatedJobsChanged.join(", "))} |`;
}

export function corpusRemovalMarkdown(report: CorpusRemovalReport): string {
  const lines: string[] = [
    "# Search comparison under single-listing removals",
    "",
    "HOLD pending #186, #83. Offline deterministic fixture comparison; ranking rules are unchanged.",
    "Token counts use the existing one-per-four-character estimate and are not tokenizer measurements.",
    "",
    "## Summary",
    "",
    `- Total jobs: ${report.summary.totalJobs}`,
    `- Eligible jobs (multiple acceptable IDs, baseline top-five hit): ${report.summary.eligibleJobs}`,
    `- Removal cases with an acceptable entry still in the corpus: ${report.summary.casesWithRemaining}`,
    `- Removal cases with no remaining acceptable entry: ${report.summary.casesWithNoRemaining}`,
    `- Index returned another acceptable entry: ${report.summary.indexRecoveredCount}/${report.summary.casesWithRemaining}`,
    `- Plain returned another acceptable entry: ${report.summary.plainRecoveredCount}/${report.summary.casesWithRemaining}`,
    `- Total estimated token delta (index): ${report.summary.indexTokenDeltaTotal}`,
    `- Total estimated token delta (plain): ${report.summary.plainTokenDeltaTotal}`,
    `- Unrelated jobs changed across all removals: ${report.summary.unrelatedJobsChangedCount}`,
    "",
    "## Removals with an acceptable answer still in the corpus",
    "",
  ];

  if (report.casesWithRemaining.length === 0) {
    lines.push("None");
  } else {
    lines.push(
      "| Job | Removed ID | Index other hit | Index token delta | Plain other hit | Plain token delta | Now favors plain | Unrelated jobs |",
      "| --- | --- | --- | ---: | --- | ---: | --- | --- |",
      ...report.casesWithRemaining.map(formatCaseRow),
    );
  }

  lines.push("", "## Jobs that now favor plain text", "");
  if (report.summary.newlyFavorsPlainJobIds.length === 0) {
    lines.push("None");
  } else {
    for (const id of report.summary.newlyFavorsPlainJobIds) {
      lines.push(`- ${escapeCell(id)}`);
    }
  }

  lines.push("", "## Removals with no remaining acceptable entry", "");
  if (report.casesWithNoRemaining.length === 0) {
    lines.push("None");
  } else {
    lines.push(
      "| Job | Removed ID | Index other hit | Index token delta | Plain other hit | Plain token delta | Now favors plain | Unrelated jobs |",
      "| --- | --- | --- | ---: | --- | ---: | --- | --- |",
      ...report.casesWithNoRemaining.map(formatCaseRow),
    );
  }

  lines.push("", "## Skipped jobs", "");
  if (report.skippedJobs.length === 0) {
    lines.push("None");
  } else {
    for (const skipped of report.skippedJobs) {
      lines.push(`- ${escapeCell(skipped.id)}: ${skipped.reason}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  process.stdout.write(
    corpusRemovalMarkdown(await runCorpusRemovalExperiment()),
  );
}

if (
  process.argv[1] &&
  new URL(`file://${process.argv[1]}`).href === import.meta.url
) {
  await main();
}
