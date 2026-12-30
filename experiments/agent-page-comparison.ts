import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import type { IndexEntry } from "../packages/core/src/index-entry.ts";
import type { IndexFilters } from "../packages/core/src/index-search.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import type { LocalIndex } from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  compareSearches,
  comparisonMarkdown,
  plainTextSearch,
  type Comparison,
  type SampleJob,
  type SearchAnswer,
  type SearchUnderTest,
} from "./index-comparison.ts";

export const AGENT_PAGE_LIMIT = 5;

export type AgentPageJobObservation = {
  id: string;
  wording: "same" | "different";
  agentHit: boolean;
  localHit: boolean;
  plainHit: boolean;
  agentTokens: number;
  localTokens: number;
  plainTokens: number;
  presentationTokens: number;
  hasMore: boolean;
  visibleCount: number;
  totalMatches: number;
  hiddenTotal: number;
  agentWorse: boolean;
  localWorse: boolean;
  flippedToWorse: boolean;
};

export type AgentPageComparison = {
  agentComparison: Comparison;
  localComparison: Comparison;
  observations: AgentPageJobObservation[];
  totals: {
    jobs: number;
    agentHits: number;
    localHits: number;
    plainHits: number;
    agentTokens: number;
    localTokens: number;
    plainTokens: number;
    presentationTokens: number;
    continuationHintJobs: number;
    hiddenNoticeJobs: number;
    flippedToWorseJobs: number;
  };
};

type PageMeta = {
  hasMore: boolean;
  visibleCount: number;
  totalMatches: number;
  hiddenTotal: number;
};

function makeLocalIndex(
  entries: readonly IndexEntry[],
): Pick<LocalIndex, "all"> {
  return {
    all(): IndexEntry[] {
      return entries.map((entry) => structuredClone(entry));
    },
  };
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

/**
 * Search adapter returning the rendered first page from `startAgentQuery`
 * (capped at five results).
 *
 * `ids` contains only `firstPage.refs` (visible result references on the page),
 * excluding hidden filter matches and any sixth or later match. `text` is the
 * full rendered page text including references, match explanations,
 * continuation hints, and any filter notices.
 */
export function agentPageSearch(
  index: Pick<LocalIndex, "all">,
  options?: {
    filters?: IndexFilters;
    onPage?: (query: string, meta: PageMeta) => void;
  },
): SearchUnderTest {
  return async (query: string): Promise<SearchAnswer> => {
    const session = startAgentQuery(index, {
      text: query,
      limit: AGENT_PAGE_LIMIT,
      ...(options?.filters !== undefined ? { filters: options.filters } : {}),
    });
    const page = session.firstPage;
    options?.onPage?.(query, {
      hasMore: page.hasMore,
      visibleCount: page.refs.length,
      totalMatches: page.total,
      hiddenTotal: page.hiddenTotal,
    });
    return {
      ids: page.refs.slice(0, AGENT_PAGE_LIMIT),
      text: page.text,
    };
  };
}

/**
 * Search adapter returning the compact hit lines from `startLocalQuery`
 * (capped at five results), matching the baseline sample comparison.
 */
export function localQuerySearch(
  index: Pick<LocalIndex, "all">,
  options?: { filters?: IndexFilters },
): SearchUnderTest {
  return async (query: string): Promise<SearchAnswer> => {
    const session = startLocalQuery(index, {
      text: query,
      limit: AGENT_PAGE_LIMIT,
      ...(options?.filters !== undefined ? { filters: options.filters } : {}),
    });
    const hits = session.result.hits.slice(0, AGENT_PAGE_LIMIT);
    return {
      ids: hits.map((hit) => hit.id),
      text: hits.map((hit) => hit.line).join("\n"),
    };
  };
}

/**
 * Run the offline comparison using the existing `compareSearches` function for
 * both `startAgentQuery` (rendered first page) and `startLocalQuery` (compact
 * hit lines) against `plainTextSearch` on the same jobs and corpus.
 */
export async function runAgentPageComparison(
  jobs: readonly SampleJob[],
  entries: readonly IndexEntry[],
  options?: { filters?: IndexFilters },
): Promise<AgentPageComparison> {
  const agentIndex = makeLocalIndex(entries);
  const localIndex = makeLocalIndex(entries);
  const plainEntries = entries.map((entry) => structuredClone(entry));
  const plain = plainTextSearch(plainEntries);

  const pageMetaByJob = new Map<string, PageMeta>();
  const jobIdQueue = jobs.map((job) => job.id);
  let callIndex = 0;

  const agent = agentPageSearch(agentIndex, {
    filters: options?.filters,
    onPage(_query, meta) {
      const id = jobIdQueue[callIndex];
      callIndex += 1;
      if (id !== undefined) {
        pageMetaByJob.set(id, meta);
      }
    },
  });
  const local = localQuerySearch(localIndex, { filters: options?.filters });

  const agentComparison = await compareSearches(jobs, agent, plain);
  const localComparison = await compareSearches(jobs, local, plain);

  const observations: AgentPageJobObservation[] = [];
  let presentationTokensTotal = 0;
  let continuationHintJobs = 0;
  let hiddenNoticeJobs = 0;
  let flippedToWorseJobs = 0;

  for (let i = 0; i < agentComparison.jobs.length; i += 1) {
    const agentJob = agentComparison.jobs[i]!;
    const localJob = localComparison.jobs[i]!;
    const meta = pageMetaByJob.get(agentJob.id) ?? {
      hasMore: false,
      visibleCount: 0,
      totalMatches: 0,
      hiddenTotal: 0,
    };

    const presentationTokens = agentJob.index.tokens - localJob.index.tokens;
    const flippedToWorse = agentJob.worse && !localJob.worse;

    presentationTokensTotal += presentationTokens;
    if (meta.hasMore) continuationHintJobs += 1;
    if (meta.hiddenTotal > 0) hiddenNoticeJobs += 1;
    if (flippedToWorse) flippedToWorseJobs += 1;

    observations.push({
      id: agentJob.id,
      wording: agentJob.wording,
      agentHit: agentJob.index.hit,
      localHit: localJob.index.hit,
      plainHit: agentJob.plain.hit,
      agentTokens: agentJob.index.tokens,
      localTokens: localJob.index.tokens,
      plainTokens: agentJob.plain.tokens,
      presentationTokens,
      hasMore: meta.hasMore,
      visibleCount: meta.visibleCount,
      totalMatches: meta.totalMatches,
      hiddenTotal: meta.hiddenTotal,
      agentWorse: agentJob.worse,
      localWorse: localJob.worse,
      flippedToWorse,
    });
  }

  return {
    agentComparison,
    localComparison,
    observations,
    totals: {
      jobs: agentComparison.totals.jobs,
      agentHits: agentComparison.totals.indexHits,
      localHits: localComparison.totals.indexHits,
      plainHits: agentComparison.totals.plainHits,
      agentTokens: agentComparison.totals.indexTokens,
      localTokens: localComparison.totals.indexTokens,
      plainTokens: agentComparison.totals.plainTokens,
      presentationTokens: presentationTokensTotal,
      continuationHintJobs,
      hiddenNoticeJobs,
      flippedToWorseJobs,
    },
  };
}

/**
 * Helper to compute the estimated token count of an agent query page text
 * using the repository's shared `estimateItemSize` estimator.
 */
export function estimatePageTokens(text: string): number {
  return estimateItemSize(text);
}

/**
 * Render the markdown report sections for an `AgentPageComparison`, including
 * the exact `comparisonMarkdown` table from `index-comparison.ts` and a
 * breakdown of extra presentation cost versus `startLocalQuery`.
 */
export function agentPageComparisonMarkdown(
  result: AgentPageComparison,
): string {
  const base = comparisonMarkdown(result.agentComparison).trimEnd();
  const lines: string[] = [
    base,
    "",
    "## Presentation cost vs startLocalQuery (estimated tokens)",
    "",
    "All token figures are estimates computed by `estimateItemSize` (one token per four Unicode code points rounded up), not tokenizer measurements.",
    "",
    "| Job | Wording | Agent page tokens (est.) | Local line tokens (est.) | Extra presentation (est.) | Plain tokens (est.) | Visible/Total | More hint | Worse flipped |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const row of result.observations) {
    const delta =
      row.presentationTokens >= 0
        ? `+${row.presentationTokens}`
        : String(row.presentationTokens);
    lines.push(
      `| ${escapeCell(row.id)} | ${row.wording} | ${row.agentTokens} | ${row.localTokens} | ${delta} | ${row.plainTokens} | ${row.visibleCount}/${row.totalMatches} | ${row.hasMore ? "yes" : "no"} | ${row.flippedToWorse ? "yes" : "no"} |`,
    );
  }

  const totalDelta =
    result.totals.presentationTokens >= 0
      ? `+${result.totals.presentationTokens}`
      : String(result.totals.presentationTokens);

  lines.push(
    "",
    `- Total estimated tokens: \`startAgentQuery\` page ${result.totals.agentTokens}, \`startLocalQuery\` lines ${result.totals.localTokens} (${totalDelta} extra presentation), \`plainTextSearch\` ${result.totals.plainTokens}.`,
    `- Jobs with a continuation hint (\`more available; next offset 5\`): ${result.totals.continuationHintJobs} of ${result.totals.jobs}.`,
    `- Jobs with a hidden-match notice: ${result.totals.hiddenNoticeJobs} of ${result.totals.jobs}.`,
    `- Jobs where extra presentation text flipped \`worse\` from \`no\` to \`yes\`: ${result.totals.flippedToWorseJobs} of ${result.totals.jobs}.`,
  );

  return `${lines.join("\n")}\n`;
}
