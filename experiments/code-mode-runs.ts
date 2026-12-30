export type CodeModeRun = {
  agent: string;
  version: string;
  observedBuiltInContextSavings: string;
  job: string;
  belt: string;
  beltSize: "small" | "large";
  mode: "normal" | "code";
  totalTokens: number;
  completed: boolean;
  errors: number;
  elapsedMs: number;
  loadEstimateTokens?: number;
};

export type RunTotals = {
  totalTokens: number;
  completedJobs: number;
  errors: number;
  elapsedMs: number;
  runs: number;
};

export type TokenEffect = "decreased" | "unchanged" | "increased";

export type RunPair = {
  agent: string;
  version: string;
  observedBuiltInContextSavings: string;
  job: string;
  belt: string;
  beltSize: "small" | "large";
  normal: CodeModeRun | null;
  code: CodeModeRun | null;
  /** Positive values mean code mode used fewer measured tokens. */
  tokenDifference: number | null;
  tokenEffect: TokenEffect | "incomplete";
};

export type CodeModeSummary = {
  agent: string;
  version: string;
  beltSize: "small" | "large";
  observedBuiltInContextSavings: string[];
  normal: RunTotals;
  code: RunTotals;
  /** Sum of normal minus code tokens for complete pairs only. */
  pairedTokenDifference: number | null;
  tokenEffect: TokenEffect | "incomplete";
  loadEstimates: { normal: number; code: number };
};

export type MissingPair = {
  agent: string;
  version: string;
  observedBuiltInContextSavings: string;
  job: string;
  belt: string;
  beltSize: "small" | "large";
  missingMode: "normal" | "code";
};

export type CodeModeComparison = {
  pairs: RunPair[];
  summaries: CodeModeSummary[];
  missingPairs: MissingPair[];
};

type Group = {
  agent: string;
  version: string;
  beltSize: "small" | "large";
  rows: CodeModeRun[];
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function runTotals(rows: readonly CodeModeRun[]): RunTotals {
  return rows.reduce(
    (totals, row) => ({
      totalTokens: totals.totalTokens + row.totalTokens,
      completedJobs: totals.completedJobs + Number(row.completed),
      errors: totals.errors + row.errors,
      elapsedMs: totals.elapsedMs + row.elapsedMs,
      runs: totals.runs + 1,
    }),
    { totalTokens: 0, completedJobs: 0, errors: 0, elapsedMs: 0, runs: 0 },
  );
}

function effect(difference: number): TokenEffect {
  if (difference > 0) return "decreased";
  if (difference < 0) return "increased";
  return "unchanged";
}

function pairKey(row: CodeModeRun): string {
  return JSON.stringify([
    row.agent,
    row.version,
    row.job,
    row.belt,
    row.beltSize,
  ]);
}

function groupKey(row: CodeModeRun): string {
  return JSON.stringify([row.agent, row.version, row.beltSize]);
}

/** Compare recorded results only; this function does not run jobs or estimate measured usage. */
export function compareCodeModeRuns(
  rows: readonly CodeModeRun[],
): CodeModeComparison {
  const pairRows = new Map<
    string,
    { normal?: CodeModeRun; code?: CodeModeRun }
  >();
  const groups = new Map<string, Group>();

  for (const row of rows) {
    const key = pairKey(row);
    const pair = pairRows.get(key) ?? {};
    if (pair[row.mode] !== undefined) {
      throw new Error(
        `repeated ${row.mode} run for agent ${row.agent}, version ${row.version}, job ${row.job}, belt ${row.belt}, size ${row.beltSize}`,
      );
    }
    pair[row.mode] = row;
    pairRows.set(key, pair);

    const keyForGroup = groupKey(row);
    const group = groups.get(keyForGroup) ?? {
      agent: row.agent,
      version: row.version,
      beltSize: row.beltSize,
      rows: [],
    };
    group.rows.push(row);
    groups.set(keyForGroup, group);
  }

  const pairs: RunPair[] = [];
  const missingPairs: MissingPair[] = [];
  const pairGroupTotals = new Map<
    string,
    { difference: number; complete: number }
  >();

  for (const pair of pairRows.values()) {
    const row = pair.normal ?? pair.code;
    if (row === undefined) continue;
    const complete = pair.normal !== undefined && pair.code !== undefined;
    const tokenDifference =
      pair.normal !== undefined && pair.code !== undefined
        ? pair.normal.totalTokens - pair.code.totalTokens
        : null;
    pairs.push({
      agent: row.agent,
      version: row.version,
      observedBuiltInContextSavings: row.observedBuiltInContextSavings,
      job: row.job,
      belt: row.belt,
      beltSize: row.beltSize,
      normal: pair.normal ?? null,
      code: pair.code ?? null,
      tokenDifference,
      tokenEffect:
        tokenDifference === null ? "incomplete" : effect(tokenDifference),
    });

    if (!complete) {
      missingPairs.push({
        agent: row.agent,
        version: row.version,
        observedBuiltInContextSavings: row.observedBuiltInContextSavings,
        job: row.job,
        belt: row.belt,
        beltSize: row.beltSize,
        missingMode: pair.normal === undefined ? "normal" : "code",
      });
      continue;
    }

    const summaryKey = groupKey(row);
    const total = pairGroupTotals.get(summaryKey) ?? {
      difference: 0,
      complete: 0,
    };
    total.difference += tokenDifference ?? 0;
    total.complete += 1;
    pairGroupTotals.set(summaryKey, total);
  }

  pairs.sort(
    (a, b) =>
      compareText(a.agent, b.agent) ||
      compareText(a.version, b.version) ||
      compareText(a.beltSize, b.beltSize) ||
      compareText(a.belt, b.belt) ||
      compareText(a.job, b.job),
  );
  missingPairs.sort(
    (a, b) =>
      compareText(a.agent, b.agent) ||
      compareText(a.version, b.version) ||
      compareText(a.beltSize, b.beltSize) ||
      compareText(a.belt, b.belt) ||
      compareText(a.job, b.job),
  );

  const summaries = [...groups.entries()].map(
    ([key, group]): CodeModeSummary => {
      const normalRows = group.rows.filter((row) => row.mode === "normal");
      const codeRows = group.rows.filter((row) => row.mode === "code");
      const paired = pairGroupTotals.get(key) ?? { difference: 0, complete: 0 };
      const difference = paired.complete > 0 ? paired.difference : null;
      return {
        agent: group.agent,
        version: group.version,
        beltSize: group.beltSize,
        observedBuiltInContextSavings: [
          ...new Set(
            group.rows.map((row) => row.observedBuiltInContextSavings),
          ),
        ].sort(compareText),
        normal: runTotals(normalRows),
        code: runTotals(codeRows),
        pairedTokenDifference: difference,
        tokenEffect: difference === null ? "incomplete" : effect(difference),
        loadEstimates: {
          normal: normalRows.reduce(
            (sum, row) => sum + (row.loadEstimateTokens ?? 0),
            0,
          ),
          code: codeRows.reduce(
            (sum, row) => sum + (row.loadEstimateTokens ?? 0),
            0,
          ),
        },
      };
    },
  );
  summaries.sort(
    (a, b) =>
      compareText(a.agent, b.agent) ||
      compareText(a.version, b.version) ||
      compareText(a.beltSize, b.beltSize),
  );

  return { pairs, summaries, missingPairs };
}
