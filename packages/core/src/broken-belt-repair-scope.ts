import type { BeltHealth, BrokenItem } from "./broken-belts.ts";

export type BrokenPinReason = BrokenItem["reason"];

export type BrokenPinReference = {
  belt: string;
  path: string;
  name: string;
  reason: BrokenPinReason;
};

export type PinScopeKind = "single-folder" | "multiple-folders";

export type BrokenPinGroup = {
  repo: string;
  commit: string;
  scope: PinScopeKind;
  sharedAcrossBelts: boolean;
  belts: string[];
  paths: string[];
  reasons: BrokenPinReason[];
  references: BrokenPinReference[];
};

export type UncheckedBeltTotal = {
  belt: string;
  unchecked: number;
};

export type BrokenBeltRepairScope = {
  groups: BrokenPinGroup[];
  unchecked: UncheckedBeltTotal[];
  totalUnchecked: number;
};

export type FindOtherBrokenBeltsQuery = {
  repo: string;
  commit: string;
  excludeBelt?: string;
};

const VALID_REASONS = new Set<string>(["not-found", "moved", "not-member"]);

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function pinKey(repo: string, commit: string): string {
  return JSON.stringify([repo, commit]);
}

function referenceKey(ref: BrokenPinReference): string {
  return JSON.stringify([ref.belt, ref.path, ref.name, ref.reason]);
}

function assertNonEmptyString(label: string, value: unknown): void {
  if (typeof value !== "string" || value.length === 0) {
    throw new RangeError(`${label} must be a non-empty string`);
  }
}

function assertValidHealth(entry: BeltHealth): void {
  assertNonEmptyString("belt name", entry.belt);
  if (!Number.isInteger(entry.unchecked) || entry.unchecked < 0) {
    throw new RangeError("unchecked count must be a non-negative integer");
  }
  for (const item of entry.broken) {
    assertNonEmptyString("broken item repo", item.repo);
    assertNonEmptyString("broken item commit", item.commit);
    assertNonEmptyString("broken item path", item.path);
    assertNonEmptyString("broken item name", item.name);
    if (!VALID_REASONS.has(item.reason)) {
      throw new RangeError(
        `broken item has invalid reason: ${String(item.reason)}`,
      );
    }
  }
}

function summarizeGroup(
  repo: string,
  commit: string,
  references: readonly BrokenPinReference[],
): BrokenPinGroup {
  const beltSet = new Set<string>();
  const pathSet = new Set<string>();
  const reasonSet = new Set<BrokenPinReason>();
  const cloned = references.map((ref) => {
    beltSet.add(ref.belt);
    pathSet.add(ref.path);
    reasonSet.add(ref.reason);
    return {
      belt: ref.belt,
      path: ref.path,
      name: ref.name,
      reason: ref.reason,
    };
  });

  cloned.sort(
    (a, b) =>
      compareText(a.belt, b.belt) ||
      compareText(a.path, b.path) ||
      compareText(a.name, b.name) ||
      compareText(a.reason, b.reason),
  );

  const belts = [...beltSet].sort(compareText);
  const paths = [...pathSet].sort(compareText);
  const reasons = [...reasonSet].sort(compareText);

  return {
    repo,
    commit,
    scope: paths.length > 1 ? "multiple-folders" : "single-folder",
    sharedAcrossBelts: belts.length > 1,
    belts,
    paths,
    reasons,
    references: cloned,
  };
}

export function buildBrokenBeltRepairScope(
  health: readonly BeltHealth[],
): BrokenBeltRepairScope {
  const grouped = new Map<
    string,
    {
      repo: string;
      commit: string;
      seen: Set<string>;
      references: BrokenPinReference[];
    }
  >();
  const uncheckedByBelt = new Map<string, number>();
  let totalUnchecked = 0;

  for (const entry of health) {
    assertValidHealth(entry);

    if (entry.unchecked > 0) {
      uncheckedByBelt.set(
        entry.belt,
        (uncheckedByBelt.get(entry.belt) ?? 0) + entry.unchecked,
      );
      totalUnchecked += entry.unchecked;
    }

    for (const item of entry.broken) {
      const key = pinKey(item.repo, item.commit);
      let bucket = grouped.get(key);
      if (!bucket) {
        bucket = {
          repo: item.repo,
          commit: item.commit,
          seen: new Set<string>(),
          references: [],
        };
        grouped.set(key, bucket);
      }

      const ref: BrokenPinReference = {
        belt: entry.belt,
        path: item.path,
        name: item.name,
        reason: item.reason,
      };
      const refId = referenceKey(ref);
      if (bucket.seen.has(refId)) continue;
      bucket.seen.add(refId);
      bucket.references.push(ref);
    }
  }

  const groups = [...grouped.values()]
    .map((bucket) =>
      summarizeGroup(bucket.repo, bucket.commit, bucket.references),
    )
    .sort(
      (a, b) => compareText(a.repo, b.repo) || compareText(a.commit, b.commit),
    );

  const unchecked = [...uncheckedByBelt.entries()]
    .map(([belt, count]) => ({ belt, unchecked: count }))
    .sort((a, b) => compareText(a.belt, b.belt));

  return { groups, unchecked, totalUnchecked };
}

export function findOtherBrokenBeltsForPin(
  scope: BrokenBeltRepairScope,
  query: FindOtherBrokenBeltsQuery,
): BrokenPinGroup | null {
  assertNonEmptyString("query repo", query.repo);
  assertNonEmptyString("query commit", query.commit);

  const group = scope.groups.find(
    (candidate) =>
      candidate.repo === query.repo && candidate.commit === query.commit,
  );
  if (!group) return null;

  const references =
    query.excludeBelt === undefined
      ? group.references
      : group.references.filter((ref) => ref.belt !== query.excludeBelt);

  if (references.length === 0) return null;

  return summarizeGroup(group.repo, group.commit, references);
}
