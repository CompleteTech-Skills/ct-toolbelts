import type { MergedListingVersionDisclosure } from "./merged-listing-version-disclosure.ts";

export type NormalizedOrigin = Readonly<{
  repo: string;
  path?: string;
}>;

export type SiteAttributionChangeKind =
  | "unchanged"
  | "site_appeared"
  | "site_disappeared"
  | "switched_version"
  | "started_reporting_version"
  | "stopped_reporting_version"
  | "single_to_multiple"
  | "multiple_to_single"
  | "version_set_changed"
  | "omission_changed";

export type SiteVersionAttributionChange = Readonly<{
  source: string;
  kind: SiteAttributionChangeKind;
  presentBefore: boolean;
  presentAfter: boolean;
  beforeVersions: readonly string[];
  afterVersions: readonly string[];
  addedVersions: readonly string[];
  removedVersions: readonly string[];
  beforeOmitted: boolean;
  afterOmitted: boolean;
  mixedBefore: boolean;
  mixedAfter: boolean;
  omissionChanged: boolean;
}>;

export type VersionGroupAttributionChange = Readonly<{
  sourceVersion: string;
  beforeSources: readonly string[];
  afterSources: readonly string[];
  addedSources: readonly string[];
  removedSources: readonly string[];
  beforeSiteCount: number;
  afterSiteCount: number;
  beforeListingCount: number;
  afterListingCount: number;
}>;

export type ComparableVersionAttribution = Readonly<{
  status: "comparable";
  origin: NormalizedOrigin;
  beforeId: string;
  afterId: string;
  sameVersionSet: boolean;
  sameSiteSet: boolean;
  attributionChanged: boolean;
  switchedSites: readonly string[];
  startedReportingVersionSites: readonly string[];
  stoppedReportingVersionSites: readonly string[];
  singleToMultipleSites: readonly string[];
  multipleToSingleSites: readonly string[];
  versionSetChangedSites: readonly string[];
  omissionChangedSites: readonly string[];
  appearedSites: readonly string[];
  disappearedSites: readonly string[];
  unchangedSites: readonly string[];
  mixedSitesBefore: readonly string[];
  mixedSitesAfter: readonly string[];
  siteChanges: readonly SiteVersionAttributionChange[];
  versionChanges: readonly VersionGroupAttributionChange[];
}>;

export type UncomparableVersionAttribution = Readonly<{
  status: "uncomparable";
  reason: "missing_origin" | "origin_mismatch";
  beforeId: string;
  afterId: string;
  beforeOrigin: NormalizedOrigin | null;
  afterOrigin: NormalizedOrigin | null;
}>;

export type MergedListingVersionAttributionComparison =
  ComparableVersionAttribution | UncomparableVersionAttribution;

export type OriginVersionAttributionEntry =
  | ComparableVersionAttribution
  | Readonly<{
      status: "uncomparable";
      reason:
        "missing_origin" | "split_origin" | "origin_added" | "origin_removed";
      origin: NormalizedOrigin | null;
      beforeIds: readonly string[];
      afterIds: readonly string[];
    }>;

type SiteSnapshot = {
  versions: Set<string>;
  omitted: boolean;
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function normalizeOrigin(
  origin: MergedListingVersionDisclosure["origin"],
): NormalizedOrigin | null {
  if (origin === null) return null;
  return Object.freeze({
    repo: origin.repo.toLowerCase(),
    ...(origin.path !== undefined ? { path: origin.path } : {}),
  });
}

function originKey(origin: NormalizedOrigin): string {
  return JSON.stringify([origin.repo, origin.path ?? null]);
}

function sortedStrings(values: Iterable<string>): readonly string[] {
  return Object.freeze([...new Set(values)].sort(compare));
}

function arraysEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function difference(
  left: readonly string[],
  rightSet: ReadonlySet<string>,
): readonly string[] {
  return Object.freeze(left.filter((item) => !rightSet.has(item)));
}

function indexDisclosure(disclosure: MergedListingVersionDisclosure): {
  sites: Map<string, SiteSnapshot>;
  versions: Map<string, { sources: Set<string>; listingCount: number }>;
} {
  const sites = new Map<string, SiteSnapshot>();
  const versions = new Map<
    string,
    { sources: Set<string>; listingCount: number }
  >();

  const ensureSite = (source: string): SiteSnapshot => {
    const existing = sites.get(source);
    if (existing !== undefined) return existing;
    const created: SiteSnapshot = {
      versions: new Set<string>(),
      omitted: false,
    };
    sites.set(source, created);
    return created;
  };

  for (const group of disclosure.versions) {
    const entry = versions.get(group.sourceVersion) ?? {
      sources: new Set<string>(),
      listingCount: 0,
    };
    for (const source of group.sources) {
      entry.sources.add(source);
      ensureSite(source).versions.add(group.sourceVersion);
    }
    entry.listingCount += group.listingCount;
    versions.set(group.sourceVersion, entry);
  }

  for (const source of disclosure.omittedSources) {
    ensureSite(source).omitted = true;
  }

  return { sites, versions };
}

function classifySiteChange(
  beforeVersions: readonly string[],
  afterVersions: readonly string[],
  beforeOmitted: boolean,
  afterOmitted: boolean,
): SiteAttributionChangeKind {
  const presentBefore = beforeVersions.length > 0 || beforeOmitted;
  const presentAfter = afterVersions.length > 0 || afterOmitted;

  if (!presentBefore && presentAfter) return "site_appeared";
  if (presentBefore && !presentAfter) return "site_disappeared";

  const versionsEqual = arraysEqual(beforeVersions, afterVersions);
  const omissionChanged = beforeOmitted !== afterOmitted;

  if (versionsEqual) {
    return omissionChanged ? "omission_changed" : "unchanged";
  }

  if (beforeVersions.length === 0 && afterVersions.length > 0) {
    return "started_reporting_version";
  }
  if (beforeVersions.length > 0 && afterVersions.length === 0) {
    return "stopped_reporting_version";
  }
  if (beforeVersions.length === 1 && afterVersions.length > 1) {
    return "single_to_multiple";
  }
  if (beforeVersions.length > 1 && afterVersions.length === 1) {
    return "multiple_to_single";
  }
  if (beforeVersions.length === 1 && afterVersions.length === 1) {
    return "switched_version";
  }
  return "version_set_changed";
}

/**
 * Compare two describeMergedListingVersions outputs for the same origin and
 * explain per-site version attribution transfers without choosing a preferred version.
 */
export function compareMergedListingVersionAttribution(
  before: MergedListingVersionDisclosure,
  after: MergedListingVersionDisclosure,
): MergedListingVersionAttributionComparison {
  const beforeOrigin = normalizeOrigin(before.origin);
  const afterOrigin = normalizeOrigin(after.origin);

  if (beforeOrigin === null || afterOrigin === null) {
    return Object.freeze({
      status: "uncomparable",
      reason: "missing_origin",
      beforeId: before.id,
      afterId: after.id,
      beforeOrigin,
      afterOrigin,
    });
  }

  if (originKey(beforeOrigin) !== originKey(afterOrigin)) {
    return Object.freeze({
      status: "uncomparable",
      reason: "origin_mismatch",
      beforeId: before.id,
      afterId: after.id,
      beforeOrigin,
      afterOrigin,
    });
  }

  const beforeIndex = indexDisclosure(before);
  const afterIndex = indexDisclosure(after);

  const allSites = sortedStrings([
    ...beforeIndex.sites.keys(),
    ...afterIndex.sites.keys(),
  ]);
  const beforeVersionKeys = sortedStrings(beforeIndex.versions.keys());
  const afterVersionKeys = sortedStrings(afterIndex.versions.keys());
  const allVersions = sortedStrings([
    ...beforeVersionKeys,
    ...afterVersionKeys,
  ]);
  const beforeSiteKeys = sortedStrings(beforeIndex.sites.keys());
  const afterSiteKeys = sortedStrings(afterIndex.sites.keys());

  const switchedSites: string[] = [];
  const startedReportingVersionSites: string[] = [];
  const stoppedReportingVersionSites: string[] = [];
  const singleToMultipleSites: string[] = [];
  const multipleToSingleSites: string[] = [];
  const versionSetChangedSites: string[] = [];
  const omissionChangedSites: string[] = [];
  const appearedSites: string[] = [];
  const disappearedSites: string[] = [];
  const unchangedSites: string[] = [];
  const mixedSitesBefore: string[] = [];
  const mixedSitesAfter: string[] = [];

  const siteChanges: SiteVersionAttributionChange[] = allSites.map((source) => {
    const beforeSite = beforeIndex.sites.get(source);
    const afterSite = afterIndex.sites.get(source);

    const beforeVersions = sortedStrings(beforeSite?.versions ?? []);
    const afterVersions = sortedStrings(afterSite?.versions ?? []);
    const beforeOmitted = beforeSite?.omitted ?? false;
    const afterOmitted = afterSite?.omitted ?? false;
    const presentBefore = beforeVersions.length > 0 || beforeOmitted;
    const presentAfter = afterVersions.length > 0 || afterOmitted;
    const mixedBefore = beforeVersions.length > 0 && beforeOmitted;
    const mixedAfter = afterVersions.length > 0 && afterOmitted;
    const omissionChanged = beforeOmitted !== afterOmitted;

    const beforeVersionSet = new Set(beforeVersions);
    const afterVersionSet = new Set(afterVersions);
    const addedVersions = difference(afterVersions, beforeVersionSet);
    const removedVersions = difference(beforeVersions, afterVersionSet);

    const kind = classifySiteChange(
      beforeVersions,
      afterVersions,
      beforeOmitted,
      afterOmitted,
    );

    if (mixedBefore) mixedSitesBefore.push(source);
    if (mixedAfter) mixedSitesAfter.push(source);

    switch (kind) {
      case "switched_version":
        switchedSites.push(source);
        break;
      case "started_reporting_version":
        startedReportingVersionSites.push(source);
        break;
      case "stopped_reporting_version":
        stoppedReportingVersionSites.push(source);
        break;
      case "single_to_multiple":
        singleToMultipleSites.push(source);
        break;
      case "multiple_to_single":
        multipleToSingleSites.push(source);
        break;
      case "version_set_changed":
        versionSetChangedSites.push(source);
        break;
      case "omission_changed":
        omissionChangedSites.push(source);
        break;
      case "site_appeared":
        appearedSites.push(source);
        break;
      case "site_disappeared":
        disappearedSites.push(source);
        break;
      case "unchanged":
        unchangedSites.push(source);
        break;
    }

    return Object.freeze({
      source,
      kind,
      presentBefore,
      presentAfter,
      beforeVersions,
      afterVersions,
      addedVersions,
      removedVersions,
      beforeOmitted,
      afterOmitted,
      mixedBefore,
      mixedAfter,
      omissionChanged,
    });
  });

  const versionChanges: VersionGroupAttributionChange[] = allVersions.map(
    (sourceVersion) => {
      const beforeGroup = beforeIndex.versions.get(sourceVersion);
      const afterGroup = afterIndex.versions.get(sourceVersion);
      const beforeSources = sortedStrings(beforeGroup?.sources ?? []);
      const afterSources = sortedStrings(afterGroup?.sources ?? []);
      const beforeSet = new Set(beforeSources);
      const afterSet = new Set(afterSources);

      return Object.freeze({
        sourceVersion,
        beforeSources,
        afterSources,
        addedSources: difference(afterSources, beforeSet),
        removedSources: difference(beforeSources, afterSet),
        beforeSiteCount: beforeSources.length,
        afterSiteCount: afterSources.length,
        beforeListingCount: beforeGroup?.listingCount ?? 0,
        afterListingCount: afterGroup?.listingCount ?? 0,
      });
    },
  );

  const attributionChanged = siteChanges.some(
    (change) => change.kind !== "unchanged",
  );

  return Object.freeze({
    status: "comparable",
    origin: beforeOrigin,
    beforeId: before.id,
    afterId: after.id,
    sameVersionSet: arraysEqual(beforeVersionKeys, afterVersionKeys),
    sameSiteSet: arraysEqual(beforeSiteKeys, afterSiteKeys),
    attributionChanged,
    switchedSites: Object.freeze(switchedSites),
    startedReportingVersionSites: Object.freeze(startedReportingVersionSites),
    stoppedReportingVersionSites: Object.freeze(stoppedReportingVersionSites),
    singleToMultipleSites: Object.freeze(singleToMultipleSites),
    multipleToSingleSites: Object.freeze(multipleToSingleSites),
    versionSetChangedSites: Object.freeze(versionSetChangedSites),
    omissionChangedSites: Object.freeze(omissionChangedSites),
    appearedSites: Object.freeze(appearedSites),
    disappearedSites: Object.freeze(disappearedSites),
    unchangedSites: Object.freeze(unchangedSites),
    mixedSitesBefore: Object.freeze(mixedSitesBefore),
    mixedSitesAfter: Object.freeze(mixedSitesAfter),
    siteChanges: Object.freeze(siteChanges),
    versionChanges: Object.freeze(versionChanges),
  });
}

/**
 * Compare two pages of describeMergedListingVersions outputs by origin.
 * Origins that split into multiple disclosures are reported as uncomparable.
 */
export function compareVersionAttributionByOrigin(
  before: readonly MergedListingVersionDisclosure[],
  after: readonly MergedListingVersionDisclosure[],
): readonly OriginVersionAttributionEntry[] {
  const beforeByOrigin = new Map<
    string,
    { origin: NormalizedOrigin; items: MergedListingVersionDisclosure[] }
  >();
  const afterByOrigin = new Map<
    string,
    { origin: NormalizedOrigin; items: MergedListingVersionDisclosure[] }
  >();
  const beforeMissingOriginIds: string[] = [];
  const afterMissingOriginIds: string[] = [];

  for (const item of before) {
    const origin = normalizeOrigin(item.origin);
    if (origin === null) {
      beforeMissingOriginIds.push(item.id);
      continue;
    }
    const key = originKey(origin);
    const group = beforeByOrigin.get(key) ?? { origin, items: [] };
    group.items.push(item);
    beforeByOrigin.set(key, group);
  }

  for (const item of after) {
    const origin = normalizeOrigin(item.origin);
    if (origin === null) {
      afterMissingOriginIds.push(item.id);
      continue;
    }
    const key = originKey(origin);
    const group = afterByOrigin.get(key) ?? { origin, items: [] };
    group.items.push(item);
    afterByOrigin.set(key, group);
  }

  const allKeys = sortedStrings([
    ...beforeByOrigin.keys(),
    ...afterByOrigin.keys(),
  ]);
  const entries: OriginVersionAttributionEntry[] = [];

  for (const key of allKeys) {
    const beforeGroup = beforeByOrigin.get(key);
    const afterGroup = afterByOrigin.get(key);
    const beforeItems = beforeGroup?.items ?? [];
    const afterItems = afterGroup?.items ?? [];
    const origin = beforeGroup?.origin ?? afterGroup?.origin ?? null;

    if (beforeItems.length > 1 || afterItems.length > 1) {
      entries.push(
        Object.freeze({
          status: "uncomparable",
          reason: "split_origin",
          origin,
          beforeIds: sortedStrings(beforeItems.map((item) => item.id)),
          afterIds: sortedStrings(afterItems.map((item) => item.id)),
        }),
      );
      continue;
    }

    if (beforeItems.length === 1 && afterItems.length === 0) {
      entries.push(
        Object.freeze({
          status: "uncomparable",
          reason: "origin_removed",
          origin,
          beforeIds: Object.freeze([beforeItems[0]!.id]),
          afterIds: Object.freeze([]),
        }),
      );
      continue;
    }

    if (beforeItems.length === 0 && afterItems.length === 1) {
      entries.push(
        Object.freeze({
          status: "uncomparable",
          reason: "origin_added",
          origin,
          beforeIds: Object.freeze([]),
          afterIds: Object.freeze([afterItems[0]!.id]),
        }),
      );
      continue;
    }

    const comparison = compareMergedListingVersionAttribution(
      beforeItems[0]!,
      afterItems[0]!,
    );
    if (comparison.status === "comparable") {
      entries.push(comparison);
    }
  }

  if (beforeMissingOriginIds.length > 0 || afterMissingOriginIds.length > 0) {
    entries.push(
      Object.freeze({
        status: "uncomparable",
        reason: "missing_origin",
        origin: null,
        beforeIds: sortedStrings(beforeMissingOriginIds),
        afterIds: sortedStrings(afterMissingOriginIds),
      }),
    );
  }

  return Object.freeze(entries);
}
