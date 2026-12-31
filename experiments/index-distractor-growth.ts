import type { IndexEntry } from "../packages/core/src/index-entry.ts";
import { createRequire } from "node:module";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  compareSearches,
  plainTextSearch,
  type SampleJob,
} from "./index-comparison.ts";

type SearchSample = {
  id: string;
  expectedIntent: string;
  query: { text: string };
  acceptableResultIds: string[];
  wording: string;
};
const fixture = createRequire(import.meta.url)(
  "../test/fixtures/search-choice-samples.mjs",
) as {
  SEARCH_CHOICE_SAMPLES: SearchSample[];
  SYNTHETIC_INDEX_ENTRIES: IndexEntry[];
};
const { SEARCH_CHOICE_SAMPLES, SYNTHETIC_INDEX_ENTRIES } = fixture;

export type GrowthStage = {
  id: string;
  label: string;
  distractorKind: "none" | "unrelated" | "similar";
  added: number;
};

export type StageResult = {
  stage: GrowthStage;
  comparison: Awaited<ReturnType<typeof compareSearches>>;
};

export type GrowthResult = {
  jobs: SampleJob[];
  branches: { unrelated: StageResult[]; similar: StageResult[] };
};

const stages: readonly Omit<GrowthStage, "distractorKind">[] = [
  { id: "base", label: "Unchanged corpus", added: 0 },
  { id: "small", label: "20 distractors", added: 20 },
  { id: "medium", label: "60 distractors", added: 60 },
  { id: "large", label: "120 distractors", added: 120 },
];

function sampleJobs(): SampleJob[] {
  return SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  ).map((sample) => ({
    id: sample.id,
    query: sample.query.text,
    rightIds: [...sample.acceptableResultIds],
    wording: sample.wording === "literal" ? "same" : "different",
  }));
}

function distractor(
  query: string,
  kind: "unrelated" | "similar",
  n: number,
): IndexEntry {
  const words = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const relevant =
    kind === "similar"
      ? words.slice(0, Math.max(1, Math.ceil(words.length * 0.65)))
      : ["unrelated", "archive", "example"];
  const label = relevant.join(" ") || "sample task";
  return {
    id: `synthetic:${kind}:${String(n).padStart(3, "0")}`,
    name: `${label} reference ${n}`,
    description:
      kind === "similar"
        ? `Synthetic alternative for ${label}, covering adjacent examples and notes.`
        : `Synthetic catalog entry for unrelated archival examples, batch ${n}.`,
    version: "1.0.0",
    kind: { value: "skill", origin: "stated" },
    tasks: { value: [{ verb: "review", object: label }], origin: "stated" },
    category: { value: "other", origin: "worked-out" },
    useCases: { value: [label], origin: "worked-out" },
    provider: { value: "synthetic-fixture", origin: "stated" },
    sources: {
      value: [`https://example.test/synthetic/${kind}/${n}`],
      origin: "stated",
    },
    sourceTags: [kind, "fixture", `batch-${n}`],
    private: false,
    mayBeSaved: true,
  };
}

function makeCorpus(
  jobs: readonly SampleJob[],
  branch: "unrelated" | "similar",
  count: number,
): IndexEntry[] {
  const corpus = structuredClone(SYNTHETIC_INDEX_ENTRIES) as IndexEntry[];
  for (let n = 0; n < count; n += 1) {
    const job = jobs[n % jobs.length]!;
    corpus.push(distractor(job.query, branch, n));
  }
  return corpus;
}

async function runStage(
  jobs: SampleJob[],
  branch: "unrelated" | "similar",
  stage: Omit<GrowthStage, "distractorKind">,
): Promise<StageResult> {
  const corpus = makeCorpus(jobs, branch, stage.added);
  const index = async (query: string) => {
    const session = startLocalQuery(
      { all: () => corpus },
      { text: query, limit: 5 },
    );
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };
  return {
    stage: { ...stage, distractorKind: stage.added === 0 ? "none" : branch },
    comparison: await compareSearches(jobs, index, plainTextSearch(corpus)),
  };
}

export async function runIndexDistractorGrowth(): Promise<GrowthResult> {
  const jobs = sampleJobs();
  const results: GrowthResult["branches"] = { unrelated: [], similar: [] };
  for (const branch of ["unrelated", "similar"] as const) {
    for (const stage of stages)
      results[branch].push(await runStage(jobs, branch, stage));
  }
  return { jobs, branches: results };
}

export function growthMarkdown(result: GrowthResult): string {
  const lines = [
    "# Index distractor growth",
    "",
    "Held pending #186 and #83. Offline deterministic fixture comparison; each branch starts from the unchanged shared corpus.",
    "",
    "| Branch | Snapshot | Added | Index hits | Plain hits | Index tokens | Plain tokens |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const branch of ["unrelated", "similar"] as const) {
    for (const row of result.branches[branch]) {
      const c = row.comparison;
      lines.push(
        `| ${branch} | ${row.stage.label} | ${row.stage.added} | ${c.totals.indexHits}/${c.totals.jobs} | ${c.totals.plainHits}/${c.totals.jobs} | ${c.totals.indexTokens} | ${c.totals.plainTokens} |`,
      );
    }
  }
  lines.push("", "## First losses and recoveries", "");
  for (const branch of ["unrelated", "similar"] as const) {
    lines.push(`### ${branch}`, "");
    const ids = result.jobs.map((job) => job.id);
    const losses: string[] = [];
    for (const id of ids) {
      const rows = result.branches[branch].map((row) => ({
        stage: row.stage.label,
        hit: row.comparison.jobs.find((job) => job.id === id)!.index.hit,
      }));
      const first = rows.findIndex((row) => !row.hit);
      if (first < 0) continue;
      const recovered = rows.slice(first + 1).find((row) => row.hit);
      losses.push(
        `- ${id}: first lost at ${rows[first]!.stage}${recovered ? `; recovered at ${recovered.stage}` : "; no later recovery"}.`,
      );
    }
    lines.push(...(losses.length ? losses : ["- No jobs lost an index hit."]));
    const earlier = result.jobs.filter((job) => {
      const rows = result.branches[branch].map((row) =>
        row.comparison.jobs.find((item) => item.id === job.id)!,
      );
      return rows.some((row) => !row.index.hit && row.plain.hit);
    });
    lines.push(
      "",
      "Index deteriorated before plain text: " +
        (earlier.length
          ? earlier.map((job) => job.id).join(", ")
          : "none observed") +
        ".",
      "",
    );
  }
  lines.push(
    "Cases include unchanged corpora, literal near matches, paraphrases and jobs with multiple acceptable IDs. IDs and acceptable-answer sets are fixed across every snapshot. Token counts use the existing one-per-four-character estimate and are not tokenizer measurements.",
    "",
  );
  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  process.stdout.write(growthMarkdown(await runIndexDistractorGrowth()));
}

if (
  process.argv[1] &&
  new URL(`file://${process.argv[1]}`).href === import.meta.url
) {
  await main();
}
