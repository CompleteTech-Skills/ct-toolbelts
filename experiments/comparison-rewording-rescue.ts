import {
  compareSearches,
  type Comparison,
  type JobResult,
  type SampleJob,
  type SearchUnderTest,
} from "./index-comparison.ts";

export type RewordingPair = {
  pairId: string;
  first: SampleJob;
  second: SampleJob;
};

export type RescueOutcome = "first-success" | "rescue" | "persistent-miss";

export type RescueMethodResult = {
  outcome: RescueOutcome;
  firstHit: boolean;
  secondHit: boolean;
  secondCounted: boolean;
  firstTokens: number;
  secondTokens: number;
  extraTokens: number;
  totalTokens: number;
};

export type RewordingPairResult = {
  pairId: string;
  firstId: string;
  secondId: string;
  order: `${SampleJob["wording"]} -> ${SampleJob["wording"]}`;
  index: RescueMethodResult;
  plain: RescueMethodResult;
  plainWon: boolean;
  plainWinReason: string | null;
};

export type RescueMethodTotals = {
  pairs: number;
  firstSuccesses: number;
  rescues: number;
  persistentMisses: number;
  finalHits: number;
  firstTokens: number;
  extraTokens: number;
  totalTokens: number;
};

export type RewordingRescueReport = {
  comparison: Comparison;
  pairs: RewordingPairResult[];
  totals: {
    pairs: number;
    index: RescueMethodTotals;
    plain: RescueMethodTotals;
    plainWins: number;
  };
};

function snapshotJob(job: SampleJob): SampleJob {
  return {
    id: job.id,
    query: job.query,
    rightIds: [...job.rightIds],
    wording: job.wording,
  };
}

function normalizedIdKey(ids: readonly string[]): string {
  return JSON.stringify([...new Set(ids)].sort());
}

function validateAndSnapshotPairs(
  pairs: readonly RewordingPair[],
): RewordingPair[] {
  if (pairs.length === 0) {
    throw new Error("pairs must not be empty");
  }

  const seenPairIds = new Set<string>();
  const seenJobIds = new Set<string>();
  const snapshots: RewordingPair[] = [];

  for (const pair of pairs) {
    if (pair.pairId.trim().length === 0) {
      throw new Error("pairId must not be blank");
    }
    if (seenPairIds.has(pair.pairId)) {
      throw new Error(`repeated pairId: ${pair.pairId}`);
    }
    seenPairIds.add(pair.pairId);

    const first = snapshotJob(pair.first);
    const second = snapshotJob(pair.second);

    if (first.id.trim().length === 0 || second.id.trim().length === 0) {
      throw new Error(`blank job id for pair: ${pair.pairId}`);
    }
    if (first.id === second.id) {
      throw new Error(`repeated job id in pair ${pair.pairId}: ${first.id}`);
    }
    for (const id of [first.id, second.id]) {
      if (seenJobIds.has(id)) {
        throw new Error(`repeated job id: ${id}`);
      }
      seenJobIds.add(id);
    }

    if (first.wording !== "same" && first.wording !== "different") {
      throw new Error(`invalid wording for job: ${first.id}`);
    }
    if (second.wording !== "same" && second.wording !== "different") {
      throw new Error(`invalid wording for job: ${second.id}`);
    }
    if (first.wording === second.wording) {
      throw new Error(`wording must differ for pair: ${pair.pairId}`);
    }

    if (first.rightIds.length === 0) {
      throw new Error(`empty rightIds for job: ${first.id}`);
    }
    if (second.rightIds.length === 0) {
      throw new Error(`empty rightIds for job: ${second.id}`);
    }
    if (normalizedIdKey(first.rightIds) !== normalizedIdKey(second.rightIds)) {
      throw new Error(`rightIds differ for pair: ${pair.pairId}`);
    }

    snapshots.push({ pairId: pair.pairId, first, second });
  }

  return snapshots;
}

function scoreMethod(
  first: JobResult["index"],
  second: JobResult["index"],
): RescueMethodResult {
  const secondCounted = !first.hit;
  const extraTokens = secondCounted ? second.tokens : 0;
  const outcome: RescueOutcome = first.hit
    ? "first-success"
    : second.hit
      ? "rescue"
      : "persistent-miss";
  return {
    outcome,
    firstHit: first.hit,
    secondHit: second.hit,
    secondCounted,
    firstTokens: first.tokens,
    secondTokens: second.tokens,
    extraTokens,
    totalTokens: first.tokens + extraTokens,
  };
}

function emptyMethodTotals(): RescueMethodTotals {
  return {
    pairs: 0,
    firstSuccesses: 0,
    rescues: 0,
    persistentMisses: 0,
    finalHits: 0,
    firstTokens: 0,
    extraTokens: 0,
    totalTokens: 0,
  };
}

function addToTotals(
  totals: RescueMethodTotals,
  result: RescueMethodResult,
): void {
  totals.pairs += 1;
  if (result.outcome === "first-success") totals.firstSuccesses += 1;
  else if (result.outcome === "rescue") totals.rescues += 1;
  else totals.persistentMisses += 1;
  if (result.outcome !== "persistent-miss") totals.finalHits += 1;
  totals.firstTokens += result.firstTokens;
  totals.extraTokens += result.extraTokens;
  totals.totalTokens += result.totalTokens;
}

export async function compareRewordingRescue(
  pairs: readonly RewordingPair[],
  index: SearchUnderTest,
  plain: SearchUnderTest,
): Promise<RewordingRescueReport> {
  const snapshots = validateAndSnapshotPairs(pairs);
  const flatJobs: SampleJob[] = [];
  for (const pair of snapshots) {
    flatJobs.push(pair.first, pair.second);
  }

  const comparison = await compareSearches(flatJobs, index, plain);
  const byId = new Map<string, JobResult>();
  for (const job of comparison.jobs) {
    byId.set(job.id, job);
  }

  const pairResults: RewordingPairResult[] = [];
  const indexTotals = emptyMethodTotals();
  const plainTotals = emptyMethodTotals();
  let plainWins = 0;

  for (const pair of snapshots) {
    const firstResult = byId.get(pair.first.id)!;
    const secondResult = byId.get(pair.second.id)!;
    const indexResult = scoreMethod(firstResult.index, secondResult.index);
    const plainResult = scoreMethod(firstResult.plain, secondResult.plain);

    const indexHit = indexResult.outcome !== "persistent-miss";
    const plainHit = plainResult.outcome !== "persistent-miss";
    let plainWinReason: string | null = null;
    if (plainHit && !indexHit) {
      plainWinReason = "plain hit, index missed";
    } else if (
      plainHit === indexHit &&
      indexResult.totalTokens > plainResult.totalTokens
    ) {
      plainWinReason = `same hit result (${indexHit ? "hit" : "miss"}), more tokens (${indexResult.totalTokens} > ${plainResult.totalTokens})`;
    }
    const plainWon = plainWinReason !== null;
    if (plainWon) plainWins += 1;

    addToTotals(indexTotals, indexResult);
    addToTotals(plainTotals, plainResult);

    pairResults.push({
      pairId: pair.pairId,
      firstId: pair.first.id,
      secondId: pair.second.id,
      order: `${pair.first.wording} -> ${pair.second.wording}`,
      index: indexResult,
      plain: plainResult,
      plainWon,
      plainWinReason,
    });
  }

  return {
    comparison,
    pairs: pairResults,
    totals: {
      pairs: pairResults.length,
      index: indexTotals,
      plain: plainTotals,
      plainWins,
    },
  };
}

function formatPairId(pairId: string): string {
  // A quoted JSON string preserves edge spaces, line breaks and backslashes.
  // Keep the code span intact in tables and lists, even when spaces collapse.
  const literal = JSON.stringify(pairId)
    .replace(/ {2,}/g, (spaces) => "\\u0020".repeat(spaces.length))
    .replace(
      /[|`<>&\u007f-\u009f]|[^\S ]/g,
      (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
    );
  return `\`${literal}\``;
}

export function rewordingRescueMarkdown(report: RewordingRescueReport): string {
  const lines: string[] = [
    "# Rewording rescue comparison",
    "",
    "HOLD pending #186 and #83. Offline synthetic pairs; each pair shares the same right answers with different wording. The second response is counted only when the first top-five search missed.",
    "",
    "| Method | Pairs | First successes | Rescues | Persistent misses | Final hits | First tokens | Extra tokens | Total tokens |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const method of ["index", "plain"] as const) {
    const t = report.totals[method];
    lines.push(
      `| ${method} | ${t.pairs} | ${t.firstSuccesses} | ${t.rescues} | ${t.persistentMisses} | ${t.finalHits} | ${t.firstTokens} | ${t.extraTokens} | ${t.totalTokens} |`,
    );
  }

  lines.push(
    "",
    "## Pair results",
    "",
    "| Pair | Order | Method | Outcome | Second counted | First tokens | Extra tokens | Total tokens | Plain won |",
    "| --- | --- | --- | --- | --- | ---: | ---: | ---: | --- |",
  );

  for (const pair of report.pairs) {
    const label = formatPairId(pair.pairId);
    const plainWon = pair.plainWon ? "yes" : "no";
    for (const method of ["index", "plain"] as const) {
      const m = pair[method];
      lines.push(
        `| ${label} | ${pair.order} | ${method} | ${m.outcome} | ${m.secondCounted ? "yes" : "no"} | ${m.firstTokens} | ${m.extraTokens} | ${m.totalTokens} | ${plainWon} |`,
      );
    }
  }

  lines.push("", "## Where plain search wins", "");
  const plainWinPairs = report.pairs.filter((pair) => pair.plainWon);
  if (plainWinPairs.length === 0) {
    lines.push("None");
  } else {
    for (const pair of plainWinPairs) {
      lines.push(
        `- ${formatPairId(pair.pairId)} (${pair.order}): ${pair.plainWinReason}`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
