import { createRequire } from "node:module";
import type { IndexEntry } from "../packages/core/src/index-entry.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  compareSearchAnswerDiversity,
  type DiversitySide,
} from "../packages/core/src/search-comparison-answer-diversity.ts";
import {
  plainTextSearch,
  type SampleJob,
  type SearchUnderTest,
} from "./index-comparison.ts";

function score({
  earliestCorrectRank: firstAcceptableRank,
  hit,
  tokens,
}: DiversitySide) {
  return {
    firstAcceptableRank,
    reciprocalRank: firstAcceptableRank === null ? 0 : 1 / firstAcceptableRank,
    hit,
    tokens,
  };
}

type RankedJob = Pick<SampleJob, "id" | "wording"> & {
  index: ReturnType<typeof score>;
  plain: ReturnType<typeof score>;
};

function summarize(rows: readonly RankedJob[]) {
  let indexHits = 0;
  let plainHits = 0;
  let indexTokens = 0;
  let plainTokens = 0;
  let indexSum = 0;
  let plainSum = 0;
  for (const { index, plain } of rows) {
    if (index.hit) indexHits++;
    if (plain.hit) plainHits++;
    indexTokens += index.tokens;
    plainTokens += plain.tokens;
    indexSum += index.reciprocalRank;
    plainSum += plain.reciprocalRank;
  }
  return {
    jobs: rows.length,
    indexHits,
    plainHits,
    indexTokens,
    plainTokens,
    indexMrr: rows.length ? indexSum / rows.length : null,
    plainMrr: rows.length ? plainSum / rows.length : null,
  };
}

export async function compareReciprocalRanks(
  jobs: readonly SampleJob[],
  index: SearchUnderTest,
  plain: SearchUnderTest,
) {
  // The diversity comparison already measures the first hit within five
  // and estimates the entire answer text from the same search call.
  const comparison = await compareSearchAnswerDiversity(jobs, index, plain);
  const rows = comparison.jobs.map(({ id, wording, index, plain }) => ({
    id,
    wording,
    index: score(index),
    plain: score(plain),
  }));
  return {
    jobs: rows,
    byWording: {
      same: summarize(rows.filter((row) => row.wording === "same")),
      different: summarize(rows.filter((row) => row.wording === "different")),
    },
    totals: summarize(rows),
    regressions: rows.filter(
      ({ index, plain }) => index.reciprocalRank < plain.reciprocalRank,
    ),
  };
}

export async function buildReciprocalRankReport() {
  const { SEARCH_CHOICE_SAMPLES, SYNTHETIC_INDEX_ENTRIES: entries } =
    createRequire(import.meta.url)(
      "../test/fixtures/search-choice-samples.mjs",
    ) as {
      SEARCH_CHOICE_SAMPLES: {
        id: string;
        expectedIntent: string;
        query: { text: string } | null;
        acceptableResultIds: string[];
        wording: "literal" | "paraphrase";
      }[];
      SYNTHETIC_INDEX_ENTRIES: IndexEntry[];
    };
  const jobs: SampleJob[] = [];
  for (const sample of SEARCH_CHOICE_SAMPLES) {
    if (sample.expectedIntent === "no-search") continue;
    if (!sample.query) throw new Error(`Missing query for ${sample.id}`);
    jobs.push({
      id: sample.id,
      query: sample.query.text,
      rightIds: sample.acceptableResultIds,
      wording: sample.wording === "literal" ? "same" : "different",
    });
  }
  const index: SearchUnderTest = async (text) => {
    const { hits } = startLocalQuery(
      { all: () => entries },
      { text, limit: 5 },
    ).result;
    return {
      ids: hits.map((hit) => hit.id),
      text: hits.map((hit) => hit.line).join("\n"),
    };
  };
  return compareReciprocalRanks(jobs, index, plainTextSearch(entries));
}

function cell(id: string) {
  return id.replaceAll("|", "\\|").replace(/\r\n?|\n/g, " ");
}

export function reciprocalRankMarkdown(
  report: Awaited<ReturnType<typeof compareReciprocalRanks>>,
) {
  const lines = [
    "# First acceptable result in the top five",
    "",
    "HOLD pending #186 and #83. This offline comparison uses synthetic search jobs.",
    "",
    "Ranks start at 1. Mean reciprocal rank (MRR) averages 1/rank over all jobs, counting misses as zero. A dash means the group has no jobs.",
    "Estimated tokens cover each full response at one token per four Unicode code points, rounded up.",
    "",
    "| Wording | Jobs | Index hits | Plain hits | Index MRR | Plain MRR | Index estimated tokens | Plain estimated tokens |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const [wording, t] of Object.entries({
    ...report.byWording,
    all: report.totals,
  })) {
    lines.push(
      `| ${wording} | ${t.jobs} | ${t.indexHits} | ${t.plainHits} | ${t.indexMrr?.toFixed(4) ?? "—"} | ${t.plainMrr?.toFixed(4) ?? "—"} | ${t.indexTokens} | ${t.plainTokens} |`,
    );
  }
  lines.push(
    "",
    "| Job | Wording | Index rank | Plain rank | Index estimated tokens | Plain estimated tokens |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
  );
  for (const { id, wording, index, plain } of report.jobs) {
    lines.push(
      `| ${cell(id)} | ${wording} | ${index.firstAcceptableRank ?? "miss"} | ${plain.firstAcceptableRank ?? "miss"} | ${index.tokens} | ${plain.tokens} |`,
    );
  }
  lines.push("", "## Index rank regressions", "");
  if (!report.regressions.length) lines.push("None");
  for (const { id, wording, index, plain } of report.regressions) {
    lines.push(
      `- ${cell(id)} (${wording}) — plain ${plain.firstAcceptableRank}, index ${index.firstAcceptableRank ?? "miss"}`,
    );
  }
  return lines.join("\n") + "\n";
}

if (import.meta.main) {
  process.stdout.write(
    reciprocalRankMarkdown(await buildReciprocalRankReport()),
  );
}
