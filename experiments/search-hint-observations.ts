// Offline comparison for supplied search observations with and without the
// project hint. Synthetic or supplied observations verify calculations only;
// this module does not run agents, modify instructions, or claim measured
// results.

export type HintCondition = "without-hint" | "with-hint";

export type ExpectedIntent = "no-search" | "search-single" | "search-belt";

export type SearchChoiceExpectation = {
  readonly id: string;
  readonly expectedIntent: ExpectedIntent;
  readonly topics: readonly string[];
  readonly acceptableResultIds: readonly string[];
  readonly fittingBeltIds?: readonly string[];
  readonly singleAlternativeIds?: readonly string[];
  readonly wording?: "literal" | "paraphrase";
};

export type SearchObservation = {
  readonly agent: string;
  readonly sampleId: string;
  readonly trial: string;
  readonly condition: HintCondition;
  readonly searched: boolean;
  readonly selectedIds: readonly string[];
  readonly note?: string;
};

export type ObservationEvaluation = {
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
  readonly selectedSingleAlternative: boolean;
};

export type RateMetric = {
  readonly count: number;
  readonly denominator: number;
  readonly rate: number | null;
};

export type MetricDelta = {
  readonly withoutHint: RateMetric;
  readonly withHint: RateMetric;
  readonly delta: number | null;
};

export type ConditionMetrics = {
  readonly observationCount: number;
  readonly searchFrequency: RateMetric;
  readonly missedSearches: RateMetric;
  readonly unnecessarySearches: RateMetric;
  readonly acceptableSelections: RateMetric;
};

export type ComparisonMetrics = {
  readonly withoutHint: ConditionMetrics;
  readonly withHint: ConditionMetrics;
  readonly changes: {
    readonly searchFrequency: MetricDelta;
    readonly missedSearches: MetricDelta;
    readonly unnecessarySearches: MetricDelta;
    readonly acceptableSelections: MetricDelta;
  };
};

export type PairedObservation = {
  readonly agent: string;
  readonly sampleId: string;
  readonly trial: string;
  readonly expectedIntent: ExpectedIntent;
  readonly topics: readonly string[];
  readonly withoutHint: SearchObservation;
  readonly withHint: SearchObservation;
  readonly evaluation: {
    readonly withoutHint: ObservationEvaluation;
    readonly withHint: ObservationEvaluation;
  };
};

export type UnpairedObservation = {
  readonly agent: string;
  readonly sampleId: string;
  readonly trial: string;
  readonly presentCondition: HintCondition;
  readonly missingCondition: HintCondition;
  readonly observation: SearchObservation;
  readonly evaluation: ObservationEvaluation;
};

export type ComparisonSummary = {
  readonly pairedCount: number;
  readonly unpairedCount: number;
  readonly paired: ComparisonMetrics;
  readonly allObserved: {
    readonly withoutHint: ConditionMetrics;
    readonly withHint: ConditionMetrics;
  };
  readonly pairedByIntent: Readonly<Record<ExpectedIntent, ComparisonMetrics>>;
  readonly pairedByTopic: Readonly<Record<string, ComparisonMetrics>>;
  readonly missingSampleIds: readonly string[];
};

export type AgentComparison = ComparisonSummary & {
  readonly agent: string;
  readonly unpaired: readonly UnpairedObservation[];
};

export type SearchHintComparisonReport = {
  readonly metadata: {
    readonly syntheticNotice: string;
    readonly sampleCount: number;
    readonly observationCount: number;
    readonly agentCount: number;
  };
  readonly agents: readonly AgentComparison[];
  readonly overall: ComparisonSummary;
  readonly pairedEntries: readonly PairedObservation[];
  readonly unpaired: readonly UnpairedObservation[];
  readonly missingSampleIds: readonly string[];
};

export type CompareSearchHintOptions = {
  readonly expectations: readonly SearchChoiceExpectation[];
  readonly observations: readonly SearchObservation[];
};

const VALID_INTENTS = new Set<ExpectedIntent>([
  "no-search",
  "search-single",
  "search-belt",
]);

const VALID_CONDITIONS = new Set<HintCondition>(["without-hint", "with-hint"]);

const SYNTHETIC_NOTICE =
  "Synthetic or supplied observations verify calculations only; this module does not run agents, modify instructions, or claim measured results.";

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

function validateAndNormalizeObservation(
  raw: SearchObservation,
  expectationsById: ReadonlyMap<string, SearchChoiceExpectation>,
): SearchObservation {
  const agent = requireNonEmptyString(raw.agent, "observation.agent");
  const sampleId = requireNonEmptyString(raw.sampleId, "observation.sampleId");
  const trial = requireNonEmptyString(raw.trial, "observation.trial");

  if (!expectationsById.has(sampleId)) {
    throw new Error(`Unknown sampleId in observation: ${sampleId}`);
  }
  if (!VALID_CONDITIONS.has(raw.condition)) {
    throw new Error(
      `Invalid condition "${String(raw.condition)}" for (${agent}, ${sampleId}, ${trial})`,
    );
  }
  if (typeof raw.searched !== "boolean") {
    throw new Error(
      `observation.searched must be a boolean for (${agent}, ${sampleId}, ${trial}, ${raw.condition})`,
    );
  }
  if (!Array.isArray(raw.selectedIds)) {
    throw new Error(
      `observation.selectedIds must be an array for (${agent}, ${sampleId}, ${trial}, ${raw.condition})`,
    );
  }
  const selectedIds = raw.selectedIds.map((id, index) =>
    requireNonEmptyString(
      id,
      `observation.selectedIds[${index}] for (${agent}, ${sampleId}, ${trial}, ${raw.condition})`,
    ),
  );
  if (!raw.searched && selectedIds.length > 0) {
    throw new Error(
      `Cannot record selectedIds when searched is false for (${agent}, ${sampleId}, ${trial}, ${raw.condition})`,
    );
  }

  return {
    agent,
    sampleId,
    trial,
    condition: raw.condition,
    searched: raw.searched,
    selectedIds: [...selectedIds],
    ...(raw.note !== undefined ? { note: raw.note } : {}),
  };
}

function evaluateObservation(
  observation: SearchObservation,
  expectation: SearchChoiceExpectation,
): ObservationEvaluation {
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
  const selectedSingleAlternative = observation.selectedIds.some((id) =>
    singleAltSet.has(id),
  );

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
    selectedSingleAlternative,
  };
}

function makeRateMetric(count: number, denominator: number): RateMetric {
  return {
    count,
    denominator,
    rate: denominator === 0 ? null : count / denominator,
  };
}

function makeDelta(withoutHint: RateMetric, withHint: RateMetric): MetricDelta {
  return {
    withoutHint,
    withHint,
    delta:
      withoutHint.rate === null || withHint.rate === null
        ? null
        : withHint.rate - withoutHint.rate,
  };
}

function computeConditionMetrics(
  evaluations: readonly ObservationEvaluation[],
): ConditionMetrics {
  let searchedCount = 0;
  let searchExpectedCount = 0;
  let missedSearchCount = 0;
  let acceptableSelectionCount = 0;
  let everydayCount = 0;
  let unnecessarySearchCount = 0;

  for (const evaluation of evaluations) {
    if (evaluation.searched) {
      searchedCount += 1;
    }
    if (evaluation.isEveryday) {
      everydayCount += 1;
      if (evaluation.unnecessarySearch) {
        unnecessarySearchCount += 1;
      }
    } else {
      searchExpectedCount += 1;
      if (evaluation.missedSearch) {
        missedSearchCount += 1;
      }
      if (evaluation.acceptableSelection) {
        acceptableSelectionCount += 1;
      }
    }
  }

  return {
    observationCount: evaluations.length,
    searchFrequency: makeRateMetric(searchedCount, evaluations.length),
    missedSearches: makeRateMetric(missedSearchCount, searchExpectedCount),
    unnecessarySearches: makeRateMetric(unnecessarySearchCount, everydayCount),
    acceptableSelections: makeRateMetric(
      acceptableSelectionCount,
      searchExpectedCount,
    ),
  };
}

function computeComparisonMetrics(
  withoutHintEvals: readonly ObservationEvaluation[],
  withHintEvals: readonly ObservationEvaluation[],
): ComparisonMetrics {
  const withoutHint = computeConditionMetrics(withoutHintEvals);
  const withHint = computeConditionMetrics(withHintEvals);
  return {
    withoutHint,
    withHint,
    changes: {
      searchFrequency: makeDelta(
        withoutHint.searchFrequency,
        withHint.searchFrequency,
      ),
      missedSearches: makeDelta(
        withoutHint.missedSearches,
        withHint.missedSearches,
      ),
      unnecessarySearches: makeDelta(
        withoutHint.unnecessarySearches,
        withHint.unnecessarySearches,
      ),
      acceptableSelections: makeDelta(
        withoutHint.acceptableSelections,
        withHint.acceptableSelections,
      ),
    },
  };
}

function summarizeGroup(
  paired: readonly PairedObservation[],
  unpaired: readonly UnpairedObservation[],
  allSampleIds: readonly string[],
  allTopics: readonly string[],
): ComparisonSummary {
  const pairedWithout = paired.map((entry) => entry.evaluation.withoutHint);
  const pairedWith = paired.map((entry) => entry.evaluation.withHint);

  const allWithout: ObservationEvaluation[] = [...pairedWithout];
  const allWith: ObservationEvaluation[] = [...pairedWith];
  const observedSampleIds = new Set<string>();

  for (const entry of paired) {
    observedSampleIds.add(entry.sampleId);
  }
  for (const entry of unpaired) {
    observedSampleIds.add(entry.sampleId);
    if (entry.presentCondition === "without-hint") {
      allWithout.push(entry.evaluation);
    } else {
      allWith.push(entry.evaluation);
    }
  }

  const pairedByIntent: Record<ExpectedIntent, ComparisonMetrics> = {
    "no-search": computeComparisonMetrics([], []),
    "search-single": computeComparisonMetrics([], []),
    "search-belt": computeComparisonMetrics([], []),
  };
  for (const intent of ["no-search", "search-single", "search-belt"] as const) {
    const subset = paired.filter((entry) => entry.expectedIntent === intent);
    pairedByIntent[intent] = computeComparisonMetrics(
      subset.map((entry) => entry.evaluation.withoutHint),
      subset.map((entry) => entry.evaluation.withHint),
    );
  }

  const pairedByTopic: Record<string, ComparisonMetrics> = {};
  for (const topic of allTopics) {
    const subset = paired.filter((entry) => entry.topics.includes(topic));
    pairedByTopic[topic] = computeComparisonMetrics(
      subset.map((entry) => entry.evaluation.withoutHint),
      subset.map((entry) => entry.evaluation.withHint),
    );
  }

  const missingSampleIds = allSampleIds.filter(
    (sampleId) => !observedSampleIds.has(sampleId),
  );

  return {
    pairedCount: paired.length,
    unpairedCount: unpaired.length,
    paired: computeComparisonMetrics(pairedWithout, pairedWith),
    allObserved: {
      withoutHint: computeConditionMetrics(allWithout),
      withHint: computeConditionMetrics(allWith),
    },
    pairedByIntent,
    pairedByTopic,
    missingSampleIds,
  };
}

function makePairKey(agent: string, sampleId: string, trial: string): string {
  return JSON.stringify([agent, sampleId, trial]);
}

export function compareSearchHintObservations(
  options: CompareSearchHintOptions,
): SearchHintComparisonReport {
  const expectationsById = validateExpectations(options.expectations);
  const allSampleIds = [...expectationsById.keys()].sort(compareStrings);
  const topicSet = new Set<string>();
  for (const sample of expectationsById.values()) {
    for (const topic of sample.topics) {
      topicSet.add(topic);
    }
  }
  const allTopics = [...topicSet].sort(compareStrings);

  type TrialBucket = {
    agent: string;
    sampleId: string;
    trial: string;
    withoutHint?: SearchObservation;
    withHint?: SearchObservation;
  };

  const buckets = new Map<string, TrialBucket>();

  for (const raw of options.observations) {
    const observation = validateAndNormalizeObservation(raw, expectationsById);
    const key = makePairKey(
      observation.agent,
      observation.sampleId,
      observation.trial,
    );
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = {
        agent: observation.agent,
        sampleId: observation.sampleId,
        trial: observation.trial,
      };
      buckets.set(key, bucket);
    }

    if (observation.condition === "without-hint") {
      if (bucket.withoutHint !== undefined) {
        throw new Error(
          `Duplicate trial observation for (${observation.agent}, ${observation.sampleId}, ${observation.trial}, without-hint)`,
        );
      }
      bucket.withoutHint = observation;
    } else {
      if (bucket.withHint !== undefined) {
        throw new Error(
          `Duplicate trial observation for (${observation.agent}, ${observation.sampleId}, ${observation.trial}, with-hint)`,
        );
      }
      bucket.withHint = observation;
    }
  }

  const pairedEntries: PairedObservation[] = [];
  const unpaired: UnpairedObservation[] = [];
  const agentNames = new Set<string>();

  for (const bucket of buckets.values()) {
    agentNames.add(bucket.agent);
    const expectation = expectationsById.get(bucket.sampleId)!;
    if (bucket.withoutHint !== undefined && bucket.withHint !== undefined) {
      pairedEntries.push({
        agent: bucket.agent,
        sampleId: bucket.sampleId,
        trial: bucket.trial,
        expectedIntent: expectation.expectedIntent,
        topics: [...expectation.topics],
        withoutHint: bucket.withoutHint,
        withHint: bucket.withHint,
        evaluation: {
          withoutHint: evaluateObservation(bucket.withoutHint, expectation),
          withHint: evaluateObservation(bucket.withHint, expectation),
        },
      });
    } else {
      const observation = bucket.withoutHint ?? bucket.withHint!;
      const presentCondition = observation.condition;
      const missingCondition: HintCondition =
        presentCondition === "without-hint" ? "with-hint" : "without-hint";
      unpaired.push({
        agent: bucket.agent,
        sampleId: bucket.sampleId,
        trial: bucket.trial,
        presentCondition,
        missingCondition,
        observation,
        evaluation: evaluateObservation(observation, expectation),
      });
    }
  }

  const sortTuple = (
    a: { agent: string; sampleId: string; trial: string },
    b: { agent: string; sampleId: string; trial: string },
  ): number =>
    compareStrings(a.agent, b.agent) ||
    compareStrings(a.sampleId, b.sampleId) ||
    compareStrings(a.trial, b.trial);

  pairedEntries.sort(sortTuple);
  unpaired.sort(sortTuple);

  const sortedAgents = [...agentNames].sort(compareStrings);
  const agents: AgentComparison[] = sortedAgents.map((agent) => {
    const agentPaired = pairedEntries.filter((entry) => entry.agent === agent);
    const agentUnpaired = unpaired.filter((entry) => entry.agent === agent);
    return {
      agent,
      ...summarizeGroup(agentPaired, agentUnpaired, allSampleIds, allTopics),
      unpaired: agentUnpaired,
    };
  });

  const overall = summarizeGroup(
    pairedEntries,
    unpaired,
    allSampleIds,
    allTopics,
  );

  return {
    metadata: {
      syntheticNotice: SYNTHETIC_NOTICE,
      sampleCount: allSampleIds.length,
      observationCount: options.observations.length,
      agentCount: agents.length,
    },
    agents,
    overall,
    pairedEntries,
    unpaired,
    missingSampleIds: overall.missingSampleIds,
  };
}
