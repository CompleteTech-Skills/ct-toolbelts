import {
  compareSearches,
  plainTextSearch,
  type JobResult,
  type SampleJob,
  type SearchUnderTest,
} from "../../../experiments/index-comparison.ts";
import type { IndexEntry } from "./index-entry.ts";
import { searchIndex } from "./index-search.ts";
import { inferFields } from "./infer-fields.ts";

export type DescriptionLossSearchFactory = (
  entries: readonly IndexEntry[],
) => SearchUnderTest;

export type DescriptionLossInput = {
  entries: readonly IndexEntry[];
  jobs: readonly SampleJob[];
  /** Optional index search factory; defaults to searchIndex with limit 5. */
  indexSearch?: DescriptionLossSearchFactory;
  /** Optional plain search factory; defaults to plainTextSearch from experiments/index-comparison.ts. */
  plainSearch?: DescriptionLossSearchFactory;
};

export type DescriptionRemovalResult = {
  entries: IndexEntry[];
  removedDescriptionIds: string[];
  alreadyMissingDescriptionIds: string[];
  missingEntryIds: string[];
};

export type HitChange = "lost" | "recovered" | "unchanged";

export type DescriptionLossJobReport = {
  id: string;
  wording: SampleJob["wording"];
  rightIds: string[];
  removedDescriptionIds: string[];
  alreadyMissingDescriptionIds: string[];
  missingEntryIds: string[];
  complete: JobResult;
  withoutDescription: JobResult;
  indexChange: HitChange;
  plainChange: HitChange;
  indexTokenDelta: number;
  plainTokenDelta: number;
  newlyIndexWorse: boolean;
};

export type ConditionTotals = {
  indexHits: number;
  plainHits: number;
  indexTokens: number;
  plainTokens: number;
  indexWorseCount: number;
};

export type DescriptionLossGroupSummary = {
  jobs: number;
  complete: ConditionTotals;
  withoutDescription: ConditionTotals;
  indexHitsLost: number;
  indexHitsRecovered: number;
  indexLostJobIds: string[];
  indexRecoveredJobIds: string[];
  plainHitsLost: number;
  plainHitsRecovered: number;
  plainLostJobIds: string[];
  plainRecoveredJobIds: string[];
  indexTokenDelta: number;
  plainTokenDelta: number;
  completeIndexWorseJobIds: string[];
  withoutDescriptionIndexWorseJobIds: string[];
  newlyIndexWorseJobIds: string[];
  indexRetentionRate: number | null;
  plainRetentionRate: number | null;
};

export type DescriptionLossReport = {
  synthetic: true;
  scopeNote: string;
  corpusSize: number;
  groups: {
    same: DescriptionLossGroupSummary;
    different: DescriptionLossGroupSummary;
    all: DescriptionLossGroupSummary;
  };
  jobs: DescriptionLossJobReport[];
};

const MAX_RESULTS = 5;

const SCOPE_NOTE =
  "Synthetic offline comparison (HOLD pending #186, #83). Measures how often search still finds an acceptable answer when its description is omitted and inference is rebuilt from remaining inputs. Does not infer live site performance or tune ranking. Token counts use the shared one-per-four-code-point estimate, not tokenizer measurements.";

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

function validateEntries(entries: readonly IndexEntry[]): IndexEntry[] {
  if (!Array.isArray(entries)) {
    throw new TypeError("entries must be an array");
  }
  const seen = new Set<string>();
  const cloned: IndexEntry[] = [];
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new TypeError("each entry must be an object");
    }
    if (typeof entry.id !== "string" || entry.id.trim().length === 0) {
      throw new TypeError("entry id must be a non-empty string");
    }
    if (typeof entry.name !== "string" || entry.name.trim().length === 0) {
      throw new TypeError(`entry name must be a non-empty string: ${entry.id}`);
    }
    if (seen.has(entry.id)) {
      throw new Error(`repeated entry id: ${entry.id}`);
    }
    seen.add(entry.id);
    cloned.push(structuredClone(entry));
  }
  cloned.sort((a, b) => compareCodeUnits(a.id, b.id));
  return cloned;
}

function validateJobs(jobs: readonly SampleJob[]): SampleJob[] {
  if (!Array.isArray(jobs)) {
    throw new TypeError("jobs must be an array");
  }
  if (jobs.length === 0) {
    throw new Error("jobs must not be empty");
  }
  const seen = new Set<string>();
  const validated: SampleJob[] = [];
  for (const job of jobs) {
    if (job === null || typeof job !== "object" || Array.isArray(job)) {
      throw new TypeError("each job must be an object");
    }
    if (typeof job.id !== "string" || job.id.trim().length === 0) {
      throw new TypeError("job id must be a non-empty string");
    }
    if (seen.has(job.id)) {
      throw new Error(`repeated job id: ${job.id}`);
    }
    seen.add(job.id);
    if (typeof job.query !== "string" || job.query.trim().length === 0) {
      throw new Error(`blank query for job: ${job.id}`);
    }
    if (
      !Array.isArray(job.rightIds) ||
      job.rightIds.length === 0 ||
      job.rightIds.some(
        (id: unknown) => typeof id !== "string" || id.trim().length === 0,
      )
    ) {
      throw new Error(`empty rightIds for job: ${job.id}`);
    }
    if (job.wording !== "same" && job.wording !== "different") {
      throw new Error(`invalid wording for job: ${job.id}`);
    }
    const rightIds = Array.from(new Set<string>(job.rightIds)).sort(
      compareCodeUnits,
    );
    validated.push({
      id: job.id,
      query: job.query,
      rightIds,
      wording: job.wording,
    });
  }
  validated.sort((a, b) => compareCodeUnits(a.id, b.id));
  return validated;
}

function defaultIndexSearch(entries: readonly IndexEntry[]): SearchUnderTest {
  const snapshot = entries.map((entry) => structuredClone(entry));
  return async (query: string) => {
    const result = searchIndex(snapshot, { text: query, limit: MAX_RESULTS });
    return {
      ids: result.hits.map((hit) => hit.id),
      text: result.hits.map((hit) => hit.line).join("\n"),
    };
  };
}

/**
 * Clone entries and remove descriptions from the specified target IDs.
 * For each target entry, inference is rebuilt from remaining inputs so
 * description-derived worked-out fields are not carried over while independent
 * stated metadata is preserved. Non-target distractor entries remain unchanged.
 */
export function removeDescriptionsFromEntries(
  entries: readonly IndexEntry[],
  targetIds: readonly string[],
): DescriptionRemovalResult {
  if (!Array.isArray(targetIds)) {
    throw new TypeError("targetIds must be an array");
  }
  const cloned = validateEntries(entries);
  const targets = new Set<string>();
  for (const id of targetIds) {
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new TypeError("target id must be a non-empty string");
    }
    targets.add(id);
  }

  const removedDescriptionIds: string[] = [];
  const alreadyMissingDescriptionIds: string[] = [];
  const foundTargets = new Set<string>();

  const reduced = cloned.map((entry) => {
    if (!targets.has(entry.id)) {
      return entry;
    }
    foundTargets.add(entry.id);
    if (entry.description !== undefined) {
      removedDescriptionIds.push(entry.id);
    } else {
      alreadyMissingDescriptionIds.push(entry.id);
    }
    const stripped: IndexEntry = { ...entry };
    delete stripped.description;
    return inferFields(stripped);
  });

  const missingEntryIds = [...targets]
    .filter((id) => !foundTargets.has(id))
    .sort(compareCodeUnits);

  return {
    entries: reduced,
    removedDescriptionIds: removedDescriptionIds.sort(compareCodeUnits),
    alreadyMissingDescriptionIds:
      alreadyMissingDescriptionIds.sort(compareCodeUnits),
    missingEntryIds,
  };
}

function hitChange(beforeHit: boolean, afterHit: boolean): HitChange {
  if (beforeHit && !afterHit) return "lost";
  if (!beforeHit && afterHit) return "recovered";
  return "unchanged";
}

function summarizeGroup(
  jobs: readonly DescriptionLossJobReport[],
): DescriptionLossGroupSummary {
  const complete: ConditionTotals = {
    indexHits: 0,
    plainHits: 0,
    indexTokens: 0,
    plainTokens: 0,
    indexWorseCount: 0,
  };
  const withoutDescription: ConditionTotals = {
    indexHits: 0,
    plainHits: 0,
    indexTokens: 0,
    plainTokens: 0,
    indexWorseCount: 0,
  };

  const indexLostJobIds: string[] = [];
  const indexRecoveredJobIds: string[] = [];
  const plainLostJobIds: string[] = [];
  const plainRecoveredJobIds: string[] = [];
  const completeIndexWorseJobIds: string[] = [];
  const withoutDescriptionIndexWorseJobIds: string[] = [];
  const newlyIndexWorseJobIds: string[] = [];

  for (const job of jobs) {
    if (job.complete.index.hit) complete.indexHits += 1;
    if (job.complete.plain.hit) complete.plainHits += 1;
    complete.indexTokens += job.complete.index.tokens;
    complete.plainTokens += job.complete.plain.tokens;
    if (job.complete.worse) {
      complete.indexWorseCount += 1;
      completeIndexWorseJobIds.push(job.id);
    }

    if (job.withoutDescription.index.hit) withoutDescription.indexHits += 1;
    if (job.withoutDescription.plain.hit) withoutDescription.plainHits += 1;
    withoutDescription.indexTokens += job.withoutDescription.index.tokens;
    withoutDescription.plainTokens += job.withoutDescription.plain.tokens;
    if (job.withoutDescription.worse) {
      withoutDescription.indexWorseCount += 1;
      withoutDescriptionIndexWorseJobIds.push(job.id);
      if (job.newlyIndexWorse) {
        newlyIndexWorseJobIds.push(job.id);
      }
    }

    if (job.indexChange === "lost") indexLostJobIds.push(job.id);
    if (job.indexChange === "recovered") indexRecoveredJobIds.push(job.id);
    if (job.plainChange === "lost") plainLostJobIds.push(job.id);
    if (job.plainChange === "recovered") plainRecoveredJobIds.push(job.id);
  }

  return {
    jobs: jobs.length,
    complete,
    withoutDescription,
    indexHitsLost: indexLostJobIds.length,
    indexHitsRecovered: indexRecoveredJobIds.length,
    indexLostJobIds,
    indexRecoveredJobIds,
    plainHitsLost: plainLostJobIds.length,
    plainHitsRecovered: plainRecoveredJobIds.length,
    plainLostJobIds,
    plainRecoveredJobIds,
    indexTokenDelta: withoutDescription.indexTokens - complete.indexTokens,
    plainTokenDelta: withoutDescription.plainTokens - complete.plainTokens,
    completeIndexWorseJobIds,
    withoutDescriptionIndexWorseJobIds,
    newlyIndexWorseJobIds,
    indexRetentionRate:
      complete.indexHits > 0
        ? (complete.indexHits - indexLostJobIds.length) / complete.indexHits
        : null,
    plainRetentionRate:
      complete.plainHits > 0
        ? (complete.plainHits - plainLostJobIds.length) / complete.plainHits
        : null,
  };
}

/**
 * Compare index and plain-text searches on a complete corpus versus per-job
 * copies where descriptions are removed from that job's acceptable answers and
 * worked-out inference is rebuilt from remaining inputs.
 */
export async function compareDescriptionLoss(
  input: DescriptionLossInput,
): Promise<DescriptionLossReport> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("input must be an object");
  }
  const buildIndex = input.indexSearch ?? defaultIndexSearch;
  const buildPlain = input.plainSearch ?? plainTextSearch;
  if (typeof buildIndex !== "function") {
    throw new TypeError("indexSearch must be a function");
  }
  if (typeof buildPlain !== "function") {
    throw new TypeError("plainSearch must be a function");
  }

  const completeEntries = validateEntries(input.entries);
  const jobs = validateJobs(input.jobs);

  const completeIndex = buildIndex(
    completeEntries.map((entry) => structuredClone(entry)),
  );
  const completePlain = buildPlain(
    completeEntries.map((entry) => structuredClone(entry)),
  );
  const completeComparison = await compareSearches(
    jobs,
    completeIndex,
    completePlain,
  );
  const completeById = new Map<string, JobResult>(
    completeComparison.jobs.map((result) => [result.id, result]),
  );

  const jobReports: DescriptionLossJobReport[] = [];

  for (const job of jobs) {
    const removal = removeDescriptionsFromEntries(
      completeEntries,
      job.rightIds,
    );
    const reducedIndex = buildIndex(
      removal.entries.map((entry) => structuredClone(entry)),
    );
    const reducedPlain = buildPlain(
      removal.entries.map((entry) => structuredClone(entry)),
    );
    const reducedComparison = await compareSearches(
      [job],
      reducedIndex,
      reducedPlain,
    );
    const withoutDescription = reducedComparison.jobs[0]!;
    const complete = completeById.get(job.id)!;

    jobReports.push({
      id: job.id,
      wording: job.wording,
      rightIds: [...job.rightIds],
      removedDescriptionIds: removal.removedDescriptionIds,
      alreadyMissingDescriptionIds: removal.alreadyMissingDescriptionIds,
      missingEntryIds: removal.missingEntryIds,
      complete,
      withoutDescription,
      indexChange: hitChange(complete.index.hit, withoutDescription.index.hit),
      plainChange: hitChange(complete.plain.hit, withoutDescription.plain.hit),
      indexTokenDelta: withoutDescription.index.tokens - complete.index.tokens,
      plainTokenDelta: withoutDescription.plain.tokens - complete.plain.tokens,
      newlyIndexWorse: withoutDescription.worse && !complete.worse,
    });
  }

  const sameJobs = jobReports.filter((job) => job.wording === "same");
  const differentJobs = jobReports.filter((job) => job.wording === "different");

  return {
    synthetic: true,
    scopeNote: SCOPE_NOTE,
    corpusSize: completeEntries.length,
    groups: {
      same: summarizeGroup(sameJobs),
      different: summarizeGroup(differentJobs),
      all: summarizeGroup(jobReports),
    },
    jobs: jobReports,
  };
}

function formatRate(rate: number | null): string {
  return rate === null ? "n/a" : `${Math.round(rate * 1000) / 10}%`;
}

function formatGroupRow(
  label: string,
  group: DescriptionLossGroupSummary,
): string {
  return `| ${label} | ${group.jobs} | ${group.complete.indexHits} | ${group.withoutDescription.indexHits} | ${formatRate(group.indexRetentionRate)} | ${group.indexHitsLost} | ${group.indexHitsRecovered} | ${group.complete.plainHits} | ${group.withoutDescription.plainHits} | ${formatRate(group.plainRetentionRate)} | ${group.plainHitsLost} | ${group.plainHitsRecovered} | ${group.complete.indexTokens} | ${group.withoutDescription.indexTokens} | ${group.complete.plainTokens} | ${group.withoutDescription.plainTokens} |`;
}

function formatIdList(ids: readonly string[]): string {
  return ids.length === 0 ? "None" : ids.map(escapeCell).join(", ");
}

export function descriptionLossMarkdown(report: DescriptionLossReport): string {
  const lines: string[] = [
    "# Search comparison under description loss (synthetic)",
    "",
    `> ${report.scopeNote}`,
    "",
    `- Synthetic corpus entries: ${report.corpusSize}`,
    `- Compared jobs: ${report.groups.all.jobs} (same: ${report.groups.same.jobs}, different: ${report.groups.different.jobs})`,
    "",
    "## Summary by wording",
    "",
    "| Wording | Jobs | Index full | Index no-desc | Index kept | Index lost | Index recovered | Plain full | Plain no-desc | Plain kept | Plain lost | Plain recovered | Index tok full | Index tok no-desc | Plain tok full | Plain tok no-desc |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    formatGroupRow("same", report.groups.same),
    formatGroupRow("different", report.groups.different),
    formatGroupRow("all", report.groups.all),
    "",
    "## Lost and recovered top-five hits",
    "",
    `- Index lost (same): ${formatIdList(report.groups.same.indexLostJobIds)}`,
    `- Index recovered (same): ${formatIdList(report.groups.same.indexRecoveredJobIds)}`,
    `- Index lost (different): ${formatIdList(report.groups.different.indexLostJobIds)}`,
    `- Index recovered (different): ${formatIdList(report.groups.different.indexRecoveredJobIds)}`,
    `- Plain lost (same): ${formatIdList(report.groups.same.plainLostJobIds)}`,
    `- Plain recovered (same): ${formatIdList(report.groups.same.plainRecoveredJobIds)}`,
    `- Plain lost (different): ${formatIdList(report.groups.different.plainLostJobIds)}`,
    `- Plain recovered (different): ${formatIdList(report.groups.different.plainRecoveredJobIds)}`,
    "",
    "## Per-job results",
    "",
    "| Job | Wording | Removed descs | Already missing | Index full | Index no-desc | Index change | Index tok delta | Plain full | Plain no-desc | Plain change | Plain tok delta | Newly worse |",
    "| --- | --- | ---: | ---: | --- | --- | --- | ---: | --- | --- | --- | ---: | --- |",
  ];

  for (const job of report.jobs) {
    lines.push(
      `| ${escapeCell(job.id)} | ${job.wording} | ${job.removedDescriptionIds.length} | ${job.alreadyMissingDescriptionIds.length} | ${job.complete.index.hit ? "hit" : "miss"} (${job.complete.index.tokens}) | ${job.withoutDescription.index.hit ? "hit" : "miss"} (${job.withoutDescription.index.tokens}) | ${job.indexChange} | ${job.indexTokenDelta} | ${job.complete.plain.hit ? "hit" : "miss"} (${job.complete.plain.tokens}) | ${job.withoutDescription.plain.hit ? "hit" : "miss"} (${job.withoutDescription.plain.tokens}) | ${job.plainChange} | ${job.plainTokenDelta} | ${job.newlyIndexWorse ? "yes" : "no"} |`,
    );
  }

  lines.push("", "## Newly worse jobs for the index", "");
  if (report.groups.all.newlyIndexWorseJobIds.length === 0) {
    lines.push("None");
  } else {
    for (const id of report.groups.all.newlyIndexWorseJobIds) {
      const job = report.jobs.find((item) => item.id === id);
      if (!job) continue;
      const reason =
        job.withoutDescription.plain.hit && !job.withoutDescription.index.hit
          ? "plain hit, index missed"
          : `same hit result (${job.withoutDescription.index.hit ? "hit" : "miss"}), more tokens (${job.withoutDescription.index.tokens} > ${job.withoutDescription.plain.tokens})`;
      lines.push(`- ${escapeCell(job.id)} (${job.wording}): ${reason}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
