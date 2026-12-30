import type { DecisionUsage } from "../packages/core/src/decision-model.ts";
import type { SampleJob } from "./index-comparison.ts";

export type { SampleJob };

export type SearchJobFixture = {
  id: string;
  request: string;
  needs: "none" | "one" | "several";
  why: string;
};

export type OutcomeMode = "off" | "on";

export type OutcomeVersions = {
  toolbelts: string;
  index: string;
  agent: string;
  catalog?: string;
  decisionModel?: string;
};

export type RecordedAgentUsage = {
  inputTokens?: number | null;
  outputTokens?: number | null;
  costUsd?: number | null;
  elapsedMs?: number | null;
};

export type RecordedDecisionModelUsage = Omit<DecisionUsage, "inputTokens"> & {
  inputTokens: number | null;
  outputTokens?: number | null;
};

export type RecordedDecisionModel = {
  called: boolean;
  fellBack: boolean;
  fallbackReason?: string;
  usage?: RecordedDecisionModelUsage | null;
  elapsedMs?: number | null;
};

export type RecordedOutcome = {
  jobId: string;
  mode: OutcomeMode;
  versions: OutcomeVersions;
  suggestedIds: readonly string[];
  loadedIds: readonly string[];
  agent: RecordedAgentUsage;
  decisionModel?: RecordedDecisionModel | null;
  notes?: string;
};

export type UsageNumbers = {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  costUsd: number | null;
  elapsedMs: number | null;
};

export type ScoredOutcome = {
  jobId: string;
  mode: OutcomeMode;
  versions: OutcomeVersions;
  versionKey: string;
  suggestedIds: string[];
  loadedIds: string[];
  suggestedRightIds: string[];
  suggestedWrongIds: string[];
  pickHit: boolean;
  exactPick: boolean;
  loadedRightIds: string[];
  needlessLoadIds: string[];
  needlessLoadCount: number;
  allRightLoaded: boolean;
  decisionModelCalled: boolean;
  fellBack: boolean;
  fallbackReason: string | null;
  agentUsage: UsageNumbers;
  decisionModelUsage: UsageNumbers;
  totalUsage: UsageNumbers;
};

export type MetricDelta = {
  off: number | null;
  on: number | null;
  /** on - off (negative means model-on used less) */
  delta: number | null;
  /** off - on (positive means model-on saved) */
  saving: number | null;
};

export type PairedJobOutcome = {
  jobId: string;
  query: string;
  wording: SampleJob["wording"];
  rightIds: string[];
  versionKey: string;
  versions: {
    toolbelts: string;
    index: string;
    agent: string;
    catalog?: string;
    decisionModel?: string;
  };
  off: ScoredOutcome;
  on: ScoredOutcome;
  deltas: {
    inputTokens: MetricDelta;
    outputTokens: MetricDelta;
    totalTokens: MetricDelta;
    costUsd: MetricDelta;
    elapsedMs: MetricDelta;
    needlessLoads: number;
    pickHitChanged: -1 | 0 | 1;
    exactPickChanged: -1 | 0 | 1;
  };
};

export type UnmatchedJobOutcome = {
  jobId: string;
  versionKey: string;
  presentMode: OutcomeMode;
  missingMode: OutcomeMode;
  reason: "missing-model-on" | "missing-model-off";
  outcome: ScoredOutcome;
};

export type MetricSummary = {
  pairedJobs: number;
  observedPairs: number;
  missingPairs: number;
  offTotal: number | null;
  onTotal: number | null;
  /** onTotal - offTotal when all paired jobs are observed, else null */
  delta: number | null;
  /** offTotal - onTotal when all paired jobs are observed, else null */
  saving: number | null;
  observedOffTotal: number;
  observedOnTotal: number;
  /** observedOffTotal - observedOnTotal across observedPairs only */
  observedSaving: number;
};

export type DecisionModelComparison = {
  paired: PairedJobOutcome[];
  unmatched: UnmatchedJobOutcome[];
  totals: {
    pairedJobs: number;
    unmatchedJobs: number;
    fallbacks: number;
    offPickHits: number;
    onPickHits: number;
    offExactPicks: number;
    onExactPicks: number;
    offNeedlessLoads: number;
    onNeedlessLoads: number;
    agentInputTokens: MetricSummary;
    agentOutputTokens: MetricSummary;
    agentTotalTokens: MetricSummary;
    agentCostUsd: MetricSummary;
    agentElapsedMs: MetricSummary;
    decisionModelInputTokens: MetricSummary;
    decisionModelOutputTokens: MetricSummary;
    decisionModelTotalTokens: MetricSummary;
    decisionModelCostUsd: MetricSummary;
    decisionModelElapsedMs: MetricSummary;
    inputTokens: MetricSummary;
    outputTokens: MetricSummary;
    totalTokens: MetricSummary;
    costUsd: MetricSummary;
    elapsedMs: MetricSummary;
  };
};

function requireNonBlank(value: string, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} must not be blank`);
  }
  return value.trim();
}

function normalizeMetric(
  value: number | null | undefined,
  label: string,
): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite non-negative number`);
  }
  return value;
}

function uniqueIds(ids: readonly string[], label: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = requireNonBlank(raw, label);
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

function versionPairKey(versions: OutcomeVersions): string {
  const parts = [
    `toolbelts=${versions.toolbelts}`,
    `index=${versions.index}`,
    `agent=${versions.agent}`,
  ];
  if (versions.catalog !== undefined) {
    parts.push(`catalog=${versions.catalog}`);
  }
  return parts.join(";");
}

function validateVersions(
  versions: OutcomeVersions,
  jobId: string,
): OutcomeVersions {
  const normalized: OutcomeVersions = {
    toolbelts: requireNonBlank(
      versions.toolbelts,
      `versions.toolbelts for job ${jobId}`,
    ),
    index: requireNonBlank(versions.index, `versions.index for job ${jobId}`),
    agent: requireNonBlank(versions.agent, `versions.agent for job ${jobId}`),
  };
  if (versions.catalog !== undefined) {
    normalized.catalog = requireNonBlank(
      versions.catalog,
      `versions.catalog for job ${jobId}`,
    );
  }
  if (versions.decisionModel !== undefined) {
    normalized.decisionModel = requireNonBlank(
      versions.decisionModel,
      `versions.decisionModel for job ${jobId}`,
    );
  }
  return normalized;
}

export function searchJobsFromFixture(
  fixtures: readonly SearchJobFixture[],
  rightIdsByJob: Readonly<Record<string, readonly string[]>>,
  wording: SampleJob["wording"] = "same",
): SampleJob[] {
  if (fixtures.length === 0) {
    throw new Error("fixtures must not be empty");
  }
  const seen = new Set<string>();
  return fixtures.map((fixture) => {
    const id = requireNonBlank(fixture.id, "fixture id");
    if (seen.has(id)) {
      throw new Error(`repeated fixture id: ${id}`);
    }
    seen.add(id);
    const query = requireNonBlank(fixture.request, `fixture request for ${id}`);
    if (
      fixture.needs !== "none" &&
      fixture.needs !== "one" &&
      fixture.needs !== "several"
    ) {
      throw new Error(`invalid needs for fixture ${id}`);
    }
    const rawRightIds = Object.prototype.hasOwnProperty.call(rightIdsByJob, id)
      ? rightIdsByJob[id]
      : fixture.needs === "none"
        ? []
        : undefined;
    if (rawRightIds === undefined) {
      throw new Error(`missing rightIds for fixture ${id}`);
    }
    const rightIds = uniqueIds(rawRightIds, `rightId for fixture ${id}`);
    if (fixture.needs === "none" && rightIds.length > 0) {
      throw new Error(`fixture ${id} needs none and must have empty rightIds`);
    }
    if (fixture.needs !== "none" && rightIds.length === 0) {
      throw new Error(
        `fixture ${id} needs ${fixture.needs} and must have non-empty rightIds`,
      );
    }
    return {
      id,
      query,
      rightIds,
      wording,
    };
  });
}

function validateJobs(jobs: readonly SampleJob[]): Map<string, SampleJob> {
  if (jobs.length === 0) {
    throw new Error("jobs must not be empty");
  }
  const map = new Map<string, SampleJob>();
  for (const job of jobs) {
    const id = requireNonBlank(job.id, "job id");
    if (map.has(id)) {
      throw new Error(`repeated job id: ${id}`);
    }
    const query = requireNonBlank(job.query, `blank query for job ${id}`);
    if (job.wording !== "same" && job.wording !== "different") {
      throw new Error(`invalid wording for job ${id}`);
    }
    const rightIds = uniqueIds(job.rightIds, `rightId for job ${id}`);
    map.set(id, { id, query, rightIds, wording: job.wording });
  }
  return map;
}

function addOrNull(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return null;
  return a + b;
}

function computeTotalTokens(
  inputTokens: number | null,
  outputTokens: number | null,
): number | null {
  return addOrNull(inputTokens, outputTokens);
}

function zeroUsage(): UsageNumbers {
  return {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    elapsedMs: 0,
  };
}

function makeDelta(off: number | null, on: number | null): MetricDelta {
  if (off === null || on === null) {
    return { off, on, delta: null, saving: null };
  }
  return { off, on, delta: on - off, saving: off - on };
}

function scoreOutcome(job: SampleJob, record: RecordedOutcome): ScoredOutcome {
  const versions = validateVersions(record.versions, job.id);
  if (record.mode !== "off" && record.mode !== "on") {
    throw new Error(`invalid mode for job ${job.id}`);
  }
  const versionKey = versionPairKey(versions);

  const suggestedIds = uniqueIds(
    record.suggestedIds,
    `suggestedId for job ${job.id}`,
  );
  const loadedIds = uniqueIds(record.loadedIds, `loadedId for job ${job.id}`);
  const rightSet = new Set(job.rightIds);

  const suggestedRightIds = suggestedIds.filter((id) => rightSet.has(id));
  const suggestedWrongIds = suggestedIds.filter((id) => !rightSet.has(id));
  const allRightSuggested =
    job.rightIds.length === 0
      ? suggestedIds.length === 0
      : job.rightIds.every((id) => suggestedRightIds.includes(id));
  const exactPick = allRightSuggested && suggestedWrongIds.length === 0;
  const pickHit =
    job.rightIds.length === 0 ? exactPick : suggestedRightIds.length > 0;

  const loadedRightIds = loadedIds.filter((id) => rightSet.has(id));
  const needlessLoadIds = loadedIds.filter((id) => !rightSet.has(id));
  const allRightLoaded = job.rightIds.every((id) =>
    loadedRightIds.includes(id),
  );

  const agentInput = normalizeMetric(
    record.agent.inputTokens,
    `agent.inputTokens for job ${job.id}`,
  );
  const agentOutput = normalizeMetric(
    record.agent.outputTokens,
    `agent.outputTokens for job ${job.id}`,
  );
  const agentCost = normalizeMetric(
    record.agent.costUsd,
    `agent.costUsd for job ${job.id}`,
  );
  const agentElapsed = normalizeMetric(
    record.agent.elapsedMs,
    `agent.elapsedMs for job ${job.id}`,
  );
  const agentUsage: UsageNumbers = {
    inputTokens: agentInput,
    outputTokens: agentOutput,
    totalTokens: computeTotalTokens(agentInput, agentOutput),
    costUsd: agentCost,
    elapsedMs: agentElapsed,
  };

  let decisionModelCalled = false;
  let fellBack = false;
  let fallbackReason: string | null = null;
  let decisionModelUsage: UsageNumbers = zeroUsage();

  if (record.mode === "off") {
    if (record.decisionModel?.called) {
      throw new Error(
        `model-off record for job ${job.id} must not mark decisionModel.called as true`,
      );
    }
  } else {
    const dm = record.decisionModel;
    if (dm === undefined || dm === null) {
      // Model-on record is missing decision model telemetry altogether.
      decisionModelUsage = {
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        costUsd: null,
        elapsedMs: null,
      };
    } else {
      decisionModelCalled = Boolean(dm.called);
      fellBack = Boolean(dm.fellBack);
      fallbackReason = dm.fallbackReason ?? null;

      if (!decisionModelCalled) {
        decisionModelUsage = zeroUsage();
      } else {
        const dmInput = dm.usage
          ? normalizeMetric(
              dm.usage.inputTokens,
              `decisionModel.usage.inputTokens for job ${job.id}`,
            )
          : null;
        const dmOutput = dm.usage
          ? normalizeMetric(
              dm.usage.outputTokens,
              `decisionModel.usage.outputTokens for job ${job.id}`,
            )
          : null;
        const dmCost = dm.usage
          ? normalizeMetric(
              dm.usage.estimatedCostUsd,
              `decisionModel.usage.estimatedCostUsd for job ${job.id}`,
            )
          : null;
        const dmElapsed = normalizeMetric(
          dm.elapsedMs,
          `decisionModel.elapsedMs for job ${job.id}`,
        );
        decisionModelUsage = {
          inputTokens: dmInput,
          outputTokens: dmOutput,
          totalTokens: computeTotalTokens(dmInput, dmOutput),
          costUsd: dmCost,
          elapsedMs: dmElapsed,
        };
      }
    }
  }

  // Include the decision model's own usage, cost, and time exactly once.
  const totalInput = addOrNull(
    agentUsage.inputTokens,
    decisionModelUsage.inputTokens,
  );
  const totalOutput = addOrNull(
    agentUsage.outputTokens,
    decisionModelUsage.outputTokens,
  );
  const totalUsage: UsageNumbers = {
    inputTokens: totalInput,
    outputTokens: totalOutput,
    totalTokens: computeTotalTokens(totalInput, totalOutput),
    costUsd: addOrNull(agentUsage.costUsd, decisionModelUsage.costUsd),
    elapsedMs: addOrNull(agentUsage.elapsedMs, decisionModelUsage.elapsedMs),
  };

  return {
    jobId: job.id,
    mode: record.mode,
    versions,
    versionKey,
    suggestedIds,
    loadedIds,
    suggestedRightIds,
    suggestedWrongIds,
    pickHit,
    exactPick,
    loadedRightIds,
    needlessLoadIds,
    needlessLoadCount: needlessLoadIds.length,
    allRightLoaded,
    decisionModelCalled,
    fellBack,
    fallbackReason,
    agentUsage,
    decisionModelUsage,
    totalUsage,
  };
}

function summarizePairs(
  paired: readonly PairedJobOutcome[],
  pick: (pair: PairedJobOutcome) => { off: number | null; on: number | null },
): MetricSummary {
  let observedPairs = 0;
  let missingPairs = 0;
  let observedOffTotal = 0;
  let observedOnTotal = 0;

  for (const pair of paired) {
    const { off, on } = pick(pair);
    if (off === null || on === null) {
      missingPairs += 1;
    } else {
      observedPairs += 1;
      observedOffTotal += off;
      observedOnTotal += on;
    }
  }

  const complete = missingPairs === 0;
  return {
    pairedJobs: paired.length,
    observedPairs,
    missingPairs,
    offTotal: complete ? observedOffTotal : null,
    onTotal: complete ? observedOnTotal : null,
    delta: complete ? observedOnTotal - observedOffTotal : null,
    saving: complete ? observedOffTotal - observedOnTotal : null,
    observedOffTotal,
    observedOnTotal,
    observedSaving: observedOffTotal - observedOnTotal,
  };
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function compareDecisionModelOutcomes(
  jobs: readonly SampleJob[],
  outcomes: readonly RecordedOutcome[],
): DecisionModelComparison {
  const jobMap = validateJobs(jobs);

  const groups = new Map<string, { off?: ScoredOutcome; on?: ScoredOutcome }>();

  for (const record of outcomes) {
    const jobId = requireNonBlank(record.jobId, "outcome jobId");
    const job = jobMap.get(jobId);
    if (!job) {
      throw new Error(`unknown job id in outcomes: ${jobId}`);
    }
    const scored = scoreOutcome(job, record);
    const groupKey = `${jobId}\0${scored.versionKey}`;
    const existing = groups.get(groupKey) ?? {};
    if (existing[scored.mode] !== undefined) {
      throw new Error(
        `duplicate ${scored.mode} outcome for job ${jobId} (${scored.versionKey})`,
      );
    }
    existing[scored.mode] = scored;
    groups.set(groupKey, existing);
  }

  const paired: PairedJobOutcome[] = [];
  const unmatched: UnmatchedJobOutcome[] = [];

  for (const entry of groups.values()) {
    const off = entry.off;
    const on = entry.on;
    if (off && on) {
      const job = jobMap.get(off.jobId)!;
      const versions: PairedJobOutcome["versions"] = {
        toolbelts: off.versions.toolbelts,
        index: off.versions.index,
        agent: off.versions.agent,
        ...(off.versions.catalog === undefined
          ? {}
          : { catalog: off.versions.catalog }),
        ...(on.versions.decisionModel === undefined
          ? {}
          : { decisionModel: on.versions.decisionModel }),
      };
      paired.push({
        jobId: job.id,
        query: job.query,
        wording: job.wording,
        rightIds: [...job.rightIds],
        versionKey: off.versionKey,
        versions,
        off,
        on,
        deltas: {
          inputTokens: makeDelta(
            off.totalUsage.inputTokens,
            on.totalUsage.inputTokens,
          ),
          outputTokens: makeDelta(
            off.totalUsage.outputTokens,
            on.totalUsage.outputTokens,
          ),
          totalTokens: makeDelta(
            off.totalUsage.totalTokens,
            on.totalUsage.totalTokens,
          ),
          costUsd: makeDelta(off.totalUsage.costUsd, on.totalUsage.costUsd),
          elapsedMs: makeDelta(
            off.totalUsage.elapsedMs,
            on.totalUsage.elapsedMs,
          ),
          needlessLoads: on.needlessLoadCount - off.needlessLoadCount,
          pickHitChanged: ((on.pickHit ? 1 : 0) - (off.pickHit ? 1 : 0)) as
            -1 | 0 | 1,
          exactPickChanged: ((on.exactPick ? 1 : 0) -
            (off.exactPick ? 1 : 0)) as -1 | 0 | 1,
        },
      });
    } else if (off) {
      unmatched.push({
        jobId: off.jobId,
        versionKey: off.versionKey,
        presentMode: "off",
        missingMode: "on",
        reason: "missing-model-on",
        outcome: off,
      });
    } else if (on) {
      unmatched.push({
        jobId: on.jobId,
        versionKey: on.versionKey,
        presentMode: "on",
        missingMode: "off",
        reason: "missing-model-off",
        outcome: on,
      });
    }
  }

  paired.sort(
    (a, b) =>
      compareStrings(a.jobId, b.jobId) ||
      compareStrings(a.versionKey, b.versionKey),
  );
  unmatched.sort(
    (a, b) =>
      compareStrings(a.jobId, b.jobId) ||
      compareStrings(a.versionKey, b.versionKey) ||
      compareStrings(a.presentMode, b.presentMode),
  );

  let fallbacks = 0;
  let offPickHits = 0;
  let onPickHits = 0;
  let offExactPicks = 0;
  let onExactPicks = 0;
  let offNeedlessLoads = 0;
  let onNeedlessLoads = 0;

  for (const pair of paired) {
    if (pair.on.fellBack) fallbacks += 1;
    if (pair.off.pickHit) offPickHits += 1;
    if (pair.on.pickHit) onPickHits += 1;
    if (pair.off.exactPick) offExactPicks += 1;
    if (pair.on.exactPick) onExactPicks += 1;
    offNeedlessLoads += pair.off.needlessLoadCount;
    onNeedlessLoads += pair.on.needlessLoadCount;
  }

  return {
    paired,
    unmatched,
    totals: {
      pairedJobs: paired.length,
      unmatchedJobs: unmatched.length,
      fallbacks,
      offPickHits,
      onPickHits,
      offExactPicks,
      onExactPicks,
      offNeedlessLoads,
      onNeedlessLoads,
      agentInputTokens: summarizePairs(paired, (p) => ({
        off: p.off.agentUsage.inputTokens,
        on: p.on.agentUsage.inputTokens,
      })),
      agentOutputTokens: summarizePairs(paired, (p) => ({
        off: p.off.agentUsage.outputTokens,
        on: p.on.agentUsage.outputTokens,
      })),
      agentTotalTokens: summarizePairs(paired, (p) => ({
        off: p.off.agentUsage.totalTokens,
        on: p.on.agentUsage.totalTokens,
      })),
      agentCostUsd: summarizePairs(paired, (p) => ({
        off: p.off.agentUsage.costUsd,
        on: p.on.agentUsage.costUsd,
      })),
      agentElapsedMs: summarizePairs(paired, (p) => ({
        off: p.off.agentUsage.elapsedMs,
        on: p.on.agentUsage.elapsedMs,
      })),
      decisionModelInputTokens: summarizePairs(paired, (p) => ({
        off: p.off.decisionModelUsage.inputTokens,
        on: p.on.decisionModelUsage.inputTokens,
      })),
      decisionModelOutputTokens: summarizePairs(paired, (p) => ({
        off: p.off.decisionModelUsage.outputTokens,
        on: p.on.decisionModelUsage.outputTokens,
      })),
      decisionModelTotalTokens: summarizePairs(paired, (p) => ({
        off: p.off.decisionModelUsage.totalTokens,
        on: p.on.decisionModelUsage.totalTokens,
      })),
      decisionModelCostUsd: summarizePairs(paired, (p) => ({
        off: p.off.decisionModelUsage.costUsd,
        on: p.on.decisionModelUsage.costUsd,
      })),
      decisionModelElapsedMs: summarizePairs(paired, (p) => ({
        off: p.off.decisionModelUsage.elapsedMs,
        on: p.on.decisionModelUsage.elapsedMs,
      })),
      inputTokens: summarizePairs(paired, (p) => ({
        off: p.off.totalUsage.inputTokens,
        on: p.on.totalUsage.inputTokens,
      })),
      outputTokens: summarizePairs(paired, (p) => ({
        off: p.off.totalUsage.outputTokens,
        on: p.on.totalUsage.outputTokens,
      })),
      totalTokens: summarizePairs(paired, (p) => ({
        off: p.off.totalUsage.totalTokens,
        on: p.on.totalUsage.totalTokens,
      })),
      costUsd: summarizePairs(paired, (p) => ({
        off: p.off.totalUsage.costUsd,
        on: p.on.totalUsage.costUsd,
      })),
      elapsedMs: summarizePairs(paired, (p) => ({
        off: p.off.totalUsage.elapsedMs,
        on: p.on.totalUsage.elapsedMs,
      })),
    },
  };
}

function formatNumber(value: number | null): string {
  return value === null ? "missing" : String(value);
}

function formatUsd(value: number | null): string {
  return value === null ? "missing" : `$${value.toFixed(6)}`;
}

function formatSummaryLine(
  label: string,
  summary: MetricSummary,
  format: (value: number | null) => string,
): string {
  const status =
    summary.missingPairs > 0
      ? `incomplete (${summary.missingPairs}/${summary.pairedJobs} missing)`
      : `complete (${summary.observedPairs}/${summary.pairedJobs})`;
  return `| ${escapeCell(label)} | ${format(summary.offTotal)} | ${format(summary.onTotal)} | ${format(summary.saving)} | ${status} |`;
}

export function formatDecisionModelOutcomesMarkdown(
  comparison: DecisionModelComparison,
): string {
  const lines: string[] = [
    "# Decision model offline comparison",
    "",
    "Offline comparison of recorded model-on and model-off outcomes. Unmatched jobs are excluded from aggregates and savings. Missing measurements are shown as `missing`, never `0`.",
    "",
    "## Paired jobs",
    "",
  ];

  if (comparison.paired.length === 0) {
    lines.push("None");
  } else {
    lines.push(
      "| Job | Versions | Off hit | On hit | Off needless loads | On needless loads | Fallback | Off tokens | On tokens | Model tokens | Off cost | On cost | Model cost | Off ms | On ms | Token saving | Cost saving |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const pair of comparison.paired) {
      lines.push(
        `| ${escapeCell(pair.jobId)} | ${escapeCell(pair.versionKey)} | ${pair.off.pickHit ? "yes" : "no"} | ${pair.on.pickHit ? "yes" : "no"} | ${pair.off.needlessLoadCount} | ${pair.on.needlessLoadCount} | ${pair.on.fellBack ? "yes" : "no"} | ${formatNumber(pair.off.totalUsage.totalTokens)} | ${formatNumber(pair.on.totalUsage.totalTokens)} | ${formatNumber(pair.on.decisionModelUsage.totalTokens)} | ${formatUsd(pair.off.totalUsage.costUsd)} | ${formatUsd(pair.on.totalUsage.costUsd)} | ${formatUsd(pair.on.decisionModelUsage.costUsd)} | ${formatNumber(pair.off.totalUsage.elapsedMs)} | ${formatNumber(pair.on.totalUsage.elapsedMs)} | ${formatNumber(pair.deltas.totalTokens.saving)} | ${formatUsd(pair.deltas.costUsd.saving)} |`,
      );
    }
  }

  const { totals } = comparison;
  lines.push(
    "",
    "## Aggregate totals (paired jobs only)",
    "",
    `- Paired jobs: ${totals.pairedJobs}`,
    `- Unmatched jobs (excluded): ${totals.unmatchedJobs}`,
    `- Model-on fallbacks: ${totals.fallbacks}`,
    `- Pick hits: off ${totals.offPickHits}, on ${totals.onPickHits}`,
    `- Exact picks: off ${totals.offExactPicks}, on ${totals.onExactPicks}`,
    `- Needless loads (actual loads only): off ${totals.offNeedlessLoads}, on ${totals.onNeedlessLoads}`,
    "",
    "| Metric | Off | On | Saving (off - on) | Coverage |",
    "| --- | --- | --- | --- | --- |",
    formatSummaryLine("Agent tokens", totals.agentTotalTokens, formatNumber),
    formatSummaryLine(
      "Decision model tokens",
      totals.decisionModelTotalTokens,
      formatNumber,
    ),
    formatSummaryLine(
      "Total tokens (incl. model once)",
      totals.totalTokens,
      formatNumber,
    ),
    formatSummaryLine("Agent cost (USD)", totals.agentCostUsd, formatUsd),
    formatSummaryLine(
      "Decision model cost (USD)",
      totals.decisionModelCostUsd,
      formatUsd,
    ),
    formatSummaryLine(
      "Total cost (USD, incl. model once)",
      totals.costUsd,
      formatUsd,
    ),
    formatSummaryLine(
      "Agent elapsed (ms)",
      totals.agentElapsedMs,
      formatNumber,
    ),
    formatSummaryLine(
      "Decision model elapsed (ms)",
      totals.decisionModelElapsedMs,
      formatNumber,
    ),
    formatSummaryLine(
      "Total elapsed (ms, incl. model once)",
      totals.elapsedMs,
      formatNumber,
    ),
    "",
    "## Unmatched jobs (excluded from savings)",
    "",
  );

  if (comparison.unmatched.length === 0) {
    lines.push("None");
  } else {
    lines.push(
      "| Job | Versions | Present mode | Missing mode | Reason |",
      "| --- | --- | --- | --- | --- |",
    );
    for (const item of comparison.unmatched) {
      lines.push(
        `| ${escapeCell(item.jobId)} | ${escapeCell(item.versionKey)} | ${item.presentMode} | ${item.missingMode} | ${item.reason} |`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
