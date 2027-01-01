/**
 * Offline single-page picker flow that connects beltReviewRequest,
 * beltApprovalView, and beltReviewProviderEvidence. Keeps unsent draft answers
 * for identical items while inspecting publisher evidence, rereads supplied
 * review facts before summarizing, reports rows needing re-review due to
 * version, provider, flag, or trust changes, and drops questions already
 * settled by those facts. Never applies or persists any decision.
 */

import { createHash } from "node:crypto";
import type { Belt } from "../../core/src/belt-reader.ts";
import {
  beltApprovalView,
  providerDisplayLabels,
  providerGroupKey,
  readBeltApproval,
  sortForApproval,
  type ApprovalItem,
  type ApprovalRequest,
} from "./belt-approval.ts";
import {
  beltReviewProviderEvidence,
  type ProviderEvidenceMember,
  type ProviderReviewEvidence,
} from "./belt-review-provider-evidence.ts";
import { beltReviewRequest, type BeltReviewFact } from "./belt-review-rows.ts";
import {
  findProviderMembersByName,
  resolveProviderMemberLookup,
} from "./provider-member-lookup.ts";
import {
  actionForm,
  el,
  renderPage,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const BELT_REVIEW_INSPECT_PROVIDER_ACTION = "inspect-provider";
export const BELT_REVIEW_RETURN_ACTION = "return-to-group";
export const BELT_REVIEW_SAVE_ANSWERS_ACTION = "save-draft-answers";
export const BELT_REVIEW_SUMMARIZE_ACTION = "summarize-questions";
export const BELT_REVIEW_FIND_MEMBER_ACTION = "find-provider-member";
export const BELT_REVIEW_OPEN_MEMBER_ACTION = "open-provider-member";

const FALLBACK_PROVIDER_LABEL = "Provider not known";
const VALID_PROPOSED_ANSWERS = new Set<string>(["approve", "defer", "refuse"]);

export type ProposedAnswer = "approve" | "defer" | "refuse";

export type BeltReviewPageMode = "group" | "evidence" | "summary";

export type ReviewChangeReason =
  "version" | "provider" | "flag" | "trust" | "newly-required";

export type ProposedAnswerDraft = {
  readonly itemId: string;
  readonly version: string;
  readonly answer: ProposedAnswer;
};

export type BeltReviewProviderGroupSummary = {
  readonly key: string;
  readonly targetId: string;
  readonly provider: string | null;
  readonly label: string;
  readonly items: readonly ApprovalItem[];
};

export type ChangedReviewRow = {
  readonly itemId: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly reasons: readonly ReviewChangeReason[];
  readonly before: ApprovalItem | null;
  readonly after: ApprovalItem;
  readonly droppedDraftAnswer: ProposedAnswer | null;
};

export type SettledReviewRow = {
  readonly itemId: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly previousVersion: string;
  readonly outcome: ApprovalItem["decision"]["outcome"];
  readonly reason: string;
  readonly droppedDraftAnswer: ProposedAnswer | null;
};

export type BlockedReviewRow = {
  readonly itemId: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly version: string;
  readonly outcome: ApprovalItem["decision"]["outcome"];
  readonly reason: string;
  readonly droppedDraftAnswer: ProposedAnswer | null;
};

export type BeltReviewFactDiff = {
  readonly changedRows: readonly ChangedReviewRow[];
  readonly settledRows: readonly SettledReviewRow[];
  readonly blockedRows: readonly BlockedReviewRow[];
  readonly removedIds: readonly string[];
  readonly keptDraftIds: readonly string[];
};

export type ProposedAnswerSummaryEntry = {
  readonly itemId: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly version: string;
  readonly provider: string | null;
  readonly providerLabel: string;
  readonly trust: string;
  readonly flags: readonly string[];
  readonly proposedAnswer: ProposedAnswer | null;
};

export type BeltReviewQuestionSummary = {
  readonly requestId: string;
  readonly belt: string;
  readonly applied: false;
  readonly persisted: false;
  readonly totalQuestions: number;
  readonly answeredCount: number;
  readonly unansweredCount: number;
  readonly proposedAnswers: readonly ProposedAnswerSummaryEntry[];
  readonly changedRows: readonly ChangedReviewRow[];
  readonly settledRows: readonly SettledReviewRow[];
  readonly blockedRows: readonly BlockedReviewRow[];
  readonly removedIds: readonly string[];
  readonly keptDraftIds: readonly string[];
};

export type BeltReviewQuestionPageState = {
  readonly requestId: string;
  readonly belt: string;
  readonly mode: BeltReviewPageMode;
  readonly applied: false;
  readonly persisted: false;
  readonly groups: readonly BeltReviewProviderGroupSummary[];
  readonly inspectedGroupKey: string | null;
  readonly returnGroupKey: string | null;
  readonly draftAnswers: readonly ProposedAnswerDraft[];
  readonly lastDiff: BeltReviewFactDiff | null;
  readonly lastSummary: BeltReviewQuestionSummary | null;
  readonly notice: string | null;
  readonly memberQuery: string;
  readonly focusedMemberId: string | null;
  readonly request: ApprovalRequest;
};

export type BeltReviewQuestionPageOptions = {
  readonly belt: Belt;
  readonly requestId: string;
  readonly readFacts: () => readonly BeltReviewFact[];
};

export type BeltReviewQuestionPage = {
  state(): BeltReviewQuestionPageState;
  view(): PickerView;
  renderHtml(): string;
  handle(values: ActionValues): PickerView;
  summarize(values?: ActionValues): BeltReviewQuestionSummary;
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function singleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  return Array.isArray(entry) &&
    entry.length === 1 &&
    typeof entry[0] === "string"
    ? entry[0]
    : null;
}

function hashId(prefix: string, raw: string): string {
  const digest = createHash("sha256")
    .update(raw, "utf8")
    .digest("hex")
    .slice(0, 16);
  return `${prefix}-${digest}`;
}

/** Deterministic form field name for a review item's proposed answer. */
export function answerFieldName(itemId: string): string {
  return hashId("answer", itemId);
}

function providerTargetId(groupKey: string, used: Set<string>): string {
  const base = hashId("provider-group", groupKey);
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function cloneItem(item: ApprovalItem): ApprovalItem {
  return Object.freeze({
    id: item.id,
    kind: item.kind,
    name: item.name,
    version: item.version,
    provider: item.provider,
    trust: item.trust,
    flags: Object.freeze([...item.flags]),
    decision: Object.freeze({ ...item.decision }),
    ...(item.origin === undefined
      ? {}
      : { origin: Object.freeze({ ...item.origin }) }),
  });
}

function cloneRequest(request: ApprovalRequest): ApprovalRequest {
  return Object.freeze({
    requestId: request.requestId,
    belt: request.belt,
    items: Object.freeze(request.items.map(cloneItem)),
  });
}

function normalizedFlags(flags: readonly string[]): readonly string[] {
  return [...flags].sort(compareCodeUnits);
}

function flagsEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) return false;
  const a = normalizedFlags(left);
  const b = normalizedFlags(right);
  return a.every((flag, index) => flag === b[index]);
}

function changeReasons(
  before: ApprovalItem,
  after: ApprovalItem,
): ReviewChangeReason[] {
  const reasons: ReviewChangeReason[] = [];
  if (before.version !== after.version) reasons.push("version");
  if (before.provider !== after.provider) reasons.push("provider");
  if (!flagsEqual(before.flags, after.flags)) reasons.push("flag");
  if (before.trust !== after.trust) reasons.push("trust");
  return reasons;
}

function deriveGroups(
  request: ApprovalRequest,
): readonly BeltReviewProviderGroupSummary[] {
  const { ask } = sortForApproval(request.items);
  const labels = providerDisplayLabels(request.items);
  const grouped = new Map<
    string,
    { provider: string | null; label: string; items: ApprovalItem[] }
  >();

  for (const item of ask) {
    const key = providerGroupKey(item.provider);
    let entry = grouped.get(key);
    if (entry === undefined) {
      entry = {
        provider: item.provider,
        label: labels.get(key) ?? FALLBACK_PROVIDER_LABEL,
        items: [],
      };
      grouped.set(key, entry);
    }
    entry.items.push(cloneItem(item));
  }

  const used = new Set<string>();
  return Object.freeze(
    [...grouped.entries()].map(([key, entry]) =>
      Object.freeze({
        key,
        targetId: providerTargetId(key, used),
        provider: entry.provider,
        label: entry.label,
        items: Object.freeze(entry.items),
      }),
    ),
  );
}

function evidenceForGroup(
  request: ApprovalRequest,
  groupKey: string,
): ProviderReviewEvidence | null {
  const evidence = beltReviewProviderEvidence(request);
  return (
    evidence.providers.find(
      (group) => providerGroupKey(group.provider) === groupKey,
    ) ?? null
  );
}

function reconcileWithFacts(
  previousRequest: ApprovalRequest,
  nextRequest: ApprovalRequest,
  drafts: Map<string, ProposedAnswerDraft>,
): { diff: BeltReviewFactDiff; nextDrafts: Map<string, ProposedAnswerDraft> } {
  const prevById = new Map(
    previousRequest.items.map((item) => [item.id, item]),
  );
  const prevAskIds = new Set(
    sortForApproval(previousRequest.items).ask.map((item) => item.id),
  );
  const {
    ask: nextAsk,
    covered: nextCovered,
    blocked: nextBlocked,
  } = sortForApproval(nextRequest.items);
  const nextById = new Map(nextRequest.items.map((item) => [item.id, item]));

  const changedRows: ChangedReviewRow[] = [];
  const settledRows: SettledReviewRow[] = [];
  const blockedRows: BlockedReviewRow[] = [];
  const removedIds: string[] = [];
  const keptDraftIds: string[] = [];
  const nextDrafts = new Map<string, ProposedAnswerDraft>();

  for (const after of nextAsk) {
    const before = prevById.get(after.id) ?? null;
    const existingDraft = drafts.get(after.id);
    if (before === null || !prevAskIds.has(after.id)) {
      const reasons: ReviewChangeReason[] = ["newly-required"];
      if (before !== null) {
        for (const reason of changeReasons(before, after)) {
          reasons.push(reason);
        }
      }
      changedRows.push(
        Object.freeze({
          itemId: after.id,
          kind: after.kind,
          name: after.name,
          reasons: Object.freeze(reasons),
          before: before === null ? null : cloneItem(before),
          after: cloneItem(after),
          droppedDraftAnswer: existingDraft?.answer ?? null,
        }),
      );
      continue;
    }

    const reasons = changeReasons(before, after);
    if (reasons.length > 0) {
      changedRows.push(
        Object.freeze({
          itemId: after.id,
          kind: after.kind,
          name: after.name,
          reasons: Object.freeze(reasons),
          before: cloneItem(before),
          after: cloneItem(after),
          droppedDraftAnswer: existingDraft?.answer ?? null,
        }),
      );
    } else if (
      existingDraft !== undefined &&
      existingDraft.version === after.version
    ) {
      nextDrafts.set(after.id, Object.freeze({ ...existingDraft }));
      keptDraftIds.push(after.id);
    }
  }

  for (const item of nextCovered) {
    if (prevAskIds.has(item.id)) {
      const before = prevById.get(item.id);
      const existingDraft = drafts.get(item.id);
      settledRows.push(
        Object.freeze({
          itemId: item.id,
          kind: item.kind,
          name: item.name,
          previousVersion: before?.version ?? item.version,
          outcome: item.decision.outcome,
          reason: item.decision.reason,
          droppedDraftAnswer: existingDraft?.answer ?? null,
        }),
      );
    }
  }

  for (const item of nextBlocked) {
    if (prevAskIds.has(item.id)) {
      const existingDraft = drafts.get(item.id);
      blockedRows.push(
        Object.freeze({
          itemId: item.id,
          kind: item.kind,
          name: item.name,
          version: item.version,
          outcome: item.decision.outcome,
          reason: item.decision.reason,
          droppedDraftAnswer: existingDraft?.answer ?? null,
        }),
      );
    }
  }

  for (const id of prevAskIds) {
    if (!nextById.has(id)) {
      removedIds.push(id);
    }
  }

  removedIds.sort(compareCodeUnits);
  keptDraftIds.sort(compareCodeUnits);

  return {
    diff: Object.freeze({
      changedRows: Object.freeze(changedRows),
      settledRows: Object.freeze(settledRows),
      blockedRows: Object.freeze(blockedRows),
      removedIds: Object.freeze(removedIds),
      keptDraftIds: Object.freeze(keptDraftIds),
    }),
    nextDrafts,
  };
}

function buildSummary(
  request: ApprovalRequest,
  drafts: ReadonlyMap<string, ProposedAnswerDraft>,
  diff: BeltReviewFactDiff,
): BeltReviewQuestionSummary {
  const { ask } = sortForApproval(request.items);
  const labels = providerDisplayLabels(request.items);
  const proposedAnswers = ask.map((item): ProposedAnswerSummaryEntry => {
    const draft = drafts.get(item.id);
    const validAnswer =
      draft !== undefined && draft.version === item.version
        ? draft.answer
        : null;
    return Object.freeze({
      itemId: item.id,
      kind: item.kind,
      name: item.name,
      version: item.version,
      provider: item.provider,
      providerLabel:
        labels.get(providerGroupKey(item.provider)) ?? FALLBACK_PROVIDER_LABEL,
      trust: item.trust,
      flags: Object.freeze([...item.flags]),
      proposedAnswer: validAnswer,
    });
  });

  const answeredCount = proposedAnswers.filter(
    (entry) => entry.proposedAnswer !== null,
  ).length;

  return Object.freeze({
    requestId: request.requestId,
    belt: request.belt,
    applied: false as const,
    persisted: false as const,
    totalQuestions: proposedAnswers.length,
    answeredCount,
    unansweredCount: proposedAnswers.length - answeredCount,
    proposedAnswers: Object.freeze(proposedAnswers),
    changedRows: diff.changedRows,
    settledRows: diff.settledRows,
    blockedRows: diff.blockedRows,
    removedIds: diff.removedIds,
    keptDraftIds: diff.keptDraftIds,
  });
}

function applySubmittedDrafts(
  values: ActionValues,
  request: ApprovalRequest,
  drafts: Map<string, ProposedAnswerDraft>,
): { ok: true } | { ok: false; message: string } {
  const { ask } = sortForApproval(request.items);
  const includesAnswers = ask.some((item) =>
    Object.hasOwn(values, answerFieldName(item.id)),
  );
  if (includesAnswers) {
    const approval = readBeltApproval(values, request);
    if (!approval.ok) {
      return {
        ok: false,
        message: `${approval.message} Read the updated list before answering.`,
      };
    }
  }
  const pending = new Map<string, ProposedAnswerDraft | null>();

  for (const item of ask) {
    const field = answerFieldName(item.id);
    if (!Object.hasOwn(values, field)) continue;
    const raw = values[field];
    if (!Array.isArray(raw) || raw.length !== 1 || typeof raw[0] !== "string") {
      return {
        ok: false,
        message: `Invalid proposed answer for ${item.name}.`,
      };
    }
    const answer = raw[0];
    if (answer === "") {
      pending.set(item.id, null);
      continue;
    }
    if (!VALID_PROPOSED_ANSWERS.has(answer)) {
      return {
        ok: false,
        message: `Proposed answer for ${item.name} must be approve, defer, or refuse.`,
      };
    }
    pending.set(
      item.id,
      Object.freeze({
        itemId: item.id,
        version: item.version,
        answer: answer as ProposedAnswer,
      }),
    );
  }

  for (const [itemId, draft] of pending) {
    if (draft === null) drafts.delete(itemId);
    else drafts.set(itemId, draft);
  }
  return { ok: true };
}

function formatFlags(flags: readonly string[]): string {
  return flags.length === 0 ? "No flags" : flags.join(", ");
}

function renderDiffSection(diff: BeltReviewFactDiff | null): ViewNode[] {
  if (diff === null) return [];
  const hasChanges =
    diff.changedRows.length > 0 ||
    diff.settledRows.length > 0 ||
    diff.blockedRows.length > 0 ||
    diff.removedIds.length > 0;
  if (!hasChanges) return [];

  const children: ViewNode[] = [el("h2", {}, "Changes after rereading facts")];

  if (diff.changedRows.length > 0) {
    children.push(
      el("h3", {}, `Rows needing review (${diff.changedRows.length})`),
      el(
        "ul",
        {},
        ...diff.changedRows.map((row) => {
          const reasonList = row.reasons.join(", ");
          const details =
            row.before === null
              ? `Now version ${row.after.version}, provider ${row.after.provider ?? FALLBACK_PROVIDER_LABEL}, flags: ${formatFlags(row.after.flags)}.`
              : `Before: version ${row.before.version}, provider ${row.before.provider ?? FALLBACK_PROVIDER_LABEL}, flags: ${formatFlags(row.before.flags)}. After: version ${row.after.version}, provider ${row.after.provider ?? FALLBACK_PROVIDER_LABEL}, flags: ${formatFlags(row.after.flags)}.`;
          const dropped =
            row.droppedDraftAnswer === null
              ? ""
              : ` Dropped unsent answer: ${row.droppedDraftAnswer}.`;
          return el(
            "li",
            {},
            el("strong", {}, `${row.kind}: ${row.name}`),
            ` — needs review (${reasonList}). ${details}${dropped}`,
          );
        }),
      ),
    );
  }

  if (diff.settledRows.length > 0) {
    children.push(
      el(
        "h3",
        {},
        `Questions dropped because already settled (${diff.settledRows.length})`,
      ),
      el(
        "ul",
        {},
        ...diff.settledRows.map((row) =>
          el(
            "li",
            {},
            el("strong", {}, `${row.kind}: ${row.name}`),
            ` — ${row.outcome}: ${row.reason}`,
          ),
        ),
      ),
    );
  }

  if (diff.blockedRows.length > 0) {
    children.push(
      el("h3", {}, `Rows now blocked (${diff.blockedRows.length})`),
      el(
        "ul",
        {},
        ...diff.blockedRows.map((row) =>
          el(
            "li",
            {},
            el("strong", {}, `${row.kind}: ${row.name}`),
            ` — ${row.outcome}: ${row.reason}`,
          ),
        ),
      ),
    );
  }

  return [el("section", { "aria-label": "Fact reread changes" }, ...children)];
}

function renderEvidenceMember(
  member: ProviderEvidenceMember,
  drafts: ReadonlyMap<string, ProposedAnswerDraft>,
  focusedMemberId: string | null,
): ViewNode {
  const draft = drafts.get(member.id);
  const draftText =
    draft !== undefined && draft.version === member.version
      ? `Unsent draft answer: ${draft.answer}`
      : "No unsent draft answer";
  return el(
    "li",
    member.id === focusedMemberId ? { "aria-current": "true" } : {},
    el("strong", {}, `${member.kind}: ${member.name}`),
    ` — ID: `,
    el("code", {}, member.id),
    `, Version: ${member.version}, Trust: ${member.trust}, Flags: ${formatFlags(member.flags)}, Outcome: ${member.outcome}. ${draftText}.`,
  );
}

/**
 * Create an offline single-page belt review question controller that connects
 * beltReviewRequest, beltApprovalView, and beltReviewProviderEvidence.
 */
export function createBeltReviewQuestionPage(
  options: BeltReviewQuestionPageOptions,
): BeltReviewQuestionPage {
  let request = cloneRequest(
    beltReviewRequest(options.belt, options.requestId, options.readFacts()),
  );
  let mode: BeltReviewPageMode = "group";
  let inspectedGroupKey: string | null = null;
  let returnGroupKey: string | null = null;
  let drafts = new Map<string, ProposedAnswerDraft>();
  let lastDiff: BeltReviewFactDiff | null = null;
  let lastSummary: BeltReviewQuestionSummary | null = null;
  let notice: string | null = null;
  let memberQuery = "";
  let focusedMemberId: string | null = null;

  function rereadFacts(): BeltReviewFactDiff {
    const nextRequest = cloneRequest(
      beltReviewRequest(options.belt, options.requestId, options.readFacts()),
    );
    const { diff, nextDrafts } = reconcileWithFacts(
      request,
      nextRequest,
      drafts,
    );
    request = nextRequest;
    drafts = nextDrafts;
    lastDiff = diff;
    return diff;
  }

  function state(): BeltReviewQuestionPageState {
    const groups = deriveGroups(request);
    return Object.freeze({
      requestId: request.requestId,
      belt: request.belt,
      mode,
      applied: false as const,
      persisted: false as const,
      groups,
      inspectedGroupKey,
      returnGroupKey,
      draftAnswers: Object.freeze(
        [...drafts.values()].sort((left, right) =>
          compareCodeUnits(left.itemId, right.itemId),
        ),
      ),
      lastDiff,
      lastSummary,
      notice,
      memberQuery,
      focusedMemberId,
      request,
    });
  }

  function renderGroupView(): PickerView {
    const groups = deriveGroups(request);
    const { ask } = sortForApproval(request.items);
    const labels = providerDisplayLabels(request.items);
    const choices: ViewNode[] = ask.map((item) => {
      const field = answerFieldName(item.id);
      const draft = drafts.get(item.id);
      const current =
        draft !== undefined && draft.version === item.version
          ? draft.answer
          : "";
      const providerLabel =
        labels.get(providerGroupKey(item.provider)) ?? FALLBACK_PROVIDER_LABEL;
      const option = (value: string, label: string) =>
        el(
          "option",
          {
            value,
            ...(current === value ? { selected: true } : {}),
          },
          label,
        );
      return el(
        "fieldset",
        {},
        el("legend", {}, `Draft answer for ${item.name} (${providerLabel})`),
        el(
          "label",
          { for: field },
          `Proposed answer for ${item.kind} ${item.name} (${item.version})`,
        ),
        " ",
        el(
          "select",
          { id: field, name: field },
          option("", "Not answered"),
          option("approve", "Propose approve"),
          option("defer", "Propose defer"),
          option("refuse", "Propose refuse"),
        ),
      );
    });

    if (ask.length > 0) {
      choices.push(
        el(
          "p",
          {},
          "Proposed answers are kept as unsent drafts only. No decisions are applied or persisted.",
        ),
      );
    }

    const navButtons: ViewNode[] = groups.map((group) => {
      const isReturn = group.key === returnGroupKey;
      return el(
        "button",
        {
          type: "submit",
          name: "page-action",
          value: `${BELT_REVIEW_INSPECT_PROVIDER_ACTION}:${group.targetId}`,
          id: group.targetId,
          ...(isReturn ? { "aria-current": "true" } : {}),
        },
        `Inspect publisher evidence: ${group.label} (${group.items.length})`,
      );
    });
    if (groups.length > 0) {
      choices.push(
        el(
          "section",
          { "aria-label": "Inspect publisher evidence" },
          el("h2", {}, `Publisher groups (${groups.length})`),
          el("ul", {}, ...navButtons.map((button) => el("li", {}, button))),
        ),
      );
    }

    const baseView = beltApprovalView(request, choices, new Map(), {
      submitAction: BELT_REVIEW_SUMMARIZE_ACTION,
      submitLabel: "Summarize proposed answers",
    });

    const lookupMatches =
      memberQuery.trim() === ""
        ? []
        : findProviderMembersByName(request, memberQuery).matches;
    const lookupNodes: ViewNode[] = [
      actionForm(
        BELT_REVIEW_FIND_MEMBER_ACTION,
        { request: request.requestId },
        el(
          "label",
          { for: "provider-member-name" },
          "Find a belt member by name",
        ),
        el("input", {
          id: "provider-member-name",
          type: "search",
          name: "member-name",
          value: memberQuery,
        }),
        el("button", { type: "submit" }, "Find member"),
      ),
      ...(memberQuery.trim() === ""
        ? []
        : lookupMatches.length === 0
          ? [el("p", { role: "status" }, `No members match ${memberQuery}.`)]
          : [
              el(
                "ul",
                { "aria-label": "Provider member matches" },
                ...lookupMatches.map((member) =>
                  el(
                    "li",
                    {},
                    el(
                      "p",
                      {},
                      `${member.kind}: ${member.name} — ${member.providerLabel} — ${member.identityLabel} — ${member.statusLabel}`,
                    ),
                    actionForm(
                      BELT_REVIEW_OPEN_MEMBER_ACTION,
                      {
                        request: request.requestId,
                        member: member.id,
                        version: member.version,
                      },
                      el(
                        "button",
                        { type: "submit" },
                        `Open ${member.name} in ${member.providerLabel}`,
                      ),
                    ),
                  ),
                ),
              ),
            ]),
    ];
    const body: ViewNode[] = [
      ...(notice === null ? [] : [el("p", { class: "error" }, notice)]),
      ...renderDiffSection(lastDiff),
      ...(groups.length === 0
        ? [el("p", {}, "No open approval questions remain.")]
        : []),
      ...lookupNodes,
      ...baseView.body,
    ];

    return {
      title: baseView.title,
      body,
      announcement:
        notice ??
        (ask.length === 0
          ? "No open approval questions."
          : baseView.announcement),
    };
  }

  function renderEvidenceView(): PickerView {
    const groups = deriveGroups(request);
    const targetKey = inspectedGroupKey;
    const groupInfo =
      targetKey === null
        ? undefined
        : groups.find((group) => group.key === targetKey);
    const evidence =
      targetKey === null ? null : evidenceForGroup(request, targetKey);
    const label =
      groupInfo?.label ?? evidence?.label ?? FALLBACK_PROVIDER_LABEL;
    const returnTarget = groupInfo?.targetId ?? "";

    const body: ViewNode[] = [
      ...(notice === null ? [] : [el("p", { class: "error" }, notice)]),
      el("p", {}, `Publisher evidence for ${label}.`),
      el(
        "p",
        {},
        "Read-only publisher evidence. Returning to the group keeps unsent answers for identical items.",
      ),
    ];

    if (evidence === null) {
      body.push(
        el("p", {}, "No publisher evidence is available for this group."),
      );
    } else {
      for (const repo of evidence.repositories) {
        for (const folder of repo.folders) {
          body.push(
            el("h2", {}, `Repository: ${repo.repository}`),
            el("p", {}, `Folder: ${folder.path}`),
            el(
              "ul",
              {},
              ...folder.skills.map((skill) =>
                renderEvidenceMember(skill, drafts, focusedMemberId),
              ),
            ),
          );
        }
      }
      for (const server of evidence.servers) {
        body.push(
          el("h2", {}, `Server: ${server.server}`),
          el(
            "ul",
            {},
            ...server.tools.map((tool) =>
              renderEvidenceMember(tool, drafts, focusedMemberId),
            ),
          ),
        );
      }
      if (evidence.unknownOrigins.length > 0) {
        body.push(
          el("h2", {}, "Unknown origin"),
          el(
            "ul",
            {},
            ...evidence.unknownOrigins.map((member) =>
              renderEvidenceMember(member, drafts, focusedMemberId),
            ),
          ),
        );
      }
    }

    body.push(
      actionForm(
        BELT_REVIEW_RETURN_ACTION,
        { request: request.requestId, group: returnTarget },
        el("button", { type: "submit" }, "Return to group"),
      ),
    );

    return {
      title: `Publisher evidence: ${label}`,
      body,
      announcement: `Inspecting publisher evidence for ${label}.`,
    };
  }

  function renderSummaryView(): PickerView {
    const summary =
      lastSummary ??
      buildSummary(
        request,
        drafts,
        lastDiff ?? {
          changedRows: [],
          settledRows: [],
          blockedRows: [],
          removedIds: [],
          keptDraftIds: [],
        },
      );

    const body: ViewNode[] = [
      ...(notice === null ? [] : [el("p", { class: "error" }, notice)]),
      el(
        "p",
        {},
        `Summary of proposed answers for ${summary.belt}. No decisions are applied or persisted.`,
      ),
      el(
        "p",
        {},
        `Open questions: ${summary.totalQuestions}. Answered: ${summary.answeredCount}. Unanswered: ${summary.unansweredCount}.`,
      ),
      ...renderDiffSection({
        changedRows: summary.changedRows,
        settledRows: summary.settledRows,
        blockedRows: summary.blockedRows,
        removedIds: summary.removedIds,
        keptDraftIds: summary.keptDraftIds,
      }),
    ];

    if (summary.proposedAnswers.length === 0) {
      body.push(el("p", {}, "No proposed answers to summarize."));
    } else {
      body.push(
        el("h2", {}, "Proposed answers"),
        el(
          "ul",
          {},
          ...summary.proposedAnswers.map((entry) =>
            el(
              "li",
              {},
              el("strong", {}, `${entry.kind}: ${entry.name}`),
              ` (${entry.providerLabel}, version ${entry.version}, trust: ${entry.trust}, flags: ${formatFlags(entry.flags)}) — ${entry.proposedAnswer ?? "Not answered"}`,
            ),
          ),
        ),
      );
    }

    body.push(
      actionForm(
        BELT_REVIEW_RETURN_ACTION,
        { request: request.requestId, group: "" },
        el("button", { type: "submit" }, "Return to group"),
      ),
    );

    return {
      title: "Proposed answers summary",
      body,
      announcement: `${summary.totalQuestions} open questions summarized. No decisions applied.`,
    };
  }

  function view(): PickerView {
    if (mode === "evidence") return renderEvidenceView();
    if (mode === "summary") return renderSummaryView();
    return renderGroupView();
  }

  function summarize(values?: ActionValues): BeltReviewQuestionSummary {
    if (values !== undefined) {
      const saved = applySubmittedDrafts(values, request, drafts);
      if (!saved.ok) {
        notice = saved.message;
        return buildSummary(
          request,
          drafts,
          lastDiff ?? {
            changedRows: [],
            settledRows: [],
            blockedRows: [],
            removedIds: [],
            keptDraftIds: [],
          },
        );
      }
    }
    const diff = rereadFacts();
    lastSummary = buildSummary(request, drafts, diff);
    mode = "summary";
    notice = null;
    return lastSummary;
  }

  function handle(values: ActionValues): PickerView {
    const postedRequest = singleValue(values, "request");
    if (postedRequest !== request.requestId) {
      notice = "The request did not match and no changes were made.";
      return view();
    }

    const submittedPageAction = singleValue(values, "page-action");
    const action = submittedPageAction?.startsWith(
      `${BELT_REVIEW_INSPECT_PROVIDER_ACTION}:`,
    )
      ? BELT_REVIEW_INSPECT_PROVIDER_ACTION
      : (submittedPageAction ?? singleValue(values, "action"));
    if (action === BELT_REVIEW_INSPECT_PROVIDER_ACTION) {
      const targetId = submittedPageAction?.startsWith(
        `${BELT_REVIEW_INSPECT_PROVIDER_ACTION}:`,
      )
        ? submittedPageAction.slice(
            BELT_REVIEW_INSPECT_PROVIDER_ACTION.length + 1,
          )
        : singleValue(values, "group");
      const groups = deriveGroups(request);
      const targetGroup =
        targetId === null
          ? undefined
          : groups.find((group) => group.targetId === targetId);
      if (targetGroup === undefined) {
        notice = "Unknown provider group; no changes were made.";
        return view();
      }
      const saved = applySubmittedDrafts(values, request, drafts);
      if (!saved.ok) {
        notice = saved.message;
        return view();
      }
      inspectedGroupKey = targetGroup.key;
      returnGroupKey = targetGroup.key;
      mode = "evidence";
      notice = null;
      return view();
    }

    if (action === BELT_REVIEW_FIND_MEMBER_ACTION) {
      const submittedName = singleValue(values, "member-name");
      if (submittedName === null) {
        notice = "Enter one member name to search.";
        return view();
      }
      memberQuery = submittedName;
      focusedMemberId = null;
      notice = null;
      mode = "group";
      return view();
    }

    if (action === BELT_REVIEW_OPEN_MEMBER_ACTION) {
      const itemId = singleValue(values, "member");
      const version = singleValue(values, "version");
      const member =
        itemId === null
          ? null
          : resolveProviderMemberLookup(request, request.requestId, itemId);
      if (member === null || version !== member.version) {
        notice =
          "That member changed or disappeared. Search the current review again.";
        return view();
      }
      focusedMemberId = member.id;
      inspectedGroupKey = providerGroupKey(member.provider);
      returnGroupKey = inspectedGroupKey;
      mode = "evidence";
      notice = null;
      return view();
    }

    if (action === BELT_REVIEW_RETURN_ACTION) {
      rereadFacts();
      notice = null;
      if (focusedMemberId !== null) {
        const refreshedMember = resolveProviderMemberLookup(
          request,
          request.requestId,
          focusedMemberId,
        );
        if (refreshedMember === null) {
          notice = "The selected member disappeared from the refreshed review.";
          focusedMemberId = null;
        } else {
          inspectedGroupKey = providerGroupKey(refreshedMember.provider);
          returnGroupKey = inspectedGroupKey;
        }
      }
      const targetId = singleValue(values, "group");
      if (targetId !== null && targetId !== "") {
        const groups = deriveGroups(request);
        const match = groups.find((group) => group.targetId === targetId);
        if (match !== undefined) returnGroupKey = match.key;
      }
      inspectedGroupKey = null;
      mode = "group";
      return view();
    }

    if (action === BELT_REVIEW_SAVE_ANSWERS_ACTION) {
      const saved = applySubmittedDrafts(values, request, drafts);
      if (!saved.ok) {
        notice = saved.message;
        return view();
      }
      notice = null;
      mode = "group";
      return view();
    }

    if (action === BELT_REVIEW_SUMMARIZE_ACTION) {
      summarize(values);
      return view();
    }

    if (action === "refuse-belt") {
      notice = "Review deferred. No decisions were applied or persisted.";
      mode = "group";
      return view();
    }

    notice = "Unsupported action; no changes were made.";
    return view();
  }

  return {
    state,
    view,
    renderHtml: () => renderPage(view()),
    handle,
    summarize,
  };
}
