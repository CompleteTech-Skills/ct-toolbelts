import type { Belt } from "../../core/src/belt-reader.ts";
import type { ApprovalDecision } from "../../core/src/approval-decisions.ts";
import type {
  ApprovalItem,
  ApprovalOrigin,
  ApprovalRequest,
} from "./belt-approval.ts";

export type BeltReviewIdentity =
  | { kind: "skill"; repo: string; path: string }
  | { kind: "tool"; server: string; name: string };

export type BeltReviewFact = {
  identity: BeltReviewIdentity;
  version: string;
  trust: string;
  flags: readonly string[];
  provider: string | null;
  decision: ApprovalDecision;
};

export function beltReviewIdentityKey(identity: BeltReviewIdentity): string {
  return identity.kind === "skill"
    ? JSON.stringify(["skill", identity.repo, identity.path])
    : JSON.stringify(["tool", identity.server, identity.name]);
}

type Row = {
  identity: BeltReviewIdentity;
  id: string;
  kind: ApprovalItem["kind"];
  name: string;
  version: string;
  origin: ApprovalOrigin;
};

function beltRows(belt: Belt): Row[] {
  const rows: Row[] = [];
  for (const item of belt.items) {
    if (item.kind === "skill") {
      const identity = {
        kind: "skill",
        repo: item.repo,
        path: item.path,
      } as const;
      rows.push({
        identity,
        id: beltReviewIdentityKey(identity),
        kind: "skill",
        name: item.name,
        version: item.commit,
        origin: { kind: "skill", repo: item.repo, path: item.path },
      });
    } else {
      for (const tool of item.tools) {
        const identity = {
          kind: "tool",
          server: item.server,
          name: tool.name,
        } as const;
        rows.push({
          identity,
          id: beltReviewIdentityKey(identity),
          kind: "tool",
          name: tool.name,
          version: tool.fingerprint,
          origin: { kind: "tool", server: item.server },
        });
      }
    }
  }
  return rows;
}

function completeFact(value: unknown): value is BeltReviewFact {
  if (value === null || typeof value !== "object") return false;
  const fact = value as Partial<BeltReviewFact>;
  const decision = fact.decision;
  return (
    typeof fact.version === "string" &&
    fact.version.length > 0 &&
    typeof fact.trust === "string" &&
    fact.trust.length > 0 &&
    Array.isArray(fact.flags) &&
    fact.flags.every((flag) => typeof flag === "string") &&
    (fact.provider === null ||
      (typeof fact.provider === "string" && fact.provider.length > 0)) &&
    decision !== undefined &&
    decision !== null &&
    typeof decision === "object" &&
    [
      "allowed",
      "approval-required",
      "soft-warning",
      "paused",
      "unverified",
    ].includes(decision.outcome) &&
    typeof decision.reason === "string" &&
    typeof decision.requiresHumanApproval === "boolean"
  );
}

/** Build a fail-closed request, joining every fact by stable item identity. */
export function beltReviewRequest(
  belt: Belt,
  requestId: string,
  facts: readonly BeltReviewFact[],
): ApprovalRequest {
  const rows = beltRows(belt);
  const byIdentity = new Map<string, BeltReviewFact[]>();
  for (const fact of facts) {
    const key = beltReviewIdentityKey(fact.identity);
    const matches = byIdentity.get(key) ?? [];
    matches.push(fact);
    byIdentity.set(key, matches);
  }

  const resolved = rows.map((row) => {
    const matches = byIdentity.get(beltReviewIdentityKey(row.identity)) ?? [];
    const fact = matches.length === 1 ? matches[0] : undefined;
    if (
      fact === undefined ||
      !completeFact(fact) ||
      fact.version !== row.version
    ) {
      return {
        ...row,
        provider: null,
        trust: "Not verified",
        flags: [],
        decision: {
          outcome: "unverified",
          reason:
            "Item facts are missing, ambiguous, or do not match this version.",
          requiresHumanApproval: true,
        },
      } satisfies ApprovalItem;
    }
    return {
      ...row,
      provider: fact.provider,
      trust: fact.trust,
      flags: [...fact.flags],
      decision: fact.decision,
    } satisfies ApprovalItem;
  });

  const allFactsMatchRows =
    facts.length === rows.length &&
    rows.every(
      (row) =>
        (byIdentity.get(beltReviewIdentityKey(row.identity))?.length ?? 0) ===
        1,
    );
  const ready =
    allFactsMatchRows &&
    resolved.every((item) => item.decision.outcome !== "unverified");
  return {
    requestId,
    belt: belt.name,
    items: ready
      ? resolved
      : resolved.map((item) => ({
          ...item,
          decision: {
            outcome: "unverified",
            reason: "The belt review has unresolved item facts.",
            requiresHumanApproval: true,
          },
        })),
  };
}
