import { hash } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  checkIndexEntry,
  taskText,
  type IndexEntry,
  type Task,
} from "../packages/core/src/index-entry.ts";
import {
  searchIndex,
  searchTermKey,
  type FieldMatch,
} from "../packages/core/src/index-search.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  compareSearches,
  plainTextSearch,
  type Comparison,
  type SampleJob,
  type SearchAnswer,
} from "./index-comparison.ts";

const TOP_K = 5;
const FILLER_VERBS = ["archive", "sort", "weigh"];
const FILLER_OBJECTS = ["records", "parcels", "labels"];
const MAX_INDEX_ID_LENGTH = 500;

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

export type QueryGroup = "original" | "paraphrased";

export type DistractorSpec = {
  entry: IndexEntry;
  sourceEntryId: string;
  sourceTask: Task;
  recombinedTasks: [Task, Task];
};

export type MethodSnapshot = {
  hit: boolean;
  tokens: number;
  topFiveIds: string[];
  firstAcceptableRank: number | null;
  distractorRank: number | null;
};

export type MethodComparison = {
  before: MethodSnapshot;
  after: MethodSnapshot;
  tokenDelta: number;
  alreadyMissed: boolean;
  hitLost: boolean;
  droppedAcceptableIds: string[];
  distractorEnteredTopFive: boolean;
  distractorPromoted: boolean;
};

type PlainTextMatch = { field: "name" | "description"; word: string };

type DistractorEvidence = {
  /** Task matches and other field matches from the index only. */
  distractorTaskEvidence: FieldMatch[];
  distractorOtherEvidence: FieldMatch[];
  distractorPlainEvidence: PlainTextMatch[];
};

export type TaskRecombinationCaseResult = DistractorEvidence & {
  id: string;
  query: string;
  wording: SampleJob["wording"];
  queryGroup: QueryGroup;
  rightIds: string[];
  distractor: {
    id: string;
    name: string;
    sourceEntryId: string;
    sourceTask: Task;
    recombinedTasks: [Task, Task];
  };
  beforeComparison: Comparison;
  afterComparison: Comparison;
  index: MethodComparison;
  plain: MethodComparison;
};

export type IneligibleCase = {
  id: string;
  query: string;
  wording: SampleJob["wording"];
  queryGroup: QueryGroup;
  rightIds: string[];
  reason: string;
};

export type GroupSummary = {
  cases: number;
  indexHitsBefore: number;
  indexHitsAfter: number;
  indexTokensBefore: number;
  indexTokensAfter: number;
  indexAlreadyMissed: number;
  indexHitLosses: number;
  indexDropCases: number;
  indexDistractorTopFive: number;
  plainHitsBefore: number;
  plainHitsAfter: number;
  plainTokensBefore: number;
  plainTokensAfter: number;
  plainAlreadyMissed: number;
  plainHitLosses: number;
  plainDropCases: number;
  plainDistractorTopFive: number;
};

export type TaskRecombinationReport = {
  holdNote: string;
  cases: TaskRecombinationCaseResult[];
  ineligible: IneligibleCase[];
  falloutCases: (DistractorEvidence & {
    id: string;
    queryGroup: QueryGroup;
    indexDroppedIds: string[];
    plainDroppedIds: string[];
    indexHitLost: boolean;
    plainHitLost: boolean;
    distractorRankIndex: number | null;
    distractorRankPlain: number | null;
  })[];
  alreadyMissedIds: {
    index: string[];
    plain: string[];
  };
  summaries: {
    original: GroupSummary;
    paraphrased: GroupSummary;
    all: GroupSummary;
  };
};

export type TaskRecombinationInput = {
  jobs?: readonly SampleJob[];
  entries?: readonly IndexEntry[];
};

function termKeys(text: string): Set<string> {
  return new Set(searchTermKey(text).split(" ").filter(Boolean));
}

function queryGroupFor(wording: SampleJob["wording"]): QueryGroup {
  return wording === "same" ? "original" : "paraphrased";
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

function firstRank(
  ids: readonly string[],
  targets: ReadonlySet<string>,
): number | null {
  const index = ids.findIndex((id) => targets.has(id));
  return index < 0 ? null : index + 1;
}

function exactRank(ids: readonly string[], targetId: string): number | null {
  const index = ids.indexOf(targetId);
  return index < 0 ? null : index + 1;
}

type SourceSelection = {
  sourceEntryId: string;
  sourceTask: Task;
  filler: Task;
};

function taskPairKey(verb: string, object: string): string {
  // Normalize each part separately so the verb and object keep their roles.
  return `${searchTermKey(verb)}:${searchTermKey(object)}`;
}

function selectFiller(
  queryWords: ReadonlySet<string>,
  source: Task,
  acceptablePairs: ReadonlySet<string>,
): Task | undefined {
  const taskWords = termKeys(taskText(source));
  const unused = (text: string) =>
    searchTermKey(text)
      .split(" ")
      .every((key) => !queryWords.has(key) && !taskWords.has(key));
  // Each filler affects only one task, so we can choose them independently.
  const verb = FILLER_VERBS.find(
    (verb) =>
      unused(verb) && !acceptablePairs.has(taskPairKey(verb, source.object)),
  );
  const object = FILLER_OBJECTS.find(
    (object) =>
      unused(object) && !acceptablePairs.has(taskPairKey(source.verb, object)),
  );
  return verb && object ? { verb, object } : undefined;
}

function selectSourceTask(
  job: SampleJob,
  entriesById: ReadonlyMap<string, IndexEntry>,
): ({ ok: true } & SourceSelection) | { ok: false; reason: string } {
  const matchingEntries: IndexEntry[] = [];
  const acceptablePairs = new Set<string>();
  for (const rightId of job.rightIds) {
    const entry = entriesById.get(rightId);
    if (!entry) continue;
    // Use the same refreshed tasks as startLocalQuery for all acceptable entries.
    const refreshed = inferFields(entry);
    matchingEntries.push(refreshed);
    for (const { verb, object } of refreshed.tasks?.value ?? []) {
      acceptablePairs.add(taskPairKey(verb, object));
    }
  }
  if (matchingEntries.length === 0) {
    return {
      ok: false,
      reason: "no rightId matches an entry in the corpus",
    };
  }

  const queryWords = termKeys(job.query);
  if (queryWords.size === 0) {
    return { ok: false, reason: "query has no searchable terms" };
  }
  if (acceptablePairs.size === 0) {
    return {
      ok: false,
      reason: "matching right entries have no task metadata",
    };
  }

  let best: (SourceSelection & { overlap: number }) | undefined;

  for (const entry of matchingEntries) {
    if (!entry.tasks) continue;
    for (const task of entry.tasks.value) {
      if (!/^[a-z]+$/.test(task.verb) || !task.object.trim()) continue;

      const filler = selectFiller(queryWords, task, acceptablePairs);
      if (!filler) continue;

      // Let the index count this task's matches, including CJK and Thai substrings.
      const [hit] = searchIndex(
        [{ ...entry, tasks: { ...entry.tasks, value: [task] } }],
        { text: job.query },
      ).hits;
      const overlap =
        hit?.matched.filter((match) => match.field === "task").length ?? 0;
      if (best === undefined || overlap > best.overlap) {
        best = {
          sourceEntryId: entry.id,
          sourceTask: { verb: task.verb, object: task.object },
          filler,
          overlap,
        };
      }
    }
  }

  if (!best) {
    return {
      ok: false,
      reason:
        "every filler verb and object combination reuses a query or source term or repeats an acceptable task",
    };
  }
  return {
    ok: true,
    sourceEntryId: best.sourceEntryId,
    sourceTask: best.sourceTask,
    filler: best.filler,
  };
}

function makeDistractorId(job: SampleJob, corpusIds: Iterable<string>): string {
  const reserved = new Set([...corpusIds, ...job.rightIds]);
  const prefix = "synthetic:task-recombination:";
  let key = job.id;
  for (let attempt = 0; ; attempt += 1) {
    const suffix = attempt === 0 ? "" : `:${attempt}`;
    // Both searches break ties by ID, so even the fallback must ignore row order.
    if (prefix.length + key.length + suffix.length > MAX_INDEX_ID_LENGTH) {
      key = `case-${hash("sha256", job.id)}`;
    }
    const id = `${prefix}${key}${suffix}`;
    if (!reserved.has(id)) return id;
  }
}

function indexById<T extends { id: string }>(
  items: readonly T[],
  kind: "entry" | "job",
): ReadonlyMap<string, T> {
  const byId = new Map<string, T>();
  for (const item of items) {
    if (byId.has(item.id)) {
      throw new Error(`repeated ${kind} id: ${item.id}`);
    }
    byId.set(item.id, item);
  }
  return byId;
}

export function buildTaskRecombinationDistractor(
  job: SampleJob,
  entries: readonly IndexEntry[],
  sequenceNumber: number,
) {
  return buildDistractor(job, indexById(entries, "entry"), sequenceNumber);
}

function buildDistractor(
  job: SampleJob,
  entriesById: ReadonlyMap<string, IndexEntry>,
  sequenceNumber: number,
): { ok: true; spec: DistractorSpec } | { ok: false; reason: string } {
  const selected = selectSourceTask(job, entriesById);
  if (!selected.ok) return selected;

  const { sourceEntryId, sourceTask, filler } = selected;
  const recombinedTasks: [Task, Task] = [
    { verb: sourceTask.verb, object: filler.object },
    { verb: filler.verb, object: sourceTask.object },
  ];
  const id = makeDistractorId(job, entriesById.keys());
  const entry = checkIndexEntry({
    id,
    name: "Synthetic recombination distractor",
    description:
      "Carefully labelled synthetic distractor whose separate tasks recombine vocabulary without matching the target task pairing.",
    version: "1.0.0",
    kind: { value: "skill", origin: "stated" },
    tasks: { value: recombinedTasks, origin: "stated" },
    category: { value: "other", origin: "worked-out" },
    provider: { value: "synthetic-fixture", origin: "stated" },
    sources: {
      value: [
        `https://example.test/synthetic/task-recombination/${sequenceNumber}`,
      ],
      origin: "stated",
    },
    sourceTags: ["synthetic", "distractor", "task-recombination"],
    private: false,
    mayBeSaved: true,
  });

  return {
    ok: true,
    spec: {
      entry,
      sourceEntryId,
      sourceTask,
      recombinedTasks,
    },
  };
}

export function loadDefaultTaskRecombinationInputs(): {
  jobs: SampleJob[];
  entries: IndexEntry[];
} {
  const jobs: SampleJob[] = fixture.SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search" && sample.query !== null,
  ).map((sample) => ({
    id: sample.id,
    query: sample.query!.text,
    rightIds: [...sample.acceptableResultIds],
    wording: sample.wording === "literal" ? "same" : "different",
  }));
  const entries = structuredClone(
    fixture.SYNTHETIC_INDEX_ENTRIES,
  ) as IndexEntry[];
  return { jobs, entries };
}

async function plainLabelEvidence(
  entry: IndexEntry,
  query: string,
): Promise<PlainTextMatch[]> {
  // Check the label in isolation so the top-five cutoff cannot hide a match.
  const answer = await plainTextSearch([entry])(query);
  if (answer.ids.length === 0) return [];

  // Plain search returns no field details. Use its lowercase letter/number
  // tokens here, including stop words and without index stemming.
  const words = (text: string) =>
    new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu));
  const name = words(entry.name);
  const description = words(entry.description ?? "");
  const matches: PlainTextMatch[] = [];
  for (const word of words(query)) {
    if (name.has(word)) matches.push({ field: "name", word });
    if (description.has(word)) matches.push({ field: "description", word });
  }
  return matches;
}

function makeMethodComparison(
  rightIds: ReadonlySet<string>,
  distractorId: string,
  beforeAnswer: SearchAnswer,
  beforeHit: boolean,
  beforeTokens: number,
  afterAnswer: SearchAnswer,
  afterHit: boolean,
  afterTokens: number,
): MethodComparison {
  const beforeTopFive = beforeAnswer.ids.slice(0, TOP_K);
  const afterTopFive = afterAnswer.ids.slice(0, TOP_K);
  const beforeAcceptable = beforeTopFive.filter((id) => rightIds.has(id));
  const afterAcceptableSet = new Set(
    afterTopFive.filter((id) => rightIds.has(id)),
  );
  const droppedAcceptableIds = beforeAcceptable.filter(
    (id) => !afterAcceptableSet.has(id),
  );
  const distractorRank = exactRank(afterTopFive, distractorId);

  return {
    before: {
      hit: beforeHit,
      tokens: beforeTokens,
      topFiveIds: [...beforeTopFive],
      firstAcceptableRank: firstRank(beforeTopFive, rightIds),
      distractorRank: exactRank(beforeTopFive, distractorId),
    },
    after: {
      hit: afterHit,
      tokens: afterTokens,
      topFiveIds: [...afterTopFive],
      firstAcceptableRank: firstRank(afterTopFive, rightIds),
      distractorRank,
    },
    tokenDelta: afterTokens - beforeTokens,
    alreadyMissed: !beforeHit,
    hitLost: beforeHit && !afterHit,
    droppedAcceptableIds,
    distractorEnteredTopFive: distractorRank !== null,
    distractorPromoted:
      distractorRank !== null &&
      (droppedAcceptableIds.length > 0 || (beforeHit && !afterHit)),
  };
}

function summarizeCases(
  cases: readonly TaskRecombinationCaseResult[],
): GroupSummary {
  const summary: GroupSummary = {
    cases: cases.length,
    indexHitsBefore: 0,
    indexHitsAfter: 0,
    indexTokensBefore: 0,
    indexTokensAfter: 0,
    indexAlreadyMissed: 0,
    indexHitLosses: 0,
    indexDropCases: 0,
    indexDistractorTopFive: 0,
    plainHitsBefore: 0,
    plainHitsAfter: 0,
    plainTokensBefore: 0,
    plainTokensAfter: 0,
    plainAlreadyMissed: 0,
    plainHitLosses: 0,
    plainDropCases: 0,
    plainDistractorTopFive: 0,
  };

  for (const item of cases) {
    if (item.index.before.hit) summary.indexHitsBefore += 1;
    if (item.index.after.hit) summary.indexHitsAfter += 1;
    summary.indexTokensBefore += item.index.before.tokens;
    summary.indexTokensAfter += item.index.after.tokens;
    if (item.index.alreadyMissed) summary.indexAlreadyMissed += 1;
    if (item.index.hitLost) summary.indexHitLosses += 1;
    if (item.index.droppedAcceptableIds.length > 0) summary.indexDropCases += 1;
    if (item.index.distractorEnteredTopFive)
      summary.indexDistractorTopFive += 1;

    if (item.plain.before.hit) summary.plainHitsBefore += 1;
    if (item.plain.after.hit) summary.plainHitsAfter += 1;
    summary.plainTokensBefore += item.plain.before.tokens;
    summary.plainTokensAfter += item.plain.after.tokens;
    if (item.plain.alreadyMissed) summary.plainAlreadyMissed += 1;
    if (item.plain.hitLost) summary.plainHitLosses += 1;
    if (item.plain.droppedAcceptableIds.length > 0) summary.plainDropCases += 1;
    if (item.plain.distractorEnteredTopFive)
      summary.plainDistractorTopFive += 1;
  }

  return summary;
}

export async function runTaskRecombinationExperiment(
  input: TaskRecombinationInput = {},
): Promise<TaskRecombinationReport> {
  const defaults =
    input.jobs === undefined || input.entries === undefined
      ? loadDefaultTaskRecombinationInputs()
      : undefined;
  // Each compareSearches call sees just one job. Check the full snapshot first,
  // including jobs that will appear only in the ineligible list.
  const jobs = indexById(structuredClone(input.jobs ?? defaults!.jobs), "job");
  const baseEntries = structuredClone(
    input.entries ?? defaults!.entries,
  ) as IndexEntry[];
  const entriesById = indexById(baseEntries, "entry");

  const cases: TaskRecombinationCaseResult[] = [];
  const ineligible: IneligibleCase[] = [];

  let sequenceNumber = 0;
  for (const job of jobs.values()) {
    sequenceNumber += 1;
    const queryGroup = queryGroupFor(job.wording);
    const built = buildDistractor(job, entriesById, sequenceNumber);
    if (!built.ok) {
      ineligible.push({
        id: job.id,
        query: job.query,
        wording: job.wording,
        queryGroup,
        rightIds: [...job.rightIds],
        reason: built.reason,
      });
      continue;
    }

    const {
      entry: distractorEntry,
      sourceEntryId,
      sourceTask,
      recombinedTasks,
    } = built.spec;
    const beforeCorpus = baseEntries;
    const afterCorpus = [...baseEntries, distractorEntry];

    let indexBeforeAnswer: SearchAnswer = { ids: [], text: "" };
    let plainBeforeAnswer: SearchAnswer = { ids: [], text: "" };
    const plainBeforeRunner = plainTextSearch(beforeCorpus);
    const beforeComparison = await compareSearches(
      [job],
      async (query) => {
        const session = startLocalQuery(
          { all: () => beforeCorpus },
          { text: query, limit: TOP_K },
        );
        indexBeforeAnswer = {
          ids: session.result.hits.map((hit) => hit.id),
          text: session.result.hits.map((hit) => hit.line).join("\n"),
        };
        return indexBeforeAnswer;
      },
      async (query) => {
        plainBeforeAnswer = await plainBeforeRunner(query);
        return plainBeforeAnswer;
      },
    );

    let indexAfterAnswer: SearchAnswer = { ids: [], text: "" };
    let plainAfterAnswer: SearchAnswer = { ids: [], text: "" };
    let indexEvidence: FieldMatch[] = [];
    const plainAfterRunner = plainTextSearch(afterCorpus);
    const afterComparison = await compareSearches(
      [job],
      async (query) => {
        const session = startLocalQuery(
          { all: () => afterCorpus },
          { text: query, limit: TOP_K },
        );
        const evidence = session
          .rankedEvidence()
          .find((item) => item.id === distractorEntry.id);
        indexEvidence = evidence?.matched ?? [];
        indexAfterAnswer = {
          ids: session.result.hits.map((hit) => hit.id),
          text: session.result.hits.map((hit) => hit.line).join("\n"),
        };
        return indexAfterAnswer;
      },
      async (query) => {
        plainAfterAnswer = await plainAfterRunner(query);
        return plainAfterAnswer;
      },
    );

    const beforeRow = beforeComparison.jobs[0]!;
    const afterRow = afterComparison.jobs[0]!;
    const rightIdSet = new Set(job.rightIds);

    const index = makeMethodComparison(
      rightIdSet,
      distractorEntry.id,
      indexBeforeAnswer,
      beforeRow.index.hit,
      beforeRow.index.tokens,
      indexAfterAnswer,
      afterRow.index.hit,
      afterRow.index.tokens,
    );
    const plain = makeMethodComparison(
      rightIdSet,
      distractorEntry.id,
      plainBeforeAnswer,
      beforeRow.plain.hit,
      beforeRow.plain.tokens,
      plainAfterAnswer,
      afterRow.plain.hit,
      afterRow.plain.tokens,
    );

    cases.push({
      id: job.id,
      query: job.query,
      wording: job.wording,
      queryGroup,
      rightIds: [...job.rightIds],
      distractor: {
        id: distractorEntry.id,
        name: distractorEntry.name,
        sourceEntryId,
        sourceTask,
        recombinedTasks,
      },
      beforeComparison,
      afterComparison,
      index,
      plain,
      distractorTaskEvidence: indexEvidence.filter(
        (match) => match.field === "task",
      ),
      distractorOtherEvidence: indexEvidence.filter(
        (match) => match.field !== "task",
      ),
      distractorPlainEvidence: await plainLabelEvidence(
        distractorEntry,
        job.query,
      ),
    });
  }

  const falloutCases = cases
    .filter(
      (item) =>
        item.index.droppedAcceptableIds.length > 0 ||
        item.plain.droppedAcceptableIds.length > 0,
    )
    .map((item) => ({
      id: item.id,
      queryGroup: item.queryGroup,
      indexDroppedIds: [...item.index.droppedAcceptableIds],
      plainDroppedIds: [...item.plain.droppedAcceptableIds],
      indexHitLost: item.index.hitLost,
      plainHitLost: item.plain.hitLost,
      distractorRankIndex: item.index.after.distractorRank,
      distractorRankPlain: item.plain.after.distractorRank,
      distractorTaskEvidence: [...item.distractorTaskEvidence],
      distractorOtherEvidence: [...item.distractorOtherEvidence],
      distractorPlainEvidence: [...item.distractorPlainEvidence],
    }));

  return {
    holdNote:
      "HOLD pending #186 and #83. Offline synthetic fixture evaluation; shared samples and search ranking are unchanged.",
    cases,
    ineligible,
    falloutCases,
    alreadyMissedIds: {
      index: cases
        .filter((item) => item.index.alreadyMissed)
        .map((item) => item.id),
      plain: cases
        .filter((item) => item.plain.alreadyMissed)
        .map((item) => item.id),
    },
    summaries: {
      original: summarizeCases(
        cases.filter((item) => item.queryGroup === "original"),
      ),
      paraphrased: summarizeCases(
        cases.filter((item) => item.queryGroup === "paraphrased"),
      ),
      all: summarizeCases(cases),
    },
  };
}

function formatId(id: string): string {
  // Keep the JSON string readable in a single Markdown code span, even in
  // tables and renderers that collapse repeated spaces.
  const literal = JSON.stringify(id)
    .replace(/ {2,}/g, (spaces) => "\\u0020".repeat(spaces.length))
    .replace(
      /[|`<>&\u007f-\u009f]|[^\S ]/g,
      (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
    );
  return `\`${literal}\``;
}

function formatIds(ids: readonly string[]): string {
  return ids.length === 0 ? "none" : ids.map(formatId).join(", ");
}

function formatEvidence(evidence: readonly FieldMatch[]): string {
  if (evidence.length === 0) return "none";
  return evidence.map((match) => `${match.field}:${match.word}`).join(", ");
}

export function taskRecombinationMarkdown(
  report: TaskRecombinationReport,
): string {
  const lines: string[] = [
    "# Task recombination distractor comparison",
    "",
    report.holdNote,
    "",
    "Only the index searches task fields. Plain text searches names and descriptions.",
    "",
    `Eligible cases: ${report.cases.length}. Ineligible cases: ${report.ineligible.length}.`,
    "",
    "## Summary by query wording",
    "",
    "| Group | Cases | Index hits (before/after) | Index est. tokens (before/after) | Index distractor top-5 | Index drops | Plain hits (before/after) | Plain est. tokens (before/after) | Plain distractor top-5 | Plain drops |",
    "| --- | ---: | --- | --- | ---: | ---: | --- | --- | ---: | ---: |",
  ];

  for (const group of ["original", "paraphrased", "all"] as const) {
    const s = report.summaries[group];
    lines.push(
      `| ${group} | ${s.cases} | ${s.indexHitsBefore}/${s.indexHitsAfter} | ${s.indexTokensBefore}/${s.indexTokensAfter} | ${s.indexDistractorTopFive} | ${s.indexDropCases} | ${s.plainHitsBefore}/${s.plainHitsAfter} | ${s.plainTokensBefore}/${s.plainTokensAfter} | ${s.plainDistractorTopFive} | ${s.plainDropCases} |`,
    );
  }

  for (const group of ["original", "paraphrased"] as const) {
    lines.push(
      "",
      `## Cases: ${group} queries`,
      "",
      "| Case | Index hit (before/after) | Index tokens (before/after) | Index distractor rank | Plain hit (before/after) | Plain tokens (before/after) | Plain distractor rank |",
      "| --- | --- | --- | --- | --- | --- | --- |",
    );
    const groupCases = report.cases.filter((item) => item.queryGroup === group);
    if (groupCases.length === 0) {
      lines.push("| (none) | - | - | - | - | - | - |");
    } else {
      for (const item of groupCases) {
        lines.push(
          `| ${formatId(item.id)} | ${item.index.before.hit ? "yes" : "no"}/${item.index.after.hit ? "yes" : "no"} | ${item.index.before.tokens}/${item.index.after.tokens} | ${item.index.after.distractorRank ?? "—"} | ${item.plain.before.hit ? "yes" : "no"}/${item.plain.after.hit ? "yes" : "no"} | ${item.plain.before.tokens}/${item.plain.after.tokens} | ${item.plain.after.distractorRank ?? "—"} |`,
        );
      }
    }
  }

  const incidental = report.cases.filter(
    (item) =>
      item.distractorOtherEvidence.length > 0 ||
      item.distractorPlainEvidence.length > 0,
  );
  if (incidental.length > 0) {
    lines.push("", "## Distractor matches outside task fields", "");
    for (const item of incidental) {
      lines.push(
        `- ${formatId(item.id)} — Index matches (${formatEvidence(item.distractorOtherEvidence)}). Plain-text matches (${formatEvidence(item.distractorPlainEvidence)}).`,
      );
    }
  }

  lines.push("", "## Acceptable results that fell out", "");
  if (report.falloutCases.length === 0) {
    lines.push("None");
  } else {
    for (const item of report.falloutCases) {
      lines.push(
        `- ${formatId(item.id)} (${item.queryGroup})`,
        `  - Index dropped [${formatIds(item.indexDroppedIds)}] (hit lost: ${item.indexHitLost ? "yes" : "no"}, distractor rank: ${item.distractorRankIndex ?? "—"}). Index task matches (${formatEvidence(item.distractorTaskEvidence)}). Other index matches (${formatEvidence(item.distractorOtherEvidence)}).`,
        `  - Plain text dropped [${formatIds(item.plainDroppedIds)}] (hit lost: ${item.plainHitLost ? "yes" : "no"}, distractor rank: ${item.distractorRankPlain ?? "—"}). Plain-text matches (${formatEvidence(item.distractorPlainEvidence)}).`,
      );
    }
  }

  lines.push("", "## Already missed before insertion", "");
  lines.push(`- index: ${formatIds(report.alreadyMissedIds.index)}`);
  lines.push(`- plain: ${formatIds(report.alreadyMissedIds.plain)}`);

  lines.push("", "## Ineligible cases", "");
  if (report.ineligible.length === 0) {
    lines.push("None");
  } else {
    for (const item of report.ineligible) {
      lines.push(
        `- ${formatId(item.id)} (${item.queryGroup}): ${escapeCell(item.reason)}.`,
      );
    }
  }

  lines.push(
    "",
    "Token counts use the existing estimateItemSize heuristic (one token per four Unicode code points, rounded up) and are not tokenizer measurements.",
    "",
  );

  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  process.stdout.write(
    taskRecombinationMarkdown(await runTaskRecombinationExperiment()),
  );
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  await main();
}
