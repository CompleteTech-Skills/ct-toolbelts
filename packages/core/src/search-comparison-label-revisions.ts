import {
  compareSearches,
  plainTextSearch,
  type Comparison,
  type JobResult,
  type SampleJob,
  type SearchAnswer,
  type SearchUnderTest,
} from "../../../experiments/index-comparison.ts";
import { checkIndexEntry, type IndexEntry } from "./index-entry.ts";
import { diffIndexEntryProvenance } from "./index-entry-provenance-diff.ts";
import { searchIndex } from "./index-search.ts";

export type RevisionableLabelField =
  "kind" | "tasks" | "category" | "useCases" | "provider" | "sources";

export type SyntheticLabelCorrection = {
  id: string;
  description: string;
  synthetic: true;
  entryId: string;
  field: RevisionableLabelField;
  reason: string;
};

export type IndexSearchFactory = (
  entries: readonly IndexEntry[],
) => SearchUnderTest;

export type LabelRevisionInput = {
  correction: SyntheticLabelCorrection;
  jobs: readonly SampleJob[];
  beforeEntries: readonly IndexEntry[];
  afterEntries: readonly IndexEntry[];
  /** Optional custom index search factory; defaults to searchIndex over the supplied entries. */
  indexSearch?: IndexSearchFactory;
};

export type HitChange = "gained" | "lost" | "unchanged";

export type PopulationDiff = {
  matchedIds: string[];
  addedIds: string[];
  removedIds: string[];
};

export type LabelRevisionJobReport = {
  id: string;
  wording: "same" | "different";
  before: {
    index: { hit: boolean; tokens: number };
    plain: { hit: boolean; tokens: number };
    worse: boolean;
  };
  after: {
    index: { hit: boolean; tokens: number };
    plain: { hit: boolean; tokens: number };
    worse: boolean;
  };
  indexChange: HitChange;
  plainChange: HitChange;
  indexTokenDelta: number;
  plainTokenDelta: number;
};

export type IndexAdvantageSide = {
  hitAdvantage: number;
  tokenAdvantage: number;
};

export type IndexAdvantage = {
  before: IndexAdvantageSide;
  after: IndexAdvantageSide;
  hitDelta: number;
  tokenDelta: number;
};

export type LabelRevisionReport = {
  synthetic: true;
  scopeNote: string;
  correction: SyntheticLabelCorrection;
  populationStatus: "matched" | "differing";
  populationDiff: PopulationDiff;
  plainBaselineIdentical: boolean;
  plainBaselineMismatches: string[];
  before: Comparison;
  after: Comparison;
  jobs: LabelRevisionJobReport[];
  gainedJobs: string[];
  lostJobs: string[];
  advantage: IndexAdvantage;
  provenanceChanged: boolean;
};

const MAX_RESULTS = 5;

const SCOPE_NOTE =
  "Synthetic offline label revision only; does not infer real site performance, collect listings, or tune ranking.";

const REVISIONABLE_FIELDS: ReadonlySet<string> =
  new Set<RevisionableLabelField>([
    "kind",
    "tasks",
    "category",
    "useCases",
    "provider",
    "sources",
  ]);

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

function requireNonBlank(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function validateCorrection(value: unknown): SyntheticLabelCorrection {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("correction must be an object");
  }
  const record = value as Record<string, unknown>;
  if (record.synthetic !== true) {
    throw new Error("correction must be explicitly labelled synthetic: true");
  }
  const id = requireNonBlank(record.id, "correction.id");
  const description = requireNonBlank(
    record.description,
    "correction.description",
  );
  const entryId = requireNonBlank(record.entryId, "correction.entryId");
  const reason = requireNonBlank(record.reason, "correction.reason");
  if (
    typeof record.field !== "string" ||
    !REVISIONABLE_FIELDS.has(record.field)
  ) {
    throw new TypeError(
      `correction.field must be one of: ${[...REVISIONABLE_FIELDS].join(", ")}`,
    );
  }
  return {
    id,
    description,
    synthetic: true,
    entryId,
    field: record.field as RevisionableLabelField,
    reason,
  };
}

function validateEntrySet(
  entries: readonly IndexEntry[],
  label: string,
): Map<string, IndexEntry> {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new TypeError(`${label} must be a non-empty array`);
  }
  const byId = new Map<string, IndexEntry>();
  for (const rawEntry of entries) {
    const entry = checkIndexEntry(structuredClone(rawEntry));
    if (byId.has(entry.id)) {
      throw new Error(`duplicate entry id in ${label}: ${entry.id}`);
    }
    byId.set(entry.id, entry);
  }
  return byId;
}

function computePopulationDiff(
  beforeMap: ReadonlyMap<string, IndexEntry>,
  afterMap: ReadonlyMap<string, IndexEntry>,
): PopulationDiff {
  const matchedIds: string[] = [];
  const removedIds: string[] = [];
  const addedIds: string[] = [];

  for (const id of beforeMap.keys()) {
    if (afterMap.has(id)) {
      matchedIds.push(id);
    } else {
      removedIds.push(id);
    }
  }
  for (const id of afterMap.keys()) {
    if (!beforeMap.has(id)) {
      addedIds.push(id);
    }
  }

  matchedIds.sort(compareCodeUnits);
  removedIds.sort(compareCodeUnits);
  addedIds.sort(compareCodeUnits);
  return { matchedIds, addedIds, removedIds };
}

function defaultIndexSearch(entries: readonly IndexEntry[]): SearchUnderTest {
  const snapshot = entries.map((entry) => structuredClone(entry));
  return async (query: string): Promise<SearchAnswer> => {
    const result = searchIndex(snapshot, { text: query, limit: MAX_RESULTS });
    return {
      ids: result.hits.map((hit) => hit.id),
      text: result.hits.map((hit) => hit.line).join("\n"),
    };
  };
}

function hitChange(beforeHit: boolean, afterHit: boolean): HitChange {
  if (!beforeHit && afterHit) return "gained";
  if (beforeHit && !afterHit) return "lost";
  return "unchanged";
}

function recordingSearch(
  base: SearchUnderTest,
  answers: Map<string, SearchAnswer>,
): SearchUnderTest {
  return async (query: string): Promise<SearchAnswer> => {
    const answer = await base(query);
    answers.set(query, { ids: [...answer.ids], text: answer.text });
    return answer;
  };
}

function sameAnswer(
  left: SearchAnswer | undefined,
  right: SearchAnswer | undefined,
): boolean {
  if (!left || !right) return false;
  if (left.text !== right.text) return false;
  if (left.ids.length !== right.ids.length) return false;
  for (let i = 0; i < left.ids.length; i++) {
    if (left.ids[i] !== right.ids[i]) return false;
  }
  return true;
}

function toJobReport(
  beforeJob: JobResult,
  afterJob: JobResult,
): LabelRevisionJobReport {
  return {
    id: beforeJob.id,
    wording: beforeJob.wording,
    before: {
      index: { ...beforeJob.index },
      plain: { ...beforeJob.plain },
      worse: beforeJob.worse,
    },
    after: {
      index: { ...afterJob.index },
      plain: { ...afterJob.plain },
      worse: afterJob.worse,
    },
    indexChange: hitChange(beforeJob.index.hit, afterJob.index.hit),
    plainChange: hitChange(beforeJob.plain.hit, afterJob.plain.hit),
    indexTokenDelta: afterJob.index.tokens - beforeJob.index.tokens,
    plainTokenDelta: afterJob.plain.tokens - beforeJob.plain.tokens,
  };
}

export async function compareLabelRevision(
  input: LabelRevisionInput,
): Promise<LabelRevisionReport> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("input must be an object");
  }
  const correction = validateCorrection(input.correction);
  const beforeMap = validateEntrySet(input.beforeEntries, "beforeEntries");
  const afterMap = validateEntrySet(input.afterEntries, "afterEntries");

  const populationDiff = computePopulationDiff(beforeMap, afterMap);
  const populationStatus =
    populationDiff.addedIds.length === 0 &&
    populationDiff.removedIds.length === 0
      ? "matched"
      : "differing";

  // Verify names and descriptions stay fixed across all shared entries.
  for (const id of populationDiff.matchedIds) {
    const beforeEntry = beforeMap.get(id)!;
    const afterEntry = afterMap.get(id)!;
    if (beforeEntry.name !== afterEntry.name) {
      throw new Error(`entry name changed for ${id}`);
    }
    if (beforeEntry.description !== afterEntry.description) {
      throw new Error(`entry description changed for ${id}`);
    }
  }

  const targetBefore = beforeMap.get(correction.entryId);
  const targetAfter = afterMap.get(correction.entryId);
  if (!targetBefore && !targetAfter) {
    throw new Error(
      `correction.entryId not found in either entry set: ${correction.entryId}`,
    );
  }

  let provenanceChanged = false;
  if (targetBefore && targetAfter) {
    const targetFieldBefore = targetBefore[correction.field];
    if (!targetFieldBefore || targetFieldBefore.origin !== "worked-out") {
      throw new Error(
        `correction target ${correction.entryId}.${correction.field} must have origin worked-out before revision`,
      );
    }
    const diff = diffIndexEntryProvenance(targetBefore, targetAfter);
    provenanceChanged =
      Object.hasOwn(diff.values, correction.field) ||
      Object.hasOwn(diff.origins, correction.field);
  }

  const beforeEntries = [...beforeMap.values()];
  const afterEntries = [...afterMap.values()];
  const makeIndexSearch = input.indexSearch ?? defaultIndexSearch;

  const beforePlainAnswers = new Map<string, SearchAnswer>();
  const afterPlainAnswers = new Map<string, SearchAnswer>();

  const before = await compareSearches(
    input.jobs,
    makeIndexSearch(beforeEntries),
    recordingSearch(plainTextSearch(beforeEntries), beforePlainAnswers),
  );
  const after = await compareSearches(
    input.jobs,
    makeIndexSearch(afterEntries),
    recordingSearch(plainTextSearch(afterEntries), afterPlainAnswers),
  );

  const jobs: LabelRevisionJobReport[] = [];
  const gainedJobs: string[] = [];
  const lostJobs: string[] = [];
  const plainBaselineMismatches: string[] = [];

  for (let i = 0; i < before.jobs.length; i++) {
    const beforeJob = before.jobs[i]!;
    const afterJob = after.jobs[i]!;
    const sampleJob = input.jobs[i]!;
    const reportJob = toJobReport(beforeJob, afterJob);
    jobs.push(reportJob);

    if (reportJob.indexChange === "gained") gainedJobs.push(reportJob.id);
    if (reportJob.indexChange === "lost") lostJobs.push(reportJob.id);

    const beforeAnswer = beforePlainAnswers.get(sampleJob.query);
    const afterAnswer = afterPlainAnswers.get(sampleJob.query);
    if (
      reportJob.plainChange !== "unchanged" ||
      reportJob.plainTokenDelta !== 0 ||
      !sameAnswer(beforeAnswer, afterAnswer)
    ) {
      plainBaselineMismatches.push(reportJob.id);
    }
  }

  const beforeAdvantage: IndexAdvantageSide = {
    hitAdvantage: before.totals.indexHits - before.totals.plainHits,
    tokenAdvantage: before.totals.plainTokens - before.totals.indexTokens,
  };
  const afterAdvantage: IndexAdvantageSide = {
    hitAdvantage: after.totals.indexHits - after.totals.plainHits,
    tokenAdvantage: after.totals.plainTokens - after.totals.indexTokens,
  };

  return {
    synthetic: true,
    scopeNote: SCOPE_NOTE,
    correction,
    populationStatus,
    populationDiff,
    plainBaselineIdentical: plainBaselineMismatches.length === 0,
    plainBaselineMismatches,
    before,
    after,
    jobs,
    gainedJobs,
    lostJobs,
    advantage: {
      before: beforeAdvantage,
      after: afterAdvantage,
      hitDelta: after.totals.indexHits - before.totals.indexHits,
      tokenDelta:
        afterAdvantage.tokenAdvantage - beforeAdvantage.tokenAdvantage,
    },
    provenanceChanged,
  };
}

export function labelRevisionMarkdown(report: LabelRevisionReport): string {
  const lines: string[] = [
    "# Search comparison label revision (synthetic)",
    "",
    `> ${report.scopeNote}`,
    "",
    `- Correction ID: \`${escapeCell(report.correction.id)}\` (synthetic: ${report.correction.synthetic ? "yes" : "no"})`,
    `- Target: \`${escapeCell(report.correction.entryId)}.${report.correction.field}\``,
    `- Description: ${escapeCell(report.correction.description)}`,
    `- Reason: ${escapeCell(report.correction.reason)}`,
    `- Entry populations: ${report.populationStatus}`,
    `- Plain baseline identical: ${report.plainBaselineIdentical ? "yes" : "no"}`,
    `- Index hit delta: ${report.advantage.hitDelta} (gained: ${report.gainedJobs.length}, lost: ${report.lostJobs.length})`,
    `- Index token advantage delta (plain minus index): ${report.advantage.tokenDelta}`,
    "",
    "| Job | Wording | Index before | Index after | Index change | Index token delta | Plain before | Plain after | Plain token delta |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const job of report.jobs) {
    lines.push(
      `| ${escapeCell(job.id)} | ${job.wording} | ${job.before.index.hit ? "hit" : "miss"} (${job.before.index.tokens}) | ${job.after.index.hit ? "hit" : "miss"} (${job.after.index.tokens}) | ${job.indexChange} | ${job.indexTokenDelta} | ${job.before.plain.hit ? "hit" : "miss"} (${job.before.plain.tokens}) | ${job.after.plain.hit ? "hit" : "miss"} (${job.after.plain.tokens}) | ${job.plainTokenDelta} |`,
    );
  }

  lines.push("", "## Gained top-five hits", "");
  if (report.gainedJobs.length === 0) {
    lines.push("None");
  } else {
    for (const id of report.gainedJobs) {
      lines.push(`- ${escapeCell(id)}`);
    }
  }

  lines.push("", "## Lost top-five hits (regressions)", "");
  if (report.lostJobs.length === 0) {
    lines.push("None");
  } else {
    for (const id of report.lostJobs) {
      lines.push(`- ${escapeCell(id)}`);
    }
  }

  if (report.populationStatus === "differing") {
    lines.push(
      "",
      "## Differing entry populations",
      "",
      "The before and after entry sets have different IDs, so this run is not a pure label-revision comparison.",
      "",
      `- Added IDs: ${report.populationDiff.addedIds.length > 0 ? report.populationDiff.addedIds.map(escapeCell).join(", ") : "None"}`,
      `- Removed IDs: ${report.populationDiff.removedIds.length > 0 ? report.populationDiff.removedIds.map(escapeCell).join(", ") : "None"}`,
    );
  }

  if (!report.plainBaselineIdentical) {
    lines.push(
      "",
      "## Plain baseline mismatches",
      "",
      ...report.plainBaselineMismatches.map((id) => `- ${escapeCell(id)}`),
    );
  }

  return `${lines.join("\n")}\n`;
}
