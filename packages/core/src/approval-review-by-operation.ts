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

interface ApprovalOperationReviewMember {
  readonly kind: "skill" | "tool";
  readonly key: string;
  readonly itemId: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
  readonly name: string;
}

export interface ApprovalOperationReviewEntry extends ApprovalOperationReviewMember {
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

export interface ApprovalOperationReviewRecord {
  /** Zero-based position in the original array for this operation. */
  readonly position: number;
  readonly decision: ApprovalOperationReviewDecision;
}

export interface ApprovalOperationReviewSide {
  readonly status: "absent" | "unique" | "ambiguous";
  readonly records: readonly ApprovalOperationReviewRecord[];
}

export interface DetailedApprovalOperationReviewEntry extends ApprovalOperationReviewMember {
  readonly download: ApprovalOperationReviewSide;
  readonly load: ApprovalOperationReviewSide;
  readonly downloadQuestion: boolean | null;
  readonly loadQuestion: boolean | null;
  /** Null unless both operations have exactly one decision. */
  readonly versionMismatch: boolean | null;
}

export interface DetailedApprovalOperationReview {
  readonly entries: readonly DetailedApprovalOperationReviewEntry[];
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

function* pairDecisions(
  downloadDecisions: readonly MixedBeltDecision[],
  loadDecisions: readonly MixedBeltDecision[],
) {
  if (!Array.isArray(downloadDecisions) || !Array.isArray(loadDecisions)) {
    throw new TypeError("Download and load decisions must be arrays.");
  }

  const groups = new Map<
    string,
    {
      download: ApprovalOperationReviewRecord[];
      load: ApprovalOperationReviewRecord[];
    }
  >();
  for (const [operation, decisions] of [
    ["download", downloadDecisions],
    ["load", loadDecisions],
  ] as const) {
    for (const [position, decision] of decisions.entries()) {
      const key =
        decision && typeof decision === "object" ? identity(decision) : null;
      if (key === null) continue;
      const group = groups.get(key) ?? { download: [], load: [] };
      group[operation].push({ position, decision });
      groups.set(key, group);
    }
  }

  for (const key of [...groups.keys()].sort(compareText)) {
    const { download, load } = groups.get(key)!;
    const d = download.length === 1 ? download[0].decision : null;
    const l = load.length === 1 ? load[0].decision : null;
    // The fallback supplies member labels only, never a decision for comparison.
    const base = d ?? l ?? (download[0] ?? load[0]).decision;
    yield {
      member: {
        kind: base.kind,
        key,
        itemId: base.itemId,
        repo: base.repo,
        path: base.path,
        server: base.server,
        name: base.name,
      },
      download,
      load,
      downloadDecision: d,
      loadDecision: l,
      downloadQuestion: d?.requiresHumanApproval ?? null,
      loadQuestion: l?.requiresHumanApproval ?? null,
      versionMismatch: d && l ? d.version !== l.version : null,
    };
  }
}

function detailSide(
  records: readonly ApprovalOperationReviewRecord[],
): ApprovalOperationReviewSide {
  return Object.freeze({
    status:
      records.length === 0
        ? "absent"
        : records.length === 1
          ? "unique"
          : "ambiguous",
    records: Object.freeze(
      records.map(({ position, decision }) =>
        Object.freeze({ position, decision: snapshot(decision) }),
      ),
    ),
  });
}

/** Retain every decision in input order. Even identical repeats are ambiguous. */
export function compareApprovalReviewByOperationDetailed(
  downloadDecisions: readonly MixedBeltDecision[],
  loadDecisions: readonly MixedBeltDecision[],
): DetailedApprovalOperationReview {
  const entries: DetailedApprovalOperationReviewEntry[] = [];
  for (const pair of pairDecisions(downloadDecisions, loadDecisions)) {
    entries.push(
      Object.freeze({
        ...pair.member,
        download: detailSide(pair.download),
        load: detailSide(pair.load),
        downloadQuestion: pair.downloadQuestion,
        loadQuestion: pair.loadQuestion,
        versionMismatch: pair.versionMismatch,
      }),
    );
  }
  return Object.freeze({ entries: Object.freeze(entries) });
}

/** The compact review treats absent and ambiguous decisions as missing. */
export function compareApprovalReviewByOperation(
  downloadDecisions: readonly MixedBeltDecision[],
  loadDecisions: readonly MixedBeltDecision[],
): ApprovalOperationReview {
  const entries: ApprovalOperationReviewEntry[] = [];
  for (const pair of pairDecisions(downloadDecisions, loadDecisions)) {
    const { downloadDecision, loadDecision, downloadQuestion, loadQuestion } =
      pair;
    entries.push(
      Object.freeze({
        ...pair.member,
        download: downloadDecision === null ? null : snapshot(downloadDecision),
        load: loadDecision === null ? null : snapshot(loadDecision),
        downloadQuestion,
        loadQuestion,
        questionAtBoth: downloadQuestion === true && loadQuestion === true,
        questionOnlyAtDownload:
          downloadQuestion === true && loadQuestion === false,
        questionOnlyAtLoad: downloadQuestion === false && loadQuestion === true,
        versionMismatch: pair.versionMismatch ?? false,
        missingDownload: downloadDecision === null,
        missingLoad: loadDecision === null,
      }),
    );
  }

  return Object.freeze({ entries: Object.freeze(entries) });
}
