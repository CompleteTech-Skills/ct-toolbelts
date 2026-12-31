/**
 * Read-only inventory of supplied flags grouped by provider for the current
 * ApprovalRequest. Links each distinct flag verbatim to the affected items,
 * origins, exact versions, and existing decision states without interpreting
 * findings, altering decisions, or adding approval controls.
 */

import type { ApprovalDecision } from "../../core/src/approval-decisions.ts";
import {
  providerDisplayLabels,
  providerGroupKey,
  sortForApproval,
  type ApprovalItem,
  type ApprovalOrigin,
  type ApprovalRequest,
} from "./belt-approval.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type ReviewFlagBucket = "ask" | "covered" | "blocked";

export type ReviewFlagAffectedItem = {
  readonly id: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly origin: ApprovalOrigin | null;
  readonly version: string;
  readonly decision: ApprovalDecision;
  readonly bucket: ReviewFlagBucket;
  readonly isQuestion: boolean;
};

export type ReviewProviderFlagEntry = {
  readonly flag: string;
  readonly itemCount: number;
  readonly questionCount: number;
  readonly questionItemIds: readonly string[];
  readonly items: readonly ReviewFlagAffectedItem[];
};

export type ReviewProviderFlagGroup = {
  readonly provider: string | null;
  readonly label: string;
  readonly itemCount: number;
  readonly questionCount: number;
  readonly coveredCount: number;
  readonly blockedCount: number;
  readonly questionIds: readonly string[];
  readonly flags: readonly ReviewProviderFlagEntry[];
};

export type ReviewProviderFlagInventory = {
  readonly readOnly: true;
  readonly requestId: string;
  readonly belt: string;
  readonly totalItems: number;
  readonly questionIds: readonly string[];
  readonly groups: readonly ReviewProviderFlagGroup[];
};

const FALLBACK_PROVIDER_LABEL = "Provider not known";

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareProviders(left: string | null, right: string | null): number {
  const leftUnknown = left === null;
  const rightUnknown = right === null;
  if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
  return compareCodeUnits(left ?? "", right ?? "");
}

function compareAffectedItems(
  left: ReviewFlagAffectedItem,
  right: ReviewFlagAffectedItem,
): number {
  return (
    compareCodeUnits(left.name, right.name) ||
    compareCodeUnits(left.version, right.version) ||
    compareCodeUnits(left.id, right.id)
  );
}

function copyOrigin(item: ApprovalItem): ApprovalOrigin | null {
  if (item.kind === "skill" && item.origin?.kind === "skill") {
    return Object.freeze({
      kind: "skill",
      repo: item.origin.repo,
      path: item.origin.path,
    });
  }
  if (item.kind === "tool" && item.origin?.kind === "tool") {
    return Object.freeze({
      kind: "tool",
      server: item.origin.server,
    });
  }
  return null;
}

function freezeDecision(decision: ApprovalDecision): ApprovalDecision {
  return Object.freeze({
    outcome: decision.outcome,
    reason: decision.reason,
    requiresHumanApproval: decision.requiresHumanApproval,
  });
}

function toBucketMap(
  items: readonly ApprovalItem[],
): ReadonlyMap<string, ReviewFlagBucket> {
  const sorted = sortForApproval(items);
  const buckets = new Map<string, ReviewFlagBucket>();
  for (const item of sorted.ask) buckets.set(item.id, "ask");
  for (const item of sorted.covered) buckets.set(item.id, "covered");
  for (const item of sorted.blocked) buckets.set(item.id, "blocked");
  return buckets;
}

function originText(origin: ApprovalOrigin | null): string {
  if (origin === null) return "Origin not supplied";
  return origin.kind === "skill"
    ? `${origin.repo} (${origin.path})`
    : origin.server;
}

function stateText(item: ReviewFlagAffectedItem): string {
  const statusNote =
    item.bucket === "covered"
      ? "covered, not a question"
      : item.isQuestion
        ? "approval question"
        : "not an approval question";
  return `${item.decision.outcome} (${statusNote}) — ${item.decision.reason}`;
}

/**
 * Derive an immutable, read-only provider-grouped inventory of distinct
 * supplied flags from the current ApprovalRequest.
 */
export function buildReviewProviderFlagInventory(
  request: ApprovalRequest,
): ReviewProviderFlagInventory {
  const seenIds = new Set<string>();
  for (const item of request.items) {
    if (seenIds.has(item.id)) {
      throw new TypeError("Review rows must have unique identities");
    }
    seenIds.add(item.id);
  }

  const labels = providerDisplayLabels(request.items);
  const buckets = toBucketMap(request.items);

  type GroupAccumulator = {
    provider: string | null;
    items: ReviewFlagAffectedItem[];
    byFlag: Map<string, ReviewFlagAffectedItem[]>;
    questionCount: number;
    coveredCount: number;
    blockedCount: number;
  };

  const groupsByKey = new Map<string, GroupAccumulator>();
  const allQuestionIds: string[] = [];

  for (const item of request.items) {
    const key = providerGroupKey(item.provider);
    let group = groupsByKey.get(key);
    if (group === undefined) {
      group = {
        provider: item.provider,
        items: [],
        byFlag: new Map(),
        questionCount: 0,
        coveredCount: 0,
        blockedCount: 0,
      };
      groupsByKey.set(key, group);
    }

    const bucket = buckets.get(item.id) ?? "blocked";
    const isQuestion = item.decision.outcome === "approval-required";
    const affectedItem: ReviewFlagAffectedItem = Object.freeze({
      id: item.id,
      kind: item.kind,
      name: item.name,
      origin: copyOrigin(item),
      version: item.version,
      decision: freezeDecision(item.decision),
      bucket,
      isQuestion,
    });

    group.items.push(affectedItem);
    if (bucket === "ask") group.questionCount += 1;
    else if (bucket === "covered") group.coveredCount += 1;
    else group.blockedCount += 1;

    if (isQuestion) {
      allQuestionIds.push(item.id);
    }

    // Count each repeated flag on one item at most once.
    const distinctItemFlags = new Set<string>(item.flags);
    for (const flag of distinctItemFlags) {
      let flagItems = group.byFlag.get(flag);
      if (flagItems === undefined) {
        flagItems = [];
        group.byFlag.set(flag, flagItems);
      }
      flagItems.push(affectedItem);
    }
  }

  const groups = [...groupsByKey.entries()]
    .sort(([, left], [, right]) =>
      compareProviders(left.provider, right.provider),
    )
    .map(([key, group]): ReviewProviderFlagGroup => {
      const sortedGroupItems = [...group.items].sort(compareAffectedItems);
      const questionIds = Object.freeze(
        sortedGroupItems
          .filter((item) => item.isQuestion)
          .map((item) => item.id),
      );
      const flags = Object.freeze(
        [...group.byFlag.entries()]
          .sort(([left], [right]) => compareCodeUnits(left, right))
          .map(([flag, flagItems]): ReviewProviderFlagEntry => {
            const sortedFlagItems = Object.freeze(
              [...flagItems].sort(compareAffectedItems),
            );
            const questionItemIds = Object.freeze(
              sortedFlagItems
                .filter((item) => item.isQuestion)
                .map((item) => item.id),
            );
            return Object.freeze({
              flag,
              itemCount: sortedFlagItems.length,
              questionCount: questionItemIds.length,
              questionItemIds,
              items: sortedFlagItems,
            });
          }),
      );

      return Object.freeze({
        provider: group.provider,
        label: labels.get(key) ?? FALLBACK_PROVIDER_LABEL,
        itemCount: sortedGroupItems.length,
        questionCount: group.questionCount,
        coveredCount: group.coveredCount,
        blockedCount: group.blockedCount,
        questionIds,
        flags,
      });
    });

  return Object.freeze({
    readOnly: true as const,
    requestId: request.requestId,
    belt: request.belt,
    totalItems: request.items.length,
    questionIds: Object.freeze(allQuestionIds),
    groups: Object.freeze(groups),
  });
}

function renderAffectedItem(item: ReviewFlagAffectedItem): ViewNode {
  return el(
    "li",
    {},
    `${item.kind}: `,
    el("strong", {}, item.name),
    ` (${item.id}) — Origin: ${originText(item.origin)} — Version: ${item.version} — Decision: ${stateText(item)}`,
  );
}

function renderFlagEntry(entry: ReviewProviderFlagEntry): ViewNode {
  const itemWord = entry.itemCount === 1 ? "item" : "items";
  const questionWord = entry.questionCount === 1 ? "question" : "questions";
  return el(
    "section",
    {},
    el(
      "h4",
      {},
      entry.flag,
      ` (${entry.itemCount} ${itemWord}; ${entry.questionCount} approval ${questionWord})`,
    ),
    el("ul", {}, ...entry.items.map(renderAffectedItem)),
  );
}

function renderProviderGroup(group: ReviewProviderFlagGroup): ViewNode {
  const flagNodes: ViewNode[] =
    group.flags.length === 0
      ? [el("p", {}, "No supplied flags in this provider group.")]
      : group.flags.map(renderFlagEntry);
  return el(
    "section",
    {},
    el("h3", {}, group.label),
    el(
      "p",
      {},
      `${group.itemCount} items (${group.questionCount} approval questions, ${group.coveredCount} covered, ${group.blockedCount} blocked).`,
    ),
    ...flagNodes,
  );
}

/**
 * Render a read-only picker section listing each distinct supplied flag within
 * each provider group without altering decisions or adding approval controls.
 */
export function reviewProviderFlagInventorySection(
  request: ApprovalRequest,
): ViewElement {
  const inventory = buildReviewProviderFlagInventory(request);
  const body: ViewNode[] = [
    el("h2", {}, "Flags by provider"),
    el(
      "p",
      {},
      "Read-only inventory of supplied flags for the current approval request. Covered items remain outside approval questions, and no decisions are changed.",
    ),
  ];

  if (inventory.groups.length === 0) {
    body.push(el("p", {}, "No items in this approval request."));
  } else {
    body.push(...inventory.groups.map(renderProviderGroup));
  }

  return el("section", {}, ...body);
}
