/** Compare how the same supplied approval facts relate to two belt revisions. */

import {
  detachApprovalFact,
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

function classificationAt(
  result: MixedBeltFactReconciliation,
  kind: OrphanApprovalFact["kind"],
  index: number,
): ApprovalFactClassification {
  if (
    result.orphanFacts.some(
      (entry) => entry.kind === kind && entry.index === index,
    )
  ) {
    return "orphan";
  }
  if (
    result.versionMismatches.some(
      (entry) => entry.kind === kind && entry.index === index,
    )
  ) {
    return "version-mismatch";
  }
  return "corresponding";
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
  const skillFacts = Array.isArray(input.skillFacts)
    ? input.skillFacts.map((fact) => detachApprovalFact(fact))
    : input.skillFacts;
  const toolFacts = Array.isArray(input.toolFacts)
    ? input.toolFacts.map((fact) => detachApprovalFact(fact))
    : input.toolFacts;
  const snapshot = {
    ...input,
    skillFacts,
    toolFacts,
  };
  const previous = reconcileMixedBeltFacts({
    ...snapshot,
    belt: input.previousBelt,
  });
  const current = reconcileMixedBeltFacts({
    ...snapshot,
    belt: input.currentBelt,
  });
  const facts: ApprovalFactReassignment[] = [];

  skillFacts.forEach((fact, index) => {
    const before = classificationAt(previous, "skill", index);
    const after = classificationAt(current, "skill", index);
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
  toolFacts.forEach((fact, index) => {
    const before = classificationAt(previous, "tool", index);
    const after = classificationAt(current, "tool", index);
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
