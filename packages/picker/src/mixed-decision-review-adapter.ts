import type { MixedBeltDecision } from "../../core/src/mixed-belt-decisions.ts";
import type { Belt } from "../../core/src/belt-reader.ts";
import type { ApprovalRequest } from "./belt-approval.ts";
import {
  beltReviewIdentityKey,
  beltReviewRequest,
} from "./belt-review-rows.ts";
import type { BeltReviewFact, BeltReviewIdentity } from "./belt-review-rows.ts";

export type MixedDecisionAttribution = {
  readonly identity: BeltReviewIdentity;
  readonly version: string;
  readonly provider: string | null;
};

export type MixedDecisionTrustLabel = {
  readonly identity: BeltReviewIdentity;
  readonly version: string;
  readonly trust: string;
};

export type MixedDecisionFlags = {
  readonly identity: BeltReviewIdentity;
  readonly version: string;
  readonly flags: readonly string[];
};

function decisionIdentity(
  decision: MixedBeltDecision,
): BeltReviewIdentity | null {
  if (decision.kind === "skill") {
    if (decision.repo === null || decision.path === null) return null;
    return { kind: "skill", repo: decision.repo, path: decision.path };
  }
  if (decision.server === null) return null;
  return { kind: "tool", server: decision.server, name: decision.name };
}

function versionedKey(identity: BeltReviewIdentity, version: string): string {
  return JSON.stringify([beltReviewIdentityKey(identity), version]);
}

function indexByKey<
  T extends { identity: BeltReviewIdentity; version: string },
>(values: readonly T[]): Map<string, T[]> {
  const indexed = new Map<string, T[]>();
  for (const value of values) {
    const key = versionedKey(value.identity, value.version);
    const matches = indexed.get(key) ?? [];
    matches.push(value);
    indexed.set(key, matches);
  }
  return indexed;
}

/** Adapt mixed decisions and separately gathered display facts into a review request. */
export function mixedDecisionReviewRequest(
  belt: Belt,
  requestId: string,
  decisions: readonly MixedBeltDecision[],
  attributions: readonly MixedDecisionAttribution[],
  trustLabels: readonly MixedDecisionTrustLabel[],
  flags: readonly MixedDecisionFlags[],
): ApprovalRequest {
  const decisionFacts: BeltReviewFact[] = [];
  for (const decision of decisions) {
    const identity = decisionIdentity(decision);
    if (identity === null) continue;
    decisionFacts.push({
      identity,
      version: decision.version,
      decision: {
        outcome: decision.outcome,
        reason: decision.reason,
        requiresHumanApproval: decision.requiresHumanApproval,
      },
      provider: null,
      trust: "Not verified",
      flags: [],
    });
  }

  const decisionsByKey = indexByKey(decisionFacts);
  const attributionsByKey = indexByKey(attributions);
  const trustByKey = indexByKey(trustLabels);
  const flagsByKey = indexByKey(flags);
  const facts: BeltReviewFact[] = [];

  for (const [key, matches] of decisionsByKey) {
    if (matches.length !== 1) continue;
    const attributionMatches = attributionsByKey.get(key) ?? [];
    const trustMatches = trustByKey.get(key) ?? [];
    const flagMatches = flagsByKey.get(key) ?? [];
    if (
      attributionMatches.length !== 1 ||
      trustMatches.length !== 1 ||
      flagMatches.length !== 1
    ) {
      continue;
    }
    const decisionFact = matches[0];
    facts.push({
      ...decisionFact,
      provider: attributionMatches[0].provider,
      trust: trustMatches[0].trust,
      flags: flagMatches[0].flags,
    });
  }

  return beltReviewRequest(belt, requestId, facts);
}
