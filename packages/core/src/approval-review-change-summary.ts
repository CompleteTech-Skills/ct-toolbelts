/** Pure comparison of two decideMixedBelt results for human review. */

import type { ApprovalOutcome } from "./approval-decisions.ts";
import type { MixedBeltDecision } from "./mixed-belt-decisions.ts";

export type ApprovalReviewChangeKind =
  "version" | "outcome" | "human-review" | "name" | "reason";

export interface ApprovalReviewDecisionSnapshot {
  readonly kind: "skill" | "tool";
  readonly itemId: string;
  readonly name: string;
  readonly version: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
  readonly outcome: ApprovalOutcome;
  readonly reason: string;
  readonly requiresHumanApproval: boolean;
}

export interface ApprovalReviewMemberEntry {
  readonly kind: "skill" | "tool";
  readonly key: string;
  readonly itemId: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
  readonly name: string;
  readonly decision: ApprovalReviewDecisionSnapshot;
}

export interface ApprovalReviewPairedEntry {
  readonly kind: "skill" | "tool";
  readonly key: string;
  readonly itemId: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
  readonly previous: ApprovalReviewDecisionSnapshot;
  readonly next: ApprovalReviewDecisionSnapshot;
  readonly versionChanged: boolean;
  readonly outcomeChanged: boolean;
  readonly humanReviewChanged: boolean;
  readonly nameChanged: boolean;
  readonly reasonChanged: boolean;
  readonly requiresDifferentDecision: boolean;
  readonly changes: readonly ApprovalReviewChangeKind[];
}

export interface ApprovalReviewUnresolvedEntry {
  readonly kind: "skill" | "tool" | "unknown";
  readonly key: string | null;
  readonly itemId: string | null;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
  readonly reason: string;
  readonly previous: readonly unknown[];
  readonly next: readonly unknown[];
}

export interface ApprovalReviewChangeCounts {
  readonly added: number;
  readonly removed: number;
  readonly changed: number;
  readonly unchanged: number;
  readonly unresolved: number;
  readonly versionChanged: number;
  readonly outcomeChanged: number;
  readonly humanReviewChanged: number;
  readonly nameChanged: number;
  readonly requiresDifferentDecision: number;
}

export interface ApprovalReviewChangeSummary {
  readonly added: readonly ApprovalReviewMemberEntry[];
  readonly removed: readonly ApprovalReviewMemberEntry[];
  readonly changed: readonly ApprovalReviewPairedEntry[];
  readonly unchanged: readonly ApprovalReviewPairedEntry[];
  readonly unresolved: readonly ApprovalReviewUnresolvedEntry[];
  readonly counts: ApprovalReviewChangeCounts;
}

const VALID_OUTCOMES: ReadonlySet<string> = new Set([
  "allowed",
  "approval-required",
  "soft-warning",
  "paused",
  "unverified",
]);

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function exactNonblank(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.trim() === value
  );
}

function identityPart(value: unknown): value is string {
  return exactNonblank(value) && !value.includes("/");
}

function isValidOutcome(value: unknown): value is ApprovalOutcome {
  return typeof value === "string" && VALID_OUTCOMES.has(value);
}

function cloneUnknownRecord(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  const record = value as Record<string, unknown>;
  const copy: Record<string, unknown> = {};
  for (const key of [
    "kind",
    "itemId",
    "name",
    "version",
    "repo",
    "path",
    "server",
    "outcome",
    "reason",
    "requiresHumanApproval",
  ]) {
    if (Object.hasOwn(record, key)) {
      copy[key] = record[key];
    }
  }
  return Object.freeze(copy);
}

interface ParsedEntry {
  readonly key: string;
  readonly snapshot: ApprovalReviewDecisionSnapshot;
}

function parseEntry(
  raw: unknown,
):
  | { readonly ok: true; readonly entry: ParsedEntry }
  | { readonly ok: false; readonly unresolved: ApprovalReviewUnresolvedEntry } {
  if (raw === null || typeof raw !== "object") {
    return {
      ok: false,
      unresolved: Object.freeze({
        kind: "unknown",
        key: null,
        itemId: null,
        repo: null,
        path: null,
        server: null,
        reason: "Decision entry is missing or not an object.",
        previous: Object.freeze([]),
        next: Object.freeze([]),
      }),
    };
  }

  const record = raw as Record<string, unknown>;
  const kind = record.kind;
  const repo = typeof record.repo === "string" ? record.repo : null;
  const path = typeof record.path === "string" ? record.path : null;
  const server = typeof record.server === "string" ? record.server : null;
  const itemId = typeof record.itemId === "string" ? record.itemId : null;

  if (kind !== "skill" && kind !== "tool") {
    return {
      ok: false,
      unresolved: Object.freeze({
        kind: "unknown",
        key: null,
        itemId,
        repo,
        path,
        server,
        reason: "Decision entry has an unknown member kind.",
        previous: Object.freeze([]),
        next: Object.freeze([]),
      }),
    };
  }

  let key: string;
  if (kind === "skill") {
    if (!exactNonblank(record.repo) || !exactNonblank(record.path)) {
      return {
        ok: false,
        unresolved: Object.freeze({
          kind: "skill",
          key: null,
          itemId,
          repo,
          path,
          server: null,
          reason:
            "Skill entry is missing a valid repository or folder identity.",
          previous: Object.freeze([]),
          next: Object.freeze([]),
        }),
      };
    }
    key = `skill\0${record.repo}\0${record.path}`;
  } else {
    if (!identityPart(record.server) || !identityPart(record.name)) {
      return {
        ok: false,
        unresolved: Object.freeze({
          kind: "tool",
          key: null,
          itemId,
          repo: null,
          path: null,
          server,
          reason: "Tool entry is missing a valid server or tool name identity.",
          previous: Object.freeze([]),
          next: Object.freeze([]),
        }),
      };
    }
    key = `tool\0${record.server}\0${record.name}`;
  }

  if (
    !isValidOutcome(record.outcome) ||
    typeof record.requiresHumanApproval !== "boolean" ||
    typeof record.version !== "string" ||
    typeof record.name !== "string" ||
    typeof record.itemId !== "string" ||
    typeof record.reason !== "string"
  ) {
    return {
      ok: false,
      unresolved: Object.freeze({
        kind,
        key,
        itemId,
        repo: kind === "skill" ? (record.repo as string) : null,
        path: kind === "skill" ? (record.path as string) : null,
        server: kind === "tool" ? (record.server as string) : null,
        reason: "Decision entry has missing or invalid decision fields.",
        previous: Object.freeze([]),
        next: Object.freeze([]),
      }),
    };
  }

  const snapshot: ApprovalReviewDecisionSnapshot = Object.freeze({
    kind,
    itemId: record.itemId,
    name: record.name,
    version: record.version,
    repo: kind === "skill" ? (record.repo as string) : null,
    path: kind === "skill" ? (record.path as string) : null,
    server: kind === "tool" ? (record.server as string) : null,
    outcome: record.outcome,
    reason: record.reason,
    requiresHumanApproval: record.requiresHumanApproval,
  });

  return {
    ok: true,
    entry: { key, snapshot },
  };
}

function indexSide(
  decisions: readonly MixedBeltDecision[],
  side: "previous" | "next",
): {
  readonly byKey: Map<string, ApprovalReviewDecisionSnapshot[]>;
  readonly invalid: ApprovalReviewUnresolvedEntry[];
} {
  const byKey = new Map<string, ApprovalReviewDecisionSnapshot[]>();
  const invalid: ApprovalReviewUnresolvedEntry[] = [];

  for (const raw of decisions) {
    const parsed = parseEntry(raw);
    if (!parsed.ok) {
      const cloned = cloneUnknownRecord(raw);
      invalid.push(
        Object.freeze({
          ...parsed.unresolved,
          previous:
            side === "previous" ? Object.freeze([cloned]) : Object.freeze([]),
          next: side === "next" ? Object.freeze([cloned]) : Object.freeze([]),
        }),
      );
      continue;
    }
    const existing = byKey.get(parsed.entry.key);
    if (existing) {
      existing.push(parsed.entry.snapshot);
    } else {
      byKey.set(parsed.entry.key, [parsed.entry.snapshot]);
    }
  }

  return { byKey, invalid };
}

function memberEntry(
  key: string,
  snapshot: ApprovalReviewDecisionSnapshot,
): ApprovalReviewMemberEntry {
  return Object.freeze({
    kind: snapshot.kind,
    key,
    itemId: snapshot.itemId,
    repo: snapshot.repo,
    path: snapshot.path,
    server: snapshot.server,
    name: snapshot.name,
    decision: snapshot,
  });
}

function pairEntry(
  key: string,
  previous: ApprovalReviewDecisionSnapshot,
  next: ApprovalReviewDecisionSnapshot,
): ApprovalReviewPairedEntry {
  const versionChanged = previous.version !== next.version;
  const outcomeChanged = previous.outcome !== next.outcome;
  const humanReviewChanged =
    previous.requiresHumanApproval !== next.requiresHumanApproval;
  const nameChanged = previous.name !== next.name;
  const reasonChanged = previous.reason !== next.reason;

  const changes: ApprovalReviewChangeKind[] = [];
  if (versionChanged) changes.push("version");
  if (outcomeChanged) changes.push("outcome");
  if (humanReviewChanged) changes.push("human-review");
  if (nameChanged) changes.push("name");
  if (reasonChanged) changes.push("reason");

  return Object.freeze({
    kind: next.kind,
    key,
    itemId: next.itemId,
    repo: next.repo,
    path: next.path,
    server: next.server,
    previous,
    next,
    versionChanged,
    outcomeChanged,
    humanReviewChanged,
    nameChanged,
    reasonChanged,
    requiresDifferentDecision: outcomeChanged || humanReviewChanged,
    changes: Object.freeze(changes),
  });
}

/**
 * Compare two decideMixedBelt results without combining rows into a belt
 * permission. Skills pair by repository and folder; tools pair by server and
 * name. Ambiguous or malformed entries remain visibly unresolved.
 */
export function summarizeApprovalReviewChanges(
  previous: readonly MixedBeltDecision[],
  next: readonly MixedBeltDecision[],
): ApprovalReviewChangeSummary {
  if (!Array.isArray(previous) || !Array.isArray(next)) {
    throw new TypeError(
      "Both previous and next decideMixedBelt results must be arrays.",
    );
  }

  const prevIndexed = indexSide(previous, "previous");
  const nextIndexed = indexSide(next, "next");

  const allKeys = new Set<string>([
    ...prevIndexed.byKey.keys(),
    ...nextIndexed.byKey.keys(),
  ]);
  const sortedKeys = [...allKeys].sort(compareText);

  const added: ApprovalReviewMemberEntry[] = [];
  const removed: ApprovalReviewMemberEntry[] = [];
  const changed: ApprovalReviewPairedEntry[] = [];
  const unchanged: ApprovalReviewPairedEntry[] = [];
  const unresolved: ApprovalReviewUnresolvedEntry[] = [
    ...prevIndexed.invalid,
    ...nextIndexed.invalid,
  ];

  let versionChangedCount = 0;
  let outcomeChangedCount = 0;
  let humanReviewChangedCount = 0;
  let nameChangedCount = 0;
  let requiresDifferentDecisionCount = 0;

  for (const key of sortedKeys) {
    const prevList = prevIndexed.byKey.get(key) ?? [];
    const nextList = nextIndexed.byKey.get(key) ?? [];

    if (prevList.length > 1 || nextList.length > 1) {
      const sample = nextList[0] ?? prevList[0];
      unresolved.push(
        Object.freeze({
          kind: sample.kind,
          key,
          itemId: sample.itemId,
          repo: sample.repo,
          path: sample.path,
          server: sample.server,
          reason:
            "Multiple entries share the same member identity; match is ambiguous.",
          previous: Object.freeze([...prevList]),
          next: Object.freeze([...nextList]),
        }),
      );
      continue;
    }

    if (prevList.length === 0 && nextList.length === 1) {
      added.push(memberEntry(key, nextList[0]));
      continue;
    }

    if (prevList.length === 1 && nextList.length === 0) {
      removed.push(memberEntry(key, prevList[0]));
      continue;
    }

    const paired = pairEntry(key, prevList[0], nextList[0]);
    if (paired.versionChanged) versionChangedCount += 1;
    if (paired.outcomeChanged) outcomeChangedCount += 1;
    if (paired.humanReviewChanged) humanReviewChangedCount += 1;
    if (paired.nameChanged) nameChangedCount += 1;
    if (paired.requiresDifferentDecision) requiresDifferentDecisionCount += 1;

    if (paired.changes.length > 0) {
      changed.push(paired);
    } else {
      unchanged.push(paired);
    }
  }

  unresolved.sort((left, right) => {
    const kindOrder = compareText(left.kind, right.kind);
    if (kindOrder !== 0) return kindOrder;
    return compareText(left.key ?? "", right.key ?? "");
  });

  const counts: ApprovalReviewChangeCounts = Object.freeze({
    added: added.length,
    removed: removed.length,
    changed: changed.length,
    unchanged: unchanged.length,
    unresolved: unresolved.length,
    versionChanged: versionChangedCount,
    outcomeChanged: outcomeChangedCount,
    humanReviewChanged: humanReviewChangedCount,
    nameChanged: nameChangedCount,
    requiresDifferentDecision: requiresDifferentDecisionCount,
  });

  return Object.freeze({
    added: Object.freeze(added),
    removed: Object.freeze(removed),
    changed: Object.freeze(changed),
    unchanged: Object.freeze(unchanged),
    unresolved: Object.freeze(unresolved),
    counts,
  });
}
