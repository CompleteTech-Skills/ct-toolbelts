import type { IndexEntry } from "../packages/core/src/index-entry.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

export type SampleJob = {
  id: string;
  query: string;
  rightIds: readonly string[];
  wording: "same" | "different";
};

export type SearchAnswer = { ids: readonly string[]; text: string };

export type SearchUnderTest = (query: string) => Promise<SearchAnswer>;

export type JobResult = {
  id: string;
  wording: "same" | "different";
  index: { hit: boolean; tokens: number };
  plain: { hit: boolean; tokens: number };
  worse: boolean;
};

export type Comparison = {
  jobs: JobResult[];
  totals: {
    jobs: number;
    indexHits: number;
    plainHits: number;
    indexTokens: number;
    plainTokens: number;
  };
};

type IndexedPlainEntry = {
  id: string;
  line: string;
  words: Set<string>;
};

const MAX_RESULTS = 5;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

function singleLine(text: string): string {
  return text.replace(/\r?\n|\r/g, " ").trim();
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function plainTextSearch(
  entries: readonly IndexEntry[],
): SearchUnderTest {
  const indexed: IndexedPlainEntry[] = entries.map((entry) => {
    const name = singleLine(entry.name);
    const description =
      entry.description !== undefined ? singleLine(entry.description) : "";
    const text =
      description.length > 0
        ? `${entry.name} ${entry.description}`
        : entry.name;
    const line = description.length > 0 ? `${name}: ${description}` : name;
    return {
      id: entry.id,
      line,
      words: new Set(tokenize(text)),
    };
  });

  return async (query: string): Promise<SearchAnswer> => {
    const queryWords = new Set(tokenize(query));
    if (queryWords.size === 0) {
      return { ids: [], text: "" };
    }

    const scored: { entry: IndexedPlainEntry; score: number }[] = [];
    for (const entry of indexed) {
      let score = 0;
      for (const word of queryWords) {
        if (entry.words.has(word)) {
          score += 1;
        }
      }
      if (score > 0) {
        scored.push({ entry, score });
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return compareIds(a.entry.id, b.entry.id);
    });

    const top = scored.slice(0, MAX_RESULTS);
    return {
      ids: top.map((item) => item.entry.id),
      text: top.map((item) => item.entry.line).join("\n"),
    };
  };
}

function validateJobs(jobs: readonly SampleJob[]): void {
  if (jobs.length === 0) {
    throw new Error("jobs must not be empty");
  }
  const seenIds = new Set<string>();
  for (const job of jobs) {
    if (job.id.trim().length === 0) {
      throw new Error("job id must not be blank");
    }
    if (seenIds.has(job.id)) {
      throw new Error(`repeated job id: ${job.id}`);
    }
    seenIds.add(job.id);

    if (job.query.trim().length === 0) {
      throw new Error(`blank query for job: ${job.id}`);
    }
    if (job.rightIds.length === 0) {
      throw new Error(`empty rightIds for job: ${job.id}`);
    }
    if (job.wording !== "same" && job.wording !== "different") {
      throw new Error(`invalid wording for job: ${job.id}`);
    }
  }
}

export async function compareSearches(
  jobs: readonly SampleJob[],
  index: SearchUnderTest,
  plain: SearchUnderTest,
): Promise<Comparison> {
  validateJobs(jobs);

  const results: JobResult[] = [];
  let indexHits = 0;
  let plainHits = 0;
  let indexTokens = 0;
  let plainTokens = 0;

  for (const job of jobs) {
    const indexAnswer = await index(job.query);
    const plainAnswer = await plain(job.query);

    const rightIdSet = new Set(job.rightIds);
    const indexHit = indexAnswer.ids
      .slice(0, MAX_RESULTS)
      .some((id) => rightIdSet.has(id));
    const plainHit = plainAnswer.ids
      .slice(0, MAX_RESULTS)
      .some((id) => rightIdSet.has(id));
    const jobIndexTokens = estimateItemSize(indexAnswer.text);
    const jobPlainTokens = estimateItemSize(plainAnswer.text);

    const worse =
      (plainHit && !indexHit) ||
      (plainHit === indexHit && jobIndexTokens > jobPlainTokens);

    if (indexHit) indexHits += 1;
    if (plainHit) plainHits += 1;
    indexTokens += jobIndexTokens;
    plainTokens += jobPlainTokens;

    results.push({
      id: job.id,
      wording: job.wording,
      index: { hit: indexHit, tokens: jobIndexTokens },
      plain: { hit: plainHit, tokens: jobPlainTokens },
      worse,
    });
  }

  return {
    jobs: results,
    totals: {
      jobs: results.length,
      indexHits,
      plainHits,
      indexTokens,
      plainTokens,
    },
  };
}

function summarize(jobs: readonly JobResult[]): {
  jobs: number;
  indexHits: number;
  plainHits: number;
  indexTokens: number;
  plainTokens: number;
} {
  let indexHits = 0;
  let plainHits = 0;
  let indexTokens = 0;
  let plainTokens = 0;
  for (const job of jobs) {
    if (job.index.hit) indexHits += 1;
    if (job.plain.hit) plainHits += 1;
    indexTokens += job.index.tokens;
    plainTokens += job.plain.tokens;
  }
  return {
    jobs: jobs.length,
    indexHits,
    plainHits,
    indexTokens,
    plainTokens,
  };
}

export function comparisonMarkdown(c: Comparison): string {
  const lines: string[] = [
    "# Index comparison",
    "",
    "| Job | Wording | Index hit | Index tokens | Plain hit | Plain tokens | Worse |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const job of c.jobs) {
    lines.push(
      `| ${escapeCell(job.id)} | ${job.wording} | ${job.index.hit ? "yes" : "no"} | ${job.index.tokens} | ${job.plain.hit ? "yes" : "no"} | ${job.plain.tokens} | ${job.worse ? "yes" : "no"} |`,
    );
  }

  const sameTotals = summarize(c.jobs.filter((job) => job.wording === "same"));
  const differentTotals = summarize(
    c.jobs.filter((job) => job.wording === "different"),
  );

  lines.push(
    "",
    "## Totals by wording",
    "",
    "| Wording | Jobs | Index hits | Plain hits | Index tokens | Plain tokens |",
    "| --- | --- | --- | --- | --- | --- |",
    `| same | ${sameTotals.jobs} | ${sameTotals.indexHits} | ${sameTotals.plainHits} | ${sameTotals.indexTokens} | ${sameTotals.plainTokens} |`,
    `| different | ${differentTotals.jobs} | ${differentTotals.indexHits} | ${differentTotals.plainHits} | ${differentTotals.indexTokens} | ${differentTotals.plainTokens} |`,
    `| all | ${c.totals.jobs} | ${c.totals.indexHits} | ${c.totals.plainHits} | ${c.totals.indexTokens} | ${c.totals.plainTokens} |`,
    "",
    "## Where the index did worse",
    "",
  );

  const worseJobs = c.jobs.filter((job) => job.worse);
  if (worseJobs.length === 0) {
    lines.push("None");
  } else {
    for (const job of worseJobs) {
      const reason =
        job.plain.hit && !job.index.hit
          ? "plain hit, index missed"
          : `same hit result (${job.index.hit ? "hit" : "miss"}), more tokens (${job.index.tokens} > ${job.plain.tokens})`;
      lines.push(`- ${escapeCell(job.id)} (${job.wording}): ${reason}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
