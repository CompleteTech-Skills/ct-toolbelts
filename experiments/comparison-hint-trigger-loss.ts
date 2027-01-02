import type { HintBenefitPair } from "./hint-benefit-by-topic.ts";
import type { JobResult } from "./index-comparison.ts";
import type {
  ExpectedIntent,
  HintCondition,
  SearchChoiceExpectation,
} from "./search-hint-observations.ts";

export const TOP_RESULT_LIMIT = 5;

export type SearchMethod = "index" | "plain";

export type SampleWording = "literal" | "paraphrase" | "unspecified";

export type MethodRankingEvidence = {
  readonly sampleId: string;
  readonly rankedIds: readonly string[];
  readonly resultTokens?: number;
};

export type ActualTokenEstimate = {
  readonly agent: string;
  readonly sampleId: string;
  readonly trial: string;
  readonly condition: HintCondition;
  readonly tokens: number;
};

export type RankingBasis = "attempted" | "hypothetical";

export type CostBasis =
  "supplied-search-result-cost" | "hypothetical-not-searched" | "missing";

export type MethodOutcomeCategory =
  | "search-not-attempted"
  | "top-five-miss"
  | "missed-selection"
  | "acceptable-selection"
  | "missing-ranking-evidence"
  | "no-search-not-searched"
  | "no-search-unnecessary";

export type MethodTriggerAssessment = {
  readonly method: SearchMethod;
  readonly rankingBasis: RankingBasis;
  readonly rankingEvidencePresent: boolean;
  readonly firstAcceptableRank: number | null;
  readonly acceptableInTopFive: boolean | null;
  readonly topFiveIds: readonly string[] | null;
  readonly selectedInTopFive: boolean | null;
  readonly outcome: MethodOutcomeCategory;
  readonly hypotheticalResultTokens: number | null;
  readonly costBasis: CostBasis;
};

export type ConditionTriggerAssessment = {
  readonly condition: HintCondition;
  readonly searched: boolean;
  readonly selectedIds: readonly string[];
  readonly acceptableSelection: boolean;
  readonly actualSuppliedTokens: number | null;
  readonly index: MethodTriggerAssessment;
  readonly plain: MethodTriggerAssessment;
};

export type TriggerLossPairEntry = {
  readonly agent: string;
  readonly sampleId: string;
  readonly trial: string;
  readonly topics: readonly string[];
  readonly expectedIntent: ExpectedIntent;
  readonly wording: SampleWording;
  readonly comparisonWording: JobResult["wording"] | null;
  readonly comparisonWorse: boolean | null;
  readonly withoutHint: ConditionTriggerAssessment;
  readonly withHint: ConditionTriggerAssessment;
};

export type OutcomeCounts = {
  readonly searchNotAttempted: number;
  readonly topFiveMiss: number;
  readonly missedSelection: number;
  readonly acceptableSelection: number;
  readonly missingRankingEvidence: number;
  readonly noSearchNotSearched: number;
  readonly noSearchUnnecessary: number;
};

export type HypotheticalCostTotals = {
  readonly attemptedCount: number;
  readonly attemptedTotal: number;
  readonly hypotheticalNoSearchCount: number;
  readonly hypotheticalNoSearchTotal: number;
  readonly missingCount: number;
};

export type ActualTokenTotals = {
  readonly knownCount: number;
  readonly missingCount: number;
  readonly total: number;
};

export type ConditionMethodSummary = {
  readonly outcomes: OutcomeCounts;
  readonly hypotheticalResultTokens: HypotheticalCostTotals;
};

export type ConditionSummary = {
  readonly observationCount: number;
  readonly jobsWithAcceptableAnswers: number;
  readonly noSearchJobs: number;
  readonly actualSuppliedTokens: ActualTokenTotals;
  readonly index: ConditionMethodSummary;
  readonly plain: ConditionMethodSummary;
};

export type TriggerLossSummary = {
  readonly pairCount: number;
  readonly withoutHint: ConditionSummary;
  readonly withHint: ConditionSummary;
};

export type HintTriggerLossReport = {
  readonly notice: string;
  readonly topResultLimit: number;
  readonly overall: TriggerLossSummary;
  readonly byWording: Readonly<Record<SampleWording, TriggerLossSummary>>;
  readonly entries: readonly TriggerLossPairEntry[];
};

const NOTICE =
  "Offline analysis of supplied or synthetic hint trials and index comparison records only; it does not run agents, contact sources, or publish conclusions about real searches.";

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function escapeCell(text: string): string {
  return text.replaceAll("|", "\\|").replace(/\r?\n|\r/g, " ");
}

function assertNonEmpty(value: string, label: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
}

function assertValidTokens(value: number, label: string): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a finite non-negative number`);
  }
}

function pairKey(agent: string, sampleId: string, trial: string): string {
  return JSON.stringify([agent, sampleId, trial]);
}

function tokenKey(
  agent: string,
  sampleId: string,
  trial: string,
  condition: HintCondition,
): string {
  return JSON.stringify([agent, sampleId, trial, condition]);
}

function isAcceptableSelection(
  searched: boolean,
  selectedIds: readonly string[],
  sample: SearchChoiceExpectation,
): boolean {
  return (
    sample.expectedIntent !== "no-search" &&
    searched &&
    selectedIds.length > 0 &&
    selectedIds.every((id) => sample.acceptableResultIds.includes(id))
  );
}

function findFirstAcceptableRank(
  rankedIds: readonly string[],
  acceptableSet: ReadonlySet<string>,
): number | null {
  for (let i = 0; i < rankedIds.length; i += 1) {
    if (acceptableSet.has(rankedIds[i]!)) {
      return i + 1;
    }
  }
  return null;
}

function indexRankings(
  rankings: readonly MethodRankingEvidence[] | undefined,
  method: SearchMethod,
  expected: ReadonlyMap<string, SearchChoiceExpectation>,
): Map<string, MethodRankingEvidence> {
  const map = new Map<string, MethodRankingEvidence>();
  if (!rankings) return map;
  for (const entry of rankings) {
    assertNonEmpty(entry.sampleId, `${method} ranking sampleId`);
    if (!expected.has(entry.sampleId)) {
      throw new Error(
        `Unknown sampleId in ${method} rankings: ${entry.sampleId}`,
      );
    }
    if (map.has(entry.sampleId)) {
      throw new Error(
        `Ambiguous duplicate ${method} ranking for sampleId: ${entry.sampleId}`,
      );
    }
    if (!Array.isArray(entry.rankedIds)) {
      throw new Error(
        `Invalid rankedIds in ${method} ranking for sampleId: ${entry.sampleId}`,
      );
    }
    if (entry.resultTokens !== undefined) {
      assertValidTokens(
        entry.resultTokens,
        `${method} resultTokens for ${entry.sampleId}`,
      );
    }
    const seen = new Set<string>();
    for (const id of entry.rankedIds) {
      assertNonEmpty(id, `${method} ranked id for ${entry.sampleId}`);
      if (seen.has(id)) {
        throw new Error(
          `Duplicate result id "${id}" in ${method} ranking for sampleId: ${entry.sampleId}`,
        );
      }
      seen.add(id);
    }
    map.set(entry.sampleId, {
      sampleId: entry.sampleId,
      rankedIds: [...entry.rankedIds],
      resultTokens: entry.resultTokens,
    });
  }
  return map;
}

function assessMethod(options: {
  readonly method: SearchMethod;
  readonly searched: boolean;
  readonly selectedIds: readonly string[];
  readonly acceptableSelection: boolean;
  readonly sample: SearchChoiceExpectation;
  readonly ranking: MethodRankingEvidence | undefined;
  readonly comparisonTokens: number | undefined;
}): MethodTriggerAssessment {
  const {
    method,
    searched,
    selectedIds,
    acceptableSelection,
    sample,
    ranking,
    comparisonTokens,
  } = options;
  const rankingBasis: RankingBasis = searched ? "attempted" : "hypothetical";
  const isNoSearch = sample.expectedIntent === "no-search";
  const acceptableSet = new Set(sample.acceptableResultIds);

  const hypotheticalResultTokens =
    comparisonTokens !== undefined
      ? comparisonTokens
      : ranking?.resultTokens !== undefined
        ? ranking.resultTokens
        : null;
  const costBasis: CostBasis =
    hypotheticalResultTokens === null
      ? "missing"
      : searched
        ? "supplied-search-result-cost"
        : "hypothetical-not-searched";

  const rankingEvidencePresent = ranking !== undefined;
  const topFiveIds = ranking
    ? ranking.rankedIds.slice(0, TOP_RESULT_LIMIT)
    : null;
  const firstAcceptableRank =
    ranking && !isNoSearch
      ? findFirstAcceptableRank(ranking.rankedIds, acceptableSet)
      : null;
  const acceptableInTopFive =
    ranking && !isNoSearch
      ? firstAcceptableRank !== null && firstAcceptableRank <= TOP_RESULT_LIMIT
      : null;
  const selectedInTopFive =
    topFiveIds && selectedIds.length > 0
      ? selectedIds.every((id) => topFiveIds.includes(id))
      : null;

  let outcome: MethodOutcomeCategory;
  if (isNoSearch) {
    outcome = searched ? "no-search-unnecessary" : "no-search-not-searched";
  } else if (!searched) {
    outcome = "search-not-attempted";
  } else if (!rankingEvidencePresent) {
    outcome = "missing-ranking-evidence";
  } else if (!acceptableInTopFive) {
    outcome = "top-five-miss";
  } else if (acceptableSelection) {
    outcome = "acceptable-selection";
  } else {
    outcome = "missed-selection";
  }

  return {
    method,
    rankingBasis,
    rankingEvidencePresent,
    firstAcceptableRank,
    acceptableInTopFive,
    topFiveIds,
    selectedInTopFive,
    outcome,
    hypotheticalResultTokens,
    costBasis,
  };
}

function emptyOutcomes(): {
  searchNotAttempted: number;
  topFiveMiss: number;
  missedSelection: number;
  acceptableSelection: number;
  missingRankingEvidence: number;
  noSearchNotSearched: number;
  noSearchUnnecessary: number;
} {
  return {
    searchNotAttempted: 0,
    topFiveMiss: 0,
    missedSelection: 0,
    acceptableSelection: 0,
    missingRankingEvidence: 0,
    noSearchNotSearched: 0,
    noSearchUnnecessary: 0,
  };
}

function emptyCostTotals(): {
  attemptedCount: number;
  attemptedTotal: number;
  hypotheticalNoSearchCount: number;
  hypotheticalNoSearchTotal: number;
  missingCount: number;
} {
  return {
    attemptedCount: 0,
    attemptedTotal: 0,
    hypotheticalNoSearchCount: 0,
    hypotheticalNoSearchTotal: 0,
    missingCount: 0,
  };
}

function addOutcome(
  counts: ReturnType<typeof emptyOutcomes>,
  outcome: MethodOutcomeCategory,
): void {
  switch (outcome) {
    case "search-not-attempted":
      counts.searchNotAttempted += 1;
      break;
    case "top-five-miss":
      counts.topFiveMiss += 1;
      break;
    case "missed-selection":
      counts.missedSelection += 1;
      break;
    case "acceptable-selection":
      counts.acceptableSelection += 1;
      break;
    case "missing-ranking-evidence":
      counts.missingRankingEvidence += 1;
      break;
    case "no-search-not-searched":
      counts.noSearchNotSearched += 1;
      break;
    case "no-search-unnecessary":
      counts.noSearchUnnecessary += 1;
      break;
  }
}

function addCost(
  totals: ReturnType<typeof emptyCostTotals>,
  assessment: MethodTriggerAssessment,
): void {
  if (assessment.hypotheticalResultTokens === null) {
    totals.missingCount += 1;
  } else if (assessment.costBasis === "supplied-search-result-cost") {
    totals.attemptedCount += 1;
    totals.attemptedTotal += assessment.hypotheticalResultTokens;
  } else {
    totals.hypotheticalNoSearchCount += 1;
    totals.hypotheticalNoSearchTotal += assessment.hypotheticalResultTokens;
  }
}

function summarizeCondition(
  entries: readonly TriggerLossPairEntry[],
  condition: HintCondition,
): ConditionSummary {
  const indexOutcomes = emptyOutcomes();
  const plainOutcomes = emptyOutcomes();
  const indexCosts = emptyCostTotals();
  const plainCosts = emptyCostTotals();
  let jobsWithAcceptableAnswers = 0;
  let noSearchJobs = 0;
  let actualKnownCount = 0;
  let actualMissingCount = 0;
  let actualTotal = 0;

  for (const entry of entries) {
    const cond =
      condition === "without-hint" ? entry.withoutHint : entry.withHint;
    if (entry.expectedIntent === "no-search") {
      noSearchJobs += 1;
    } else {
      jobsWithAcceptableAnswers += 1;
    }
    if (cond.actualSuppliedTokens === null) {
      actualMissingCount += 1;
    } else {
      actualKnownCount += 1;
      actualTotal += cond.actualSuppliedTokens;
    }
    addOutcome(indexOutcomes, cond.index.outcome);
    addOutcome(plainOutcomes, cond.plain.outcome);
    addCost(indexCosts, cond.index);
    addCost(plainCosts, cond.plain);
  }

  return {
    observationCount: entries.length,
    jobsWithAcceptableAnswers,
    noSearchJobs,
    actualSuppliedTokens: {
      knownCount: actualKnownCount,
      missingCount: actualMissingCount,
      total: actualTotal,
    },
    index: {
      outcomes: indexOutcomes,
      hypotheticalResultTokens: indexCosts,
    },
    plain: {
      outcomes: plainOutcomes,
      hypotheticalResultTokens: plainCosts,
    },
  };
}

function summarizeEntries(
  entries: readonly TriggerLossPairEntry[],
): TriggerLossSummary {
  return {
    pairCount: entries.length,
    withoutHint: summarizeCondition(entries, "without-hint"),
    withHint: summarizeCondition(entries, "with-hint"),
  };
}

export function analyzeHintTriggerLoss(options: {
  readonly expectations: readonly SearchChoiceExpectation[];
  readonly pairs: readonly HintBenefitPair[];
  readonly comparisonJobs?: readonly JobResult[];
  readonly indexRankings?: readonly MethodRankingEvidence[];
  readonly plainRankings?: readonly MethodRankingEvidence[];
  readonly actualTokenEstimates?: readonly ActualTokenEstimate[];
}): HintTriggerLossReport {
  const expected = new Map<string, SearchChoiceExpectation>();
  for (const sample of options.expectations) {
    assertNonEmpty(sample.id, "expectation id");
    if (expected.has(sample.id)) {
      throw new Error(`Duplicate expectation id: ${sample.id}`);
    }
    if (
      sample.expectedIntent !== "no-search" &&
      sample.acceptableResultIds.length === 0
    ) {
      throw new Error(
        `Sample ${sample.id} requires acceptableResultIds for intent ${sample.expectedIntent}`,
      );
    }
    if (
      sample.expectedIntent === "no-search" &&
      sample.acceptableResultIds.length > 0
    ) {
      throw new Error(
        `No-search sample ${sample.id} cannot declare acceptableResultIds`,
      );
    }
    expected.set(sample.id, sample);
  }

  const comparisonById = new Map<string, JobResult>();
  if (options.comparisonJobs) {
    for (const job of options.comparisonJobs) {
      assertNonEmpty(job.id, "comparison job id");
      if (!expected.has(job.id)) {
        throw new Error(`Unknown sampleId in comparisonJobs: ${job.id}`);
      }
      if (comparisonById.has(job.id)) {
        throw new Error(
          `Ambiguous duplicate comparison job for sampleId: ${job.id}`,
        );
      }
      assertValidTokens(
        job.index.tokens,
        `comparison index tokens for ${job.id}`,
      );
      assertValidTokens(
        job.plain.tokens,
        `comparison plain tokens for ${job.id}`,
      );
      comparisonById.set(job.id, job);
    }
  }

  const indexRankingMap = indexRankings(
    options.indexRankings,
    "index",
    expected,
  );
  const plainRankingMap = indexRankings(
    options.plainRankings,
    "plain",
    expected,
  );

  for (const [sampleId, job] of comparisonById) {
    const sample = expected.get(sampleId)!;
    if (sample.expectedIntent === "no-search") continue;
    const acceptableSet = new Set(sample.acceptableResultIds);
    const idxRank = indexRankingMap.get(sampleId);
    if (idxRank) {
      const rank = findFirstAcceptableRank(idxRank.rankedIds, acceptableSet);
      const hit = rank !== null && rank <= TOP_RESULT_LIMIT;
      if (hit !== job.index.hit) {
        throw new Error(
          `Inconsistent index hit for ${sampleId}: comparison=${job.index.hit}, rankingTopFive=${hit}`,
        );
      }
    }
    const plainRank = plainRankingMap.get(sampleId);
    if (plainRank) {
      const rank = findFirstAcceptableRank(plainRank.rankedIds, acceptableSet);
      const hit = rank !== null && rank <= TOP_RESULT_LIMIT;
      if (hit !== job.plain.hit) {
        throw new Error(
          `Inconsistent plain hit for ${sampleId}: comparison=${job.plain.hit}, rankingTopFive=${hit}`,
        );
      }
    }
  }

  const seenPairs = new Set<string>();
  const validPairKeys = new Set<string>();
  for (const pair of options.pairs) {
    assertNonEmpty(pair.agent, "pair agent");
    assertNonEmpty(pair.sampleId, "pair sampleId");
    assertNonEmpty(pair.trial, "pair trial");
    if (!expected.has(pair.sampleId)) {
      throw new Error(
        `Unknown sampleId in paired observations: ${pair.sampleId}`,
      );
    }
    const key = pairKey(pair.agent, pair.sampleId, pair.trial);
    if (seenPairs.has(key)) {
      throw new Error(
        `Ambiguous duplicate paired observation for ${pair.agent} / ${pair.sampleId} / ${pair.trial}`,
      );
    }
    seenPairs.add(key);
    validPairKeys.add(key);
    if (!pair.withoutHint.searched && pair.withoutHint.selectedIds.length > 0) {
      throw new Error(
        `Unsearched without-hint observation cannot have selectedIds for ${pair.sampleId}`,
      );
    }
    if (!pair.withHint.searched && pair.withHint.selectedIds.length > 0) {
      throw new Error(
        `Unsearched with-hint observation cannot have selectedIds for ${pair.sampleId}`,
      );
    }
  }

  const actualTokensMap = new Map<string, number>();
  if (options.actualTokenEstimates) {
    for (const estimate of options.actualTokenEstimates) {
      assertNonEmpty(estimate.agent, "token estimate agent");
      assertNonEmpty(estimate.sampleId, "token estimate sampleId");
      assertNonEmpty(estimate.trial, "token estimate trial");
      if (
        estimate.condition !== "without-hint" &&
        estimate.condition !== "with-hint"
      ) {
        throw new Error(
          `Invalid condition in token estimate for ${estimate.sampleId}`,
        );
      }
      assertValidTokens(
        estimate.tokens,
        `actual token estimate for ${estimate.sampleId}`,
      );
      const pKey = pairKey(estimate.agent, estimate.sampleId, estimate.trial);
      if (!validPairKeys.has(pKey)) {
        throw new Error(
          `Actual token estimate does not match any paired observation: ${estimate.agent} / ${estimate.sampleId} / ${estimate.trial}`,
        );
      }
      const tKey = tokenKey(
        estimate.agent,
        estimate.sampleId,
        estimate.trial,
        estimate.condition,
      );
      if (actualTokensMap.has(tKey)) {
        throw new Error(
          `Ambiguous duplicate actual token estimate for ${estimate.agent} / ${estimate.sampleId} / ${estimate.trial} / ${estimate.condition}`,
        );
      }
      actualTokensMap.set(tKey, estimate.tokens);
    }
  }

  const entries: TriggerLossPairEntry[] = [];
  for (const pair of options.pairs) {
    const sample = expected.get(pair.sampleId)!;
    const comparison = comparisonById.get(pair.sampleId);
    const indexRanking = indexRankingMap.get(pair.sampleId);
    const plainRanking = plainRankingMap.get(pair.sampleId);
    const wording: SampleWording = sample.wording ?? "unspecified";

    const buildCondition = (
      condition: HintCondition,
    ): ConditionTriggerAssessment => {
      const obs =
        condition === "without-hint" ? pair.withoutHint : pair.withHint;
      const selectedIds = [...obs.selectedIds];
      const acceptable = isAcceptableSelection(
        obs.searched,
        selectedIds,
        sample,
      );
      const actualSuppliedTokens =
        actualTokensMap.get(
          tokenKey(pair.agent, pair.sampleId, pair.trial, condition),
        ) ?? null;

      return {
        condition,
        searched: obs.searched,
        selectedIds,
        acceptableSelection: acceptable,
        actualSuppliedTokens,
        index: assessMethod({
          method: "index",
          searched: obs.searched,
          selectedIds,
          acceptableSelection: acceptable,
          sample,
          ranking: indexRanking,
          comparisonTokens: comparison?.index.tokens,
        }),
        plain: assessMethod({
          method: "plain",
          searched: obs.searched,
          selectedIds,
          acceptableSelection: acceptable,
          sample,
          ranking: plainRanking,
          comparisonTokens: comparison?.plain.tokens,
        }),
      };
    };

    entries.push({
      agent: pair.agent,
      sampleId: pair.sampleId,
      trial: pair.trial,
      topics: [...sample.topics],
      expectedIntent: sample.expectedIntent,
      wording,
      comparisonWording: comparison?.wording ?? null,
      comparisonWorse: comparison?.worse ?? null,
      withoutHint: buildCondition("without-hint"),
      withHint: buildCondition("with-hint"),
    });
  }

  entries.sort(
    (a, b) =>
      cmp(a.agent, b.agent) ||
      cmp(a.sampleId, b.sampleId) ||
      cmp(a.trial, b.trial),
  );

  return {
    notice: NOTICE,
    topResultLimit: TOP_RESULT_LIMIT,
    overall: summarizeEntries(entries),
    byWording: {
      literal: summarizeEntries(
        entries.filter((entry) => entry.wording === "literal"),
      ),
      paraphrase: summarizeEntries(
        entries.filter((entry) => entry.wording === "paraphrase"),
      ),
      unspecified: summarizeEntries(
        entries.filter((entry) => entry.wording === "unspecified"),
      ),
    },
    entries,
  };
}

function fmtRank(assessment: MethodTriggerAssessment): string {
  if (!assessment.rankingEvidencePresent) return "missing";
  if (assessment.firstAcceptableRank === null) return "none";
  return `${assessment.firstAcceptableRank}`;
}

function fmtTokens(value: number | null): string {
  return value === null ? "missing" : `${value}`;
}

export function formatHintTriggerLossMarkdown(
  report: HintTriggerLossReport,
): string {
  const lines = [
    "# Hint trigger loss and search ranking comparison",
    "",
    report.notice,
    "",
    `Top-result cutoff: first ${report.topResultLimit} results. Index and plain text rankings are kept separate. Rankings and result token costs for unsearched trials are marked hypothetical. Actual supplied token estimates are reported separately from hypothetical result costs.`,
    "",
    "## Summary by condition and method",
    "",
    "| Condition | Method | Pairs | Search not attempted | Top-5 miss | Missed selection | Acceptable selection | Missing ranking | No-search not searched | No-search unnecessary | Attempted result tokens | Hypothetical no-search tokens | Missing result cost |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const [label, summary] of [
    ["without-hint", report.overall.withoutHint],
    ["with-hint", report.overall.withHint],
  ] as const) {
    for (const [method, data] of [
      ["index", summary.index],
      ["plain", summary.plain],
    ] as const) {
      lines.push(
        `| ${label} | ${method} | ${summary.observationCount} | ${data.outcomes.searchNotAttempted} | ${data.outcomes.topFiveMiss} | ${data.outcomes.missedSelection} | ${data.outcomes.acceptableSelection} | ${data.outcomes.missingRankingEvidence} | ${data.outcomes.noSearchNotSearched} | ${data.outcomes.noSearchUnnecessary} | ${data.hypotheticalResultTokens.attemptedTotal} (${data.hypotheticalResultTokens.attemptedCount}) | ${data.hypotheticalResultTokens.hypotheticalNoSearchTotal} (${data.hypotheticalResultTokens.hypotheticalNoSearchCount}) | ${data.hypotheticalResultTokens.missingCount} |`,
      );
    }
  }

  lines.push(
    "",
    "## Actual supplied token estimates",
    "",
    "| Condition | Known observations | Missing observations | Actual supplied tokens total |",
    "| --- | ---: | ---: | ---: |",
    `| without-hint | ${report.overall.withoutHint.actualSuppliedTokens.knownCount} | ${report.overall.withoutHint.actualSuppliedTokens.missingCount} | ${report.overall.withoutHint.actualSuppliedTokens.total} |`,
    `| with-hint | ${report.overall.withHint.actualSuppliedTokens.knownCount} | ${report.overall.withHint.actualSuppliedTokens.missingCount} | ${report.overall.withHint.actualSuppliedTokens.total} |`,
    "",
    "## Paired trial details",
    "",
    "| Agent | Sample | Trial | Wording | Condition | Searched | Actual tokens | Index basis | Index rank | Index outcome | Index cost | Plain basis | Plain rank | Plain outcome | Plain cost |",
    "| --- | --- | --- | --- | --- | --- | ---: | --- | --- | --- | ---: | --- | --- | --- | ---: |",
  );

  for (const entry of report.entries) {
    for (const cond of [entry.withoutHint, entry.withHint]) {
      lines.push(
        `| ${escapeCell(entry.agent)} | ${escapeCell(entry.sampleId)} | ${escapeCell(entry.trial)} | ${entry.wording} | ${cond.condition} | ${cond.searched ? "yes" : "no"} | ${fmtTokens(cond.actualSuppliedTokens)} | ${cond.index.rankingBasis} | ${fmtRank(cond.index)} | ${cond.index.outcome} | ${fmtTokens(cond.index.hypotheticalResultTokens)} | ${cond.plain.rankingBasis} | ${fmtRank(cond.plain)} | ${cond.plain.outcome} | ${fmtTokens(cond.plain.hypotheticalResultTokens)} |`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
