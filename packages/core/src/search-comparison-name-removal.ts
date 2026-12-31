import type { IndexEntry } from "./index-entry.ts";
import { estimateItemSize } from "./item-size.ts";

export type NameRemovalWording = "literal" | "paraphrase";

export type NameRemovalCandidateSample = {
  id: string;
  expectedIntent: string;
  query: { text: string } | null;
  acceptableResultIds: readonly string[];
  wording: string;
};

export type NameRemovalJob = {
  id: string;
  query: string;
  rightIds: readonly string[];
  wording: NameRemovalWording;
};

export type SelectedNameRemovalJobs = {
  jobs: NameRemovalJob[];
  excludedNoSearchIds: string[];
};

export type NameRemovalSearchAnswer = {
  ids: readonly string[];
  text: string;
};

export type NameRemovalSearch = (
  query: string,
) => Promise<NameRemovalSearchAnswer>;

export type NameRemovalSearchFactory = (
  entries: readonly IndexEntry[],
) => NameRemovalSearch;

export type NameRemovalInput = {
  entries: readonly IndexEntry[];
  jobs: readonly NameRemovalJob[];
  buildIndex: NameRemovalSearchFactory;
  buildPlain: NameRemovalSearchFactory;
  excludedNoSearchIds?: readonly string[];
};

export type NeutralLabelAssignment = {
  id: string;
  originalName: string;
  neutralName: string;
};

export type NeutralizedCorpus = {
  entries: IndexEntry[];
  labels: NeutralLabelAssignment[];
};

export type HitChange = "lost" | "gained" | "unchanged";

export type MethodSnapshot = {
  hit: boolean;
  tokens: number;
  ids: string[];
  firstAcceptableRank: number | null;
};

export type ConditionSnapshot = {
  index: MethodSnapshot;
  plain: MethodSnapshot;
  indexWorse: boolean;
};

export type NameRemovalJobReport = {
  id: string;
  wording: NameRemovalWording;
  original: ConditionSnapshot;
  neutral: ConditionSnapshot;
  indexChange: HitChange;
  plainChange: HitChange;
  indexTokenDelta: number;
  plainTokenDelta: number;
};

export type ConditionTotals = {
  indexHits: number;
  plainHits: number;
  indexTokens: number;
  plainTokens: number;
  indexWorseCount: number;
};

export type GroupSummary = {
  jobs: number;
  original: ConditionTotals;
  neutral: ConditionTotals;
  indexHitsLost: number;
  indexHitsGained: number;
  indexLostJobIds: string[];
  indexGainedJobIds: string[];
  plainHitsLost: number;
  plainHitsGained: number;
  plainLostJobIds: string[];
  plainGainedJobIds: string[];
  indexTokenDelta: number;
  plainTokenDelta: number;
  originalIndexWorseJobIds: string[];
  neutralIndexWorseJobIds: string[];
  newlyIndexWorseJobIds: string[];
};

export type NameRemovalReport = {
  synthetic: true;
  scopeNote: string;
  corpusSize: number;
  labels: NeutralLabelAssignment[];
  excludedNoSearchIds: string[];
  groups: {
    literal: GroupSummary;
    paraphrase: GroupSummary;
    all: GroupSummary;
  };
  jobs: NameRemovalJobReport[];
};

const MAX_RESULTS = 5;

const SCOPE_NOTE =
  "Synthetic offline comparison (HOLD pending #186, #83). Measures name reliance on a synthetic corpus only; does not infer live site performance or tune ranking. Token counts use the shared one-per-four-code-point estimate, not tokenizer measurements.";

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
  return cloned;
}

function validateJobs(jobs: readonly NameRemovalJob[]): NameRemovalJob[] {
  if (!Array.isArray(jobs)) {
    throw new TypeError("jobs must be an array");
  }
  const seen = new Set<string>();
  const validated: NameRemovalJob[] = [];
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
      throw new Error(`empty or invalid rightIds for job: ${job.id}`);
    }
    if (job.wording !== "literal" && job.wording !== "paraphrase") {
      throw new Error(`invalid wording for job: ${job.id}`);
    }
    validated.push({
      id: job.id,
      query: job.query,
      rightIds: [...job.rightIds],
      wording: job.wording,
    });
  }
  validated.sort((a, b) => compareCodeUnits(a.id, b.id));
  return validated;
}

/**
 * Filter candidate search samples to keep literal and paraphrase jobs while
 * excluding no-search cases.
 */
export function selectNameRemovalJobs(
  samples: readonly NameRemovalCandidateSample[],
): SelectedNameRemovalJobs {
  if (!Array.isArray(samples)) {
    throw new TypeError("samples must be an array");
  }
  const jobs: NameRemovalJob[] = [];
  const excludedNoSearchIds: string[] = [];
  const seenIds = new Set<string>();

  for (const sample of samples) {
    if (
      sample === null ||
      typeof sample !== "object" ||
      Array.isArray(sample)
    ) {
      throw new TypeError("each sample must be an object");
    }
    if (typeof sample.id !== "string" || sample.id.trim().length === 0) {
      throw new TypeError("sample id must be a non-empty string");
    }
    if (seenIds.has(sample.id)) {
      throw new Error(`repeated sample id: ${sample.id}`);
    }
    seenIds.add(sample.id);

    if (sample.expectedIntent === "no-search" || sample.query === null) {
      excludedNoSearchIds.push(sample.id);
      continue;
    }

    if (
      typeof sample.query.text !== "string" ||
      sample.query.text.trim().length === 0
    ) {
      throw new Error(`blank query for sample: ${sample.id}`);
    }
    if (sample.wording !== "literal" && sample.wording !== "paraphrase") {
      throw new Error(
        `sample ${sample.id} must have wording "literal" or "paraphrase"`,
      );
    }
    if (sample.acceptableResultIds.length === 0) {
      throw new Error(`empty acceptableResultIds for sample: ${sample.id}`);
    }

    jobs.push({
      id: sample.id,
      query: sample.query.text,
      rightIds: [...sample.acceptableResultIds],
      wording: sample.wording,
    });
  }

  jobs.sort((a, b) => compareCodeUnits(a.id, b.id));
  excludedNoSearchIds.sort(compareCodeUnits);
  return { jobs, excludedNoSearchIds };
}

/**
 * Clone entries and replace only display names with deterministic neutral
 * unique labels derived from sorted entry IDs. All IDs, descriptions, and
 * metadata remain unchanged.
 */
export function replaceDisplayNamesWithNeutralLabels(
  entries: readonly IndexEntry[],
): NeutralizedCorpus {
  const cloned = validateEntries(entries);
  const sortedById = [...cloned].sort((a, b) => compareCodeUnits(a.id, b.id));
  const width = Math.max(3, String(sortedById.length).length);
  const labelById = new Map<string, string>();
  const labels: NeutralLabelAssignment[] = [];

  for (let i = 0; i < sortedById.length; i += 1) {
    const entry = sortedById[i]!;
    const neutralName = `neutral-${String(i + 1).padStart(width, "0")}`;
    labelById.set(entry.id, neutralName);
    labels.push({
      id: entry.id,
      originalName: entry.name,
      neutralName,
    });
  }

  const neutralizedEntries = sortedById.map((entry) => ({
    ...entry,
    name: labelById.get(entry.id)!,
  }));

  return { entries: neutralizedEntries, labels };
}

function hitChange(beforeHit: boolean, afterHit: boolean): HitChange {
  if (beforeHit && !afterHit) return "lost";
  if (!beforeHit && afterHit) return "gained";
  return "unchanged";
}

function buildMethodSnapshot(
  answer: NameRemovalSearchAnswer,
  rightIds: ReadonlySet<string>,
): MethodSnapshot {
  const topFive = answer.ids.slice(0, MAX_RESULTS);
  const firstIdx = topFive.findIndex((id) => rightIds.has(id));
  return {
    hit: firstIdx >= 0,
    tokens: estimateItemSize(answer.text),
    ids: [...topFive],
    firstAcceptableRank: firstIdx < 0 ? null : firstIdx + 1,
  };
}

function isIndexWorse(index: MethodSnapshot, plain: MethodSnapshot): boolean {
  return (
    (plain.hit && !index.hit) ||
    (plain.hit === index.hit && index.tokens > plain.tokens)
  );
}

function summarizeGroup(jobs: readonly NameRemovalJobReport[]): GroupSummary {
  const original: ConditionTotals = {
    indexHits: 0,
    plainHits: 0,
    indexTokens: 0,
    plainTokens: 0,
    indexWorseCount: 0,
  };
  const neutral: ConditionTotals = {
    indexHits: 0,
    plainHits: 0,
    indexTokens: 0,
    plainTokens: 0,
    indexWorseCount: 0,
  };

  const indexLostJobIds: string[] = [];
  const indexGainedJobIds: string[] = [];
  const plainLostJobIds: string[] = [];
  const plainGainedJobIds: string[] = [];
  const originalIndexWorseJobIds: string[] = [];
  const neutralIndexWorseJobIds: string[] = [];
  const newlyIndexWorseJobIds: string[] = [];

  for (const job of jobs) {
    if (job.original.index.hit) original.indexHits += 1;
    if (job.original.plain.hit) original.plainHits += 1;
    original.indexTokens += job.original.index.tokens;
    original.plainTokens += job.original.plain.tokens;
    if (job.original.indexWorse) {
      original.indexWorseCount += 1;
      originalIndexWorseJobIds.push(job.id);
    }

    if (job.neutral.index.hit) neutral.indexHits += 1;
    if (job.neutral.plain.hit) neutral.plainHits += 1;
    neutral.indexTokens += job.neutral.index.tokens;
    neutral.plainTokens += job.neutral.plain.tokens;
    if (job.neutral.indexWorse) {
      neutral.indexWorseCount += 1;
      neutralIndexWorseJobIds.push(job.id);
      if (!job.original.indexWorse) {
        newlyIndexWorseJobIds.push(job.id);
      }
    }

    if (job.indexChange === "lost") indexLostJobIds.push(job.id);
    if (job.indexChange === "gained") indexGainedJobIds.push(job.id);
    if (job.plainChange === "lost") plainLostJobIds.push(job.id);
    if (job.plainChange === "gained") plainGainedJobIds.push(job.id);
  }

  return {
    jobs: jobs.length,
    original,
    neutral,
    indexHitsLost: indexLostJobIds.length,
    indexHitsGained: indexGainedJobIds.length,
    indexLostJobIds,
    indexGainedJobIds,
    plainHitsLost: plainLostJobIds.length,
    plainHitsGained: plainGainedJobIds.length,
    plainLostJobIds,
    plainGainedJobIds,
    indexTokenDelta: neutral.indexTokens - original.indexTokens,
    plainTokenDelta: neutral.plainTokens - original.plainTokens,
    originalIndexWorseJobIds,
    neutralIndexWorseJobIds,
    newlyIndexWorseJobIds,
  };
}

/**
 * Compare index and plain-text searches on a corpus with original display names
 * versus a cloned copy whose display names are replaced by neutral unique labels.
 */
export async function compareNameRemoval(
  input: NameRemovalInput,
): Promise<NameRemovalReport> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("input must be an object");
  }
  if (typeof input.buildIndex !== "function") {
    throw new TypeError("buildIndex must be a function");
  }
  if (typeof input.buildPlain !== "function") {
    throw new TypeError("buildPlain must be a function");
  }

  const originalEntries = validateEntries(input.entries).sort((a, b) =>
    compareCodeUnits(a.id, b.id),
  );
  const { entries: neutralEntries, labels } =
    replaceDisplayNamesWithNeutralLabels(originalEntries);
  const jobs = validateJobs(input.jobs);
  const excludedNoSearchIds = [
    ...new Set(input.excludedNoSearchIds ?? []),
  ].sort(compareCodeUnits);

  const originalIndex = input.buildIndex(
    originalEntries.map((entry) => structuredClone(entry)),
  );
  const originalPlain = input.buildPlain(
    originalEntries.map((entry) => structuredClone(entry)),
  );
  const neutralIndex = input.buildIndex(
    neutralEntries.map((entry) => structuredClone(entry)),
  );
  const neutralPlain = input.buildPlain(
    neutralEntries.map((entry) => structuredClone(entry)),
  );

  const jobReports: NameRemovalJobReport[] = [];

  for (const job of jobs) {
    const rightIds = new Set(job.rightIds);
    const originalIndexAnswer = await originalIndex(job.query);
    const originalPlainAnswer = await originalPlain(job.query);
    const neutralIndexAnswer = await neutralIndex(job.query);
    const neutralPlainAnswer = await neutralPlain(job.query);

    const originalIndexSnap = buildMethodSnapshot(
      originalIndexAnswer,
      rightIds,
    );
    const originalPlainSnap = buildMethodSnapshot(
      originalPlainAnswer,
      rightIds,
    );
    const neutralIndexSnap = buildMethodSnapshot(neutralIndexAnswer, rightIds);
    const neutralPlainSnap = buildMethodSnapshot(neutralPlainAnswer, rightIds);

    jobReports.push({
      id: job.id,
      wording: job.wording,
      original: {
        index: originalIndexSnap,
        plain: originalPlainSnap,
        indexWorse: isIndexWorse(originalIndexSnap, originalPlainSnap),
      },
      neutral: {
        index: neutralIndexSnap,
        plain: neutralPlainSnap,
        indexWorse: isIndexWorse(neutralIndexSnap, neutralPlainSnap),
      },
      indexChange: hitChange(originalIndexSnap.hit, neutralIndexSnap.hit),
      plainChange: hitChange(originalPlainSnap.hit, neutralPlainSnap.hit),
      indexTokenDelta: neutralIndexSnap.tokens - originalIndexSnap.tokens,
      plainTokenDelta: neutralPlainSnap.tokens - originalPlainSnap.tokens,
    });
  }

  const literalJobs = jobReports.filter((job) => job.wording === "literal");
  const paraphraseJobs = jobReports.filter(
    (job) => job.wording === "paraphrase",
  );

  return {
    synthetic: true,
    scopeNote: SCOPE_NOTE,
    corpusSize: originalEntries.length,
    labels,
    excludedNoSearchIds,
    groups: {
      literal: summarizeGroup(literalJobs),
      paraphrase: summarizeGroup(paraphraseJobs),
      all: summarizeGroup(jobReports),
    },
    jobs: jobReports,
  };
}

function formatGroupRow(label: string, group: GroupSummary): string {
  return `| ${label} | ${group.jobs} | ${group.original.indexHits} | ${group.neutral.indexHits} | ${group.indexHitsLost} | ${group.indexHitsGained} | ${group.original.plainHits} | ${group.neutral.plainHits} | ${group.plainHitsLost} | ${group.plainHitsGained} | ${group.original.indexTokens} | ${group.neutral.indexTokens} | ${group.original.plainTokens} | ${group.neutral.plainTokens} |`;
}

function formatIdList(ids: readonly string[]): string {
  return ids.length === 0 ? "None" : ids.map(escapeCell).join(", ");
}

export function nameRemovalMarkdown(report: NameRemovalReport): string {
  const lines: string[] = [
    "# Search comparison under neutral display names (synthetic)",
    "",
    `> ${report.scopeNote}`,
    "",
    `- Synthetic corpus entries: ${report.corpusSize}`,
    `- Compared jobs: ${report.groups.all.jobs} (literal: ${report.groups.literal.jobs}, paraphrase: ${report.groups.paraphrase.jobs})`,
    `- Excluded no-search cases: ${report.excludedNoSearchIds.length}`,
    "",
    "## Summary by query wording",
    "",
    "| Group | Jobs | Index orig | Index neut | Index lost | Index gained | Plain orig | Plain neut | Plain lost | Plain gained | Index tok orig | Index tok neut | Plain tok orig | Plain tok neut |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    formatGroupRow("literal", report.groups.literal),
    formatGroupRow("paraphrase", report.groups.paraphrase),
    formatGroupRow("all", report.groups.all),
    "",
    "## Top-five hits lost and gained",
    "",
    `- Index lost (literal): ${formatIdList(report.groups.literal.indexLostJobIds)}`,
    `- Index gained (literal): ${formatIdList(report.groups.literal.indexGainedJobIds)}`,
    `- Index lost (paraphrase): ${formatIdList(report.groups.paraphrase.indexLostJobIds)}`,
    `- Index gained (paraphrase): ${formatIdList(report.groups.paraphrase.indexGainedJobIds)}`,
    `- Plain lost (literal): ${formatIdList(report.groups.literal.plainLostJobIds)}`,
    `- Plain gained (literal): ${formatIdList(report.groups.literal.plainGainedJobIds)}`,
    `- Plain lost (paraphrase): ${formatIdList(report.groups.paraphrase.plainLostJobIds)}`,
    `- Plain gained (paraphrase): ${formatIdList(report.groups.paraphrase.plainGainedJobIds)}`,
    "",
    "## Per-job results",
    "",
  ];

  if (report.jobs.length === 0) {
    lines.push("None");
  } else {
    lines.push(
      "| Job | Wording | Index orig | Index neut | Index change | Index tok delta | Plain orig | Plain neut | Plain change | Plain tok delta | Worse orig | Worse neut |",
      "| --- | --- | --- | --- | --- | ---: | --- | --- | --- | ---: | --- | --- |",
    );
    for (const job of report.jobs) {
      lines.push(
        `| ${escapeCell(job.id)} | ${job.wording} | ${job.original.index.hit ? "hit" : "miss"} (${job.original.index.tokens}) | ${job.neutral.index.hit ? "hit" : "miss"} (${job.neutral.index.tokens}) | ${job.indexChange} | ${job.indexTokenDelta} | ${job.original.plain.hit ? "hit" : "miss"} (${job.original.plain.tokens}) | ${job.neutral.plain.hit ? "hit" : "miss"} (${job.neutral.plain.tokens}) | ${job.plainChange} | ${job.plainTokenDelta} | ${job.original.indexWorse ? "yes" : "no"} | ${job.neutral.indexWorse ? "yes" : "no"} |`,
      );
    }
  }

  lines.push("", "## Jobs where the index fares worse (neutral names)", "");
  const worseNeutral = report.jobs.filter((job) => job.neutral.indexWorse);
  if (worseNeutral.length === 0) {
    lines.push("None");
  } else {
    for (const job of worseNeutral) {
      const reason =
        job.neutral.plain.hit && !job.neutral.index.hit
          ? "plain hit, index missed"
          : `same hit result (${job.neutral.index.hit ? "hit" : "miss"}), more tokens (${job.neutral.index.tokens} > ${job.neutral.plain.tokens})`;
      lines.push(`- ${escapeCell(job.id)} (${job.wording}): ${reason}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
