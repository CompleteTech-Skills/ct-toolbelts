import { plainTextSearch } from "../../../experiments/index-comparison.ts";
import type { IndexEntry } from "./index-entry.ts";
import { searchIndex } from "./index-search.ts";
import {
  comparePairedSearches,
  type PairedSearch,
  type PairedSearchAnswer,
  type PairedSearchJob,
  type PairedSearchReport,
} from "./paired-search-report.ts";

export type DistractorKind = "near-duplicate" | "unrelated-control";

export type DistractorListing = {
  entry: IndexEntry;
  /** Distractor classification assigned independently of search ranking. */
  kind: DistractorKind;
  /** Why this listing overlaps (or is unrelated) and why its purpose differs. */
  purposeNote: string;
};

export type CorpusSearchFactory = (
  entries: readonly IndexEntry[],
) => PairedSearch;

export type NearDuplicateDistractorInput = {
  baseEntries: readonly IndexEntry[];
  additions: readonly DistractorListing[];
  jobs: readonly PairedSearchJob[];
  /** Optional index search factory; defaults to searchIndex with limit 5. */
  indexSearch?: CorpusSearchFactory;
  /** Optional plain search factory; defaults to plainTextSearch. */
  plainSearch?: CorpusSearchFactory;
};

export type DistractorHitChange = "gain" | "loss" | "same-hit" | "same-miss";

export type DistractorMethodComparison = {
  beforeHit: boolean;
  afterHit: boolean;
  hitChange: DistractorHitChange;
  beforeIds: string[];
  afterIds: string[];
  beforeFirstCorrectRank: number | null;
  afterFirstCorrectRank: number | null;
  rankDelta: number | null;
  beforeAcceptableInTopFive: string[];
  afterAcceptableInTopFive: string[];
  displacedAcceptableIds: string[];
  distractorsInAfterTopFive: string[];
  controlsInAfterTopFive: string[];
  displacedByDistractor: boolean;
  beforeTokens: number;
  afterTokens: number;
  tokenDelta: number;
  regressed: boolean;
};

export type DistractorJobComparison = {
  jobId: string;
  pairId: string;
  wording: "original" | "paraphrase";
  acceptableIds: string[];
  index: DistractorMethodComparison;
  plain: DistractorMethodComparison;
};

export type DistractorMethodTotals = {
  jobs: number;
  beforeHits: number;
  afterHits: number;
  gains: number;
  losses: number;
  sameHits: number;
  sameMisses: number;
  displacedAnswers: number;
  jobsWithAnyDisplacedAcceptable: number;
  displacedByDistractor: number;
  beforeTokens: number;
  afterTokens: number;
  tokenDelta: number;
};

export type DistractorRegression = {
  jobId: string;
  pairId: string;
  wording: "original" | "paraphrase";
  method: "index" | "plain";
  beforeFirstCorrectRank: number | null;
  afterFirstCorrectRank: number | null;
  displacedAcceptableIds: string[];
  distractorsInAfterTopFive: string[];
  controlsInAfterTopFive: string[];
  displacedByDistractor: boolean;
  beforeTokens: number;
  afterTokens: number;
  tokenDelta: number;
};

export type NearDuplicateDistractorReport = {
  synthetic: true;
  scopeNote: string;
  beforeReport: PairedSearchReport;
  afterReport: PairedSearchReport;
  missingPartners: PairedSearchReport["missingPartners"];
  additions: {
    total: number;
    nearDuplicateIds: string[];
    unrelatedControlIds: string[];
  };
  jobs: DistractorJobComparison[];
  totals: {
    original: {
      index: DistractorMethodTotals;
      plain: DistractorMethodTotals;
    };
    paraphrase: {
      index: DistractorMethodTotals;
      plain: DistractorMethodTotals;
    };
    all: {
      index: DistractorMethodTotals;
      plain: DistractorMethodTotals;
    };
  };
  regressionsByJob: DistractorRegression[];
};

const TOP_FIVE = 5;

const SCOPE_NOTE =
  "HOLD pending #186, #83. Synthetic offline comparison of the same fixture corpus before and after adding independently identified distractors and unrelated controls. Acceptable IDs are fixed. No network, paid models, or general claims beyond the supplied fixtures.";

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareCodeUnits);
}

function requireNonBlank(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-blank string`);
  }
  return value;
}

function validateBaseEntries(entries: readonly IndexEntry[]): {
  cloned: IndexEntry[];
  ids: Set<string>;
} {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("baseEntries must be a non-empty array");
  }
  const ids = new Set<string>();
  const cloned: IndexEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new TypeError(`baseEntries[${i}] must be an object`);
    }
    const id = requireNonBlank(entry.id, `baseEntries[${i}].id`);
    if (ids.has(id)) {
      throw new Error(`repeated base entry id: ${id}`);
    }
    ids.add(id);
    cloned.push(structuredClone(entry));
  }
  return { cloned, ids };
}

function validateAdditions(
  additions: readonly DistractorListing[],
  baseIds: ReadonlySet<string>,
): {
  entries: IndexEntry[];
  nearDuplicateIds: Set<string>;
  unrelatedControlIds: Set<string>;
} {
  if (!Array.isArray(additions)) {
    throw new TypeError("additions must be an array");
  }
  const seenIds = new Set<string>();
  const nearDuplicateIds = new Set<string>();
  const unrelatedControlIds = new Set<string>();
  const entries: IndexEntry[] = [];

  for (let i = 0; i < additions.length; i++) {
    const item = additions[i];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new TypeError(`additions[${i}] must be an object`);
    }
    if (item.kind !== "near-duplicate" && item.kind !== "unrelated-control") {
      throw new Error(
        `additions[${i}].kind must be "near-duplicate" or "unrelated-control"`,
      );
    }
    requireNonBlank(item.purposeNote, `additions[${i}].purposeNote`);
    if (
      item.entry === null ||
      typeof item.entry !== "object" ||
      Array.isArray(item.entry)
    ) {
      throw new TypeError(`additions[${i}].entry must be an object`);
    }
    const id = requireNonBlank(item.entry.id, `additions[${i}].entry.id`);
    if (baseIds.has(id)) {
      throw new Error(`addition id already exists in baseEntries: ${id}`);
    }
    if (seenIds.has(id)) {
      throw new Error(`repeated addition id: ${id}`);
    }
    seenIds.add(id);
    if (item.kind === "near-duplicate") nearDuplicateIds.add(id);
    else unrelatedControlIds.add(id);
    entries.push(structuredClone(item.entry));
  }

  return { entries, nearDuplicateIds, unrelatedControlIds };
}

function validateJobs(
  jobs: readonly PairedSearchJob[],
  additionIds: ReadonlySet<string>,
): PairedSearchJob[] {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    throw new Error("jobs must be a non-empty array");
  }
  const cloned: PairedSearchJob[] = [];
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    if (job === null || typeof job !== "object" || Array.isArray(job)) {
      throw new TypeError(`jobs[${i}] must be an object`);
    }
    if (!Array.isArray(job.acceptableIds) || job.acceptableIds.length === 0) {
      throw new Error(`empty acceptableIds for job: ${job.id}`);
    }
    for (const acceptableId of job.acceptableIds) {
      requireNonBlank(acceptableId, `acceptableIds entry for job ${job.id}`);
      if (additionIds.has(acceptableId)) {
        throw new Error(
          `addition id must not be an acceptable answer for job ${job.id}: ${acceptableId}`,
        );
      }
    }
    cloned.push({
      id: job.id,
      pairId: job.pairId,
      wording: job.wording,
      query: job.query,
      acceptableIds: [...job.acceptableIds],
    });
  }
  return cloned;
}

function defaultIndexSearch(entries: readonly IndexEntry[]): PairedSearch {
  const snapshot = entries.map((entry) => structuredClone(entry));
  return async (query: string): Promise<PairedSearchAnswer> => {
    const result = searchIndex(snapshot, { text: query, limit: TOP_FIVE });
    return {
      ids: result.hits.map((hit) => hit.id),
      text: result.hits.map((hit) => hit.line).join("\n"),
    };
  };
}

function firstCorrectRank(
  ids: readonly string[],
  acceptable: ReadonlySet<string>,
): number | null {
  for (let i = 0; i < ids.length && i < TOP_FIVE; i++) {
    if (acceptable.has(ids[i]!)) return i + 1;
  }
  return null;
}

function distinctMatchingIds(
  ids: readonly string[],
  target: ReadonlySet<string>,
): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < ids.length && i < TOP_FIVE; i++) {
    const id = ids[i]!;
    if (target.has(id) && !seen.has(id)) {
      seen.add(id);
      found.push(id);
    }
  }
  return found;
}

function classifyHitChange(
  beforeHit: boolean,
  afterHit: boolean,
): DistractorHitChange {
  if (!beforeHit && afterHit) return "gain";
  if (beforeHit && !afterHit) return "loss";
  return beforeHit ? "same-hit" : "same-miss";
}

function compareMethod(
  before: { id: string; hit: boolean; ids: string[]; tokens: number },
  after: { id: string; hit: boolean; ids: string[]; tokens: number },
  acceptable: ReadonlySet<string>,
  nearDuplicateIds: ReadonlySet<string>,
  unrelatedControlIds: ReadonlySet<string>,
): DistractorMethodComparison {
  const beforeIds = before.ids.slice(0, TOP_FIVE);
  const afterIds = after.ids.slice(0, TOP_FIVE);
  const beforeRank = firstCorrectRank(beforeIds, acceptable);
  const afterRank = firstCorrectRank(afterIds, acceptable);
  const beforeAcceptableInTopFive = distinctMatchingIds(beforeIds, acceptable);
  const afterAcceptableInTopFive = distinctMatchingIds(afterIds, acceptable);
  const afterAcceptableSet = new Set(afterAcceptableInTopFive);
  const displacedAcceptableIds = beforeAcceptableInTopFive.filter(
    (id) => !afterAcceptableSet.has(id),
  );
  const distractorsInAfterTopFive = distinctMatchingIds(
    afterIds,
    nearDuplicateIds,
  );
  const controlsInAfterTopFive = distinctMatchingIds(
    afterIds,
    unrelatedControlIds,
  );
  const hitChange = classifyHitChange(before.hit, after.hit);
  const regressed = hitChange === "loss";

  return {
    beforeHit: before.hit,
    afterHit: after.hit,
    hitChange,
    beforeIds,
    afterIds,
    beforeFirstCorrectRank: beforeRank,
    afterFirstCorrectRank: afterRank,
    rankDelta:
      beforeRank !== null && afterRank !== null ? afterRank - beforeRank : null,
    beforeAcceptableInTopFive,
    afterAcceptableInTopFive,
    displacedAcceptableIds,
    distractorsInAfterTopFive,
    controlsInAfterTopFive,
    displacedByDistractor: regressed && distractorsInAfterTopFive.length > 0,
    beforeTokens: before.tokens,
    afterTokens: after.tokens,
    tokenDelta: after.tokens - before.tokens,
    regressed,
  };
}

function summarizeMethod(
  rows: readonly DistractorMethodComparison[],
): DistractorMethodTotals {
  let beforeHits = 0;
  let afterHits = 0;
  let gains = 0;
  let losses = 0;
  let sameHits = 0;
  let sameMisses = 0;
  let displacedAnswers = 0;
  let jobsWithAnyDisplacedAcceptable = 0;
  let displacedByDistractor = 0;
  let beforeTokens = 0;
  let afterTokens = 0;

  for (const row of rows) {
    if (row.beforeHit) beforeHits += 1;
    if (row.afterHit) afterHits += 1;
    if (row.hitChange === "gain") gains += 1;
    else if (row.hitChange === "loss") losses += 1;
    else if (row.hitChange === "same-hit") sameHits += 1;
    else sameMisses += 1;
    if (row.regressed) displacedAnswers += 1;
    if (row.displacedAcceptableIds.length > 0) {
      jobsWithAnyDisplacedAcceptable += 1;
    }
    if (row.displacedByDistractor) displacedByDistractor += 1;
    beforeTokens += row.beforeTokens;
    afterTokens += row.afterTokens;
  }

  return {
    jobs: rows.length,
    beforeHits,
    afterHits,
    gains,
    losses,
    sameHits,
    sameMisses,
    displacedAnswers,
    jobsWithAnyDisplacedAcceptable,
    displacedByDistractor,
    beforeTokens,
    afterTokens,
    tokenDelta: afterTokens - beforeTokens,
  };
}

function summarizeGroup(jobs: readonly DistractorJobComparison[]): {
  index: DistractorMethodTotals;
  plain: DistractorMethodTotals;
} {
  return {
    index: summarizeMethod(jobs.map((job) => job.index)),
    plain: summarizeMethod(jobs.map((job) => job.plain)),
  };
}

/**
 * Compare the same fixture corpus before and after adding independently
 * identified near-duplicate distractors and unrelated controls, reusing
 * comparePairedSearches and keeping acceptable IDs fixed.
 */
export async function compareNearDuplicateDistractors(
  input: NearDuplicateDistractorInput,
): Promise<NearDuplicateDistractorReport> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("input must be an object");
  }
  const { cloned: baseEntries, ids: baseIds } = validateBaseEntries(
    input.baseEntries,
  );
  const {
    entries: additionEntries,
    nearDuplicateIds,
    unrelatedControlIds,
  } = validateAdditions(input.additions, baseIds);
  const additionIds = new Set([...nearDuplicateIds, ...unrelatedControlIds]);
  const jobs = validateJobs(input.jobs, additionIds);

  const afterEntries = [...baseEntries, ...additionEntries];
  const makeIndex = input.indexSearch ?? defaultIndexSearch;
  const makePlain = input.plainSearch ?? plainTextSearch;

  const beforeReport = await comparePairedSearches(
    jobs,
    makeIndex(baseEntries),
    makePlain(baseEntries),
  );
  const afterReport = await comparePairedSearches(
    jobs,
    makeIndex(afterEntries),
    makePlain(afterEntries),
  );

  const jobComparisons: DistractorJobComparison[] = [];
  const regressionsByJob: DistractorRegression[] = [];

  for (let i = 0; i < beforeReport.pairs.length; i++) {
    const beforePair = beforeReport.pairs[i]!;
    const afterPair = afterReport.pairs[i]!;
    const acceptableIds = sortedUnique(beforePair.acceptableIds);
    const acceptable = new Set(acceptableIds);

    for (const wording of ["original", "paraphrase"] as const) {
      const beforeSide = beforePair[wording];
      const afterSide = afterPair[wording];
      if (!beforeSide || !afterSide) continue;

      const index = compareMethod(
        beforeSide.index,
        afterSide.index,
        acceptable,
        nearDuplicateIds,
        unrelatedControlIds,
      );
      const plain = compareMethod(
        beforeSide.plain,
        afterSide.plain,
        acceptable,
        nearDuplicateIds,
        unrelatedControlIds,
      );

      jobComparisons.push({
        jobId: beforeSide.index.id,
        pairId: beforePair.pairId,
        wording,
        acceptableIds,
        index,
        plain,
      });

      for (const [method, comparison] of [
        ["index", index],
        ["plain", plain],
      ] as const) {
        if (comparison.regressed) {
          regressionsByJob.push({
            jobId: beforeSide.index.id,
            pairId: beforePair.pairId,
            wording,
            method,
            beforeFirstCorrectRank: comparison.beforeFirstCorrectRank,
            afterFirstCorrectRank: comparison.afterFirstCorrectRank,
            displacedAcceptableIds: [...comparison.displacedAcceptableIds],
            distractorsInAfterTopFive: [
              ...comparison.distractorsInAfterTopFive,
            ],
            controlsInAfterTopFive: [...comparison.controlsInAfterTopFive],
            displacedByDistractor: comparison.displacedByDistractor,
            beforeTokens: comparison.beforeTokens,
            afterTokens: comparison.afterTokens,
            tokenDelta: comparison.tokenDelta,
          });
        }
      }
    }
  }

  return {
    synthetic: true,
    scopeNote: SCOPE_NOTE,
    beforeReport,
    afterReport,
    missingPartners: beforeReport.missingPartners.map((item) => ({ ...item })),
    additions: {
      total: additionEntries.length,
      nearDuplicateIds: sortedUnique([...nearDuplicateIds]),
      unrelatedControlIds: sortedUnique([...unrelatedControlIds]),
    },
    jobs: jobComparisons,
    totals: {
      original: summarizeGroup(
        jobComparisons.filter((job) => job.wording === "original"),
      ),
      paraphrase: summarizeGroup(
        jobComparisons.filter((job) => job.wording === "paraphrase"),
      ),
      all: summarizeGroup(jobComparisons),
    },
    regressionsByJob,
  };
}

function escapeCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\r\n?|\n/g, " ");
}

function rankLabel(rank: number | null): string {
  return rank === null ? "—" : String(rank);
}

function listLabel(ids: readonly string[]): string {
  return ids.length === 0 ? "—" : ids.map(escapeCell).join(", ");
}

export function nearDuplicateDistractorsMarkdown(
  report: NearDuplicateDistractorReport,
): string {
  const lines = [
    "# Near-duplicate distractor comparison",
    "",
    report.scopeNote,
    "",
    "## Additions",
    "",
    `- Total added listings: ${report.additions.total}`,
    `- Near-duplicate distractors: ${listLabel(report.additions.nearDuplicateIds)}`,
    `- Unrelated controls: ${listLabel(report.additions.unrelatedControlIds)}`,
    "",
    "## Per-job results",
    "",
    "Token deltas are after minus before. Ranks are 1-based positions within the first five results.",
    "",
    "| Job | Pair | Wording | Method | Before rank | After rank | Hit change | Displaced IDs | Distractors in top 5 | Controls in top 5 | Before tokens | After tokens | Token delta |",
    "| --- | --- | --- | --- | ---: | ---: | --- | --- | --- | --- | ---: | ---: | ---: |",
  ];

  for (const job of report.jobs) {
    for (const method of ["index", "plain"] as const) {
      const row = job[method];
      lines.push(
        `| ${escapeCell(job.jobId)} | ${escapeCell(job.pairId)} | ${job.wording} | ${method} | ${rankLabel(row.beforeFirstCorrectRank)} | ${rankLabel(row.afterFirstCorrectRank)} | ${row.hitChange} | ${listLabel(row.displacedAcceptableIds)} | ${listLabel(row.distractorsInAfterTopFive)} | ${listLabel(row.controlsInAfterTopFive)} | ${row.beforeTokens} | ${row.afterTokens} | ${row.tokenDelta} |`,
      );
    }
  }

  lines.push(
    "",
    "## Totals by wording and method",
    "",
    "| Wording | Method | Jobs | Before hits | After hits | Gains | Losses | Displaced answers | Any acceptable displaced | Displaced by distractor | Token delta |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const wording of ["original", "paraphrase", "all"] as const) {
    for (const method of ["index", "plain"] as const) {
      const t = report.totals[wording][method];
      lines.push(
        `| ${wording} | ${method} | ${t.jobs} | ${t.beforeHits} | ${t.afterHits} | ${t.gains} | ${t.losses} | ${t.displacedAnswers} | ${t.jobsWithAnyDisplacedAcceptable} | ${t.displacedByDistractor} | ${t.tokenDelta} |`,
      );
    }
  }

  lines.push("", "## Regressions by job", "");
  if (report.regressionsByJob.length === 0) {
    lines.push("None");
  } else {
    for (const item of report.regressionsByJob) {
      lines.push(
        `- ${escapeCell(item.jobId)} (${escapeCell(item.pairId)}, ${item.wording}, ${item.method}): rank ${rankLabel(item.beforeFirstCorrectRank)} -> ${rankLabel(item.afterFirstCorrectRank)}; displaced ${listLabel(item.displacedAcceptableIds)}; distractors ${listLabel(item.distractorsInAfterTopFive)}; controls ${listLabel(item.controlsInAfterTopFive)}; token delta ${item.tokenDelta}`,
      );
    }
  }

  if (report.missingPartners.length > 0) {
    lines.push("", "## Missing partners", "");
    for (const missing of report.missingPartners) {
      lines.push(
        `- ${escapeCell(missing.pairId)} (missing ${missing.missing})`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
