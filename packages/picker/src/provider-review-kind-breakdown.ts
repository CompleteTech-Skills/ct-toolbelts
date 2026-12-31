import type { Belt } from "../../core/src/belt-reader.ts";
import type { ChangedItem } from "../../core/src/update-notice.ts";
import {
  beltApprovalView,
  providerGroupKey,
  sortForApproval,
} from "./belt-approval.ts";
import type { ApprovalItem, ApprovalRequest } from "./belt-approval.ts";
import { summarizeBeltReviewRequest } from "./belt-review-progress.ts";
import type { PausedReviewItem } from "./belt-review-progress.ts";
import { beltReviewRequest } from "./belt-review-rows.ts";
import type { BeltReviewFact } from "./belt-review-rows.ts";
import type { NoticeReviewBinding } from "./notice-review-binding.ts";
import { el } from "./picker-view.ts";
import type { PickerView, ViewNode } from "./picker-view.ts";

export type KindCounts = {
  readonly skill: number;
  readonly tool: number;
};

export type ReviewKindSubtotals = {
  readonly total: KindCounts;
  readonly needsDecision: KindCounts;
  readonly covered: KindCounts;
  readonly paused: KindCounts;
  readonly unverified: KindCounts;
  readonly blocked: KindCounts;
};

export type ProviderReviewKindBreakdown = {
  readonly provider: string | null;
  readonly label: string;
  readonly total: number;
  readonly needsDecision: number;
  readonly covered: number;
  readonly paused: number;
  readonly unverified: number;
  readonly blocked: number;
  readonly byKind: ReviewKindSubtotals;
  readonly pausedItems: readonly PausedReviewItem[];
  readonly summary: string;
  readonly kindSummary: string;
  readonly reconciled: boolean;
};

export type BeltReviewKindBreakdown = {
  readonly readOnly: true;
  readonly requestId: string;
  readonly belt: string;
  readonly total: number;
  readonly needsDecision: number;
  readonly covered: number;
  readonly paused: number;
  readonly unverified: number;
  readonly blocked: number;
  readonly byKind: ReviewKindSubtotals;
  readonly hasApprovalQuestions: boolean;
  readonly reconciled: boolean;
  readonly providers: readonly ProviderReviewKindBreakdown[];
};

type MutableKindCounts = {
  skill: number;
  tool: number;
};

type MutableSubtotals = {
  needsDecision: MutableKindCounts;
  covered: MutableKindCounts;
  paused: MutableKindCounts;
  unverified: MutableKindCounts;
};

function emptyMutableKindCounts(): MutableKindCounts {
  return { skill: 0, tool: 0 };
}

function emptyMutableSubtotals(): MutableSubtotals {
  return {
    needsDecision: emptyMutableKindCounts(),
    covered: emptyMutableKindCounts(),
    paused: emptyMutableKindCounts(),
    unverified: emptyMutableKindCounts(),
  };
}

function freezeKindCounts(counts: KindCounts): KindCounts {
  return Object.freeze({ skill: counts.skill, tool: counts.tool });
}

function finalizeSubtotals(mutable: MutableSubtotals): ReviewKindSubtotals {
  const blocked: KindCounts = freezeKindCounts({
    skill: mutable.paused.skill + mutable.unverified.skill,
    tool: mutable.paused.tool + mutable.unverified.tool,
  });
  const total: KindCounts = freezeKindCounts({
    skill: mutable.needsDecision.skill + mutable.covered.skill + blocked.skill,
    tool: mutable.needsDecision.tool + mutable.covered.tool + blocked.tool,
  });
  return Object.freeze({
    total,
    needsDecision: freezeKindCounts(mutable.needsDecision),
    covered: freezeKindCounts(mutable.covered),
    paused: freezeKindCounts(mutable.paused),
    unverified: freezeKindCounts(mutable.unverified),
    blocked,
  });
}

function addKindCounts(left: KindCounts, right: KindCounts): KindCounts {
  return {
    skill: left.skill + right.skill,
    tool: left.tool + right.tool,
  };
}

function sumKindCounts(counts: KindCounts): number {
  return counts.skill + counts.tool;
}

function needsPhrase(count: number): string {
  return count === 1 ? "1 needs a decision" : `${count} need a decision`;
}

function kindLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatKindLine(
  label: string,
  byKind: ReviewKindSubtotals,
  kind: ApprovalItem["kind"],
): string {
  return `${label}: ${needsPhrase(byKind.needsDecision[kind])}, ${byKind.covered[kind]} covered, ${byKind.blocked[kind]} blocked (${byKind.paused[kind]} paused, ${byKind.unverified[kind]} unverified), ${byKind.total[kind]} total.`;
}

function formatKindSummary(byKind: ReviewKindSubtotals): string {
  return `${formatKindLine("Skills", byKind, "skill")} ${formatKindLine("Tools", byKind, "tool")}`;
}

/**
 * Verify that every per-kind subtotal reconciles with the provider's bucket
 * totals and overall displayed total.
 */
export function reconcileProviderKindBreakdown(
  entry: ProviderReviewKindBreakdown,
): boolean {
  const { byKind } = entry;
  return (
    byKind.blocked.skill === byKind.paused.skill + byKind.unverified.skill &&
    byKind.blocked.tool === byKind.paused.tool + byKind.unverified.tool &&
    byKind.total.skill ===
      byKind.needsDecision.skill +
        byKind.covered.skill +
        byKind.blocked.skill &&
    byKind.total.tool ===
      byKind.needsDecision.tool + byKind.covered.tool + byKind.blocked.tool &&
    sumKindCounts(byKind.needsDecision) === entry.needsDecision &&
    sumKindCounts(byKind.covered) === entry.covered &&
    sumKindCounts(byKind.paused) === entry.paused &&
    sumKindCounts(byKind.unverified) === entry.unverified &&
    sumKindCounts(byKind.blocked) === entry.blocked &&
    sumKindCounts(byKind.total) === entry.total &&
    entry.needsDecision + entry.covered + entry.blocked === entry.total &&
    entry.paused + entry.unverified === entry.blocked
  );
}

/**
 * Verify that every provider row reconciles and that provider subtotals sum to
 * the belt-wide totals.
 */
export function reconcileBeltReviewKindBreakdown(
  breakdown: BeltReviewKindBreakdown,
): boolean {
  if (!breakdown.providers.every(reconcileProviderKindBreakdown)) return false;
  let total: KindCounts = { skill: 0, tool: 0 };
  let needsDecision: KindCounts = { skill: 0, tool: 0 };
  let covered: KindCounts = { skill: 0, tool: 0 };
  let paused: KindCounts = { skill: 0, tool: 0 };
  let unverified: KindCounts = { skill: 0, tool: 0 };
  let blocked: KindCounts = { skill: 0, tool: 0 };
  for (const group of breakdown.providers) {
    total = addKindCounts(total, group.byKind.total);
    needsDecision = addKindCounts(needsDecision, group.byKind.needsDecision);
    covered = addKindCounts(covered, group.byKind.covered);
    paused = addKindCounts(paused, group.byKind.paused);
    unverified = addKindCounts(unverified, group.byKind.unverified);
    blocked = addKindCounts(blocked, group.byKind.blocked);
  }
  const { byKind } = breakdown;
  return (
    total.skill === byKind.total.skill &&
    total.tool === byKind.total.tool &&
    needsDecision.skill === byKind.needsDecision.skill &&
    needsDecision.tool === byKind.needsDecision.tool &&
    covered.skill === byKind.covered.skill &&
    covered.tool === byKind.covered.tool &&
    paused.skill === byKind.paused.skill &&
    paused.tool === byKind.paused.tool &&
    unverified.skill === byKind.unverified.skill &&
    unverified.tool === byKind.unverified.tool &&
    blocked.skill === byKind.blocked.skill &&
    blocked.tool === byKind.blocked.tool &&
    sumKindCounts(byKind.needsDecision) === breakdown.needsDecision &&
    sumKindCounts(byKind.covered) === breakdown.covered &&
    sumKindCounts(byKind.paused) === breakdown.paused &&
    sumKindCounts(byKind.unverified) === breakdown.unverified &&
    sumKindCounts(byKind.blocked) === breakdown.blocked &&
    sumKindCounts(byKind.total) === breakdown.total &&
    breakdown.needsDecision + breakdown.covered + breakdown.blocked ===
      breakdown.total &&
    breakdown.paused + breakdown.unverified === breakdown.blocked
  );
}

/**
 * Build a read-only per-provider breakdown that extends the existing provider
 * progress counts with separate skill and tool subtotals.
 */
export function summarizeProviderReviewKindBreakdown(
  request: ApprovalRequest,
): BeltReviewKindBreakdown {
  const progress = summarizeBeltReviewRequest(request);
  const { ask, covered, blocked } = sortForApproval(request.items);
  const byProvider = new Map<string, MutableSubtotals>();
  const beltTotals = emptyMutableSubtotals();

  function bucketsFor(provider: string | null): MutableSubtotals {
    const key = providerGroupKey(provider);
    let bucket = byProvider.get(key);
    if (bucket === undefined) {
      bucket = emptyMutableSubtotals();
      byProvider.set(key, bucket);
    }
    return bucket;
  }

  for (const item of ask) {
    bucketsFor(item.provider).needsDecision[item.kind] += 1;
    beltTotals.needsDecision[item.kind] += 1;
  }
  for (const item of covered) {
    bucketsFor(item.provider).covered[item.kind] += 1;
    beltTotals.covered[item.kind] += 1;
  }
  for (const item of blocked) {
    const target = item.decision.outcome === "paused" ? "paused" : "unverified";
    bucketsFor(item.provider)[target][item.kind] += 1;
    beltTotals[target][item.kind] += 1;
  }

  const providers = Object.freeze(
    progress.providers.map((group): ProviderReviewKindBreakdown => {
      const byKind = finalizeSubtotals(
        byProvider.get(providerGroupKey(group.provider)) ??
          emptyMutableSubtotals(),
      );
      const entry: ProviderReviewKindBreakdown = {
        provider: group.provider,
        label: group.label,
        total: group.total,
        needsDecision: group.needsDecision,
        covered: group.covered,
        paused: group.paused,
        unverified: group.unverified,
        blocked: group.blocked,
        byKind,
        pausedItems: Object.freeze(
          group.pausedItems.map((item) => Object.freeze({ ...item })),
        ),
        summary: group.summary,
        kindSummary: formatKindSummary(byKind),
        reconciled: false,
      };
      return Object.freeze({
        ...entry,
        reconciled: reconcileProviderKindBreakdown(entry),
      });
    }),
  );

  const beltByKind = finalizeSubtotals(beltTotals);
  const breakdown: BeltReviewKindBreakdown = {
    readOnly: true as const,
    requestId: progress.requestId,
    belt: progress.belt,
    total: progress.total,
    needsDecision: progress.needsDecision,
    covered: progress.covered,
    paused: progress.paused,
    unverified: progress.unverified,
    blocked: progress.blocked,
    byKind: beltByKind,
    hasApprovalQuestions: progress.hasApprovalQuestions,
    reconciled: false,
    providers,
  };
  return Object.freeze({
    ...breakdown,
    reconciled: reconcileBeltReviewKindBreakdown(breakdown),
  });
}

/**
 * Derive a read-only per-provider kind breakdown directly from beltReviewRequest.
 */
export function beltReviewKindBreakdown(
  belt: Belt,
  requestId: string,
  facts: readonly BeltReviewFact[],
): BeltReviewKindBreakdown {
  return summarizeProviderReviewKindBreakdown(
    beltReviewRequest(belt, requestId, facts),
  );
}

/**
 * Render a read-only view section showing per-provider and per-kind progress
 * counts with no forms, inputs, or approval actions.
 */
export function providerReviewKindBreakdownNodes(
  breakdown: BeltReviewKindBreakdown,
): ViewNode[] {
  const children: ViewNode[] = [
    el(
      "h2",
      {},
      `Progress by provider and kind (${breakdown.providers.length})`,
    ),
  ];
  if (breakdown.providers.length === 0) {
    children.push(el("p", {}, "No items to review."));
    return [el("section", {}, ...children)];
  }
  children.push(
    el(
      "p",
      {},
      `Total rows: ${breakdown.total} (${kindLabel(breakdown.byKind.total.skill, "skill", "skills")}, ${kindLabel(breakdown.byKind.total.tool, "tool", "tools")}) — Questions: ${breakdown.needsDecision} (${kindLabel(breakdown.byKind.needsDecision.skill, "skill", "skills")}, ${kindLabel(breakdown.byKind.needsDecision.tool, "tool", "tools")}), Covered: ${breakdown.covered} (${kindLabel(breakdown.byKind.covered.skill, "skill", "skills")}, ${kindLabel(breakdown.byKind.covered.tool, "tool", "tools")}), Blocked: ${breakdown.blocked} (${kindLabel(breakdown.byKind.blocked.skill, "skill", "skills")}, ${kindLabel(breakdown.byKind.blocked.tool, "tool", "tools")}).`,
    ),
  );
  children.push(
    el(
      "ul",
      {},
      ...breakdown.providers.map((group) => {
        const details: ViewNode[] = [
          el("p", {}, group.summary),
          el("p", {}, group.kindSummary),
          el(
            "p",
            {},
            `Total rows: ${group.total} (${kindLabel(group.byKind.total.skill, "skill", "skills")}, ${kindLabel(group.byKind.total.tool, "tool", "tools")})`,
          ),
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
  return [el("section", {}, ...children)];
}

/**
 * Render the existing beltApprovalView with the read-only per-provider kind
 * breakdown section on the same screen, without altering submission or
 * approval rules.
 */
export function beltReviewKindBreakdownView(
  request: ApprovalRequest,
  choices: readonly ViewNode[],
  details: ReadonlyMap<string, ChangedItem> | NoticeReviewBinding = new Map(),
): PickerView {
  const baseView = beltApprovalView(request, choices, details);
  const breakdown = summarizeProviderReviewKindBreakdown(request);
  const sections = providerReviewKindBreakdownNodes(breakdown);
  const body =
    baseView.body.length > 0
      ? [baseView.body[0], ...sections, ...baseView.body.slice(1)]
      : sections;
  return {
    title: baseView.title,
    body,
    announcement: baseView.announcement,
  };
}
