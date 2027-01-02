import { createHash } from "node:crypto";
import type { CommitMembershipCheck } from "./belt-commit-evidence.ts";
import type { Belt } from "./belt-reader.ts";
import { checkBeltHealthBatch } from "./broken-belt-health-batch.ts";
import type { BeltHealth, BrokenItem } from "./broken-belts.ts";
import type { CommitMembership } from "./commit-membership.ts";

export type UnfinishedPinReason =
  "offline" | "rate-limited" | "invalid-response" | "error";

export type UnfinishedPinPosition = {
  readonly belt: string;
  readonly beltIndex: number;
  readonly itemIndex: number;
  readonly name: string;
  readonly path: string;
  readonly repo: string;
  readonly commit: string;
};

export type RetryPinPair = {
  readonly repo: string;
  readonly commit: string;
};

export type UnfinishedPinEntry = {
  readonly repo: string;
  readonly commit: string;
  readonly reason: UnfinishedPinReason;
  readonly retryAt?: number;
  readonly positions: readonly UnfinishedPinPosition[];
};

export type IncompleteHealthBatch = {
  readonly edition: string;
  readonly health: readonly BeltHealth[];
  readonly unfinished: readonly UnfinishedPinEntry[];
  readonly retryList: readonly RetryPinPair[];
  readonly complete: boolean;
};

export type PinRetryResult = {
  readonly repo: string;
  readonly commit: string;
  readonly membership?: CommitMembership;
  readonly error?: unknown;
};

export type ReconcileHealthBatchResult =
  | {
      readonly ok: true;
      readonly batch: IncompleteHealthBatch;
      readonly resolvedCount: number;
      readonly remainingCount: number;
      readonly ignoredExtraPairs: readonly RetryPinPair[];
    }
  | {
      readonly ok: false;
      readonly reason: "edition-mismatch";
      readonly expectedEdition: string;
      readonly actualEdition: string;
    };

type UnresolvedRecord = {
  reason: UnfinishedPinReason;
  retryAt?: number;
};

const RETRYABLE_UNKNOWN_REASONS = new Set<string>([
  "offline",
  "rate-limited",
  "invalid-response",
]);

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function pairKey(repo: string, commit: string): string {
  return JSON.stringify([repo, commit]);
}

function brokenItemKey(item: BrokenItem): string {
  return JSON.stringify([
    item.name,
    item.repo,
    item.path,
    item.commit,
    item.reason,
  ]);
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort(compareText)) {
      if (record[key] !== undefined) {
        sorted[key] = canonicalize(record[key]);
      }
    }
    return sorted;
  }
  return value;
}

export function computeBeltBatchEdition(belts: readonly Belt[]): string {
  if (!Array.isArray(belts)) {
    throw new TypeError("Belts must be an array");
  }
  const canonical = canonicalize(belts);
  return createHash("sha256")
    .update(JSON.stringify(canonical), "utf8")
    .digest("hex");
}

function classifyMembership(
  raw: unknown,
):
  | { kind: "member" }
  | { kind: "broken"; reason: BrokenItem["reason"] }
  | { kind: "unresolved"; reason: UnfinishedPinReason; retryAt?: number } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { kind: "unresolved", reason: "invalid-response" };
  }
  const value = raw as Record<string, unknown>;
  if (value.status === "member") {
    return { kind: "member" };
  }
  if (value.status === "not-member") {
    return { kind: "broken", reason: "not-member" };
  }
  if (value.status === "unknown") {
    if (value.reason === "not-found" || value.reason === "moved") {
      return { kind: "broken", reason: value.reason };
    }
    if (
      typeof value.reason === "string" &&
      RETRYABLE_UNKNOWN_REASONS.has(value.reason)
    ) {
      const reason = value.reason as UnfinishedPinReason;
      if (typeof value.retryAt === "number" && Number.isFinite(value.retryAt)) {
        return { kind: "unresolved", reason, retryAt: value.retryAt };
      }
      return { kind: "unresolved", reason };
    }
  }
  return { kind: "unresolved", reason: "invalid-response" };
}

function freezeBrokenItem(item: BrokenItem): BrokenItem {
  return Object.freeze({
    name: item.name,
    repo: item.repo,
    path: item.path,
    commit: item.commit,
    reason: item.reason,
  });
}

function freezeBeltHealth(entry: BeltHealth): BeltHealth {
  return Object.freeze({
    belt: entry.belt,
    broken: Object.freeze(entry.broken.map(freezeBrokenItem)) as BrokenItem[],
    unchecked: entry.unchecked,
  });
}

function freezePosition(pos: UnfinishedPinPosition): UnfinishedPinPosition {
  return Object.freeze({
    belt: pos.belt,
    beltIndex: pos.beltIndex,
    itemIndex: pos.itemIndex,
    name: pos.name,
    path: pos.path,
    repo: pos.repo,
    commit: pos.commit,
  });
}

function freezePair(repo: string, commit: string): RetryPinPair {
  return Object.freeze({ repo, commit });
}

function freezeUnfinishedEntry(
  repo: string,
  commit: string,
  record: UnresolvedRecord,
  positions: readonly UnfinishedPinPosition[],
): UnfinishedPinEntry {
  const sortedPositions = [...positions].sort(
    (a, b) => a.beltIndex - b.beltIndex || a.itemIndex - b.itemIndex,
  );
  const frozenPositions = Object.freeze(sortedPositions.map(freezePosition));
  if (record.retryAt !== undefined) {
    return Object.freeze({
      repo,
      commit,
      reason: record.reason,
      retryAt: record.retryAt,
      positions: frozenPositions,
    });
  }
  return Object.freeze({
    repo,
    commit,
    reason: record.reason,
    positions: frozenPositions,
  });
}

function buildBatchSnapshot(
  edition: string,
  health: readonly BeltHealth[],
  unfinishedEntries: readonly UnfinishedPinEntry[],
): IncompleteHealthBatch {
  const sortedUnfinished = [...unfinishedEntries].sort(
    (a, b) => compareText(a.repo, b.repo) || compareText(a.commit, b.commit),
  );
  const frozenUnfinished = Object.freeze(sortedUnfinished);
  const retryList = Object.freeze(
    sortedUnfinished.map((entry) => freezePair(entry.repo, entry.commit)),
  );
  const frozenHealth = Object.freeze(health.map(freezeBeltHealth));
  return Object.freeze({
    edition,
    health: frozenHealth,
    unfinished: frozenUnfinished,
    retryList,
    complete: frozenUnfinished.length === 0,
  });
}

export async function captureIncompleteBeltHealthBatch(
  belts: readonly Belt[],
  check: CommitMembershipCheck,
): Promise<IncompleteHealthBatch> {
  if (!Array.isArray(belts)) {
    throw new TypeError("Belts must be an array");
  }
  if (typeof check !== "function") {
    throw new TypeError("Membership check must be a function");
  }

  const edition = computeBeltBatchEdition(belts);
  const unresolvedByKey = new Map<string, UnresolvedRecord>();

  const observingCheck: CommitMembershipCheck = async (repo, commit) => {
    const key = pairKey(repo, commit);
    let result: CommitMembership;
    try {
      result = await check(repo, commit);
    } catch (error) {
      unresolvedByKey.set(key, { reason: "error" });
      throw error;
    }
    const classified = classifyMembership(result);
    if (classified.kind === "unresolved") {
      unresolvedByKey.set(
        key,
        classified.retryAt === undefined
          ? { reason: classified.reason }
          : { reason: classified.reason, retryAt: classified.retryAt },
      );
    } else {
      unresolvedByKey.delete(key);
    }
    return result;
  };

  const health = await checkBeltHealthBatch(belts, observingCheck);

  const positionsByKey = new Map<
    string,
    { repo: string; commit: string; positions: UnfinishedPinPosition[] }
  >();

  for (let beltIndex = 0; beltIndex < belts.length; beltIndex++) {
    const belt = belts[beltIndex];
    if (!belt) continue;
    for (let itemIndex = 0; itemIndex < belt.items.length; itemIndex++) {
      const item = belt.items[itemIndex];
      if (!item || item.kind !== "skill") continue;
      const key = pairKey(item.repo, item.commit);
      if (!unresolvedByKey.has(key)) continue;
      let group = positionsByKey.get(key);
      if (!group) {
        group = { repo: item.repo, commit: item.commit, positions: [] };
        positionsByKey.set(key, group);
      }
      group.positions.push({
        belt: belt.name,
        beltIndex,
        itemIndex,
        name: item.name,
        path: item.path,
        repo: item.repo,
        commit: item.commit,
      });
    }
  }

  const unfinishedEntries: UnfinishedPinEntry[] = [];
  for (const [key, group] of positionsByKey) {
    const record = unresolvedByKey.get(key);
    if (!record) continue;
    unfinishedEntries.push(
      freezeUnfinishedEntry(group.repo, group.commit, record, group.positions),
    );
  }

  return buildBatchSnapshot(edition, health, unfinishedEntries);
}

export function buildPinRetryList(
  batch: IncompleteHealthBatch,
): readonly RetryPinPair[] {
  const seen = new Set<string>();
  const pairs: RetryPinPair[] = [];
  const sorted = [...batch.unfinished].sort(
    (a, b) => compareText(a.repo, b.repo) || compareText(a.commit, b.commit),
  );
  for (const entry of sorted) {
    const key = pairKey(entry.repo, entry.commit);
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push(freezePair(entry.repo, entry.commit));
  }
  return Object.freeze(pairs);
}

type NormalizedRetryOutcome =
  | { kind: "member" }
  | { kind: "broken"; reason: BrokenItem["reason"] }
  | { kind: "unresolved"; reason: UnfinishedPinReason; retryAt?: number };

function normalizeRetryEntry(entry: PinRetryResult): NormalizedRetryOutcome {
  if (entry.error !== undefined) {
    return { kind: "unresolved", reason: "error" };
  }
  if (entry.membership === undefined) {
    return { kind: "unresolved", reason: "invalid-response" };
  }
  return classifyMembership(entry.membership);
}

function sameOutcome(
  a: NormalizedRetryOutcome,
  b: NormalizedRetryOutcome,
): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "member") return true;
  if (a.kind === "broken" && b.kind === "broken") {
    return a.reason === b.reason;
  }
  if (a.kind === "unresolved" && b.kind === "unresolved") {
    return a.reason === b.reason && a.retryAt === b.retryAt;
  }
  return false;
}

export function reconcileHealthBatchRetries(
  batch: IncompleteHealthBatch,
  currentBelts: readonly Belt[],
  retryResults: readonly PinRetryResult[],
): ReconcileHealthBatchResult {
  if (!Array.isArray(currentBelts)) {
    throw new TypeError("Current belts must be an array");
  }
  if (!Array.isArray(retryResults)) {
    throw new TypeError("Retry results must be an array");
  }

  const actualEdition = computeBeltBatchEdition(currentBelts);
  if (actualEdition !== batch.edition) {
    return Object.freeze({
      ok: false,
      reason: "edition-mismatch",
      expectedEdition: batch.edition,
      actualEdition,
    });
  }

  const unfinishedKeys = new Set(
    batch.unfinished.map((entry) => pairKey(entry.repo, entry.commit)),
  );
  const outcomesByKey = new Map<string, NormalizedRetryOutcome>();
  const ignoredExtraMap = new Map<string, RetryPinPair>();

  for (const raw of retryResults) {
    if (
      typeof raw !== "object" ||
      raw === null ||
      typeof raw.repo !== "string" ||
      typeof raw.commit !== "string"
    ) {
      continue;
    }
    const key = pairKey(raw.repo, raw.commit);
    if (!unfinishedKeys.has(key)) {
      if (!ignoredExtraMap.has(key)) {
        ignoredExtraMap.set(key, freezePair(raw.repo, raw.commit));
      }
      continue;
    }
    const outcome = normalizeRetryEntry(raw);
    const existing = outcomesByKey.get(key);
    if (existing && !sameOutcome(existing, outcome)) {
      // Conflicting retry answers stay unresolved so repair is never inferred.
      outcomesByKey.set(key, {
        kind: "unresolved",
        reason: "invalid-response",
      });
    } else if (!existing) {
      outcomesByKey.set(key, outcome);
    }
  }

  const nextHealth: Array<{
    belt: string;
    broken: BrokenItem[];
    brokenKeys: Set<string>;
    unchecked: number;
  }> = batch.health.map((entry) => {
    const broken = entry.broken.map((item) => ({ ...item }));
    const brokenKeys = new Set(broken.map(brokenItemKey));
    return {
      belt: entry.belt,
      broken,
      brokenKeys,
      unchecked: entry.unchecked,
    };
  });

  const remainingUnfinished: UnfinishedPinEntry[] = [];
  let resolvedCount = 0;

  for (const entry of batch.unfinished) {
    const key = pairKey(entry.repo, entry.commit);
    const outcome = outcomesByKey.get(key);

    if (!outcome) {
      // Missing retry answer: keep unresolved; never infer repair.
      remainingUnfinished.push(
        freezeUnfinishedEntry(
          entry.repo,
          entry.commit,
          entry.retryAt === undefined
            ? { reason: entry.reason }
            : { reason: entry.reason, retryAt: entry.retryAt },
          entry.positions,
        ),
      );
      continue;
    }

    if (outcome.kind === "unresolved") {
      remainingUnfinished.push(
        freezeUnfinishedEntry(
          entry.repo,
          entry.commit,
          outcome.retryAt === undefined
            ? { reason: outcome.reason }
            : { reason: outcome.reason, retryAt: outcome.retryAt },
          entry.positions,
        ),
      );
      continue;
    }

    resolvedCount += 1;
    for (const pos of entry.positions) {
      const target = nextHealth[pos.beltIndex];
      if (!target) continue;
      target.unchecked = Math.max(0, target.unchecked - 1);
      if (outcome.kind === "broken") {
        const brokenItem: BrokenItem = {
          name: pos.name,
          repo: pos.repo,
          path: pos.path,
          commit: pos.commit,
          reason: outcome.reason,
        };
        const bKey = brokenItemKey(brokenItem);
        if (!target.brokenKeys.has(bKey)) {
          target.brokenKeys.add(bKey);
          target.broken.push(brokenItem);
        }
      }
    }
  }

  const finalizedHealth: BeltHealth[] = nextHealth.map((entry) => ({
    belt: entry.belt,
    broken: entry.broken,
    unchecked: entry.unchecked,
  }));

  const ignoredExtraPairs = Object.freeze(
    [...ignoredExtraMap.values()].sort(
      (a, b) => compareText(a.repo, b.repo) || compareText(a.commit, b.commit),
    ),
  );

  return Object.freeze({
    ok: true,
    batch: buildBatchSnapshot(
      batch.edition,
      finalizedHealth,
      remainingUnfinished,
    ),
    resolvedCount,
    remainingCount: remainingUnfinished.length,
    ignoredExtraPairs,
  });
}
