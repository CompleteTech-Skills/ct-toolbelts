/** Read-only comparison of download and load approval questions. */

import type { ApprovalOutcome } from "./approval-decisions.ts";
import type { MixedBeltDecision } from "./mixed-belt-decisions.ts";

export interface ApprovalOperationReviewDecision {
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

export interface ApprovalOperationReviewEntry {
  readonly kind: "skill" | "tool";
  readonly key: string;
  readonly itemId: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
  readonly name: string;
  readonly download: ApprovalOperationReviewDecision | null;
  readonly load: ApprovalOperationReviewDecision | null;
  readonly downloadQuestion: boolean | null;
  readonly loadQuestion: boolean | null;
  readonly questionAtBoth: boolean;
  readonly questionOnlyAtDownload: boolean;
  readonly questionOnlyAtLoad: boolean;
  readonly versionMismatch: boolean;
  readonly missingDownload: boolean;
  readonly missingLoad: boolean;
}

export interface ApprovalOperationReview {
  readonly entries: readonly ApprovalOperationReviewEntry[];
}

function exactNonblank(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.trim() === value
  );
}

function identityPart(value: unknown): value is string {
  return exactNonblank(value) && !value.includes("/");
}

function identity(decision: MixedBeltDecision): string | null {
  if (decision.kind === "skill") {
    if (!exactNonblank(decision.repo) || !exactNonblank(decision.path))
      return null;
    return `skill\0${decision.repo}\0${decision.path}`;
  }
  if (!identityPart(decision.server) || !identityPart(decision.name))
    return null;
  return `tool\0${decision.server}\0${decision.name}`;
}

function snapshot(
  decision: MixedBeltDecision,
): ApprovalOperationReviewDecision {
  return Object.freeze({
    kind: decision.kind,
    itemId: decision.itemId,
    name: decision.name,
    version: decision.version,
    repo: decision.repo,
    path: decision.path,
    server: decision.server,
    outcome: decision.outcome,
    reason: decision.reason,
    requiresHumanApproval: decision.requiresHumanApproval,
  });
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Pair decisions by member identity while keeping each operation independent. */
export function compareApprovalReviewByOperation(
  downloadDecisions: readonly MixedBeltDecision[],
  loadDecisions: readonly MixedBeltDecision[],
): ApprovalOperationReview {
  if (!Array.isArray(downloadDecisions) || !Array.isArray(loadDecisions)) {
    throw new TypeError("Download and load decisions must be arrays.");
  }

  const download = new Map<string, MixedBeltDecision[]>();
  const load = new Map<string, MixedBeltDecision[]>();
  for (const [decisions, target] of [
    [downloadDecisions, download],
    [loadDecisions, load],
  ] as const) {
    for (const decision of decisions) {
      const key =
        decision && typeof decision === "object" ? identity(decision) : null;
      if (key === null) continue;
      const matches = target.get(key) ?? [];
      matches.push(decision);
      target.set(key, matches);
    }
  }

  const keys = [...new Set([...download.keys(), ...load.keys()])].sort(
    compareText,
  );
  const entries: ApprovalOperationReviewEntry[] = [];
  for (const key of keys) {
    const downloads = download.get(key) ?? [];
    const loads = load.get(key) ?? [];
    // An ambiguous identity cannot be paired safely. Preserve it as a missing
    // counterpart rather than choosing one of the duplicate decisions.
    const d = downloads.length === 1 ? downloads[0] : null;
    const l = loads.length === 1 ? loads[0] : null;
    const base = d ?? l ?? downloads[0] ?? loads[0];
    if (base === null) continue;
    const downloadDecision = d === null ? null : snapshot(d);
    const loadDecision = l === null ? null : snapshot(l);
    const downloadQuestion = downloadDecision?.requiresHumanApproval ?? null;
    const loadQuestion = loadDecision?.requiresHumanApproval ?? null;
    entries.push(
      Object.freeze({
        kind: base.kind,
        key,
        itemId: base.itemId,
        repo: base.repo,
        path: base.path,
        server: base.server,
        name: base.name,
        download: downloadDecision,
        load: loadDecision,
        downloadQuestion,
        loadQuestion,
        questionAtBoth: downloadQuestion === true && loadQuestion === true,
        questionOnlyAtDownload:
          downloadQuestion === true && loadQuestion === false,
        questionOnlyAtLoad: downloadQuestion === false && loadQuestion === true,
        versionMismatch:
          downloadDecision !== null &&
          loadDecision !== null &&
          downloadDecision.version !== loadDecision.version,
        missingDownload: d === null,
        missingLoad: l === null,
      }),
    );
  }

  return Object.freeze({ entries: Object.freeze(entries) });
}
