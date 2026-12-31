import {
  providerDisplayLabels,
  providerGroupKey,
  sortForApproval,
} from "./belt-approval.ts";
import type {
  ApprovalItem,
  ApprovalOrigin,
  ApprovalRequest,
} from "./belt-approval.ts";
import { el } from "./picker-view.ts";
import type { ViewNode } from "./picker-view.ts";

const FALLBACK_PROVIDER_LABEL = "Provider not known";

export type QuestionGuideItem = {
  readonly position: number;
  readonly id: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly version: string;
  readonly origin: ApprovalOrigin | null;
  readonly originDetail: string;
  readonly label: string;
  readonly trust: string;
  readonly flags: readonly string[];
};

export type ProviderQuestionRange = {
  readonly key: string;
  readonly provider: string | null;
  readonly label: string;
  readonly questionCount: number;
  readonly firstQuestion: number | null;
  readonly lastQuestion: number | null;
  readonly firstItem: QuestionGuideItem | null;
  readonly lastItem: QuestionGuideItem | null;
  readonly coveredCount: number;
  readonly pausedCount: number;
  readonly unverifiedCount: number;
  readonly blockedCount: number;
  readonly totalRows: number;
  readonly summary: string;
};

export type ProviderReviewQuestionOrder = {
  readonly readOnly: true;
  readonly requestId: string;
  readonly belt: string;
  readonly totalRows: number;
  readonly totalQuestions: number;
  readonly coveredCount: number;
  readonly pausedCount: number;
  readonly unverifiedCount: number;
  readonly blockedCount: number;
  readonly providers: readonly ProviderQuestionRange[];
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function freezeOrigin(
  origin: ApprovalOrigin | undefined,
): ApprovalOrigin | null {
  if (origin === undefined) return null;
  return origin.kind === "skill"
    ? Object.freeze({ kind: "skill", repo: origin.repo, path: origin.path })
    : Object.freeze({ kind: "tool", server: origin.server });
}

function formatOriginDetail(item: ApprovalItem): string {
  if (item.kind === "skill" && item.origin?.kind === "skill") {
    return `repo: ${item.origin.repo}, path: ${item.origin.path}`;
  }
  if (item.kind === "tool" && item.origin?.kind === "tool") {
    return `server: ${item.origin.server}`;
  }
  return "origin not provided";
}

function toQuestionGuideItem(
  item: ApprovalItem,
  position: number,
): QuestionGuideItem {
  const origin = freezeOrigin(item.origin);
  const originDetail = formatOriginDetail(item);
  const label = `${item.kind}: ${item.name} (${originDetail}, version: ${item.version})`;
  return Object.freeze({
    position,
    id: item.id,
    kind: item.kind,
    name: item.name,
    version: item.version,
    origin,
    originDetail,
    label,
    trust: item.trust,
    flags: Object.freeze([...item.flags]),
  });
}

function nonQuestionBreakdown(
  coveredCount: number,
  pausedCount: number,
  unverifiedCount: number,
): string[] {
  const parts: string[] = [];
  if (coveredCount > 0) parts.push(`${coveredCount} covered`);
  if (pausedCount > 0) parts.push(`${pausedCount} paused`);
  if (unverifiedCount > 0) parts.push(`${unverifiedCount} unverified`);
  return parts;
}

function formatGroupSummary(
  totalQuestions: number,
  firstItem: QuestionGuideItem | null,
  lastItem: QuestionGuideItem | null,
  coveredCount: number,
  pausedCount: number,
  unverifiedCount: number,
): string {
  const excluded = nonQuestionBreakdown(
    coveredCount,
    pausedCount,
    unverifiedCount,
  );
  if (firstItem === null || lastItem === null) {
    return excluded.length === 0
      ? "No questions."
      : `No questions (${excluded.join(", ")}; not numbered).`;
  }
  const rangeText =
    firstItem.position === lastItem.position
      ? `Question ${firstItem.position} of ${totalQuestions}: ${firstItem.label}.`
      : `Questions ${firstItem.position}-${lastItem.position} of ${totalQuestions}: first ${firstItem.label}; last ${lastItem.label}.`;
  return excluded.length === 0
    ? rangeText
    : `${rangeText} Excluded from numbering: ${excluded.join(", ")}.`;
}

/**
 * Build a read-only guide showing the first and last question position for each
 * provider in the exact order rendered by beltApprovalView.
 */
export function buildProviderReviewQuestionOrder(
  request: ApprovalRequest,
): ProviderReviewQuestionOrder {
  const { ask, covered, blocked } = sortForApproval(request.items);
  const labels = providerDisplayLabels(request.items);
  const totalQuestions = ask.length;

  type MutableGroup = {
    key: string;
    provider: string | null;
    label: string;
    questionCount: number;
    firstItem: QuestionGuideItem | null;
    lastItem: QuestionGuideItem | null;
    coveredCount: number;
    pausedCount: number;
    unverifiedCount: number;
  };

  const groups = new Map<string, MutableGroup>();
  function groupFor(provider: string | null): MutableGroup {
    const key = providerGroupKey(provider);
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        key,
        provider,
        label: labels.get(key) ?? FALLBACK_PROVIDER_LABEL,
        questionCount: 0,
        firstItem: null,
        lastItem: null,
        coveredCount: 0,
        pausedCount: 0,
        unverifiedCount: 0,
      };
      groups.set(key, group);
    }
    return group;
  }

  for (let index = 0; index < ask.length; index += 1) {
    const item = ask[index];
    const group = groupFor(item.provider);
    const guideItem = toQuestionGuideItem(item, index + 1);
    group.questionCount += 1;
    if (group.firstItem === null) group.firstItem = guideItem;
    group.lastItem = guideItem;
  }

  for (const item of covered) {
    groupFor(item.provider).coveredCount += 1;
  }

  let pausedCount = 0;
  let unverifiedCount = 0;
  for (const item of blocked) {
    const group = groupFor(item.provider);
    if (item.decision.outcome === "paused") {
      group.pausedCount += 1;
      pausedCount += 1;
    } else {
      group.unverifiedCount += 1;
      unverifiedCount += 1;
    }
  }

  const providers = [...groups.values()]
    .sort((left, right) => {
      const leftUnknown = left.provider === null;
      const rightUnknown = right.provider === null;
      if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
      return compareCodeUnits(left.provider ?? "", right.provider ?? "");
    })
    .map((group): ProviderQuestionRange => {
      const blockedCount = group.pausedCount + group.unverifiedCount;
      const totalRows = group.questionCount + group.coveredCount + blockedCount;
      return Object.freeze({
        key: group.key,
        provider: group.provider,
        label: group.label,
        questionCount: group.questionCount,
        firstQuestion: group.firstItem?.position ?? null,
        lastQuestion: group.lastItem?.position ?? null,
        firstItem: group.firstItem,
        lastItem: group.lastItem,
        coveredCount: group.coveredCount,
        pausedCount: group.pausedCount,
        unverifiedCount: group.unverifiedCount,
        blockedCount,
        totalRows,
        summary: formatGroupSummary(
          totalQuestions,
          group.firstItem,
          group.lastItem,
          group.coveredCount,
          group.pausedCount,
          group.unverifiedCount,
        ),
      });
    });

  return Object.freeze({
    readOnly: true as const,
    requestId: request.requestId,
    belt: request.belt,
    totalRows: request.items.length,
    totalQuestions,
    coveredCount: covered.length,
    pausedCount,
    unverifiedCount,
    blockedCount: blocked.length,
    providers: Object.freeze(providers),
  });
}

/**
 * Render a read-only view section for the question order guide with no forms,
 * inputs, or approval actions.
 */
export function providerReviewQuestionOrderNodes(
  guide: ProviderReviewQuestionOrder,
): ViewNode[] {
  const children: ViewNode[] = [
    el("h2", {}, `Question order by provider (${guide.totalQuestions})`),
  ];
  if (guide.providers.length === 0) {
    children.push(el("p", {}, "No items to review."));
    return [el("section", {}, ...children)];
  }
  children.push(
    el(
      "ul",
      {},
      ...guide.providers.map((group) =>
        el("li", {}, el("strong", {}, group.label), ": ", group.summary),
      ),
    ),
  );
  return [el("section", {}, ...children)];
}
