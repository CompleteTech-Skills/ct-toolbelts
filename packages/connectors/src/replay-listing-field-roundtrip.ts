import {
  checkListing,
  requestJson,
  type SourceListing,
} from "./connector-contract.ts";
import { createReplayFetch } from "./replay-fetch.ts";

export const PUBLIC_LISTING_FIELDS = [
  "source",
  "name",
  "listingUrl",
  "description",
  "provider",
  "repo",
  "path",
  "refAndPath",
  "sourceVersion",
  "contentHash",
  "scores",
  "official",
  "tags",
  "categories",
] as const;

export type PublicListingField = (typeof PUBLIC_LISTING_FIELDS)[number];

export type FieldDivergenceKind = "missing" | "added" | "changed" | "dropped";

export type FieldDivergence = {
  fixture: string;
  page: number;
  row: number;
  field: string;
  kind: FieldDivergenceKind;
  original: unknown;
  replayed: unknown;
};

export type ReplayFixturePage = {
  page: number;
  url: string;
  rows: readonly unknown[];
  more: boolean;
};

export type ReplayFixtureDefinition = {
  name: string;
  pages: readonly ReplayFixturePage[];
};

export type ReplayRowTransform = (
  listing: SourceListing,
  context: { fixture: string; page: number; row: number },
) => unknown;

export type ReplayRoundtripOptions = {
  now?: () => number;
  transformReplayed?: ReplayRowTransform;
};

export type ReplayPageRoundtripResult = {
  page: number;
  rawCount: number;
  acceptedCount: number;
  droppedCount: number;
  replayedRejectedCount: number;
  accepted: SourceListing[];
  replayed: SourceListing[];
  divergences: FieldDivergence[];
};

export type ReplayRoundtripReport = {
  fixture: string;
  equal: boolean;
  pagesChecked: number;
  rowsAccepted: number;
  rowsDropped: number;
  rowsRejectedOnReplay: number;
  divergences: FieldDivergence[];
  pages: ReplayPageRoundtripResult[];
};

export type ReplaySuiteReport = {
  equal: boolean;
  fixtureCount: number;
  divergences: FieldDivergence[];
  reports: ReplayRoundtripReport[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function compareValues(
  fixture: string,
  page: number,
  row: number,
  field: string,
  original: unknown,
  replayed: unknown,
  divergences: FieldDivergence[],
): void {
  if (Object.is(original, replayed)) return;

  if (Array.isArray(original) && Array.isArray(replayed)) {
    const length = Math.max(original.length, replayed.length);
    for (let index = 0; index < length; index += 1) {
      const itemField = `${field}[${index}]`;
      if (index >= original.length) {
        divergences.push({
          fixture,
          page,
          row,
          field: itemField,
          kind: "added",
          original: undefined,
          replayed: replayed[index],
        });
      } else if (index >= replayed.length) {
        divergences.push({
          fixture,
          page,
          row,
          field: itemField,
          kind: "missing",
          original: original[index],
          replayed: undefined,
        });
      } else {
        compareValues(
          fixture,
          page,
          row,
          itemField,
          original[index],
          replayed[index],
          divergences,
        );
      }
    }
    return;
  }

  if (isRecord(original) && isRecord(replayed)) {
    const keys = [
      ...new Set([...Object.keys(original), ...Object.keys(replayed)]),
    ].sort();
    for (const key of keys) {
      const childField = field ? `${field}.${key}` : key;
      const inOriginal = Object.hasOwn(original, key);
      const inReplayed = Object.hasOwn(replayed, key);
      if (inOriginal && !inReplayed) {
        divergences.push({
          fixture,
          page,
          row,
          field: childField,
          kind: "missing",
          original: original[key],
          replayed: undefined,
        });
      } else if (!inOriginal && inReplayed) {
        divergences.push({
          fixture,
          page,
          row,
          field: childField,
          kind: "added",
          original: undefined,
          replayed: replayed[key],
        });
      } else {
        compareValues(
          fixture,
          page,
          row,
          childField,
          original[key],
          replayed[key],
          divergences,
        );
      }
    }
    return;
  }

  divergences.push({
    fixture,
    page,
    row,
    field,
    kind: "changed",
    original,
    replayed,
  });
}

export function compareListingRoundtrip(
  fixture: string,
  page: number,
  row: number,
  original: unknown,
  replayed: unknown,
): FieldDivergence[] {
  const divergences: FieldDivergence[] = [];
  if (!isRecord(original) || !isRecord(replayed)) {
    compareValues(
      fixture,
      page,
      row,
      "$listing",
      original,
      replayed,
      divergences,
    );
    return divergences;
  }

  const known = new Set<string>(PUBLIC_LISTING_FIELDS);
  const extraKeys = [
    ...new Set([...Object.keys(original), ...Object.keys(replayed)]),
  ]
    .filter((key) => !known.has(key))
    .sort();
  const keys = [...PUBLIC_LISTING_FIELDS, ...extraKeys];

  for (const key of keys) {
    const inOriginal = Object.hasOwn(original, key);
    const inReplayed = Object.hasOwn(replayed, key);
    if (!inOriginal && !inReplayed) continue;
    if (inOriginal && !inReplayed) {
      divergences.push({
        fixture,
        page,
        row,
        field: key,
        kind: "missing",
        original: original[key],
        replayed: undefined,
      });
    } else if (!inOriginal && inReplayed) {
      divergences.push({
        fixture,
        page,
        row,
        field: key,
        kind: "added",
        original: undefined,
        replayed: replayed[key],
      });
    } else {
      compareValues(
        fixture,
        page,
        row,
        key,
        original[key],
        replayed[key],
        divergences,
      );
    }
  }

  return divergences;
}

export function roundTripListingThroughJson(listing: SourceListing): {
  json: string;
  parsed: unknown;
  revalidated: SourceListing | null;
} {
  const json = JSON.stringify(listing);
  const parsed: unknown = JSON.parse(json);
  const revalidated = checkListing(parsed);
  return { json, parsed, revalidated };
}

function formatValue(value: unknown): string {
  if (value === undefined) return "absent";
  if (Object.is(value, -0)) return "-0";
  return JSON.stringify(value);
}

export function formatDivergences(
  divergences: readonly FieldDivergence[],
): string {
  return divergences
    .map(
      (entry) =>
        `${entry.fixture} page=${entry.page} row=${entry.row} field=${entry.field} (${entry.kind}): original=${formatValue(entry.original)} replayed=${formatValue(entry.replayed)}`,
    )
    .join("\n");
}

function assertValidFixture(fixture: ReplayFixtureDefinition): void {
  if (typeof fixture.name !== "string" || fixture.name.trim() === "") {
    throw new RangeError("Fixture name must be a non-empty string.");
  }
  const seenPages = new Set<number>();
  for (const page of fixture.pages) {
    if (!Number.isInteger(page.page) || page.page < 1) {
      throw new RangeError("Fixture page numbers must be positive integers.");
    }
    if (seenPages.has(page.page)) {
      throw new RangeError(
        `Duplicate page number ${page.page} in fixture ${fixture.name}.`,
      );
    }
    seenPages.add(page.page);
    if (!Array.isArray(page.rows)) {
      throw new RangeError(
        `Fixture ${fixture.name} page ${page.page} rows must be an array.`,
      );
    }
  }
}

export async function runListingReplayRoundtrip(
  fixture: ReplayFixtureDefinition,
  options: ReplayRoundtripOptions = {},
): Promise<ReplayRoundtripReport> {
  assertValidFixture(fixture);
  const now = options.now ?? (() => Date.UTC(2027, 0, 1));

  const firstSaved = {
    exchanges: fixture.pages.map((page) => ({
      request: { method: "GET" as const, url: page.url, auth: "none" as const },
      response: {
        status: 200,
        headers: { "content-type": "application/json" },
        body: { results: page.rows, more: page.more },
      },
    })),
  };

  const firstFetch = createReplayFetch(firstSaved, {
    mode: "sequential",
    trackCompletion: true,
  });

  const firstPages: Array<{
    page: ReplayFixturePage;
    accepted: SourceListing[];
    droppedCount: number;
    rawCount: number;
  }> = [];

  for (const page of fixture.pages) {
    const response = await requestJson(firstFetch, page.url, { now });
    if (!response.ok) {
      throw new Error(
        `Replay failed for fixture ${fixture.name} page ${page.page}: ${response.kind}`,
      );
    }
    if (!isRecord(response.body) || !Array.isArray(response.body.results)) {
      throw new Error(
        `Replay body invalid for fixture ${fixture.name} page ${page.page}.`,
      );
    }
    const accepted: SourceListing[] = [];
    let droppedCount = 0;
    for (const rawRow of response.body.results) {
      const checked = checkListing(rawRow);
      if (checked === null) droppedCount += 1;
      else accepted.push(checked);
    }
    firstPages.push({
      page,
      accepted,
      droppedCount,
      rawCount: response.body.results.length,
    });
  }
  firstFetch.assertComplete?.();

  const secondSaved = {
    exchanges: firstPages.map((entry) => {
      const serialized = entry.accepted.map((listing, index) => {
        const candidate = options.transformReplayed
          ? options.transformReplayed(listing, {
              fixture: fixture.name,
              page: entry.page.page,
              row: index + 1,
            })
          : listing;
        return JSON.parse(JSON.stringify(candidate)) as unknown;
      });
      return {
        request: {
          method: "GET" as const,
          url: entry.page.url,
          auth: "none" as const,
        },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: { results: serialized, more: entry.page.more },
        },
      };
    }),
  };

  const secondFetch = createReplayFetch(secondSaved, {
    mode: "sequential",
    trackCompletion: true,
  });

  const pages: ReplayPageRoundtripResult[] = [];
  const divergences: FieldDivergence[] = [];
  let rowsAccepted = 0;
  let rowsDropped = 0;
  let rowsRejectedOnReplay = 0;

  for (const entry of firstPages) {
    const response = await requestJson(secondFetch, entry.page.url, { now });
    if (!response.ok) {
      throw new Error(
        `Second replay failed for fixture ${fixture.name} page ${entry.page.page}: ${response.kind}`,
      );
    }
    if (!isRecord(response.body) || !Array.isArray(response.body.results)) {
      throw new Error(
        `Second replay body invalid for fixture ${fixture.name} page ${entry.page.page}.`,
      );
    }

    const pageDivergences: FieldDivergence[] = [];
    const replayed: SourceListing[] = [];
    let pageRejected = 0;
    const count = Math.max(entry.accepted.length, response.body.results.length);

    for (let index = 0; index < count; index += 1) {
      const row = index + 1;
      const original = entry.accepted[index];
      if (index >= response.body.results.length) {
        pageDivergences.push({
          fixture: fixture.name,
          page: entry.page.page,
          row,
          field: "$listing",
          kind: "missing",
          original,
          replayed: undefined,
        });
        continue;
      }
      const checked = checkListing(response.body.results[index]);
      if (checked === null) {
        pageRejected += 1;
        pageDivergences.push({
          fixture: fixture.name,
          page: entry.page.page,
          row,
          field: "$listing",
          kind: "dropped",
          original,
          replayed: response.body.results[index],
        });
        continue;
      }
      replayed.push(checked);
      if (original === undefined) {
        pageDivergences.push({
          fixture: fixture.name,
          page: entry.page.page,
          row,
          field: "$listing",
          kind: "added",
          original: undefined,
          replayed: checked,
        });
        continue;
      }
      pageDivergences.push(
        ...compareListingRoundtrip(
          fixture.name,
          entry.page.page,
          row,
          original,
          checked,
        ),
      );
    }

    rowsAccepted += entry.accepted.length;
    rowsDropped += entry.droppedCount;
    rowsRejectedOnReplay += pageRejected;
    divergences.push(...pageDivergences);
    pages.push({
      page: entry.page.page,
      rawCount: entry.rawCount,
      acceptedCount: entry.accepted.length,
      droppedCount: entry.droppedCount,
      replayedRejectedCount: pageRejected,
      accepted: entry.accepted,
      replayed,
      divergences: pageDivergences,
    });
  }
  secondFetch.assertComplete?.();

  return {
    fixture: fixture.name,
    equal: divergences.length === 0,
    pagesChecked: pages.length,
    rowsAccepted,
    rowsDropped,
    rowsRejectedOnReplay,
    divergences,
    pages,
  };
}

export async function runListingReplaySuite(
  fixtures: readonly ReplayFixtureDefinition[],
  options: ReplayRoundtripOptions = {},
): Promise<ReplaySuiteReport> {
  const reports: ReplayRoundtripReport[] = [];
  const divergences: FieldDivergence[] = [];
  for (const fixture of fixtures) {
    const report = await runListingReplayRoundtrip(fixture, options);
    reports.push(report);
    divergences.push(...report.divergences);
  }
  return {
    equal: divergences.length === 0,
    fixtureCount: fixtures.length,
    divergences,
    reports,
  };
}
