import type { Belt } from "../../core/src/belt-reader.ts";
import type { ChangedItem } from "../../core/src/update-notice.ts";
import {
  beltApprovalView,
  hasFallbackLabelCollision,
  providerDisplayLabel,
  providerGroupKey,
  sortForApproval,
} from "./belt-approval.ts";
import type { ApprovalItem, ApprovalRequest } from "./belt-approval.ts";
import { beltReviewRequest } from "./belt-review-rows.ts";
import type { BeltReviewFact } from "./belt-review-rows.ts";
import type { NoticeReviewBinding } from "./notice-review-binding.ts";
import { el } from "./picker-view.ts";
import type { PickerView, ViewNode } from "./picker-view.ts";

export const UNKNOWN_PROVIDER_LABEL = "Provider not known";

export type PausedReviewItem = {
  readonly id: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly version: string;
  readonly reason: string;
};

export type ProviderReviewProgress = {
  readonly provider: string | null;
  readonly label: string;
  readonly total: number;
  readonly needsDecision: number;
  readonly covered: number;
  readonly paused: number;
  readonly unverified: number;
  readonly blocked: number;
  readonly pausedItems: readonly PausedReviewItem[];
  readonly summary: string;
};

export type BeltReviewProgress = {
  readonly requestId: string;
  readonly belt: string;
  readonly total: number;
  readonly needsDecision: number;
  readonly covered: number;
  readonly paused: number;
  readonly unverified: number;
  readonly blocked: number;
  readonly hasApprovalQuestions: boolean;
  readonly providers: readonly ProviderReviewProgress[];
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function countPhrase(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatProviderSummary(
  label: string,
  needsDecision: number,
  covered: number,
  pausedItems: readonly PausedReviewItem[],
  unverified: number,
): string {
  const parts = [
    `${countPhrase(needsDecision, "item needs a decision", "items need a decision")}`,
    `${countPhrase(covered, "item already covered", "items already covered")}`,
    pausedItems.length === 0
      ? "0 items paused"
      : `${countPhrase(pausedItems.length, "item paused", "items paused")} (${pausedItems
          .map((item) => `${item.kind}: ${item.name}`)
          .join(", ")})`,
  ];
  if (unverified > 0) {
    parts.push(countPhrase(unverified, "item unverified", "items unverified"));
  }
  return `${label}: ${parts.join(", ")}.`;
}

/** Build a read-only per-provider breakdown from a prepared approval request. */
export function summarizeBeltReviewRequest(
  request: ApprovalRequest,
): BeltReviewProgress {
  const { ask, covered, blocked } = sortForApproval(request.items);
  const hasCollision = hasFallbackLabelCollision(request.items);
  const byProvider = new Map<
    string,
    {
      provider: string | null;
      label: string;
      needsDecision: number;
      covered: number;
      pausedItems: PausedReviewItem[];
      unverified: number;
    }
  >();

  function groupFor(provider: string | null) {
    const key = providerGroupKey(provider);
    let group = byProvider.get(key);
    if (group === undefined) {
      group = {
        provider,
        label: providerDisplayLabel(provider, hasCollision),
        needsDecision: 0,
        covered: 0,
        pausedItems: [],
        unverified: 0,
      };
      byProvider.set(key, group);
    }
    return group;
  }

  for (const item of ask) {
    groupFor(item.provider).needsDecision += 1;
  }
  for (const item of covered) {
    groupFor(item.provider).covered += 1;
  }
  for (const item of blocked) {
    const group = groupFor(item.provider);
    if (item.decision.outcome === "paused") {
      group.pausedItems.push({
        id: item.id,
        kind: item.kind,
        name: item.name,
        version: item.version,
        reason: item.decision.reason,
      });
    } else {
      group.unverified += 1;
    }
  }

  const providers = [...byProvider.values()]
    .sort((left, right) => {
      const leftUnknown = left.provider === null;
      const rightUnknown = right.provider === null;
      if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
      return compareCodeUnits(left.provider ?? "", right.provider ?? "");
    })
    .map((group): ProviderReviewProgress => {
      const pausedItems = [...group.pausedItems].sort(
        (left, right) =>
          compareCodeUnits(left.name, right.name) ||
          compareCodeUnits(left.id, right.id),
      );
      const paused = pausedItems.length;
      const blockedCount = paused + group.unverified;
      const total = group.needsDecision + group.covered + blockedCount;
      return {
        provider: group.provider,
        label: group.label,
        total,
        needsDecision: group.needsDecision,
        covered: group.covered,
        paused,
        unverified: group.unverified,
        blocked: blockedCount,
        pausedItems,
        summary: formatProviderSummary(
          group.label,
          group.needsDecision,
          group.covered,
          pausedItems,
          group.unverified,
        ),
      };
    });

  const total = request.items.length;
  const pausedTotal = providers.reduce((sum, group) => sum + group.paused, 0);
  const unverifiedTotal = providers.reduce(
    (sum, group) => sum + group.unverified,
    0,
  );
  return {
    requestId: request.requestId,
    belt: request.belt,
    total,
    needsDecision: ask.length,
    covered: covered.length,
    paused: pausedTotal,
    unverified: unverifiedTotal,
    blocked: blocked.length,
    hasApprovalQuestions: ask.length > 0,
    providers,
  };
}

/** Derive a read-only per-provider breakdown directly from beltReviewRequest. */
export function beltReviewProgress(
  belt: Belt,
  requestId: string,
  facts: readonly BeltReviewFact[],
): BeltReviewProgress {
  return summarizeBeltReviewRequest(beltReviewRequest(belt, requestId, facts));
}

function progressNodes(progress: BeltReviewProgress): ViewNode[] {
  const nodes: ViewNode[] = [
    el("h2", {}, `Progress by provider (${progress.providers.length})`),
  ];
  if (progress.providers.length === 0) {
    nodes.push(el("p", {}, "No items to review."));
    return nodes;
  }
  nodes.push(
    el(
      "ul",
      {},
      ...progress.providers.map((group) => {
        const details: ViewNode[] = [
          el("p", {}, group.summary),
          el("p", {}, `Total rows: ${group.total}`),
        ];
        if (group.pausedItems.length > 0) {
          details.push(
            el(
              "ul",
              {},
              ...group.pausedItems.map((item) =>
                el(
                  "li",
                  {},
                  `${item.kind}: ${item.name} (${item.version}) — ${item.reason}`,
                ),
              ),
            ),
          );
        }
        return el("li", {}, el("strong", {}, group.label), ...details);
      }),
    ),
  );
  return nodes;
}

/**
 * Render the existing beltApprovalView with a read-only per-provider progress
 * section, without altering submission or approval rules.
 */
export function beltReviewProgressView(
  request: ApprovalRequest,
  choices: readonly ViewNode[],
  details: ReadonlyMap<string, ChangedItem> | NoticeReviewBinding = new Map(),
): PickerView {
  const baseView = beltApprovalView(request, choices, details);
  const progress = summarizeBeltReviewRequest(request);
  const section = el("section", {}, ...progressNodes(progress));
  const body =
    baseView.body.length > 0
      ? [baseView.body[0], section, ...baseView.body.slice(1)]
      : [section];
  return {
    title: baseView.title,
    body,
    announcement: baseView.announcement,
  };
}
