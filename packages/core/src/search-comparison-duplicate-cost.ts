import {
  plainTextSearch,
  type SearchAnswer,
  type SearchUnderTest,
} from "../../../experiments/index-comparison.ts";
import { entryFromListing, type IndexEntry } from "./index-entry.ts";
import { searchIndex } from "./index-search.ts";
import { estimateItemSize } from "./item-size.ts";
import { mergeListings, type MergeableListing } from "./merge-listings.ts";

export type DuplicateSiteListing = MergeableListing & {
  /** Ground-truth synthetic origin key, never passed to search ranking. */
  originKey: string;
  description?: string;
  version?: string;
  provider?: string;
  tags?: string[];
  categories?: string[];
};

export type DuplicateCostJob = {
  id: string;
  query: string;
  /** Acceptable original skill origin keys mapped back in both corpora. */
  rightOriginKeys: readonly string[];
  wording: "same" | "different";
  note?: string;
};

export type DuplicateCostSearchFactory = (
  entries: readonly IndexEntry[],
) => SearchUnderTest;

export type DuplicateCostInput = {
  listings: readonly DuplicateSiteListing[];
  jobs: readonly DuplicateCostJob[];
  /** Optional index search factory; defaults to searchIndex with limit 5. */
  indexSearch?: DuplicateCostSearchFactory;
  /** Optional plain search factory; defaults to plainTextSearch. */
  plainSearch?: DuplicateCostSearchFactory;
};

export type SeparateCorpus = {
  entries: IndexEntry[];
  originsByEntryId: Map<string, string[]>;
  originCount: number;
};

export type MergedCorpus = {
  entries: IndexEntry[];
  originsByEntryId: Map<string, string[]>;
  originCount: number;
  multiListingGroups: number;
  multiOriginGroups: number;
};

export type DuplicateCostCorpora = {
  separate: SeparateCorpus;
  merged: MergedCorpus;
};

export type HitChange = "lost" | "gained" | "unchanged";

export type DuplicateCostSide = {
  hit: boolean;
  earliestCorrectRank: number | null;
  resultCount: number;
  distinctOriginsTopFive: number;
  duplicateSlotsTopFive: number;
  topFiveOriginKeys: string[];
  returnedIds: string[];
  tokens: number;
};

export type DuplicateCostMethodComparison = {
  separate: DuplicateCostSide;
  merged: DuplicateCostSide;
  hitChange: HitChange;
  distinctOriginsDelta: number;
  tokenDelta: number;
  consolidationLostRightAnswer: boolean;
  consolidationCostMore: boolean;
};

export type DuplicateCostJobReport = {
  id: string;
  wording: DuplicateCostJob["wording"];
  rightOriginKeys: string[];
  note?: string;
  index: DuplicateCostMethodComparison;
  plain: DuplicateCostMethodComparison;
  indexWorseSeparate: boolean;
  indexWorseMerged: boolean;
};

export type DuplicateCostMethodTotals = {
  separateHits: number;
  mergedHits: number;
  hitsLost: number;
  hitsGained: number;
  separateTokens: number;
  mergedTokens: number;
  tokenDelta: number;
  separateDistinctOriginsTopFive: number;
  mergedDistinctOriginsTopFive: number;
};

export type DuplicateCostGroupTotals = {
  jobs: number;
  index: DuplicateCostMethodTotals;
  plain: DuplicateCostMethodTotals;
  indexWorseSeparate: number;
  indexWorseMerged: number;
};

export type ConsolidationRegression = {
  jobId: string;
  method: "index" | "plain";
  wording: DuplicateCostJob["wording"];
  reason: string;
  separateHit: boolean;
  mergedHit: boolean;
  separateTokens: number;
  mergedTokens: number;
  tokenDelta: number;
};

export type DuplicateCostReport = {
  synthetic: true;
  scopeNote: string;
  corpora: {
    separate: { entries: number; originCount: number };
    merged: {
      entries: number;
      originCount: number;
      multiListingGroups: number;
      multiOriginGroups: number;
    };
  };
  jobs: DuplicateCostJobReport[];
  totals: {
    same: DuplicateCostGroupTotals;
    different: DuplicateCostGroupTotals;
    all: DuplicateCostGroupTotals;
  };
  consolidationRegressions: ConsolidationRegression[];
};

const TOP_FIVE = 5;

const SCOPE_NOTE =
  "Synthetic offline comparison (HOLD pending #186, #83). Measures duplicate site listings against existing merged identities without changing ranking. Token counts use the shared one-per-four-code-point estimate, not tokenizer measurements.";

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareCodeUnits);
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

function validateNonBlank(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-blank string`);
  }
  return value;
}

function validateListings(
  listings: readonly DuplicateSiteListing[],
): DuplicateSiteListing[] {
  if (!Array.isArray(listings)) {
    throw new TypeError("listings must be an array");
  }
  if (listings.length === 0) {
    throw new Error("listings must be a non-empty array");
  }

  const seenSiteUrls = new Set<string>();
  const cloned: DuplicateSiteListing[] = [];

  for (let index = 0; index < listings.length; index += 1) {
    const item = listings[index];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new TypeError(`listings[${index}] must be an object`);
    }
    validateNonBlank(item.source, `listings[${index}].source`);
    validateNonBlank(item.name, `listings[${index}].name`);
    validateNonBlank(item.listingUrl, `listings[${index}].listingUrl`);
    validateNonBlank(item.originKey, `listings[${index}].originKey`);

    const siteUrlKey = JSON.stringify([item.source, item.listingUrl]);
    if (seenSiteUrls.has(siteUrlKey)) {
      throw new Error(
        `duplicate site listing: ${item.source} ${item.listingUrl}`,
      );
    }
    seenSiteUrls.add(siteUrlKey);
    cloned.push(structuredClone(item));
  }

  cloned.sort(
    (a, b) =>
      compareCodeUnits(a.source, b.source) ||
      compareCodeUnits(a.listingUrl, b.listingUrl),
  );
  return cloned;
}

function validateJobs(jobs: readonly DuplicateCostJob[]): DuplicateCostJob[] {
  if (!Array.isArray(jobs)) {
    throw new TypeError("jobs must be an array");
  }
  if (jobs.length === 0) {
    throw new Error("jobs must not be empty");
  }

  const seenIds = new Set<string>();
  const snapshots: DuplicateCostJob[] = [];

  for (const job of jobs) {
    if (job === null || typeof job !== "object" || Array.isArray(job)) {
      throw new TypeError("each job must be an object");
    }
    const id = validateNonBlank(job.id, "job.id");
    if (seenIds.has(id)) {
      throw new Error(`repeated job id: ${id}`);
    }
    seenIds.add(id);

    const query = validateNonBlank(job.query, `query for job ${id}`);
    if (
      !Array.isArray(job.rightOriginKeys) ||
      job.rightOriginKeys.length === 0
    ) {
      throw new Error(`empty rightOriginKeys for job: ${id}`);
    }
    for (const originKey of job.rightOriginKeys) {
      validateNonBlank(originKey, `rightOriginKeys entry for job ${id}`);
    }
    if (job.wording !== "same" && job.wording !== "different") {
      throw new Error(`invalid wording for job: ${id}`);
    }

    snapshots.push({
      id,
      query,
      rightOriginKeys: sortedUnique(job.rightOriginKeys),
      wording: job.wording,
      ...(job.note === undefined ? {} : { note: job.note }),
    });
  }

  return snapshots;
}

function firstDefined(
  values: readonly (string | undefined)[],
): string | undefined {
  return values.find((value) => value !== undefined);
}

function unionStrings(
  lists: readonly (readonly string[] | undefined)[],
): string[] | undefined {
  const combined: string[] = [];
  let sawList = false;
  for (const list of lists) {
    if (list === undefined) continue;
    sawList = true;
    combined.push(...list);
  }
  return sawList ? sortedUnique(combined) : undefined;
}

/**
 * Build two controlled offline corpora from the same synthetic site listings:
 * one keeping each site record separate and one using existing merged identities.
 */
export function buildDuplicateCostCorpora(
  listings: readonly DuplicateSiteListing[],
): DuplicateCostCorpora {
  const normalized = validateListings(listings);
  const allOrigins = new Set(normalized.map((item) => item.originKey));

  const separateEntries: IndexEntry[] = [];
  const separateOrigins = new Map<string, string[]>();
  for (const item of normalized) {
    const entry = entryFromListing(
      {
        name: item.name,
        listingUrl: item.listingUrl,
        sources: [item.source],
        ...(item.description === undefined
          ? {}
          : { description: item.description }),
        ...(item.version === undefined ? {} : { version: item.version }),
        ...(item.provider === undefined ? {} : { provider: item.provider }),
        ...(item.repo === undefined ? {} : { repo: item.repo }),
        ...(item.path === undefined ? {} : { path: item.path }),
        ...(item.tags === undefined ? {} : { tags: [...item.tags] }),
        ...(item.categories === undefined
          ? {}
          : { categories: [...item.categories] }),
      },
      { mayBeSaved: true },
    );
    const separateId = `skill:site:${JSON.stringify([item.source, item.listingUrl])}`;
    const separateEntry: IndexEntry = { ...entry, id: separateId };
    separateEntries.push(separateEntry);
    separateOrigins.set(separateId, [item.originKey]);
  }

  const mergedGroups = mergeListings(normalized);
  const mergedEntries: IndexEntry[] = [];
  const mergedOrigins = new Map<string, string[]>();
  let multiListingGroups = 0;
  let multiOriginGroups = 0;

  for (const group of mergedGroups) {
    if (group.listings.length > 1) multiListingGroups += 1;
    const groupOriginKeys = sortedUnique(
      group.listings.map((item) => item.originKey),
    );
    if (groupOriginKeys.length > 1) multiOriginGroups += 1;

    const description = firstDefined(
      group.listings.map((item) => item.description),
    );
    const version = firstDefined(group.listings.map((item) => item.version));
    const provider = firstDefined(group.listings.map((item) => item.provider));
    const tags = unionStrings(group.listings.map((item) => item.tags));
    const categories = unionStrings(
      group.listings.map((item) => item.categories),
    );

    const entry = entryFromListing(
      {
        name: group.name,
        listingUrl: group.listings[0]!.listingUrl,
        sources: group.foundOn,
        ...(description === undefined ? {} : { description }),
        ...(version === undefined ? {} : { version }),
        ...(provider === undefined ? {} : { provider }),
        ...(group.origin?.repo === undefined
          ? {}
          : { repo: group.origin.repo }),
        ...(group.origin?.path === undefined
          ? {}
          : { path: group.origin.path }),
        ...(tags === undefined ? {} : { tags }),
        ...(categories === undefined ? {} : { categories }),
      },
      { mayBeSaved: true },
    );
    const mergedEntry: IndexEntry = { ...entry, id: group.id };
    mergedEntries.push(mergedEntry);
    mergedOrigins.set(group.id, groupOriginKeys);
  }

  return {
    separate: {
      entries: separateEntries,
      originsByEntryId: separateOrigins,
      originCount: allOrigins.size,
    },
    merged: {
      entries: mergedEntries,
      originsByEntryId: mergedOrigins,
      originCount: allOrigins.size,
      multiListingGroups,
      multiOriginGroups,
    },
  };
}

function defaultIndexSearch(entries: readonly IndexEntry[]): SearchUnderTest {
  return async (query: string): Promise<SearchAnswer> => {
    const result = searchIndex(entries, { text: query, limit: TOP_FIVE });
    return {
      ids: result.hits.map((hit) => hit.id),
      text: result.hits.map((hit) => hit.line).join("\n"),
    };
  };
}

function measureSide(
  answer: SearchAnswer,
  originsByEntryId: ReadonlyMap<string, readonly string[]>,
  rightOrigins: ReadonlySet<string>,
): DuplicateCostSide {
  const topIds = answer.ids.slice(0, TOP_FIVE);
  const topOriginSet = new Set<string>();
  let earliestCorrectRank: number | null = null;

  for (let index = 0; index < topIds.length; index += 1) {
    const entryId = topIds[index]!;
    const originKeys = originsByEntryId.get(entryId) ?? [];
    for (const originKey of originKeys) {
      topOriginSet.add(originKey);
      if (earliestCorrectRank === null && rightOrigins.has(originKey)) {
        earliestCorrectRank = index + 1;
      }
    }
  }

  const distinctOriginsTopFive = topOriginSet.size;
  return {
    hit: earliestCorrectRank !== null,
    earliestCorrectRank,
    resultCount: topIds.length,
    distinctOriginsTopFive,
    duplicateSlotsTopFive: Math.max(0, topIds.length - distinctOriginsTopFive),
    topFiveOriginKeys: [...topOriginSet].sort(compareCodeUnits),
    returnedIds: [...topIds],
    tokens: estimateItemSize(answer.text),
  };
}

function compareMethod(
  separate: DuplicateCostSide,
  merged: DuplicateCostSide,
): DuplicateCostMethodComparison {
  const hitChange: HitChange =
    separate.hit && !merged.hit
      ? "lost"
      : !separate.hit && merged.hit
        ? "gained"
        : "unchanged";
  return {
    separate,
    merged,
    hitChange,
    distinctOriginsDelta:
      merged.distinctOriginsTopFive - separate.distinctOriginsTopFive,
    tokenDelta: merged.tokens - separate.tokens,
    consolidationLostRightAnswer: hitChange === "lost",
    consolidationCostMore: merged.tokens > separate.tokens,
  };
}

function isIndexWorse(
  indexSide: DuplicateCostSide,
  plainSide: DuplicateCostSide,
): boolean {
  return (
    (plainSide.hit && !indexSide.hit) ||
    (plainSide.hit === indexSide.hit && indexSide.tokens > plainSide.tokens)
  );
}

function summarizeMethod(
  items: readonly DuplicateCostMethodComparison[],
): DuplicateCostMethodTotals {
  let separateHits = 0;
  let mergedHits = 0;
  let hitsLost = 0;
  let hitsGained = 0;
  let separateTokens = 0;
  let mergedTokens = 0;
  let separateDistinctOriginsTopFive = 0;
  let mergedDistinctOriginsTopFive = 0;

  for (const item of items) {
    if (item.separate.hit) separateHits += 1;
    if (item.merged.hit) mergedHits += 1;
    if (item.hitChange === "lost") hitsLost += 1;
    if (item.hitChange === "gained") hitsGained += 1;
    separateTokens += item.separate.tokens;
    mergedTokens += item.merged.tokens;
    separateDistinctOriginsTopFive += item.separate.distinctOriginsTopFive;
    mergedDistinctOriginsTopFive += item.merged.distinctOriginsTopFive;
  }

  return {
    separateHits,
    mergedHits,
    hitsLost,
    hitsGained,
    separateTokens,
    mergedTokens,
    tokenDelta: mergedTokens - separateTokens,
    separateDistinctOriginsTopFive,
    mergedDistinctOriginsTopFive,
  };
}

function summarizeGroup(
  jobs: readonly DuplicateCostJobReport[],
): DuplicateCostGroupTotals {
  return {
    jobs: jobs.length,
    index: summarizeMethod(jobs.map((job) => job.index)),
    plain: summarizeMethod(jobs.map((job) => job.plain)),
    indexWorseSeparate: jobs.filter((job) => job.indexWorseSeparate).length,
    indexWorseMerged: jobs.filter((job) => job.indexWorseMerged).length,
  };
}

function regressionReason(comparison: DuplicateCostMethodComparison): string {
  const parts: string[] = [];
  if (comparison.consolidationLostRightAnswer) {
    parts.push("lost right answer");
  }
  if (comparison.consolidationCostMore) {
    parts.push(
      `more tokens (${comparison.merged.tokens} > ${comparison.separate.tokens})`,
    );
  }
  return parts.join("; ");
}

/**
 * Compare separate site listings against existing merged identities on the same
 * sample jobs using the existing offline index and plain text search.
 */
export async function compareDuplicateSiteCost(
  input: DuplicateCostInput,
): Promise<DuplicateCostReport> {
  const corpora = buildDuplicateCostCorpora(input.listings);
  const jobs = validateJobs(input.jobs);

  const indexFactory = input.indexSearch ?? defaultIndexSearch;
  const plainFactory = input.plainSearch ?? plainTextSearch;

  const indexSeparate = indexFactory(corpora.separate.entries);
  const indexMerged = indexFactory(corpora.merged.entries);
  const plainSeparate = plainFactory(corpora.separate.entries);
  const plainMerged = plainFactory(corpora.merged.entries);

  const jobReports: DuplicateCostJobReport[] = [];
  const regressions: ConsolidationRegression[] = [];

  for (const job of jobs) {
    const rightOrigins = new Set(job.rightOriginKeys);
    const indexSepSide = measureSide(
      await indexSeparate(job.query),
      corpora.separate.originsByEntryId,
      rightOrigins,
    );
    const indexMerSide = measureSide(
      await indexMerged(job.query),
      corpora.merged.originsByEntryId,
      rightOrigins,
    );
    const plainSepSide = measureSide(
      await plainSeparate(job.query),
      corpora.separate.originsByEntryId,
      rightOrigins,
    );
    const plainMerSide = measureSide(
      await plainMerged(job.query),
      corpora.merged.originsByEntryId,
      rightOrigins,
    );

    const index = compareMethod(indexSepSide, indexMerSide);
    const plain = compareMethod(plainSepSide, plainMerSide);

    jobReports.push({
      id: job.id,
      wording: job.wording,
      rightOriginKeys: [...job.rightOriginKeys],
      ...(job.note === undefined ? {} : { note: job.note }),
      index,
      plain,
      indexWorseSeparate: isIndexWorse(indexSepSide, plainSepSide),
      indexWorseMerged: isIndexWorse(indexMerSide, plainMerSide),
    });

    for (const [method, comparison] of [
      ["index", index],
      ["plain", plain],
    ] as const) {
      if (
        comparison.consolidationLostRightAnswer ||
        comparison.consolidationCostMore
      ) {
        regressions.push({
          jobId: job.id,
          method,
          wording: job.wording,
          reason: regressionReason(comparison),
          separateHit: comparison.separate.hit,
          mergedHit: comparison.merged.hit,
          separateTokens: comparison.separate.tokens,
          mergedTokens: comparison.merged.tokens,
          tokenDelta: comparison.tokenDelta,
        });
      }
    }
  }

  return {
    synthetic: true,
    scopeNote: SCOPE_NOTE,
    corpora: {
      separate: {
        entries: corpora.separate.entries.length,
        originCount: corpora.separate.originCount,
      },
      merged: {
        entries: corpora.merged.entries.length,
        originCount: corpora.merged.originCount,
        multiListingGroups: corpora.merged.multiListingGroups,
        multiOriginGroups: corpora.merged.multiOriginGroups,
      },
    },
    jobs: jobReports,
    totals: {
      same: summarizeGroup(jobReports.filter((job) => job.wording === "same")),
      different: summarizeGroup(
        jobReports.filter((job) => job.wording === "different"),
      ),
      all: summarizeGroup(jobReports),
    },
    consolidationRegressions: regressions,
  };
}

/**
 * Default synthetic fixture covering three listings for one origin, a
 * same-name unrelated skill, and a paraphrased job.
 */
export function defaultDuplicateCostFixture(): {
  listings: DuplicateSiteListing[];
  jobs: DuplicateCostJob[];
} {
  const listings: DuplicateSiteListing[] = [
    {
      source: "site-a",
      name: "PDF Table Extractor",
      listingUrl: "https://site-a.example.test/skills/pdf-table-extract",
      repo: "github.com/example-org/pdf-tools",
      path: "skills/pdf-table-extract",
      originKey: "origin:pdf-table-extract",
      description:
        "Extract tabular line items from PDF invoice documents into CSV rows.",
      tags: ["pdf", "tables", "csv"],
      categories: ["documents-and-files"],
    },
    {
      source: "site-b",
      name: "PDF Table Extractor",
      listingUrl: "https://site-b.example.test/skills/pdf-table-extract",
      repo: "github.com/Example-Org/pdf-tools",
      path: "skills/pdf-table-extract",
      originKey: "origin:pdf-table-extract",
      description:
        "Extract tabular line items from PDF invoice documents into CSV rows.",
      tags: ["pdf", "tables", "csv"],
      categories: ["documents-and-files"],
    },
    {
      source: "site-c",
      name: "PDF Table Extractor",
      listingUrl: "https://site-c.example.test/skills/pdf-table-extract",
      repo: "github.com/example-org/pdf-tools",
      path: "skills/pdf-table-extract",
      originKey: "origin:pdf-table-extract",
      description:
        "Extract tabular line items from PDF invoice documents into CSV rows.",
      tags: ["pdf", "tables", "csv"],
      categories: ["documents-and-files"],
    },
    {
      source: "site-a",
      name: "PDF Table Extractor",
      listingUrl: "https://site-a.example.test/skills/pdf-table-woodworking",
      repo: "github.com/unrelated-org/woodworking-docs",
      path: "skills/pdf-table-extractor",
      originKey: "origin:same-name-unrelated",
      description:
        "Calculate dining table plank layouts and export PDF cut diagrams.",
      tags: ["woodworking", "furniture"],
      categories: ["design-and-media"],
    },
    {
      source: "site-a",
      name: "Invoice CSV Parser",
      listingUrl: "https://site-a.example.test/skills/invoice-csv-parser",
      repo: "github.com/example-org/invoice-tools",
      path: "skills/invoice-csv-parser",
      originKey: "origin:invoice-csv-parser",
      description:
        "Pull comma-separated line items out of scanned billing invoices.",
      tags: ["invoice", "csv", "billing"],
      categories: ["documents-and-files"],
    },
    {
      source: "site-a",
      name: "Release Notes Helper",
      listingUrl: "https://site-a.example.test/skills/release-notes-helper",
      repo: "github.com/example-org/release-tools",
      path: "skills/release-notes-helper",
      originKey: "origin:release-notes-helper",
      description:
        "Draft changelog announcements and summarize version updates.",
      tags: ["release", "changelog", "notes"],
      categories: ["writing-and-content"],
    },
    {
      source: "site-b",
      name: "Release Notes Helper",
      listingUrl: "https://site-b.example.test/skills/release-notes-helper",
      repo: "github.com/example-org/release-tools",
      path: "skills/release-notes-helper",
      originKey: "origin:release-notes-helper",
      description:
        "Draft changelog announcements and summarize version updates.",
      tags: ["release", "changelog", "notes"],
      categories: ["writing-and-content"],
    },
  ];

  const jobs: DuplicateCostJob[] = [
    {
      id: "literal-pdf-table-three-listings",
      query: "extract pdf tables csv",
      rightOriginKeys: ["origin:pdf-table-extract"],
      wording: "same",
      note: "Three separate site listings share one origin.",
    },
    {
      id: "same-name-unrelated-skill",
      query: "dining table plank layouts cut diagrams",
      rightOriginKeys: ["origin:same-name-unrelated"],
      wording: "same",
      note: "Same display name as PDF Table Extractor but distinct origin.",
    },
    {
      id: "paraphrased-invoice-extraction",
      query: "comma-separated billing line items",
      rightOriginKeys: ["origin:invoice-csv-parser"],
      wording: "different",
      note: "Paraphrased query avoiding the skill name words.",
    },
    {
      id: "literal-release-notes",
      query: "draft changelog release notes",
      rightOriginKeys: ["origin:release-notes-helper"],
      wording: "same",
    },
  ];

  return { listings, jobs };
}

/** Run the default synthetic duplicate-listing comparison. */
export async function buildDefaultDuplicateCostReport(): Promise<DuplicateCostReport> {
  const { listings, jobs } = defaultDuplicateCostFixture();
  return compareDuplicateSiteCost({ listings, jobs });
}

export function duplicateCostMarkdown(report: DuplicateCostReport): string {
  const lines = [
    "# Duplicate site listing comparison",
    "",
    report.scopeNote,
    "",
    "## Controlled corpora",
    "",
    `- Separate site records: ${report.corpora.separate.entries} entries across ${report.corpora.separate.originCount} origins.`,
    `- Merged identities: ${report.corpora.merged.entries} entries across ${report.corpora.merged.originCount} origins (${report.corpora.merged.multiListingGroups} multi-listing groups, ${report.corpora.merged.multiOriginGroups} multi-origin groups).`,
    "",
    "| Job | Wording | Index distinct origins (sep -> merged) | Index hit (sep -> merged) | Index change | Index tokens (sep -> merged) | Plain distinct origins (sep -> merged) | Plain hit (sep -> merged) | Plain change | Plain tokens (sep -> merged) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const job of report.jobs) {
    lines.push(
      `| ${escapeCell(job.id)} | ${job.wording} | ${job.index.separate.distinctOriginsTopFive} -> ${job.index.merged.distinctOriginsTopFive} | ${job.index.separate.hit ? "yes" : "no"} -> ${job.index.merged.hit ? "yes" : "no"} | ${job.index.hitChange} | ${job.index.separate.tokens} -> ${job.index.merged.tokens} | ${job.plain.separate.distinctOriginsTopFive} -> ${job.plain.merged.distinctOriginsTopFive} | ${job.plain.separate.hit ? "yes" : "no"} -> ${job.plain.merged.hit ? "yes" : "no"} | ${job.plain.hitChange} | ${job.plain.separate.tokens} -> ${job.plain.merged.tokens} |`,
    );
  }

  lines.push(
    "",
    "## Totals by wording",
    "",
    "| Wording | Jobs | Index hits (sep -> merged) | Index tokens (sep -> merged) | Plain hits (sep -> merged) | Plain tokens (sep -> merged) |",
    "| --- | ---: | --- | --- | --- | --- |",
  );

  for (const wording of ["same", "different", "all"] as const) {
    const totals = report.totals[wording];
    lines.push(
      `| ${wording} | ${totals.jobs} | ${totals.index.separateHits} -> ${totals.index.mergedHits} | ${totals.index.separateTokens} -> ${totals.index.mergedTokens} | ${totals.plain.separateHits} -> ${totals.plain.mergedHits} | ${totals.plain.separateTokens} -> ${totals.plain.mergedTokens} |`,
    );
  }

  lines.push(
    "",
    "## Where consolidation loses a right answer or costs more",
    "",
  );
  if (report.consolidationRegressions.length === 0) {
    lines.push("None");
  } else {
    for (const item of report.consolidationRegressions) {
      lines.push(
        `- ${escapeCell(item.jobId)} (${item.method}, ${item.wording}): ${escapeCell(item.reason)}`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
