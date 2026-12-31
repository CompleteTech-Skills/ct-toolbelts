import type { IndexEntry } from "./index-entry.ts";
import { estimateItemSize } from "./item-size.ts";
import { createRequire } from "node:module";
import { startLocalQuery } from "./local-query-pages.ts";

export type DiversityJob = {
  id: string;
  query: string;
  rightIds: readonly string[];
  wording: "same" | "different";
  synthetic?: true;
  note?: string;
};

export type DiversityAnswer = { ids: readonly string[]; text: string };
export type DiversitySearch = (query: string) => Promise<DiversityAnswer>;
export type DiversitySide = {
  hit: boolean;
  tokens: number;
  matchedAlternatives: string[];
  missedAlternatives: string[];
  earliestCorrectRank: number | null;
};
export type DiversityJobResult = {
  id: string;
  wording: "same" | "different";
  synthetic: boolean;
  note?: string;
  index: DiversitySide;
  plain: DiversitySide;
  bothHitOnlyOneHasExtraChoice: boolean;
  worse: boolean;
};
export type DiversityReport = {
  jobs: DiversityJobResult[];
  totals: {
    jobs: number;
    indexHits: number;
    plainHits: number;
    indexTokens: number;
    plainTokens: number;
  };
  syntheticTotals: {
    jobs: number;
    indexHits: number;
    plainHits: number;
    indexTokens: number;
    plainTokens: number;
  };
  bothHitOnlyOneHasExtraChoice: number;
  syntheticBothHitOnlyOneHasExtraChoice: number;
};

const MAX_RESULTS = 5;
const fixture = createRequire(import.meta.url)(
  "../../../test/fixtures/search-choice-samples.mjs",
) as {
  SEARCH_CHOICE_SAMPLES: {
    id: string;
    expectedIntent: string;
    query: { text: string };
    acceptableResultIds: string[];
    wording: string;
  }[];
  SYNTHETIC_INDEX_ENTRIES: IndexEntry[];
};

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function measure(
  answer: DiversityAnswer,
  rightIds: readonly string[],
): DiversitySide {
  const top = answer.ids.slice(0, MAX_RESULTS);
  const acceptable = new Set(rightIds);
  const matchedAlternatives = unique(top.filter((id) => acceptable.has(id)));
  const matched = new Set(matchedAlternatives);
  const earliest = top.findIndex((id) => acceptable.has(id));
  return {
    hit: earliest !== -1,
    tokens: estimateItemSize(answer.text),
    matchedAlternatives,
    missedAlternatives: unique(rightIds).filter((id) => !matched.has(id)),
    earliestCorrectRank: earliest === -1 ? null : earliest + 1,
  };
}

function validate(jobs: readonly DiversityJob[]): void {
  if (jobs.length === 0) throw new Error("jobs must not be empty");
  const ids = new Set<string>();
  for (const job of jobs) {
    if (job.id.trim().length === 0) throw new Error("job id must not be blank");
    if (ids.has(job.id)) throw new Error(`repeated job id: ${job.id}`);
    ids.add(job.id);
    if (job.query.trim().length === 0)
      throw new Error(`blank query for job: ${job.id}`);
    if (job.rightIds.length === 0)
      throw new Error(`empty rightIds for job: ${job.id}`);
    if (job.wording !== "same" && job.wording !== "different") {
      throw new Error(`invalid wording for job: ${job.id}`);
    }
  }
}

export async function compareSearchAnswerDiversity(
  jobs: readonly DiversityJob[],
  index: DiversitySearch,
  plain: DiversitySearch,
): Promise<DiversityReport> {
  validate(jobs);
  const results: DiversityJobResult[] = [];

  for (const job of jobs) {
    const indexSide = measure(await index(job.query), job.rightIds);
    const plainSide = measure(await plain(job.query), job.rightIds);
    const extraChoice =
      indexSide.hit &&
      plainSide.hit &&
      indexSide.matchedAlternatives.length > 1 !==
        plainSide.matchedAlternatives.length > 1;
    results.push({
      id: job.id,
      wording: job.wording,
      synthetic: job.synthetic === true,
      ...(job.note === undefined ? {} : { note: job.note }),
      index: indexSide,
      plain: plainSide,
      bothHitOnlyOneHasExtraChoice: extraChoice,
      worse:
        (plainSide.hit && !indexSide.hit) ||
        (plainSide.hit === indexSide.hit &&
          indexSide.tokens > plainSide.tokens),
    });
  }
  const summarize = (selected: DiversityJobResult[]) => ({
    jobs: selected.length,
    indexHits: selected.filter((job) => job.index.hit).length,
    plainHits: selected.filter((job) => job.plain.hit).length,
    indexTokens: selected.reduce((sum, job) => sum + job.index.tokens, 0),
    plainTokens: selected.reduce((sum, job) => sum + job.plain.tokens, 0),
  });
  const sampleResults = results.filter((job) => !job.synthetic);
  const syntheticResults = results.filter((job) => job.synthetic);
  return {
    jobs: results,
    totals: summarize(sampleResults),
    syntheticTotals: summarize(syntheticResults),
    bothHitOnlyOneHasExtraChoice: sampleResults.filter(
      (job) => job.bothHitOnlyOneHasExtraChoice,
    ).length,
    syntheticBothHitOnlyOneHasExtraChoice: syntheticResults.filter(
      (job) => job.bothHitOnlyOneHasExtraChoice,
    ).length,
  };
}

function sampleJobs(): DiversityJob[] {
  return fixture.SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  ).map((sample) => ({
    id: sample.id,
    query: sample.query.text,
    rightIds: [...sample.acceptableResultIds],
    wording: sample.wording === "literal" ? "same" : "different",
  }));
}

function syntheticJobs(): DiversityJob[] {
  return [
    {
      id: "synthetic-duplicate-references",
      query: "synthetic duplicate references",
      rightIds: ["synthetic:a", "synthetic:a", "synthetic:b"],
      wording: "same",
      synthetic: true,
      note: "Duplicate acceptable and returned references count once.",
    },
    {
      id: "synthetic-tied-results",
      query: "synthetic tied results",
      rightIds: ["synthetic:a", "synthetic:b"],
      wording: "different",
      synthetic: true,
      note: "A synthetic score tie returns both acceptable IDs in a stable order.",
    },
    {
      id: "synthetic-short-list",
      query: "synthetic short list",
      rightIds: ["synthetic:a", "synthetic:b", "synthetic:c"],
      wording: "same",
      synthetic: true,
      note: "Both methods return fewer than five results.",
    },
    {
      id: "synthetic-rank-six",
      query: "synthetic rank six",
      rightIds: ["synthetic:right", "synthetic:other"],
      wording: "different",
      synthetic: true,
      note: "An acceptable answer at rank six is outside the top-five window.",
    },
  ];
}

export async function buildSearchAnswerDiversityReport(): Promise<DiversityReport> {
  const jobs = [...sampleJobs(), ...syntheticJobs()];
  const corpus = structuredClone(fixture.SYNTHETIC_INDEX_ENTRIES);
  const plainCorpus: DiversitySearch = async (query) => {
    const words = new Set(
      query
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean),
    );
    const scored = corpus.flatMap((entry) => {
      const text = `${entry.name} ${entry.description ?? ""}`.toLowerCase();
      const entryWords = new Set(text.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
      const score = [...words].filter((word) => entryWords.has(word)).length;
      return score === 0 ? [] : [{ entry, score }];
    });
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.entry.id < b.entry.id) return -1;
      if (a.entry.id > b.entry.id) return 1;
      return 0;
    });
    const top = scored.slice(0, MAX_RESULTS);
    return {
      ids: top.map(({ entry }) => entry.id),
      text: top
        .map(({ entry }) => {
          const description = entry.description?.replace(/[\r\n]/g, " ").trim();
          const name = entry.name.replace(/[\r\n]/g, " ").trim();
          return description ? `${name}: ${description}` : name;
        })
        .join("\n"),
    };
  };
  const local: DiversitySearch = async (query) => {
    const session = startLocalQuery(
      { all: () => structuredClone(corpus) },
      { text: query, limit: MAX_RESULTS },
    );
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };
  const synthetic: Record<string, { index: string[]; plain: string[] }> = {
    "synthetic duplicate references": {
      index: ["synthetic:a", "synthetic:a", "noise", "synthetic:b"],
      plain: ["noise", "synthetic:b", "synthetic:b"],
    },
    "synthetic tied results": {
      index: ["synthetic:a", "synthetic:b", "noise-1", "noise-2", "noise-3"],
      plain: ["synthetic:b", "synthetic:a", "noise-1", "noise-2", "noise-3"],
    },
    "synthetic short list": {
      index: ["noise", "synthetic:b"],
      plain: ["synthetic:a"],
    },
    "synthetic rank six": {
      index: ["n1", "n2", "n3", "n4", "n5", "synthetic:right"],
      plain: ["synthetic:other"],
    },
  };
  const syntheticAnswer =
    (side: "index" | "plain", fallback: DiversitySearch): DiversitySearch =>
    async (query) => {
      const ids = synthetic[query]?.[side];
      return ids === undefined
        ? fallback(query)
        : { ids, text: ids.map((id) => `${id}: synthetic result`).join("\n") };
    };
  return compareSearchAnswerDiversity(
    jobs,
    syntheticAnswer("index", local),
    syntheticAnswer("plain", plainCorpus),
  );
}

function cell(text: string): string {
  return text.replaceAll("|", "\\|").replace(/[\r\n]/g, " ");
}

function list(values: readonly string[]): string {
  return values.length === 0 ? "—" : values.map(cell).join(", ");
}

export function searchAnswerDiversityMarkdown(report: DiversityReport): string {
  const lines = [
    "# Search answer diversity",
    "",
    "Held pending #186 and #83. Deterministic offline comparison on the existing sample jobs and explicitly marked synthetic controls; hit and token metrics use the existing definitions. No ranking or shared research documents are changed, and this is not a live quality estimate.",
    "",
    "| Job | Evidence | Index matched alternatives | Index missed alternatives | Index earliest rank | Index hit | Index tokens | Plain matched alternatives | Plain missed alternatives | Plain earliest rank | Plain hit | Plain tokens | Both hit, only one has another choice | Worse |",
    "| --- | --- | --- | --- | ---: | --- | ---: | --- | --- | ---: | --- | ---: | --- | --- |",
  ];
  for (const job of report.jobs) {
    const evidence = job.synthetic
      ? `synthetic: ${job.note ?? "control"}`
      : "sample";
    lines.push(
      `| ${cell(job.id)} | ${cell(evidence)} | ${list(job.index.matchedAlternatives)} | ${list(job.index.missedAlternatives)} | ${job.index.earliestCorrectRank ?? "—"} | ${job.index.hit ? "yes" : "no"} | ${job.index.tokens} | ${list(job.plain.matchedAlternatives)} | ${list(job.plain.missedAlternatives)} | ${job.plain.earliestCorrectRank ?? "—"} | ${job.plain.hit ? "yes" : "no"} | ${job.plain.tokens} | ${job.bothHitOnlyOneHasExtraChoice ? "yes" : "no"} | ${job.worse ? "yes" : "no"} |`,
    );
  }
  lines.push(
    "",
    "## Reconciled totals",
    "",
    "| Group | Jobs | Index hits | Plain hits | Index tokens | Plain tokens |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    `| Sample jobs | ${report.totals.jobs} | ${report.totals.indexHits} | ${report.totals.plainHits} | ${report.totals.indexTokens} | ${report.totals.plainTokens} |`,
    `| Synthetic controls | ${report.syntheticTotals.jobs} | ${report.syntheticTotals.indexHits} | ${report.syntheticTotals.plainHits} | ${report.syntheticTotals.indexTokens} | ${report.syntheticTotals.plainTokens} |`,
    "",
    "## Both-hit jobs with only one extra choice",
    "",
    `Sample jobs: ${report.bothHitOnlyOneHasExtraChoice}.`,
    `Synthetic controls: ${report.syntheticBothHitOnlyOneHasExtraChoice}.`,
    "",
  );
  return `${lines.join("\n")}\n`;
}
