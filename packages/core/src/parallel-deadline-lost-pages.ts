import type { SkippedSource } from "./parallel-search.ts";
import type {
  SourcePageContinuationResult,
  SourcePageProgress,
  SourcePageState,
} from "./source-page-continuation.ts";

export type LostSourcePage = {
  readonly source: string;
  readonly reason: SkippedSource["reason"];
  readonly lastSuccessfulPage: number | null;
  readonly availableRows: number;
  readonly moreAdvertised: boolean;
  readonly answered: boolean;
};

export type ContinuedSourcePage = {
  readonly source: string;
  readonly page: number;
  readonly availableRows: number;
  readonly more: true;
};

export type CompletedSourcePage = {
  readonly source: string;
  readonly page: number;
  readonly availableRows: number;
};

export type LostSourcePagesReport = {
  readonly skipped: readonly LostSourcePage[];
  readonly successfulPeers: readonly ContinuedSourcePage[];
  readonly completedSources: readonly CompletedSourcePage[];
};

/** Compare the prior successful pages with the settled result of one continuation. */
export function compareLostSourcePages<R>(
  previous: SourcePageState<R>,
  next: SourcePageContinuationResult<R>,
  lastSuccessfulMoreBySource?: Readonly<Record<string, boolean>>,
): LostSourcePagesReport {
  const previousBySource = new Map<string, SourcePageProgress<R>>();
  for (const progress of previous.progress) {
    if (previousBySource.has(progress.source)) {
      throw new RangeError("Duplicate previous source page progress.");
    }
    previousBySource.set(progress.source, progress);
  }

  const nextBySource = new Map<string, SourcePageProgress<R>>();
  for (const progress of next.progress) {
    if (nextBySource.has(progress.source)) {
      throw new RangeError("Duplicate next source page progress.");
    }
    nextBySource.set(progress.source, progress);
  }

  const skipped: LostSourcePage[] = [];
  for (const failure of next.skipped) {
    const prior = previousBySource.get(failure.source);
    skipped.push({
      source: failure.source,
      reason: failure.reason,
      lastSuccessfulPage: prior?.page ?? null,
      availableRows: prior?.results.length ?? 0,
      moreAdvertised:
        lastSuccessfulMoreBySource?.[failure.source] ??
        previous.lastSuccessfulMoreBySource?.[failure.source] ??
        prior?.more ??
        false,
      answered: prior !== undefined,
    });
  }
  skipped.sort((left, right) =>
    left.source < right.source ? -1 : left.source > right.source ? 1 : 0,
  );

  const successfulPeers: ContinuedSourcePage[] = [];
  const completedSources: CompletedSourcePage[] = [];
  for (const progress of next.progress) {
    if (next.skipped.some(({ source }) => source === progress.source)) continue;
    if (progress.more) {
      successfulPeers.push({
        source: progress.source,
        page: progress.page,
        availableRows: progress.results.length,
        more: true,
      });
    } else {
      completedSources.push({
        source: progress.source,
        page: progress.page,
        availableRows: progress.results.length,
      });
    }
  }

  return { skipped, successfulPeers, completedSources };
}
