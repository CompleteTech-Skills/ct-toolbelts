export type HintCondition = "without-hint" | "with-hint";

export type ExpectedIntent = "no-search" | "search-single" | "search-belt";

export type ChoiceSample = {
  id: string;
  expectedIntent: ExpectedIntent;
  acceptableResultIds: readonly string[];
  fittingBeltIds: readonly string[];
  singleAlternativeIds: readonly string[];
};

export type SearchChoiceObservation = {
  sampleId: string;
  agent: string;
  agentVersion?: string;
  trialId?: string;
  hintCondition: HintCondition;
  searched: boolean;
  returnedCandidateIds: readonly string[];
  finalChoiceIds: readonly string[];
};

export type TrialOutcome =
  | "no-search-expected"
  | "unnecessary-search"
  | "missed-search"
  | "absent-acceptable-options"
  | "overlooked-available-belt"
  | "selected-fitting-belt"
  | "available-belt-no-choice"
  | "available-belt-other-choice"
  | "fitting-belt-absent-single-selected"
  | "fitting-belt-absent-other-choice"
  | "selected-acceptable-option"
  | "selected-unacceptable-option"
  | "no-choice-made";

export type OverlookedBeltTransition =
  "persisted" | "resolved" | "introduced" | "not-applicable";

export type IncompletePairReason =
  "missing-partner" | "ambiguous-duplicate-condition";

export type ClassifiedObservation = {
  sampleId: string;
  agent: string;
  agentVersion: string | null;
  trialId: string | null;
  hintCondition: HintCondition;
  outcome: TrialOutcome;
};

export type PairedObservationResult = {
  sampleId: string;
  agent: string;
  agentVersion: string | null;
  trialId: string | null;
  withoutHintOutcome: TrialOutcome;
  withHintOutcome: TrialOutcome;
  overlookedBeltTransition: OverlookedBeltTransition;
};

export type IncompletePairResult = {
  sampleId: string;
  agent: string;
  agentVersion: string | null;
  trialId: string | null;
  reason: IncompletePairReason;
  presentConditions: HintCondition[];
  missingCondition: HintCondition | null;
  observationCount: number;
};

export type OutcomeCounts = Record<TrialOutcome, number>;

export type OutcomeSampleIds = Record<TrialOutcome, string[]>;

export type PairedOmissionsReport = {
  notice: string;
  counts: {
    observations: number;
    completePairs: number;
    incompletePairs: number;
    missingPartnerPairs: number;
    ambiguousDuplicatePairs: number;
    byOutcome: OutcomeCounts;
    byCondition: {
      withoutHint: OutcomeCounts;
      withHint: OutcomeCounts;
    };
    overlookedBeltTransitions: {
      persisted: number;
      resolved: number;
      introduced: number;
      notApplicable: number;
    };
  };
  sampleIds: {
    byOutcome: OutcomeSampleIds;
    overlookedAvailableBelt: string[];
    missedSearch: string[];
    absentAcceptableOptions: string[];
    incompletePairs: string[];
  };
  paired: PairedObservationResult[];
  incompletePairs: IncompletePairResult[];
};

const ALL_OUTCOMES: readonly TrialOutcome[] = [
  "no-search-expected",
  "unnecessary-search",
  "missed-search",
  "absent-acceptable-options",
  "overlooked-available-belt",
  "selected-fitting-belt",
  "available-belt-no-choice",
  "available-belt-other-choice",
  "fitting-belt-absent-single-selected",
  "fitting-belt-absent-other-choice",
  "selected-acceptable-option",
  "selected-unacceptable-option",
  "no-choice-made",
];

const VALID_INTENTS = new Set<string>([
  "no-search",
  "search-single",
  "search-belt",
]);

const VALID_CONDITIONS = new Set<string>(["without-hint", "with-hint"]);

const REPORT_NOTICE =
  "Counts and sample IDs only, derived from supplied trial observations. No agents were invoked, no project instructions were edited, and synthetic fixtures are not measured platform results.";

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function assertStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${field} must be an array of non-empty strings`);
  }
  return value.map((item, idx) =>
    assertNonEmptyString(item, `${field}[${idx}]`),
  );
}

function emptyOutcomeCounts(): OutcomeCounts {
  return {
    "no-search-expected": 0,
    "unnecessary-search": 0,
    "missed-search": 0,
    "absent-acceptable-options": 0,
    "overlooked-available-belt": 0,
    "selected-fitting-belt": 0,
    "available-belt-no-choice": 0,
    "available-belt-other-choice": 0,
    "fitting-belt-absent-single-selected": 0,
    "fitting-belt-absent-other-choice": 0,
    "selected-acceptable-option": 0,
    "selected-unacceptable-option": 0,
    "no-choice-made": 0,
  };
}

function emptyOutcomeSampleIdSets(): Record<TrialOutcome, Set<string>> {
  return {
    "no-search-expected": new Set(),
    "unnecessary-search": new Set(),
    "missed-search": new Set(),
    "absent-acceptable-options": new Set(),
    "overlooked-available-belt": new Set(),
    "selected-fitting-belt": new Set(),
    "available-belt-no-choice": new Set(),
    "available-belt-other-choice": new Set(),
    "fitting-belt-absent-single-selected": new Set(),
    "fitting-belt-absent-other-choice": new Set(),
    "selected-acceptable-option": new Set(),
    "selected-unacceptable-option": new Set(),
    "no-choice-made": new Set(),
  };
}

function validateSamples(
  samples: readonly ChoiceSample[],
): Map<string, ChoiceSample> {
  if (!Array.isArray(samples)) {
    throw new TypeError("samples must be an array");
  }
  const byId = new Map<string, ChoiceSample>();
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    if (sample === null || typeof sample !== "object") {
      throw new TypeError(`samples[${i}] must be an object`);
    }
    const id = assertNonEmptyString(sample.id, `samples[${i}].id`);
    if (byId.has(id)) {
      throw new Error(`Duplicate sample id: ${id}`);
    }
    if (!VALID_INTENTS.has(sample.expectedIntent)) {
      throw new TypeError(
        `samples[${i}].expectedIntent must be no-search, search-single, or search-belt`,
      );
    }
    byId.set(id, {
      id,
      expectedIntent: sample.expectedIntent,
      acceptableResultIds: assertStringArray(
        sample.acceptableResultIds,
        `samples[${i}].acceptableResultIds`,
      ),
      fittingBeltIds: assertStringArray(
        sample.fittingBeltIds,
        `samples[${i}].fittingBeltIds`,
      ),
      singleAlternativeIds: assertStringArray(
        sample.singleAlternativeIds,
        `samples[${i}].singleAlternativeIds`,
      ),
    });
  }
  return byId;
}

type NormalizedObservation = {
  sampleId: string;
  agent: string;
  agentVersion: string | null;
  trialId: string | null;
  hintCondition: HintCondition;
  searched: boolean;
  returnedCandidateIds: string[];
  finalChoiceIds: string[];
};

function validateObservation(
  obs: SearchChoiceObservation,
  index: number,
  samplesById: Map<string, ChoiceSample>,
): NormalizedObservation {
  if (obs === null || typeof obs !== "object") {
    throw new TypeError(`observations[${index}] must be an object`);
  }
  const sampleId = assertNonEmptyString(
    obs.sampleId,
    `observations[${index}].sampleId`,
  );
  if (!samplesById.has(sampleId)) {
    throw new Error(`Unknown sampleId: ${sampleId}`);
  }
  const agent = assertNonEmptyString(obs.agent, `observations[${index}].agent`);
  const agentVersion =
    obs.agentVersion === undefined
      ? null
      : assertNonEmptyString(
          obs.agentVersion,
          `observations[${index}].agentVersion`,
        );
  const trialId =
    obs.trialId === undefined
      ? null
      : assertNonEmptyString(obs.trialId, `observations[${index}].trialId`);
  if (!VALID_CONDITIONS.has(obs.hintCondition)) {
    throw new TypeError(
      `observations[${index}].hintCondition must be without-hint or with-hint`,
    );
  }
  if (typeof obs.searched !== "boolean") {
    throw new TypeError(`observations[${index}].searched must be a boolean`);
  }
  const returnedCandidateIds = assertStringArray(
    obs.returnedCandidateIds,
    `observations[${index}].returnedCandidateIds`,
  );
  const finalChoiceIds = assertStringArray(
    obs.finalChoiceIds,
    `observations[${index}].finalChoiceIds`,
  );
  if (!obs.searched && returnedCandidateIds.length > 0) {
    throw new Error(
      `Cannot record returnedCandidateIds when searched is false for sample ${sampleId}`,
    );
  }
  if (!obs.searched && finalChoiceIds.length > 0) {
    throw new Error(
      `Cannot record finalChoiceIds when searched is false for sample ${sampleId}`,
    );
  }
  const returnedSet = new Set(returnedCandidateIds);
  for (const choiceId of finalChoiceIds) {
    if (!returnedSet.has(choiceId)) {
      throw new Error(
        `finalChoiceId ${choiceId} was not in returnedCandidateIds for sample ${sampleId}`,
      );
    }
  }
  return {
    sampleId,
    agent,
    agentVersion,
    trialId,
    hintCondition: obs.hintCondition,
    searched: obs.searched,
    returnedCandidateIds,
    finalChoiceIds,
  };
}

function classifyNormalizedObservation(
  sample: ChoiceSample,
  obs: NormalizedObservation,
): TrialOutcome {
  if (sample.expectedIntent === "no-search") {
    return obs.searched ? "unnecessary-search" : "no-search-expected";
  }

  if (!obs.searched) {
    return "missed-search";
  }

  const returned = new Set(obs.returnedCandidateIds);
  const chosen = new Set(obs.finalChoiceIds);
  const hasAcceptableReturned = sample.acceptableResultIds.some((id) =>
    returned.has(id),
  );
  if (!hasAcceptableReturned) {
    return "absent-acceptable-options";
  }

  if (sample.fittingBeltIds.length > 0) {
    const fittingBeltReturned = sample.fittingBeltIds.some((id) =>
      returned.has(id),
    );
    const chosenFittingBelt = sample.fittingBeltIds.some((id) =>
      chosen.has(id),
    );
    const chosenSingleAlternative = sample.singleAlternativeIds.some((id) =>
      chosen.has(id),
    );

    if (chosenFittingBelt) {
      return "selected-fitting-belt";
    }
    if (fittingBeltReturned) {
      if (chosenSingleAlternative) {
        return "overlooked-available-belt";
      }
      if (obs.finalChoiceIds.length === 0) {
        return "available-belt-no-choice";
      }
      return "available-belt-other-choice";
    }
    if (chosenSingleAlternative) {
      return "fitting-belt-absent-single-selected";
    }
    return "fitting-belt-absent-other-choice";
  }

  if (obs.finalChoiceIds.length === 0) {
    return "no-choice-made";
  }
  const chosenAcceptable = sample.acceptableResultIds.some((id) =>
    chosen.has(id),
  );
  return chosenAcceptable
    ? "selected-acceptable-option"
    : "selected-unacceptable-option";
}

function pairKey(obs: NormalizedObservation): string {
  return JSON.stringify([
    obs.sampleId,
    obs.agent,
    obs.agentVersion,
    obs.trialId,
  ]);
}

function transitionForPair(
  withoutHintOutcome: TrialOutcome,
  withHintOutcome: TrialOutcome,
): OverlookedBeltTransition {
  const before = withoutHintOutcome === "overlooked-available-belt";
  const after = withHintOutcome === "overlooked-available-belt";
  if (before && after) return "persisted";
  if (before && !after) return "resolved";
  if (!before && after) return "introduced";
  return "not-applicable";
}

function compareStrings(a: string | null, b: string | null): number {
  const av = a ?? "";
  const bv = b ?? "";
  return av < bv ? -1 : av > bv ? 1 : 0;
}

export function evaluatePairedBeltOmissions({
  samples,
  observations,
}: {
  samples: readonly ChoiceSample[];
  observations: readonly SearchChoiceObservation[];
}): PairedOmissionsReport {
  const samplesById = validateSamples(samples);
  if (!Array.isArray(observations)) {
    throw new TypeError("observations must be an array");
  }

  const byOutcome = emptyOutcomeCounts();
  const withoutHintCounts = emptyOutcomeCounts();
  const withHintCounts = emptyOutcomeCounts();
  const sampleIdSets = emptyOutcomeSampleIdSets();
  const groups = new Map<
    string,
    {
      sampleId: string;
      agent: string;
      agentVersion: string | null;
      trialId: string | null;
      withoutHint: ClassifiedObservation[];
      withHint: ClassifiedObservation[];
    }
  >();

  for (let i = 0; i < observations.length; i += 1) {
    const normalized = validateObservation(observations[i]!, i, samplesById);
    const sample = samplesById.get(normalized.sampleId)!;
    const outcome = classifyNormalizedObservation(sample, normalized);

    byOutcome[outcome] += 1;
    if (normalized.hintCondition === "without-hint") {
      withoutHintCounts[outcome] += 1;
    } else {
      withHintCounts[outcome] += 1;
    }
    sampleIdSets[outcome].add(normalized.sampleId);

    const key = pairKey(normalized);
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        sampleId: normalized.sampleId,
        agent: normalized.agent,
        agentVersion: normalized.agentVersion,
        trialId: normalized.trialId,
        withoutHint: [],
        withHint: [],
      };
      groups.set(key, group);
    }

    const classified: ClassifiedObservation = {
      sampleId: normalized.sampleId,
      agent: normalized.agent,
      agentVersion: normalized.agentVersion,
      trialId: normalized.trialId,
      hintCondition: normalized.hintCondition,
      outcome,
    };
    if (normalized.hintCondition === "without-hint") {
      group.withoutHint.push(classified);
    } else {
      group.withHint.push(classified);
    }
  }

  const paired: PairedObservationResult[] = [];
  const incompletePairs: IncompletePairResult[] = [];
  const transitions = {
    persisted: 0,
    resolved: 0,
    introduced: 0,
    notApplicable: 0,
  };
  const incompleteSampleIds = new Set<string>();
  let missingPartnerPairs = 0;
  let ambiguousDuplicatePairs = 0;

  for (const group of groups.values()) {
    const withoutCount = group.withoutHint.length;
    const withCount = group.withHint.length;

    if (withoutCount === 1 && withCount === 1) {
      const withoutHintOutcome = group.withoutHint[0]!.outcome;
      const withHintOutcome = group.withHint[0]!.outcome;
      const overlookedBeltTransition = transitionForPair(
        withoutHintOutcome,
        withHintOutcome,
      );
      if (overlookedBeltTransition === "persisted") transitions.persisted += 1;
      else if (overlookedBeltTransition === "resolved")
        transitions.resolved += 1;
      else if (overlookedBeltTransition === "introduced")
        transitions.introduced += 1;
      else transitions.notApplicable += 1;

      paired.push({
        sampleId: group.sampleId,
        agent: group.agent,
        agentVersion: group.agentVersion,
        trialId: group.trialId,
        withoutHintOutcome,
        withHintOutcome,
        overlookedBeltTransition,
      });
      continue;
    }

    incompleteSampleIds.add(group.sampleId);
    const presentConditions: HintCondition[] = [];
    if (withoutCount > 0) presentConditions.push("without-hint");
    if (withCount > 0) presentConditions.push("with-hint");

    if (withoutCount > 1 || withCount > 1) {
      ambiguousDuplicatePairs += 1;
      incompletePairs.push({
        sampleId: group.sampleId,
        agent: group.agent,
        agentVersion: group.agentVersion,
        trialId: group.trialId,
        reason: "ambiguous-duplicate-condition",
        presentConditions,
        missingCondition: null,
        observationCount: withoutCount + withCount,
      });
    } else {
      missingPartnerPairs += 1;
      incompletePairs.push({
        sampleId: group.sampleId,
        agent: group.agent,
        agentVersion: group.agentVersion,
        trialId: group.trialId,
        reason: "missing-partner",
        presentConditions,
        missingCondition: withoutCount === 0 ? "without-hint" : "with-hint",
        observationCount: withoutCount + withCount,
      });
    }
  }

  paired.sort(
    (a, b) =>
      compareStrings(a.sampleId, b.sampleId) ||
      compareStrings(a.agent, b.agent) ||
      compareStrings(a.agentVersion, b.agentVersion) ||
      compareStrings(a.trialId, b.trialId),
  );
  incompletePairs.sort(
    (a, b) =>
      compareStrings(a.sampleId, b.sampleId) ||
      compareStrings(a.agent, b.agent) ||
      compareStrings(a.agentVersion, b.agentVersion) ||
      compareStrings(a.trialId, b.trialId),
  );

  const sampleIdsByOutcome = {} as OutcomeSampleIds;
  for (const outcome of ALL_OUTCOMES) {
    sampleIdsByOutcome[outcome] = [...sampleIdSets[outcome]].sort();
  }

  return {
    notice: REPORT_NOTICE,
    counts: {
      observations: observations.length,
      completePairs: paired.length,
      incompletePairs: incompletePairs.length,
      missingPartnerPairs,
      ambiguousDuplicatePairs,
      byOutcome,
      byCondition: {
        withoutHint: withoutHintCounts,
        withHint: withHintCounts,
      },
      overlookedBeltTransitions: transitions,
    },
    sampleIds: {
      byOutcome: sampleIdsByOutcome,
      overlookedAvailableBelt: sampleIdsByOutcome["overlooked-available-belt"],
      missedSearch: sampleIdsByOutcome["missed-search"],
      absentAcceptableOptions: sampleIdsByOutcome["absent-acceptable-options"],
      incompletePairs: [...incompleteSampleIds].sort(),
    },
    paired,
    incompletePairs,
  };
}
