/** Compare how the same supplied approval facts relate to two belt revisions. */

import {
  reconcileMixedBeltFacts,
  type MixedBeltFactReconciliation,
  type OrphanApprovalFact,
} from "./approval-orphan-facts.ts";
import type { MixedBeltDecisionInput } from "./mixed-belt-decisions.ts";
import type { Belt } from "./belt-reader.ts";

export type ApprovalFactClassification =
  "corresponding" | "orphan" | "version-mismatch";

export type ApprovalFactChange =
  | "unchanged"
  | "member-left"
  | "version-changed"
  | "member-returned"
  | "member-returned-at-different-version"
  | "version-returned"
  | "member-left-after-version-mismatch";

export interface ApprovalFactRevisionStatus {
  readonly classification: ApprovalFactClassification;
  readonly fact: OrphanApprovalFact["fact"];
}

export interface ApprovalFactReassignment {
  readonly kind: OrphanApprovalFact["kind"];
  /** Position in the original kind-specific fact array. */
  readonly index: number;
  readonly previous: ApprovalFactRevisionStatus;
  readonly current: ApprovalFactRevisionStatus;
  readonly change: ApprovalFactChange;
}

export interface ApprovalFactReassignmentReview {
  /** Original per-revision outputs, including every decision and its outcome. */
  readonly previous: MixedBeltFactReconciliation;
  readonly current: MixedBeltFactReconciliation;
  readonly facts: readonly ApprovalFactReassignment[];
}

export interface ApprovalFactReassignmentReviewInput extends Omit<
  MixedBeltDecisionInput,
  "belt"
> {
  readonly previousBelt: Pick<Belt, "items">;
  readonly currentBelt: Pick<Belt, "items">;
}

function classificationKey(
  kind: OrphanApprovalFact["kind"],
  index: number,
): string {
  return `${kind}\0${index}`;
}

function buildClassificationMap(
  result: MixedBeltFactReconciliation,
): Map<string, ApprovalFactClassification> {
  const classifications = new Map<string, ApprovalFactClassification>();
  for (const entry of result.orphanFacts) {
    classifications.set(classificationKey(entry.kind, entry.index), "orphan");
  }
  for (const entry of result.versionMismatches) {
    const key = classificationKey(entry.kind, entry.index);
    // Preserve orphan precedence if an entry appears in both arrays.
    if (!classifications.has(key)) {
      classifications.set(key, "version-mismatch");
    }
  }
  return classifications;
}

function changeBetween(
  previous: ApprovalFactClassification,
  current: ApprovalFactClassification,
): ApprovalFactChange {
  if (previous === current) return "unchanged";
  if (previous === "corresponding") {
    return current === "orphan" ? "member-left" : "version-changed";
  }
  if (previous === "orphan") {
    return current === "corresponding"
      ? "member-returned"
      : current === "version-mismatch"
        ? "member-returned-at-different-version"
        : "unchanged";
  }
  return current === "corresponding"
    ? "version-returned"
    : "member-left-after-version-mismatch";
}

/** Compare classifications while keeping matching separate from decisions. */
export function reviewApprovalFactReassignment(
  input: ApprovalFactReassignmentReviewInput,
): ApprovalFactReassignmentReview {
  const previous = reconcileMixedBeltFacts({
    ...input,
    belt: input.previousBelt,
  });
  const current = reconcileMixedBeltFacts({
    ...input,
    belt: input.currentBelt,
  });
  const previousClassifications = buildClassificationMap(previous);
  const currentClassifications = buildClassificationMap(current);
  const facts: ApprovalFactReassignment[] = [];

  input.skillFacts.forEach((fact, index) => {
    const key = classificationKey("skill", index);
    const before = previousClassifications.get(key) ?? "corresponding";
    const after = currentClassifications.get(key) ?? "corresponding";
    facts.push(
      Object.freeze({
        kind: "skill",
        index,
        previous: Object.freeze({ classification: before, fact }),
        current: Object.freeze({ classification: after, fact }),
        change: changeBetween(before, after),
      }),
    );
  });
  input.toolFacts.forEach((fact, index) => {
    const key = classificationKey("tool", index);
    const before = previousClassifications.get(key) ?? "corresponding";
    const after = currentClassifications.get(key) ?? "corresponding";
    facts.push(
      Object.freeze({
        kind: "tool",
        index,
        previous: Object.freeze({ classification: before, fact }),
        current: Object.freeze({ classification: after, fact }),
        change: changeBetween(before, after),
      }),
    );
  });

  return Object.freeze({ previous, current, facts: Object.freeze(facts) });
}
