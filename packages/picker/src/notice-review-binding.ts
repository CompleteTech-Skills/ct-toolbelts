import type {
  ApprovalFacts,
  ApprovalOperation,
} from "../../core/src/approval-decisions.ts";
import {
  createUpdateNoticeFromEvidence,
  type CurrentVersionedItem,
} from "../../core/src/version-notice-evidence.ts";
import type { ChangedItem } from "../../core/src/update-notice.ts";

export type NoticeReviewIdentity =
  | { readonly kind: "skill"; readonly repo: string; readonly path: string }
  | { readonly kind: "tool"; readonly server: string; readonly name: string };

export type NoticeReviewEvidence = {
  readonly identity: NoticeReviewIdentity;
  readonly facts: ApprovalFacts;
  readonly item: CurrentVersionedItem;
};

export type NoticeReviewBinding = {
  readonly operation: ApprovalOperation;
  readonly evidence: readonly NoticeReviewEvidence[];
};

type ReviewedRow = {
  readonly id: string;
  readonly kind: "skill" | "tool";
  readonly version: string;
  readonly decision: {
    readonly outcome: string;
    readonly reason: string;
    readonly requiresHumanApproval: boolean;
  };
};

function identityKey(identity: NoticeReviewIdentity): string {
  return identity.kind === "skill"
    ? JSON.stringify(["skill", identity.repo, identity.path])
    : JSON.stringify(["tool", identity.server, identity.name]);
}

function itemIdentityMatches(evidence: NoticeReviewEvidence): boolean {
  const { identity, item } = evidence;
  if (identity.kind !== item.kind) return false;
  return identity.kind === "skill"
    ? item.kind === "skill" &&
        identity.repo === item.repository &&
        item.itemId === `${identity.repo}/${identity.path}`
    : item.kind === "tool" &&
        identity.server === item.server &&
        identity.name === item.name &&
        item.itemId === `${identity.server}/${identity.name}`;
}

/** Join version evidence to the exact reviewed row; ambiguous joins fail closed. */
export function bindNoticeReviewChanges(
  rows: readonly ReviewedRow[],
  binding: NoticeReviewBinding,
): ReadonlyMap<string, ChangedItem> {
  const changes = new Map<string, ChangedItem>();
  const rowsById = new Map<string, ReviewedRow[]>();
  for (const row of rows) {
    const matches = rowsById.get(row.id) ?? [];
    matches.push(row);
    rowsById.set(row.id, matches);
  }

  const evidenceById = new Map<string, NoticeReviewEvidence[]>();
  for (const evidence of binding.evidence) {
    const key = identityKey(evidence.identity);
    const matches = evidenceById.get(key) ?? [];
    matches.push(evidence);
    evidenceById.set(key, matches);
  }

  for (const [id, matchingRows] of rowsById) {
    if (matchingRows.length !== 1) continue;
    const row = matchingRows[0];
    if (row.decision.outcome !== "soft-warning") continue;
    const matches = evidenceById.get(id) ?? [];
    if (matches.length !== 1) continue;
    const entry = matches[0];
    if (
      entry.facts.operation !== binding.operation ||
      entry.facts.itemId !== entry.item.itemId ||
      entry.facts.currentVersion !== row.version ||
      entry.item.kind !== row.kind ||
      !itemIdentityMatches(entry)
    ) {
      continue;
    }
    const result = createUpdateNoticeFromEvidence(entry.facts, entry.item);
    if (
      result.decision.outcome !== row.decision.outcome ||
      result.decision.reason !== row.decision.reason ||
      result.currentVersion !== row.version ||
      result.changedItem === null
    ) {
      continue;
    }
    changes.set(id, result.changedItem);
  }
  return changes;
}
