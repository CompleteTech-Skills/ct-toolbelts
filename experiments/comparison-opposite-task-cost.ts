import { estimateItemSize } from "../packages/core/src/item-size.ts";
import type { SearchAnswer } from "./index-comparison.ts";

export type OppositeTaskJob = {
  id: string;
  direction: "skill-to-tool" | "tool-to-skill";
  wording: "literal" | "paraphrased";
  query: string;
  acceptableIds: readonly string[];
  oppositeIds: readonly string[];
};

export type OppositeTaskSearch = (query: string) => Promise<SearchAnswer>;

export type OppositeTaskSide = {
  firstAcceptableRank: number | null;
  firstOppositeRank: number | null;
  oppositeResultsBeforeAcceptable: number;
  estimatedOppositeTokensBeforeAcceptable: number;
  unrelatedResultIds: string[];
  ordinaryMiss: boolean;
};

export type OppositeTaskJobResult = {
  id: string;
  direction: OppositeTaskJob["direction"];
  wording: OppositeTaskJob["wording"];
  index: OppositeTaskSide;
  plain: OppositeTaskSide;
  indexCostlierBeforeHit: boolean;
  indexMissedWhilePlainHit: boolean;
};

export type OppositeTaskComparison = {
  holdNote: string;
  jobs: OppositeTaskJobResult[];
  totals: {
    jobs: number;
    indexOppositeAhead: number;
    plainOppositeAhead: number;
    indexOrdinaryMisses: number;
    plainOrdinaryMisses: number;
    indexCostlierBeforeHit: number;
    indexMissedWhilePlainHit: number;
  };
};

const TOP_FIVE = 5;
const HOLD_NOTE = "Offline synthetic comparison, held pending #186 and #83.";

function firstRank(
  ids: readonly string[],
  targets: ReadonlySet<string>,
): number | null {
  const index = ids.slice(0, TOP_FIVE).findIndex((id) => targets.has(id));
  return index < 0 ? null : index + 1;
}

function measure(answer: SearchAnswer, job: OppositeTaskJob): OppositeTaskSide {
  const acceptable = new Set(job.acceptableIds);
  const opposite = new Set(job.oppositeIds);
  if (acceptable.size === 0 || opposite.size === 0) {
    throw new Error(`job ${job.id} needs acceptable and opposite result IDs`);
  }
  if ([...acceptable].some((id) => opposite.has(id))) {
    throw new Error(
      `job ${job.id} labels a result as both acceptable and opposite`,
    );
  }
  const ids = answer.ids.slice(0, TOP_FIVE);
  const firstAcceptableRank = firstRank(ids, acceptable);
  const firstOppositeRank = firstRank(ids, opposite);
  if (ids.length > 0 && answer.text.length === 0) {
    throw new Error(`job ${job.id} has result IDs but no displayed text`);
  }
  const lines = answer.text
    .replace(/\r\n|\r/g, "\n")
    .split("\n")
    .slice(0, ids.length);
  if (lines.length !== ids.length) {
    throw new Error(
      `job ${job.id} has ${ids.length} result IDs but ${lines.length} display lines`,
    );
  }
  const stopAt = firstAcceptableRank ?? ids.length;
  const oppositeLines = ids.flatMap((id, index) =>
    index < stopAt && opposite.has(id) ? [lines[index]] : [],
  );
  return {
    firstAcceptableRank,
    firstOppositeRank,
    oppositeResultsBeforeAcceptable: oppositeLines.length,
    estimatedOppositeTokensBeforeAcceptable: oppositeLines.length
      ? estimateItemSize(oppositeLines.join("\n"))
      : 0,
    unrelatedResultIds: ids.filter(
      (id) => !acceptable.has(id) && !opposite.has(id),
    ),
    ordinaryMiss: firstAcceptableRank === null && firstOppositeRank === null,
  };
}

export async function compareOppositeTaskCost(
  jobs: readonly OppositeTaskJob[],
  index: OppositeTaskSearch,
  plain: OppositeTaskSearch,
): Promise<OppositeTaskComparison> {
  const results: OppositeTaskJobResult[] = [];
  for (const job of jobs) {
    const [indexAnswer, plainAnswer] = await Promise.all([
      index(job.query),
      plain(job.query),
    ]);
    const indexSide = measure(indexAnswer, job);
    const plainSide = measure(plainAnswer, job);
    results.push({
      id: job.id,
      direction: job.direction,
      wording: job.wording,
      index: indexSide,
      plain: plainSide,
      indexCostlierBeforeHit:
        indexSide.firstAcceptableRank !== null &&
        plainSide.firstAcceptableRank !== null &&
        indexSide.estimatedOppositeTokensBeforeAcceptable >
          plainSide.estimatedOppositeTokensBeforeAcceptable,
      indexMissedWhilePlainHit:
        indexSide.firstAcceptableRank === null &&
        plainSide.firstAcceptableRank !== null,
    });
  }
  return {
    holdNote: HOLD_NOTE,
    jobs: results,
    totals: {
      jobs: results.length,
      indexOppositeAhead: results.filter(
        (job) =>
          job.index.firstOppositeRank !== null &&
          (job.index.firstAcceptableRank === null ||
            job.index.firstOppositeRank < job.index.firstAcceptableRank),
      ).length,
      plainOppositeAhead: results.filter(
        (job) =>
          job.plain.firstOppositeRank !== null &&
          (job.plain.firstAcceptableRank === null ||
            job.plain.firstOppositeRank < job.plain.firstAcceptableRank),
      ).length,
      indexOrdinaryMisses: results.filter((job) => job.index.ordinaryMiss)
        .length,
      plainOrdinaryMisses: results.filter((job) => job.plain.ordinaryMiss)
        .length,
      indexCostlierBeforeHit: results.filter(
        (job) => job.indexCostlierBeforeHit,
      ).length,
      indexMissedWhilePlainHit: results.filter(
        (job) => job.indexMissedWhilePlainHit,
      ).length,
    },
  };
}

export function oppositeTaskCostMarkdown(
  report: OppositeTaskComparison,
): string {
  const lines = [
    "# Opposite task rank and estimated text cost",
    "",
    `> ${report.holdNote}`,
    "> Top five only. Opposite text cost sums displayed opposite-result lines before the first acceptable result, or through exhaustion on a miss. Estimates use estimateItemSize and are not tokenizer measurements.",
    "",
    "| Job | Direction | Wording | Index acceptable rank | Index opposite rank | Index opposite est. tokens before hit/exhaustion | Plain acceptable rank | Plain opposite rank | Plain opposite est. tokens before hit/exhaustion | Index costlier before hit | Index miss, plain hit | Index unrelated IDs | Plain unrelated IDs |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- | --- |",
  ];
  for (const job of report.jobs) {
    lines.push(
      `| ${job.id} | ${job.direction} | ${job.wording} | ${job.index.firstAcceptableRank ?? "miss"} | ${job.index.firstOppositeRank ?? "—"} | ${job.index.estimatedOppositeTokensBeforeAcceptable} | ${job.plain.firstAcceptableRank ?? "miss"} | ${job.plain.firstOppositeRank ?? "—"} | ${job.plain.estimatedOppositeTokensBeforeAcceptable} | ${job.indexCostlierBeforeHit ? "yes" : "no"} | ${job.indexMissedWhilePlainHit ? "yes" : "no"} | ${job.index.unrelatedResultIds.join(", ") || "—"} | ${job.plain.unrelatedResultIds.join(", ") || "—"} |`,
    );
  }
  lines.push(
    "",
    "## Totals",
    "",
    `- Jobs: ${report.totals.jobs}. Opposite ahead: index ${report.totals.indexOppositeAhead}, plain ${report.totals.plainOppositeAhead}.`,
    `- Ordinary misses: index ${report.totals.indexOrdinaryMisses}, plain ${report.totals.plainOrdinaryMisses}. Index costlier before a correct hit: ${report.totals.indexCostlierBeforeHit}; index missed while plain hit: ${report.totals.indexMissedWhilePlainHit}.`,
    "",
  );
  return lines.join("\n");
}
