import type {
  ExpectedIntent,
  HintCondition,
  SearchChoiceExpectation,
} from "./search-hint-observations.ts";

export type HintBenefitObservation = {
  readonly agent: string;
  readonly sampleId: string;
  readonly trial: string;
  readonly condition: HintCondition;
  readonly searched: boolean;
  readonly selectedIds: readonly string[];
};

export type HintBenefitPair = {
  readonly agent: string;
  readonly sampleId: string;
  readonly trial: string;
  readonly topics: readonly string[];
  readonly expectedIntent: ExpectedIntent;
  readonly withoutHint: HintBenefitObservation;
  readonly withHint: HintBenefitObservation;
  readonly searchGained: boolean;
  readonly searchLost: boolean;
  readonly acceptableSelectionGained: boolean;
  readonly acceptableSelectionLost: boolean;
  readonly everydayUnnecessarySearchStarted: boolean;
  readonly everydayUnnecessarySearchStopped: boolean;
};

export type HintBenefitUnmatched = {
  readonly observation: HintBenefitObservation;
  readonly reason: "missing-partner" | "ambiguous-repeated-trial";
  readonly missingCondition: HintCondition | null;
  readonly groupSize: number;
};

export type HintBenefitSummary = {
  readonly trialCount: number;
  readonly searchesGained: number;
  readonly searchesLost: number;
  readonly acceptableSelectionsGained: number;
  readonly acceptableSelectionsLost: number;
  readonly everydayUnnecessarySearchesStarted: number;
  readonly everydayUnnecessarySearchesStopped: number;
};

export type HintBenefitReport = {
  readonly notice: string;
  readonly overall: HintBenefitSummary;
  readonly byTopic: Readonly<Record<string, HintBenefitSummary>>;
  readonly pairs: readonly HintBenefitPair[];
  readonly unmatched: readonly HintBenefitUnmatched[];
};

const NOTICE =
  "Offline analysis of supplied or synthetic observations only; it does not run agents, edit project instructions, or claim measured results.";

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function acceptable(
  observation: HintBenefitObservation,
  sample: SearchChoiceExpectation,
): boolean {
  return (
    sample.expectedIntent !== "no-search" &&
    observation.searched &&
    observation.selectedIds.length > 0 &&
    observation.selectedIds.every((id) =>
      sample.acceptableResultIds.includes(id),
    )
  );
}

function summarize(pairs: readonly HintBenefitPair[]): HintBenefitSummary {
  return {
    trialCount: pairs.length,
    searchesGained: pairs.filter((pair) => pair.searchGained).length,
    searchesLost: pairs.filter((pair) => pair.searchLost).length,
    acceptableSelectionsGained: pairs.filter(
      (pair) => pair.acceptableSelectionGained,
    ).length,
    acceptableSelectionsLost: pairs.filter(
      (pair) => pair.acceptableSelectionLost,
    ).length,
    everydayUnnecessarySearchesStarted: pairs.filter(
      (pair) => pair.everydayUnnecessarySearchStarted,
    ).length,
    everydayUnnecessarySearchesStopped: pairs.filter(
      (pair) => pair.everydayUnnecessarySearchStopped,
    ).length,
  };
}

export function analyzeHintBenefitByTopic(options: {
  readonly expectations: readonly SearchChoiceExpectation[];
  readonly observations: readonly HintBenefitObservation[];
}): HintBenefitReport {
  const expected = new Map<string, SearchChoiceExpectation>();
  for (const sample of options.expectations) {
    if (!sample.id.trim() || expected.has(sample.id))
      throw new Error(`Invalid or duplicate sample id: ${sample.id}`);
    if (!Array.isArray(sample.topics) || sample.topics.length === 0)
      throw new Error(`Sample ${sample.id} needs topics`);
    expected.set(sample.id, sample);
  }

  type Bucket = {
    agent: string;
    sampleId: string;
    trial: string;
    without: HintBenefitObservation[];
    with: HintBenefitObservation[];
  };
  const buckets = new Map<string, Bucket>();
  for (const raw of options.observations) {
    if (!raw.agent.trim() || !raw.sampleId.trim() || !raw.trial.trim())
      throw new Error(
        "Observation agent, sampleId, and trial must be non-empty",
      );
    const sample = expected.get(raw.sampleId);
    if (!sample) throw new Error(`Unknown sampleId: ${raw.sampleId}`);
    if (raw.condition !== "without-hint" && raw.condition !== "with-hint")
      throw new Error(`Invalid condition for ${raw.sampleId}`);
    if (typeof raw.searched !== "boolean" || !Array.isArray(raw.selectedIds))
      throw new Error(`Invalid observation for ${raw.sampleId}`);
    if (!raw.searched && raw.selectedIds.length)
      throw new Error("Unsearched observations cannot have selected ids");
    const key = JSON.stringify([raw.agent, raw.sampleId, raw.trial]);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        agent: raw.agent,
        sampleId: raw.sampleId,
        trial: raw.trial,
        without: [],
        with: [],
      };
      buckets.set(key, bucket);
    }
    (raw.condition === "without-hint" ? bucket.without : bucket.with).push({
      ...raw,
      selectedIds: [...raw.selectedIds],
    });
  }

  const pairs: HintBenefitPair[] = [];
  const unmatched: HintBenefitUnmatched[] = [];
  for (const bucket of buckets.values()) {
    const total = bucket.without.length + bucket.with.length;
    if (bucket.without.length === 1 && bucket.with.length === 1) {
      const sample = expected.get(bucket.sampleId)!;
      const withoutHint = bucket.without[0]!;
      const withHint = bucket.with[0]!;
      const beforeAcceptable = acceptable(withoutHint, sample);
      const afterAcceptable = acceptable(withHint, sample);
      const everyday = sample.expectedIntent === "no-search";
      pairs.push({
        agent: bucket.agent,
        sampleId: bucket.sampleId,
        trial: bucket.trial,
        topics: [...sample.topics],
        expectedIntent: sample.expectedIntent,
        withoutHint,
        withHint,
        searchGained: !withoutHint.searched && withHint.searched,
        searchLost: withoutHint.searched && !withHint.searched,
        acceptableSelectionGained: !beforeAcceptable && afterAcceptable,
        acceptableSelectionLost: beforeAcceptable && !afterAcceptable,
        everydayUnnecessarySearchStarted:
          everyday && !withoutHint.searched && withHint.searched,
        everydayUnnecessarySearchStopped:
          everyday && withoutHint.searched && !withHint.searched,
      });
      continue;
    }
    const ambiguous = bucket.without.length > 1 || bucket.with.length > 1;
    for (const observation of [...bucket.without, ...bucket.with]) {
      unmatched.push({
        observation,
        reason: ambiguous ? "ambiguous-repeated-trial" : "missing-partner",
        missingCondition: ambiguous
          ? null
          : observation.condition === "without-hint"
            ? "with-hint"
            : "without-hint",
        groupSize: total,
      });
    }
  }
  pairs.sort(
    (a, b) =>
      cmp(a.agent, b.agent) ||
      cmp(a.sampleId, b.sampleId) ||
      cmp(a.trial, b.trial),
  );
  unmatched.sort(
    (a, b) =>
      cmp(a.observation.agent, b.observation.agent) ||
      cmp(a.observation.sampleId, b.observation.sampleId) ||
      cmp(a.observation.trial, b.observation.trial) ||
      cmp(a.observation.condition, b.observation.condition),
  );
  const topicNames = [
    ...new Set(options.expectations.flatMap((sample) => sample.topics)),
  ].sort(cmp);
  const byTopic: Record<string, HintBenefitSummary> = {};
  for (const topic of topicNames)
    byTopic[topic] = summarize(
      pairs.filter((pair) => pair.topics.includes(topic)),
    );
  return {
    notice: NOTICE,
    overall: summarize(pairs),
    byTopic,
    pairs,
    unmatched,
  };
}

export function formatHintBenefitByTopicMarkdown(
  report: HintBenefitReport,
): string {
  const lines = [
    "# Search hint benefit by topic",
    "",
    report.notice,
    "",
    "Search gains and acceptable selection gains are counted separately. Overall totals count each matched trial once; topic totals include each topic assigned to that sample.",
    "",
    "| Topic | Trials | Searches gained | Searches lost | Acceptable selections gained | Acceptable selections lost | Everyday unnecessary searches started | Stopped |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    `| overall | ${report.overall.trialCount} | ${report.overall.searchesGained} | ${report.overall.searchesLost} | ${report.overall.acceptableSelectionsGained} | ${report.overall.acceptableSelectionsLost} | ${report.overall.everydayUnnecessarySearchesStarted} | ${report.overall.everydayUnnecessarySearchesStopped} |`,
  ];
  for (const [topic, summary] of Object.entries(report.byTopic))
    lines.push(
      `| ${topic.replaceAll("|", "\\|")} | ${summary.trialCount} | ${summary.searchesGained} | ${summary.searchesLost} | ${summary.acceptableSelectionsGained} | ${summary.acceptableSelectionsLost} | ${summary.everydayUnnecessarySearchesStarted} | ${summary.everydayUnnecessarySearchesStopped} |`,
    );
  lines.push(
    "",
    "## Matched trials",
    "",
    "| Agent | Sample | Trial | Search | Selection |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const pair of report.pairs)
    lines.push(
      `| ${pair.agent} | ${pair.sampleId} | ${pair.trial} | ${pair.searchGained ? "gained" : pair.searchLost ? "lost" : "unchanged"} | ${pair.acceptableSelectionGained ? "gained" : pair.acceptableSelectionLost ? "lost" : "unchanged"} |`,
    );
  lines.push("", "## Unmatched observations", "");
  if (!report.unmatched.length) lines.push("None.");
  else {
    lines.push(
      "| Agent | Sample | Trial | Condition | Reason | Missing partner |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const entry of report.unmatched)
      lines.push(
        `| ${entry.observation.agent} | ${entry.observation.sampleId} | ${entry.observation.trial} | ${entry.observation.condition} | ${entry.reason} | ${entry.missingCondition ?? "—"} |`,
      );
  }
  return `${lines.join("\n")}\n`;
}
