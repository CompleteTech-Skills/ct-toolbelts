import {
  compareSearches,
  type Comparison,
  type JobResult,
  type SampleJob,
  type SearchUnderTest,
} from "../../../experiments/index-comparison.ts";

type MethodResult = JobResult["index"];
type OmissionResult = MethodResult & {
  hitChange: "lost" | "gained" | "unchanged";
  /** Estimated response tokens minus the intact query's estimate. */
  tokenDelta: number;
};

export type WordOmission = {
  /** One-based word occurrence in the original query, including repeats. */
  position: number;
  word: string;
  query: string;
  index: OmissionResult;
  plain: OmissionResult;
  worse: boolean;
};

type MethodTotals = {
  hits: number;
  hitsLost: number;
  hitsGained: number;
  tokens: number;
  /** Sum of paired differences, counting the original once per variant. */
  tokenDelta: number;
};

export type WordOmissionReport = {
  jobs: (SampleJob & { original: JobResult; variants: WordOmission[] })[];
  skippedJobIds: string[];
  originalTotals: Comparison["totals"];
  variantTotals: { variants: number; index: MethodTotals; plain: MethodTotals };
};

function emptyTotals(): MethodTotals {
  return { hits: 0, hitsLost: 0, hitsGained: 0, tokens: 0, tokenDelta: 0 };
}

function recordChange(
  original: MethodResult,
  variant: MethodResult,
  totals: MethodTotals,
): OmissionResult {
  const tokenDelta = variant.tokens - original.tokens;
  let hitChange: OmissionResult["hitChange"] = "unchanged";
  if (original.hit && !variant.hit) {
    hitChange = "lost";
    totals.hitsLost++;
  } else if (!original.hit && variant.hit) {
    hitChange = "gained";
    totals.hitsGained++;
  }
  if (variant.hit) totals.hits++;
  totals.tokens += variant.tokens;
  totals.tokenDelta += tokenDelta;
  return { ...variant, hitChange, tokenDelta };
}

/**
 * Offline sensitivity check, held pending #186 and #83. Each shorter query
 * inherits the job's labels for scoring only. Its meaning may have changed.
 */
export async function compareSearchWordOmissions(
  jobs: readonly SampleJob[],
  index: SearchUnderTest,
  plain: SearchUnderTest,
): Promise<WordOmissionReport> {
  const skippedJobIds: string[] = [];
  const samples: SampleJob[] = [];
  for (const job of jobs) {
    if (!/[\p{L}\p{N}]/u.test(job.query)) {
      skippedJobIds.push(job.id);
      continue;
    }
    samples.push({ ...job, rightIds: [...job.rightIds] });
  }

  const report: WordOmissionReport = {
    jobs: [],
    skippedJobIds,
    originalTotals: {
      jobs: 0,
      indexHits: 0,
      plainHits: 0,
      indexTokens: 0,
      plainTokens: 0,
    },
    variantTotals: { variants: 0, index: emptyTotals(), plain: emptyTotals() },
  };
  if (samples.length === 0) return report;

  const baseline = await compareSearches(samples, index, plain);
  report.originalTotals = baseline.totals;
  const totals = report.variantTotals;
  for (const [i, sample] of samples.entries()) {
    const original = baseline.jobs[i];
    const variants: WordOmission[] = [];
    report.jobs.push({ ...sample, original, variants });

    // Keep combining marks with their letters. Drop only the selected span,
    // leaving punctuation and the case of the remaining words intact.
    const words = [
      ...sample.query.matchAll(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu),
    ];
    if (words.length < 2) continue;
    for (const [offset, match] of words.entries()) {
      const word = match[0];
      const before = sample.query.slice(0, match.index);
      const after = sample.query.slice(match.index + word.length);
      const query = (
        before + (/\s$/u.test(before) ? after.trimStart() : after)
      ).trim();

      const {
        jobs: [result],
      } = await compareSearches([{ ...sample, query }], index, plain);
      variants.push({
        position: offset + 1,
        word,
        query,
        index: recordChange(original.index, result.index, totals.index),
        plain: recordChange(original.plain, result.plain, totals.plain),
        worse: result.worse,
      });
      totals.variants++;
    }
  }
  return report;
}
