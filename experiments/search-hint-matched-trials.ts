// Offline matched-trial report over search-choice samples and recorded hint
// observations. Matches the same job (sampleId) and agent version with and
// without the project instruction line, keeps unmatched and ambiguous repeated
// runs visible, and does not edit project instructions, run agents, or claim
// measured improvements.

import type {
  ExpectedIntent,
  HintCondition,
  SearchChoiceExpectation,
} from "./search-hint-observations.ts";

export type ReportCategory = "missing-tools" | "team-conventions" | "everyday";

export type SelectionClass =
  | "none"
  | "unacceptable"
  | "fitting-belt"
  | "fitting-belt-and-individual"
  | "partial-belt"
  | "partial-belt-and-individual"
  | "individual"
  | "acceptable-other";

export type SearchTransition =
  "gained" | "lost" | "both-searched" | "neither-searched";

export type UnmatchedReason = "missing-partner" | "ambiguous-repeated-run";

export type VersionedSearchObservation = {
  readonly agent: string;
  readonly agentVersion: string;
  readonly sampleId: string;
  readonly trial?: string;
  readonly runId?: string;
  readonly condition: HintCondition;
  readonly searched: boolean;
  readonly selectedIds: readonly string[];
  readonly note?: string;
};

export type NormalizedVersionedObservation = {
  readonly agent: string;
  readonly agentVersion: string;
  readonly sampleId: string;
  readonly trial: string | null;
  readonly runId: string | null;
  readonly condition: HintCondition;
  readonly searched: boolean;
  readonly selectedIds: readonly string[];
  readonly note?: string;
};

export type MatchedTrialEvaluation = {
  readonly expectedIntent: ExpectedIntent;
  readonly isEveryday: boolean;
  readonly searched: boolean;
  readonly missedSearch: boolean;
  readonly unnecessarySearch: boolean;
  readonly acceptableSelection: boolean;
  readonly selectedIds: readonly string[];
  readonly invalidSelectedIds: readonly string[];
  readonly selectedFittingBelt: boolean;
  readonly selectedPartialBelt: boolean;
  readonly selectedIndividual: boolean;
  readonly selectionClass: SelectionClass;
};

export type MatchedTrial = {
  readonly agent: string;
  readonly agentVersion: string;
  readonly sampleId: string;
  readonly trial: string | null;
  readonly expectedIntent: ExpectedIntent;
  readonly topics: readonly string[];
  readonly categories: readonly ReportCategory[];
  readonly withoutHint: NormalizedVersionedObservation;
  readonly withHint: NormalizedVersionedObservation;
  readonly evaluation: {
    readonly withoutHint: MatchedTrialEvaluation;
    readonly withHint: MatchedTrialEvaluation;
  };
  readonly searchTransition: SearchTransition;
  readonly searchErrorFixed: boolean;
  readonly searchErrorIntroduced: boolean;
  readonly selectionGained: boolean;
  readonly selectionLost: boolean;
};

export type UnmatchedTrial = {
  readonly agent: string;
  readonly agentVersion: string;
  readonly sampleId: string;
  readonly trial: string | null;
  readonly runId: string | null;
  readonly condition: HintCondition;
  readonly reason: UnmatchedReason;
  readonly missingCondition: HintCondition | null;
  readonly groupSize: number;
  readonly observation: NormalizedVersionedObservation;
  readonly evaluation: MatchedTrialEvaluation;
};

export type SelectionCounts = {
  readonly fittingBelt: number;
  readonly partialBelt: number;
  readonly individual: number;
  readonly fittingBeltAndIndividual: number;
  readonly unacceptable: number;
  readonly none: number;
};

export type ConditionChoiceSummary = {
  readonly trialCount: number;
  readonly searchedCount: number;
  readonly missedSearchCount: number;
  readonly unnecessarySearchCount: number;
  readonly acceptableSelectionCount: number;
  readonly selectionCounts: SelectionCounts;
};

export type MistakeTurnover = {
  readonly searchErrorsFixed: number;
  readonly searchErrorsIntroduced: number;
  readonly unchangedTotalWithMistakeTurnover: boolean;
  readonly selectionsGained: number;
  readonly selectionsLost: number;
};

export type PairTransitionSummary = {
  readonly pairedTrials: number;
  readonly searchesGained: number;
  readonly searchesLost: number;
  readonly bothSearched: number;
  readonly neitherSearched: number;
  readonly netSearchDelta: number;
  readonly hasOppositeChanges: boolean;
  readonly unchangedTotalWithChanges: boolean;
  readonly withoutHint: ConditionChoiceSummary;
  readonly withHint: ConditionChoiceSummary;
  readonly mistakeTurnover: MistakeTurnover;
  readonly gainedSampleIds: readonly string[];
  readonly lostSampleIds: readonly string[];
};

export type CoverageSummary = {
  readonly totalSamples: number;
  readonly pairedSampleCount: number;
  readonly pairedTrialCount: number;
  readonly unmatchedTrialCount: number;
  readonly missingPartnerCount: number;
  readonly ambiguousRepeatedRunCount: number;
  readonly unmatchedByCondition: {
    readonly withoutHint: number;
    readonly withHint: number;
  };
  readonly pairedSampleIds: readonly string[];
  readonly unpairedOnlySampleIds: readonly string[];
  readonly unobservedSampleIds: readonly string[];
  readonly hasUnequalCoverage: boolean;
};

export type AggregateSummary = PairTransitionSummary & {
  readonly byCategory: Readonly<Record<ReportCategory, PairTransitionSummary>>;
};

export type AgentVersionGroup = AggregateSummary & {
  readonly agent: string;
  readonly agentVersion: string;
  readonly coverage: CoverageSummary;
  readonly matchedTrials: readonly MatchedTrial[];
  readonly unmatchedTrials: readonly UnmatchedTrial[];
};

export type MatchedTrialsReport = {
  readonly metadata: {
    readonly syntheticNotice: string;
    readonly sampleCount: number;
    readonly observationCount: number;
    readonly groupCount: number;
  };
  readonly coverage: CoverageSummary;
  readonly overall: AggregateSummary;
  readonly groups: readonly AgentVersionGroup[];
  readonly matchedTrials: readonly MatchedTrial[];
  readonly unmatchedTrials: readonly UnmatchedTrial[];
};

export type BuildMatchedTrialsReportOptions = {
  readonly expectations: readonly SearchChoiceExpectation[];
  readonly observations: readonly VersionedSearchObservation[];
};

const VALID_INTENTS = new Set<ExpectedIntent>([
  "no-search",
  "search-single",
  "search-belt",
]);

const VALID_CONDITIONS = new Set<HintCondition>(["without-hint", "with-hint"]);

const REPORT_CATEGORIES: readonly ReportCategory[] = [
  "missing-tools",
  "team-conventions",
  "everyday",
];

const SYNTHETIC_NOTICE =
  "Offline calculation on supplied or synthetic observations only; this module does not run agents, does not edit project instructions, and does not claim measured improvements.";

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value.trim();
}

function optionalNonEmptyString(value: unknown, label: string): string | null {
  if (value === undefined) {
    return null;
  }
  return requireNonEmptyString(value, label);
}

function validateExpectations(
  expectations: readonly SearchChoiceExpectation[],
): Map<string, SearchChoiceExpectation> {
  const byId = new Map<string, SearchChoiceExpectation>();
  for (const sample of expectations) {
    const id = requireNonEmptyString(sample.id, "expectation.id");
    if (byId.has(id)) {
      throw new Error(`Duplicate expectation sample id: ${id}`);
    }
    if (!VALID_INTENTS.has(sample.expectedIntent)) {
      throw new Error(
        `Invalid expectedIntent "${String(sample.expectedIntent)}" for sample ${id}`,
      );
    }
    if (!Array.isArray(sample.topics) || sample.topics.length === 0) {
      throw new Error(`expectation.topics must be non-empty for sample ${id}`);
    }
    if (!Array.isArray(sample.acceptableResultIds)) {
      throw new Error(
        `expectation.acceptableResultIds must be an array for sample ${id}`,
      );
    }
    byId.set(id, sample);
  }
  return byId;
}

function validateObservation(
  raw: VersionedSearchObservation,
  expectationsById: ReadonlyMap<string, SearchChoiceExpectation>,
): NormalizedVersionedObservation {
  const agent = requireNonEmptyString(raw.agent, "observation.agent");
  const agentVersion = requireNonEmptyString(
    raw.agentVersion,
    "observation.agentVersion",
  );
  const sampleId = requireNonEmptyString(raw.sampleId, "observation.sampleId");
  const trial = optionalNonEmptyString(raw.trial, "observation.trial");
  const runId = optionalNonEmptyString(raw.runId, "observation.runId");

  if (!expectationsById.has(sampleId)) {
    throw new Error(`Unknown sampleId in observation: ${sampleId}`);
  }
  if (!VALID_CONDITIONS.has(raw.condition)) {
    throw new Error(
      `Invalid condition "${String(raw.condition)}" for (${agent}@${agentVersion}, ${sampleId})`,
    );
  }
  if (typeof raw.searched !== "boolean") {
    throw new Error(
      `observation.searched must be a boolean for (${agent}@${agentVersion}, ${sampleId}, ${raw.condition})`,
    );
  }
  if (!Array.isArray(raw.selectedIds)) {
    throw new Error(
      `observation.selectedIds must be an array for (${agent}@${agentVersion}, ${sampleId}, ${raw.condition})`,
    );
  }
  const selectedIds = raw.selectedIds.map((id, index) =>
    requireNonEmptyString(
      id,
      `observation.selectedIds[${index}] for (${agent}@${agentVersion}, ${sampleId}, ${raw.condition})`,
    ),
  );
  if (!raw.searched && selectedIds.length > 0) {
    throw new Error(
      `Cannot record selectedIds when searched is false for (${agent}@${agentVersion}, ${sampleId}, ${raw.condition})`,
    );
  }

  return {
    agent,
    agentVersion,
    sampleId,
    trial,
    runId,
    condition: raw.condition,
    searched: raw.searched,
    selectedIds: [...selectedIds],
    ...(raw.note !== undefined ? { note: raw.note } : {}),
  };
}

function classifyCategories(
  expectation: SearchChoiceExpectation,
): readonly ReportCategory[] {
  const categories: ReportCategory[] = [];
  if (expectation.topics.includes("missing-tool")) {
    categories.push("missing-tools");
  }
  if (
    expectation.topics.includes("team-convention") ||
    expectation.topics.includes("house-style")
  ) {
    categories.push("team-conventions");
  }
  if (
    expectation.expectedIntent === "no-search" ||
    expectation.topics.includes("everyday")
  ) {
    categories.push("everyday");
  }
  return categories;
}

function evaluateObservation(
  observation: NormalizedVersionedObservation,
  expectation: SearchChoiceExpectation,
): MatchedTrialEvaluation {
  const isEveryday = expectation.expectedIntent === "no-search";
  const acceptableSet = new Set(expectation.acceptableResultIds);
  const fittingBeltSet = new Set(expectation.fittingBeltIds ?? []);
  const singleAltSet = new Set(expectation.singleAlternativeIds ?? []);

  const invalidSelectedIds = observation.selectedIds.filter(
    (id) => !acceptableSet.has(id),
  );
  const missedSearch = !isEveryday && !observation.searched;
  const unnecessarySearch = isEveryday && observation.searched;
  const acceptableSelection =
    !isEveryday &&
    observation.searched &&
    observation.selectedIds.length > 0 &&
    invalidSelectedIds.length === 0;

  const selectedFittingBelt = observation.selectedIds.some((id) =>
    fittingBeltSet.has(id),
  );
  const selectedPartialBelt =
    expectation.expectedIntent === "search-belt" &&
    fittingBeltSet.size === 0 &&
    observation.selectedIds.some(
      (id) => id.startsWith("belt:") && acceptableSet.has(id),
    );
  const selectedIndividual = observation.selectedIds.some(
    (id) =>
      singleAltSet.has(id) ||
      (singleAltSet.size === 0 &&
        acceptableSet.has(id) &&
        (id.startsWith("skill:") || id.startsWith("tool:"))),
  );

  let selectionClass: SelectionClass;
  if (!observation.searched || observation.selectedIds.length === 0) {
    selectionClass = "none";
  } else if (invalidSelectedIds.length > 0) {
    selectionClass = "unacceptable";
  } else if (selectedFittingBelt && selectedIndividual) {
    selectionClass = "fitting-belt-and-individual";
  } else if (selectedFittingBelt) {
    selectionClass = "fitting-belt";
  } else if (selectedPartialBelt && selectedIndividual) {
    selectionClass = "partial-belt-and-individual";
  } else if (selectedPartialBelt) {
    selectionClass = "partial-belt";
  } else if (selectedIndividual) {
    selectionClass = "individual";
  } else {
    selectionClass = "acceptable-other";
  }

  return {
    expectedIntent: expectation.expectedIntent,
    isEveryday,
    searched: observation.searched,
    missedSearch,
    unnecessarySearch,
    acceptableSelection,
    selectedIds: [...observation.selectedIds],
    invalidSelectedIds,
    selectedFittingBelt,
    selectedPartialBelt,
    selectedIndividual,
    selectionClass,
  };
}

function summarizeConditionChoices(
  evaluations: readonly MatchedTrialEvaluation[],
): ConditionChoiceSummary {
  let searchedCount = 0;
  let missedSearchCount = 0;
  let unnecessarySearchCount = 0;
  let acceptableSelectionCount = 0;
  let fittingBelt = 0;
  let partialBelt = 0;
  let individual = 0;
  let fittingBeltAndIndividual = 0;
  let unacceptable = 0;
  let none = 0;

  for (const evaluation of evaluations) {
    if (evaluation.searched) searchedCount += 1;
    if (evaluation.missedSearch) missedSearchCount += 1;
    if (evaluation.unnecessarySearch) unnecessarySearchCount += 1;
    if (evaluation.acceptableSelection) acceptableSelectionCount += 1;

    if (!evaluation.searched || evaluation.selectedIds.length === 0) {
      none += 1;
    } else if (evaluation.invalidSelectedIds.length > 0) {
      unacceptable += 1;
    } else {
      if (evaluation.selectedFittingBelt) fittingBelt += 1;
      if (evaluation.selectedPartialBelt) partialBelt += 1;
      if (evaluation.selectedIndividual) individual += 1;
      if (evaluation.selectedFittingBelt && evaluation.selectedIndividual) {
        fittingBeltAndIndividual += 1;
      }
    }
  }

  return {
    trialCount: evaluations.length,
    searchedCount,
    missedSearchCount,
    unnecessarySearchCount,
    acceptableSelectionCount,
    selectionCounts: {
      fittingBelt,
      partialBelt,
      individual,
      fittingBeltAndIndividual,
      unacceptable,
      none,
    },
  };
}

function summarizeTransitions(
  trials: readonly MatchedTrial[],
): PairTransitionSummary {
  let searchesGained = 0;
  let searchesLost = 0;
  let bothSearched = 0;
  let neitherSearched = 0;
  let searchErrorsFixed = 0;
  let searchErrorsIntroduced = 0;
  let selectionsGained = 0;
  let selectionsLost = 0;
  const gainedSampleIds = new Set<string>();
  const lostSampleIds = new Set<string>();

  for (const trial of trials) {
    switch (trial.searchTransition) {
      case "gained":
        searchesGained += 1;
        gainedSampleIds.add(trial.sampleId);
        break;
      case "lost":
        searchesLost += 1;
        lostSampleIds.add(trial.sampleId);
        break;
      case "both-searched":
        bothSearched += 1;
        break;
      case "neither-searched":
        neitherSearched += 1;
        break;
    }
    if (trial.searchErrorFixed) searchErrorsFixed += 1;
    if (trial.searchErrorIntroduced) searchErrorsIntroduced += 1;
    if (trial.selectionGained) selectionsGained += 1;
    if (trial.selectionLost) selectionsLost += 1;
  }

  const withoutHint = summarizeConditionChoices(
    trials.map((trial) => trial.evaluation.withoutHint),
  );
  const withHint = summarizeConditionChoices(
    trials.map((trial) => trial.evaluation.withHint),
  );
  const netSearchDelta = withHint.searchedCount - withoutHint.searchedCount;

  return {
    pairedTrials: trials.length,
    searchesGained,
    searchesLost,
    bothSearched,
    neitherSearched,
    netSearchDelta,
    hasOppositeChanges: searchesGained > 0 && searchesLost > 0,
    unchangedTotalWithChanges:
      netSearchDelta === 0 && (searchesGained > 0 || searchesLost > 0),
    withoutHint,
    withHint,
    mistakeTurnover: {
      searchErrorsFixed,
      searchErrorsIntroduced,
      unchangedTotalWithMistakeTurnover:
        searchErrorsFixed === searchErrorsIntroduced && searchErrorsFixed > 0,
      selectionsGained,
      selectionsLost,
    },
    gainedSampleIds: [...gainedSampleIds].sort(compareStrings),
    lostSampleIds: [...lostSampleIds].sort(compareStrings),
  };
}

function summarizeAggregate(trials: readonly MatchedTrial[]): AggregateSummary {
  const base = summarizeTransitions(trials);
  const byCategory: Record<ReportCategory, PairTransitionSummary> = {
    "missing-tools": summarizeTransitions(
      trials.filter((trial) => trial.categories.includes("missing-tools")),
    ),
    "team-conventions": summarizeTransitions(
      trials.filter((trial) => trial.categories.includes("team-conventions")),
    ),
    everyday: summarizeTransitions(
      trials.filter((trial) => trial.categories.includes("everyday")),
    ),
  };
  return {
    ...base,
    byCategory,
  };
}

function summarizeCoverage(
  allSampleIds: readonly string[],
  matchedTrials: readonly MatchedTrial[],
  unmatchedTrials: readonly UnmatchedTrial[],
  crossGroupUnequal = false,
): CoverageSummary {
  const pairedSet = new Set<string>();
  const unmatchedSampleSet = new Set<string>();
  let missingPartnerCount = 0;
  let ambiguousRepeatedRunCount = 0;
  let unmatchedWithout = 0;
  let unmatchedWith = 0;

  for (const trial of matchedTrials) {
    pairedSet.add(trial.sampleId);
  }
  for (const trial of unmatchedTrials) {
    unmatchedSampleSet.add(trial.sampleId);
    if (trial.reason === "missing-partner") {
      missingPartnerCount += 1;
    } else {
      ambiguousRepeatedRunCount += 1;
    }
    if (trial.condition === "without-hint") {
      unmatchedWithout += 1;
    } else {
      unmatchedWith += 1;
    }
  }

  const pairedSampleIds = [...pairedSet].sort(compareStrings);
  const unpairedOnlySampleIds = [...unmatchedSampleSet]
    .filter((id) => !pairedSet.has(id))
    .sort(compareStrings);
  const unobservedSampleIds = allSampleIds.filter(
    (id) => !pairedSet.has(id) && !unmatchedSampleSet.has(id),
  );

  const hasUnequalCoverage =
    crossGroupUnequal ||
    unmatchedWithout !== unmatchedWith ||
    unpairedOnlySampleIds.length > 0;

  return {
    totalSamples: allSampleIds.length,
    pairedSampleCount: pairedSampleIds.length,
    pairedTrialCount: matchedTrials.length,
    unmatchedTrialCount: unmatchedTrials.length,
    missingPartnerCount,
    ambiguousRepeatedRunCount,
    unmatchedByCondition: {
      withoutHint: unmatchedWithout,
      withHint: unmatchedWith,
    },
    pairedSampleIds,
    unpairedOnlySampleIds,
    unobservedSampleIds,
    hasUnequalCoverage,
  };
}

function makeMatchKey(
  agent: string,
  agentVersion: string,
  sampleId: string,
  trial: string | null,
): string {
  return JSON.stringify([agent, agentVersion, sampleId, trial]);
}

function makeGroupKey(agent: string, agentVersion: string): string {
  return JSON.stringify([agent, agentVersion]);
}

function hasSearchError(evaluation: MatchedTrialEvaluation): boolean {
  return evaluation.missedSearch || evaluation.unnecessarySearch;
}

export function buildMatchedTrialsReport(
  options: BuildMatchedTrialsReportOptions,
): MatchedTrialsReport {
  const expectationsById = validateExpectations(options.expectations);
  const allSampleIds = [...expectationsById.keys()].sort(compareStrings);

  type Bucket = {
    agent: string;
    agentVersion: string;
    sampleId: string;
    trial: string | null;
    withoutHint: NormalizedVersionedObservation[];
    withHint: NormalizedVersionedObservation[];
  };

  const buckets = new Map<string, Bucket>();
  const groupKeys = new Map<string, { agent: string; agentVersion: string }>();

  for (const raw of options.observations) {
    const observation = validateObservation(raw, expectationsById);
    const groupKey = makeGroupKey(observation.agent, observation.agentVersion);
    if (!groupKeys.has(groupKey)) {
      groupKeys.set(groupKey, {
        agent: observation.agent,
        agentVersion: observation.agentVersion,
      });
    }

    const key = makeMatchKey(
      observation.agent,
      observation.agentVersion,
      observation.sampleId,
      observation.trial,
    );
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = {
        agent: observation.agent,
        agentVersion: observation.agentVersion,
        sampleId: observation.sampleId,
        trial: observation.trial,
        withoutHint: [],
        withHint: [],
      };
      buckets.set(key, bucket);
    }

    if (observation.condition === "without-hint") {
      bucket.withoutHint.push(observation);
    } else {
      bucket.withHint.push(observation);
    }
  }

  const matchedTrials: MatchedTrial[] = [];
  const unmatchedTrials: UnmatchedTrial[] = [];

  for (const bucket of buckets.values()) {
    const expectation = expectationsById.get(bucket.sampleId)!;
    const total = bucket.withoutHint.length + bucket.withHint.length;

    if (bucket.withoutHint.length === 1 && bucket.withHint.length === 1) {
      const withoutHint = bucket.withoutHint[0]!;
      const withHint = bucket.withHint[0]!;
      const withoutEval = evaluateObservation(withoutHint, expectation);
      const withEval = evaluateObservation(withHint, expectation);

      let searchTransition: SearchTransition;
      if (!withoutHint.searched && withHint.searched) {
        searchTransition = "gained";
      } else if (withoutHint.searched && !withHint.searched) {
        searchTransition = "lost";
      } else if (withoutHint.searched && withHint.searched) {
        searchTransition = "both-searched";
      } else {
        searchTransition = "neither-searched";
      }

      const beforeError = hasSearchError(withoutEval);
      const afterError = hasSearchError(withEval);

      matchedTrials.push({
        agent: bucket.agent,
        agentVersion: bucket.agentVersion,
        sampleId: bucket.sampleId,
        trial: bucket.trial,
        expectedIntent: expectation.expectedIntent,
        topics: [...expectation.topics],
        categories: classifyCategories(expectation),
        withoutHint,
        withHint,
        evaluation: {
          withoutHint: withoutEval,
          withHint: withEval,
        },
        searchTransition,
        searchErrorFixed: beforeError && !afterError,
        searchErrorIntroduced: !beforeError && afterError,
        selectionGained:
          !withoutEval.acceptableSelection && withEval.acceptableSelection,
        selectionLost:
          withoutEval.acceptableSelection && !withEval.acceptableSelection,
      });
      continue;
    }

    // Never pair repeated runs arbitrarily: any bucket with >1 observation in
    // either condition keeps every observation visible as ambiguous-repeated-run.
    const isAmbiguous =
      bucket.withoutHint.length > 1 || bucket.withHint.length > 1;
    const reason: UnmatchedReason = isAmbiguous
      ? "ambiguous-repeated-run"
      : "missing-partner";
    const allInBucket = [...bucket.withoutHint, ...bucket.withHint];

    for (const observation of allInBucket) {
      const missingCondition: HintCondition | null =
        reason === "missing-partner"
          ? observation.condition === "without-hint"
            ? "with-hint"
            : "without-hint"
          : null;
      unmatchedTrials.push({
        agent: observation.agent,
        agentVersion: observation.agentVersion,
        sampleId: observation.sampleId,
        trial: observation.trial,
        runId: observation.runId,
        condition: observation.condition,
        reason,
        missingCondition,
        groupSize: total,
        observation,
        evaluation: evaluateObservation(observation, expectation),
      });
    }
  }

  const sortMatched = (a: MatchedTrial, b: MatchedTrial): number =>
    compareStrings(a.agent, b.agent) ||
    compareStrings(a.agentVersion, b.agentVersion) ||
    compareStrings(a.sampleId, b.sampleId) ||
    compareStrings(a.trial ?? "", b.trial ?? "");

  const sortUnmatched = (a: UnmatchedTrial, b: UnmatchedTrial): number =>
    compareStrings(a.agent, b.agent) ||
    compareStrings(a.agentVersion, b.agentVersion) ||
    compareStrings(a.sampleId, b.sampleId) ||
    compareStrings(a.trial ?? "", b.trial ?? "") ||
    compareStrings(a.condition, b.condition) ||
    compareStrings(a.runId ?? "", b.runId ?? "");

  matchedTrials.sort(sortMatched);
  unmatchedTrials.sort(sortUnmatched);

  const sortedGroups = [...groupKeys.values()].sort(
    (a, b) =>
      compareStrings(a.agent, b.agent) ||
      compareStrings(a.agentVersion, b.agentVersion),
  );

  const groups: AgentVersionGroup[] = sortedGroups.map(
    ({ agent, agentVersion }) => {
      const groupMatched = matchedTrials.filter(
        (entry) => entry.agent === agent && entry.agentVersion === agentVersion,
      );
      const groupUnmatched = unmatchedTrials.filter(
        (entry) => entry.agent === agent && entry.agentVersion === agentVersion,
      );
      return {
        agent,
        agentVersion,
        ...summarizeAggregate(groupMatched),
        coverage: summarizeCoverage(allSampleIds, groupMatched, groupUnmatched),
        matchedTrials: groupMatched,
        unmatchedTrials: groupUnmatched,
      };
    },
  );

  let crossGroupUnequal = false;
  if (groups.length > 1) {
    const reference = JSON.stringify(groups[0]!.coverage.pairedSampleIds);
    crossGroupUnequal = groups.some(
      (group) =>
        JSON.stringify(group.coverage.pairedSampleIds) !== reference ||
        group.coverage.unmatchedTrialCount > 0,
    );
  }

  return {
    metadata: {
      syntheticNotice: SYNTHETIC_NOTICE,
      sampleCount: allSampleIds.length,
      observationCount: options.observations.length,
      groupCount: groups.length,
    },
    coverage: summarizeCoverage(
      allSampleIds,
      matchedTrials,
      unmatchedTrials,
      crossGroupUnequal,
    ),
    overall: summarizeAggregate(matchedTrials),
    groups,
    matchedTrials,
    unmatchedTrials,
  };
}

function escapeCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\s+/g, " ").trim();
}

function renderCategoryRows(
  label: string,
  byCategory: Readonly<Record<ReportCategory, PairTransitionSummary>>,
): string[] {
  const rows: string[] = [];
  for (const category of REPORT_CATEGORIES) {
    const summary = byCategory[category];
    const flags: string[] = [];
    if (summary.hasOppositeChanges) flags.push("both-directions");
    if (summary.unchangedTotalWithChanges) flags.push("unchanged-total");
    if (summary.mistakeTurnover.unchangedTotalWithMistakeTurnover) {
      flags.push("mistake-turnover");
    }
    rows.push(
      `| ${escapeCell(label)} | ${category} | ${summary.pairedTrials} | ${summary.searchesGained} | ${summary.searchesLost} | ${summary.netSearchDelta} | ${summary.withHint.selectionCounts.fittingBelt} | ${summary.withHint.selectionCounts.individual} | ${summary.withHint.selectionCounts.partialBelt} | ${summary.withHint.selectionCounts.unacceptable} | ${flags.join(", ") || "—"} |`,
    );
  }
  return rows;
}

export function formatMatchedTrialsReportMarkdown(
  report: MatchedTrialsReport,
): string {
  const lines: string[] = [
    "# Matched search-hint trials report",
    "",
    report.metadata.syntheticNotice,
    "",
    "## Coverage",
    "",
    `- Samples in fixture: ${report.coverage.totalSamples}`,
    `- Observations recorded: ${report.metadata.observationCount}`,
    `- Agent/version groups: ${report.metadata.groupCount}`,
    `- Matched trials: ${report.coverage.pairedTrialCount} (${report.coverage.pairedSampleCount} unique samples)`,
    `- Unmatched trials: ${report.coverage.unmatchedTrialCount} (missing partner: ${report.coverage.missingPartnerCount}, ambiguous repeated run: ${report.coverage.ambiguousRepeatedRunCount})`,
    `- Unequal coverage: ${report.coverage.hasUnequalCoverage ? "yes" : "no"}`,
    "",
    "## Search transitions and selections (with hint)",
    "",
    "Fitting belt, individual, partial belt, and unacceptable counts show selections recorded under the with-hint condition.",
    "",
    "| Scope | Category | Paired | Gained | Lost | Net delta | Fitting belt | Individual | Partial belt | Unacceptable | Flags |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    ...renderCategoryRows("overall", report.overall.byCategory),
  ];

  for (const group of report.groups) {
    lines.push(
      ...renderCategoryRows(
        `${group.agent}@${group.agentVersion}`,
        group.byCategory,
      ),
    );
  }

  lines.push("", "## Unmatched trials", "");
  if (report.unmatchedTrials.length === 0) {
    lines.push("None.");
  } else {
    lines.push(
      "| Agent | Version | Sample | Trial | Run | Condition | Reason | Missing |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const entry of report.unmatchedTrials) {
      lines.push(
        `| ${escapeCell(entry.agent)} | ${escapeCell(entry.agentVersion)} | ${escapeCell(entry.sampleId)} | ${escapeCell(entry.trial ?? "—")} | ${escapeCell(entry.runId ?? "—")} | ${entry.condition} | ${entry.reason} | ${entry.missingCondition ?? "—"} |`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
