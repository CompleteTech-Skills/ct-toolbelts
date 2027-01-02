import type { CacheResultAgeSummary } from "./cache-result-age-summary.ts";

export type MixedAgePageIdentityInput = {
  readonly source: string;
  readonly page: number;
  readonly identities: readonly string[];
};

export type MixedAgePageSummary = {
  readonly source: string;
  readonly page: number;
  readonly outcome: "success" | "skipped";
  readonly fetchedAt: number | null;
  readonly fromCache: boolean;
  readonly identityCount: number;
  readonly retryAt?: number;
};

export type MixedAgeOverlapOccurrence = {
  readonly source: string;
  readonly page: number;
  readonly fetchedAt: number | null;
  readonly fromCache: boolean;
  readonly count: number;
};

export type MixedAgeOverlapKind =
  | "within-response"
  | "same-age-pages"
  | "fresh-and-reused-pages"
  | "different-age-pages"
  | "unknown-age-pages";

export type MixedAgePageOverlap = {
  readonly source: string;
  readonly identity: string;
  readonly kind: MixedAgeOverlapKind;
  readonly withinResponse: boolean;
  readonly sameAge: boolean | null;
  readonly occurrences: readonly MixedAgeOverlapOccurrence[];
};

export type MixedAgePageOverlapSummary = {
  readonly pages: readonly MixedAgePageSummary[];
  readonly overlaps: readonly MixedAgePageOverlap[];
};

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function copyValidatedIdentities(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    throw new RangeError("Invalid page result identities.");
  }
  const length = value.length;
  const copied: string[] = [];
  for (let index = 0; index < length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      throw new RangeError("Invalid page result identities.");
    }
    const identity: unknown = value[index];
    if (typeof identity !== "string" || identity.length === 0) {
      throw new RangeError("Invalid page result identities.");
    }
    copied.push(identity);
  }
  return copied;
}

/**
 * Correlate caller supplied result identities with a cache age summary. This
 * function only inspects its arguments; it does not access the cache or results.
 */
export function summarizeMixedAgePageOverlaps(
  ages: CacheResultAgeSummary,
  inputs: readonly MixedAgePageIdentityInput[],
): MixedAgePageOverlapSummary {
  if (
    typeof ages !== "object" ||
    ages === null ||
    !Array.isArray(ages.pages) ||
    !Array.isArray(inputs)
  ) {
    throw new TypeError("Cache ages and page identities must be arrays.");
  }

  const ageByKey = new Map<string, CacheResultAgeSummary["pages"][number]>();
  for (const page of ages.pages) {
    if (
      typeof page !== "object" ||
      page === null ||
      typeof page.source !== "string" ||
      page.source.length === 0 ||
      !Number.isSafeInteger(page.page) ||
      page.page < 1 ||
      (page.outcome !== "success" && page.outcome !== "skipped") ||
      typeof page.empty !== "boolean" ||
      typeof page.fromCache !== "boolean" ||
      (page.fetchedAt !== null &&
        (typeof page.fetchedAt !== "number" ||
          !Number.isFinite(page.fetchedAt))) ||
      (page.retryAt !== undefined &&
        (typeof page.retryAt !== "number" || !Number.isFinite(page.retryAt)))
    ) {
      throw new RangeError("Invalid cache page age entry.");
    }
    const key = JSON.stringify([page.source, page.page]);
    if (ageByKey.has(key))
      throw new RangeError("Duplicate cache page age entry.");
    ageByKey.set(key, page);
  }

  const identityByKey = new Map<string, readonly string[]>();
  for (const input of inputs) {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof input.source !== "string" ||
      input.source.length === 0 ||
      !Number.isSafeInteger(input.page) ||
      input.page < 1
    ) {
      throw new RangeError("Invalid page result identities.");
    }
    const key = JSON.stringify([input.source, input.page]);
    const age = ageByKey.get(key);
    if (!age)
      throw new RangeError("Page identities have no matching cache age entry.");
    if (identityByKey.has(key))
      throw new RangeError("Duplicate page result identity entry.");
    const identities = copyValidatedIdentities(input.identities);
    if (age.outcome === "skipped" && identities.length > 0) {
      throw new RangeError("Skipped cache page cannot report identities.");
    }
    if (age.outcome === "success" && age.empty && identities.length > 0) {
      throw new RangeError("Empty cache page cannot report identities.");
    }
    identityByKey.set(key, identities);
  }
  if (identityByKey.size !== ageByKey.size) {
    throw new RangeError(
      "Every cache page must have caller supplied identities.",
    );
  }

  const pages: MixedAgePageSummary[] = [];
  const grouped = new Map<
    string,
    Map<string, Map<number, MixedAgeOverlapOccurrence>>
  >();
  for (const [key, age] of ageByKey) {
    const identities = identityByKey.get(key)!;
    pages.push(
      Object.freeze({
        source: age.source,
        page: age.page,
        outcome: age.outcome,
        fetchedAt: age.fetchedAt,
        fromCache: age.fromCache,
        identityCount: identities.length,
        ...(age.retryAt === undefined ? {} : { retryAt: age.retryAt }),
      }),
    );
    if (age.outcome === "skipped") continue;
    const counts = new Map<string, number>();
    for (const identity of identities)
      counts.set(identity, (counts.get(identity) ?? 0) + 1);
    for (const [identity, count] of counts) {
      const byIdentity = grouped.get(age.source) ?? new Map();
      const byPage = byIdentity.get(identity) ?? new Map();
      const occurrence = Object.freeze({
        source: age.source,
        page: age.page,
        fetchedAt: age.fetchedAt,
        fromCache: age.fromCache,
        count,
      });
      byPage.set(age.page, occurrence);
      byIdentity.set(identity, byPage);
      grouped.set(age.source, byIdentity);
    }
  }

  pages.sort((a, b) => compareText(a.source, b.source) || a.page - b.page);
  const overlaps: MixedAgePageOverlap[] = [];
  for (const [source, byIdentity] of grouped) {
    for (const [identity, occurrence] of byIdentity) {
      const occurrences = [...occurrence.values()].sort(
        (a, b) => a.page - b.page,
      );
      const withinResponse = occurrences.some((entry) => entry.count > 1);
      if (occurrences.length === 1 && !withinResponse) continue;
      const timesKnown = occurrences.every((entry) => entry.fetchedAt !== null);
      const allSameAge =
        timesKnown &&
        occurrences.every(
          (entry) => entry.fetchedAt === occurrences[0].fetchedAt,
        );
      const hasFresh = occurrences.some((entry) => !entry.fromCache);
      const hasReused = occurrences.some((entry) => entry.fromCache);
      const kind: MixedAgeOverlapKind =
        occurrences.length === 1
          ? "within-response"
          : !timesKnown
            ? "unknown-age-pages"
            : hasFresh && hasReused
              ? "fresh-and-reused-pages"
              : allSameAge
                ? "same-age-pages"
                : "different-age-pages";
      overlaps.push(
        Object.freeze({
          source,
          identity,
          kind,
          withinResponse,
          sameAge: timesKnown ? allSameAge : null,
          occurrences: Object.freeze(occurrences),
        }),
      );
    }
  }
  overlaps.sort(
    (a, b) =>
      compareText(a.source, b.source) || compareText(a.identity, b.identity),
  );
  return Object.freeze({
    pages: Object.freeze(pages),
    overlaps: Object.freeze(overlaps),
  });
}
