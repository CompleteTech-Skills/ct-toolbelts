/** Read-only displayed-name directory and keyboard navigation for a single belt review. */

import { createHash } from "node:crypto";
import type { ChangedItem } from "../../core/src/update-notice.ts";
import {
  beltApprovalView,
  providerDisplayLabels,
  providerGroupKey,
  type ApprovalItem,
  type ApprovalRequest,
} from "./belt-approval.ts";
import type { NoticeReviewBinding } from "./notice-review-binding.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const BELT_REVIEW_NAME_FOCUS_ACTION = "belt-review-name-focus";
export const BELT_REVIEW_NAME_PREVIOUS_ACTION = "belt-review-name-previous";
export const BELT_REVIEW_NAME_NEXT_ACTION = "belt-review-name-next";

const FALLBACK_PROVIDER_LABEL = "Provider not known";

export type BeltReviewNameQuestionStatus =
  "needs-approval" | "covered" | "blocked";

export type BeltReviewNameIdentity =
  | { readonly kind: "skill"; readonly repo: string; readonly path: string }
  | { readonly kind: "tool"; readonly server: string; readonly name: string }
  | { readonly kind: "unknown"; readonly id: string };

export type BeltReviewNameOccurrence = {
  readonly key: string;
  readonly targetId: string;
  readonly id: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly identity: BeltReviewNameIdentity;
  readonly identityLabel: string;
  readonly provider: string | null;
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly version: string;
  readonly trust: string;
  readonly flags: readonly string[];
  readonly questionStatus: BeltReviewNameQuestionStatus;
  readonly pending: boolean;
  readonly statusLabel: string;
  readonly item: ApprovalItem;
};

export type BeltReviewNameGroup = {
  readonly name: string;
  readonly count: number;
  readonly providers: readonly string[];
  readonly hasMultipleProviders: boolean;
  readonly hasMultipleKinds: boolean;
  readonly occurrences: readonly BeltReviewNameOccurrence[];
};

export type BeltReviewNameDirectoryStatus =
  "ready" | "selected" | "stale" | "empty";

export type BeltReviewNameDirectoryState = {
  readonly requestId: string;
  readonly belt: string;
  readonly readOnly: true;
  readonly groups: readonly BeltReviewNameGroup[];
  readonly occurrences: readonly BeltReviewNameOccurrence[];
  readonly questionIds: readonly string[];
  readonly focusedKey: string | null;
  readonly focusedIndex: number;
  readonly focusedTargetId: string | null;
  readonly focusedOccurrence: BeltReviewNameOccurrence | null;
  readonly lastStatus: BeltReviewNameDirectoryStatus;
};

export type BeltReviewNameDirectory = {
  state(): BeltReviewNameDirectoryState;
  occurrencesForName(name: string): readonly BeltReviewNameOccurrence[];
  view(): PickerView;
  reviewView(
    choices?: readonly ViewNode[],
    details?: ReadonlyMap<string, ChangedItem> | NoticeReviewBinding,
  ): PickerView;
  handle(values: ActionValues): PickerView;
  refresh(nextRequest: ApprovalRequest): PickerView;
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function singleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  return Array.isArray(entry) && entry.length === 1 ? (entry[0] ?? null) : null;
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

function deriveIdentity(item: ApprovalItem): BeltReviewNameIdentity {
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
      name: item.name,
    });
  }
  return Object.freeze({ kind: "unknown", id: item.id });
}

function formatIdentity(identity: BeltReviewNameIdentity): string {
  if (identity.kind === "skill") {
    return `${identity.repo} · ${identity.path}`;
  }
  if (identity.kind === "tool") {
    return `${identity.server} · ${identity.name}`;
  }
  return `Row ID: ${identity.id}`;
}

function deriveQuestionStatus(
  item: ApprovalItem,
): BeltReviewNameQuestionStatus {
  if (item.decision.outcome === "approval-required") return "needs-approval";
  if (
    item.decision.outcome === "allowed" ||
    item.decision.outcome === "soft-warning"
  ) {
    return "covered";
  }
  return "blocked";
}

function questionStatusLabel(status: BeltReviewNameQuestionStatus): string {
  if (status === "needs-approval") return "Needs approval";
  if (status === "covered") return "Already covered (informational)";
  return "Blocked (not asked)";
}

function occurrenceKey(requestId: string, item: ApprovalItem): string {
  return JSON.stringify([requestId, item.id, item.version]);
}

function uniqueTargetId(key: string, used: Set<string>): string {
  const digest = createHash("sha256")
    .update(key, "utf8")
    .digest("hex")
    .slice(0, 16);
  const base = `name-occurrence-${digest}`;
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function buildDirectory(request: ApprovalRequest): {
  readonly request: ApprovalRequest;
  readonly groups: readonly BeltReviewNameGroup[];
  readonly occurrences: readonly BeltReviewNameOccurrence[];
  readonly questionIds: readonly string[];
} {
  const frozenRequest = cloneRequest(request);
  const seenIds = new Set<string>();
  for (const item of frozenRequest.items) {
    if (seenIds.has(item.id)) {
      throw new TypeError("Review rows must have unique identities");
    }
    seenIds.add(item.id);
  }

  const labels = providerDisplayLabels(frozenRequest.items);
  const usedTargets = new Set<string>();
  const built: BeltReviewNameOccurrence[] = frozenRequest.items.map((item) => {
    const key = occurrenceKey(frozenRequest.requestId, item);
    const identity = deriveIdentity(item);
    const providerKey = providerGroupKey(item.provider);
    const providerLabel = labels.get(providerKey) ?? FALLBACK_PROVIDER_LABEL;
    const questionStatus = deriveQuestionStatus(item);
    return Object.freeze({
      key,
      targetId: uniqueTargetId(key, usedTargets),
      id: item.id,
      kind: item.kind,
      name: item.name,
      identity,
      identityLabel: formatIdentity(identity),
      provider: item.provider,
      providerKey,
      providerLabel,
      version: item.version,
      trust: item.trust,
      flags: Object.freeze([...item.flags]),
      questionStatus,
      pending: questionStatus === "needs-approval",
      statusLabel: questionStatusLabel(questionStatus),
      item,
    });
  });

  built.sort((left, right) => {
    const leftUnknown = left.provider === null;
    const rightUnknown = right.provider === null;
    return (
      compareCodeUnits(left.name, right.name) ||
      (leftUnknown === rightUnknown ? 0 : leftUnknown ? 1 : -1) ||
      compareCodeUnits(left.provider ?? "", right.provider ?? "") ||
      compareCodeUnits(left.kind, right.kind) ||
      compareCodeUnits(left.identityLabel, right.identityLabel) ||
      compareCodeUnits(left.version, right.version) ||
      compareCodeUnits(left.id, right.id)
    );
  });

  const grouped = new Map<string, BeltReviewNameOccurrence[]>();
  for (const occurrence of built) {
    const list = grouped.get(occurrence.name) ?? [];
    list.push(occurrence);
    grouped.set(occurrence.name, list);
  }

  const groups: BeltReviewNameGroup[] = [...grouped.entries()].map(
    ([name, groupOccurrences]) => {
      const providers = [
        ...new Set(groupOccurrences.map((occ) => occ.providerLabel)),
      ];
      const kinds = new Set(groupOccurrences.map((occ) => occ.kind));
      return Object.freeze({
        name,
        count: groupOccurrences.length,
        providers: Object.freeze(providers),
        hasMultipleProviders: providers.length > 1,
        hasMultipleKinds: kinds.size > 1,
        occurrences: Object.freeze(groupOccurrences),
      });
    },
  );

  const occurrences = Object.freeze(built);
  const questionIds = Object.freeze(
    built.filter((occ) => occ.pending).map((occ) => occ.id),
  );

  return {
    request: frozenRequest,
    groups: Object.freeze(groups),
    occurrences,
    questionIds,
  };
}

/** Derive read-only displayed-name groups across all provider sections of one review request. */
export function deriveBeltReviewNameGroups(
  request: ApprovalRequest,
): readonly BeltReviewNameGroup[] {
  return buildDirectory(request).groups;
}

/** Locate every occurrence of an exact displayed item name in one review request. */
export function locateBeltReviewNameOccurrences(
  request: ApprovalRequest,
  name: string,
): readonly BeltReviewNameOccurrence[] {
  const groups = deriveBeltReviewNameGroups(request);
  return groups.find((group) => group.name === name)?.occurrences ?? [];
}

function identityNodes(occurrence: BeltReviewNameOccurrence): ViewNode[] {
  const { identity } = occurrence;
  if (identity.kind === "skill") {
    return [
      el("p", {}, "Repository: ", identity.repo),
      el("p", {}, "Folder: ", identity.path),
    ];
  }
  if (identity.kind === "tool") {
    return [
      el("p", {}, "Server: ", identity.server),
      el("p", {}, "Tool: ", identity.name),
    ];
  }
  return [el("p", {}, "Row ID: ", identity.id)];
}

// The picker restores focus by ID after replacing the page contents. A step
// button hands its ID to the destination group, even when the button disappears.
function navigationId(destination: BeltReviewNameOccurrence): string {
  return `${destination.targetId}-navigation`;
}

function occurrenceSection(
  occurrence: BeltReviewNameOccurrence,
  requestId: string,
  isFocused: boolean,
  position: number,
  groupCount: number,
): ViewNode {
  const flags = occurrence.flags.length === 0 ? ["No flags"] : occurrence.flags;
  const focusId = `${occurrence.targetId}-focus`;
  const contents = [
    actionForm(
      BELT_REVIEW_NAME_FOCUS_ACTION,
      { request: requestId, occurrence: occurrence.key },
      el(
        "button",
        {
          type: "submit",
          id: focusId,
          ...(isFocused ? { "aria-current": "true" } : {}),
        },
        `Focus ${occurrence.kind} ${occurrence.name} (${position} of ${groupCount}) — ${occurrence.providerLabel}`,
      ),
    ),
    el("p", {}, "Provider: ", occurrence.providerLabel),
    el("p", {}, "Kind: ", occurrence.kind),
    ...identityNodes(occurrence),
    el("p", {}, "Version: ", occurrence.version),
    el("p", {}, "Trust: ", occurrence.trust),
    el("p", {}, "Flags: ", flags.join(", ")),
    el("p", {}, "Status: ", occurrence.statusLabel),
  ];
  const attrs = { id: occurrence.targetId, tabindex: "-1" };
  if (!isFocused) return el("li", attrs, ...contents);
  return el(
    "li",
    { ...attrs, "aria-current": "true" },
    el(
      "div",
      {
        id: navigationId(occurrence),
        tabindex: "-1",
        role: "group",
        "aria-labelledby": focusId,
      },
      ...contents,
    ),
  );
}

function directorySection(state: BeltReviewNameDirectoryState): ViewNode {
  if (state.occurrences.length === 0) {
    return el(
      "section",
      { "aria-label": "Item name directory" },
      el("h2", {}, "Item name directory"),
      el("p", {}, "No items in this belt review."),
    );
  }

  const focused = state.focusedOccurrence;
  const focusedGroup =
    focused === null
      ? null
      : (state.groups.find((group) => group.name === focused.name) ?? null);
  const siblingIndex =
    focused === null || focusedGroup === null
      ? -1
      : focusedGroup.occurrences.findIndex((occ) => occ.key === focused.key);

  const navControls: ViewNode[] = [];
  if (focused !== null && focusedGroup !== null && focusedGroup.count > 1) {
    navControls.push(
      el(
        "p",
        {},
        `Focused occurrence ${siblingIndex + 1} of ${focusedGroup.count} for "${focused.name}" (${focused.providerLabel}, ${focused.kind}).`,
      ),
    );
    if (siblingIndex > 0) {
      navControls.push(
        actionForm(
          BELT_REVIEW_NAME_PREVIOUS_ACTION,
          { request: state.requestId },
          el(
            "button",
            {
              type: "submit",
              id: navigationId(focusedGroup.occurrences[siblingIndex - 1]),
            },
            `Previous occurrence of ${focused.name}`,
          ),
        ),
      );
    }
    if (siblingIndex + 1 < focusedGroup.count) {
      navControls.push(
        actionForm(
          BELT_REVIEW_NAME_NEXT_ACTION,
          { request: state.requestId },
          el(
            "button",
            {
              type: "submit",
              id: navigationId(focusedGroup.occurrences[siblingIndex + 1]),
            },
            `Next occurrence of ${focused.name}`,
          ),
        ),
      );
    }
  }

  const groupNodes = state.groups.map((group) => {
    const notes: string[] = [];
    if (group.hasMultipleProviders) notes.push("multiple providers");
    if (group.hasMultipleKinds) notes.push("skill and tool");
    const suffix = notes.length === 0 ? "" : ` — ${notes.join(", ")}`;
    return el(
      "section",
      { "aria-label": `Name ${group.name}` },
      el(
        "h3",
        {},
        `${group.name} (${group.count} ${group.count === 1 ? "occurrence" : "occurrences"}${suffix})`,
      ),
      el(
        "ul",
        {},
        ...group.occurrences.map((occurrence, index) =>
          occurrenceSection(
            occurrence,
            state.requestId,
            occurrence.key === state.focusedKey,
            index + 1,
            group.count,
          ),
        ),
      ),
    );
  });

  return el(
    "section",
    { "aria-label": "Item name directory" },
    el("h2", {}, "Item name directory"),
    el(
      "p",
      {},
      "Read-only navigation between displayed item names. Navigating never creates questions, submits choices, or grants permissions.",
    ),
    ...navControls,
    ...groupNodes,
  );
}

/**
 * Create a read-only keyboard navigation controller that indexes the actual
 * rows of a single belt review by displayed item name across provider sections.
 */
export function createBeltReviewNameDirectory(
  initialRequest: ApprovalRequest,
): BeltReviewNameDirectory {
  let directory = buildDirectory(initialRequest);
  let focusedIndex = directory.occurrences.length > 0 ? 0 : -1;
  let lastStatus: BeltReviewNameDirectoryStatus =
    directory.occurrences.length > 0 ? "ready" : "empty";
  let lastAnnouncement: string | null = null;

  function state(): BeltReviewNameDirectoryState {
    const focused =
      focusedIndex >= 0 && focusedIndex < directory.occurrences.length
        ? directory.occurrences[focusedIndex]
        : null;
    return Object.freeze({
      requestId: directory.request.requestId,
      belt: directory.request.belt,
      readOnly: true as const,
      groups: directory.groups,
      occurrences: directory.occurrences,
      questionIds: directory.questionIds,
      focusedKey: focused?.key ?? null,
      focusedIndex: focused === null ? -1 : focusedIndex,
      focusedTargetId: focused?.targetId ?? null,
      focusedOccurrence: focused,
      lastStatus,
    });
  }

  function formatAnnouncement(
    current: BeltReviewNameDirectoryState,
  ): string | null {
    if (lastAnnouncement !== null) return lastAnnouncement;
    const focused = current.focusedOccurrence;
    if (focused === null) return "No items in this belt review.";
    const group = current.groups.find((entry) => entry.name === focused.name);
    const groupCount = group?.count ?? 1;
    const position =
      group === undefined
        ? 1
        : group.occurrences.findIndex((entry) => entry.key === focused.key) + 1;
    return `Focused ${focused.kind} "${focused.name}" (${position} of ${groupCount}), ${focused.providerLabel}, ${focused.statusLabel}.`;
  }

  function view(): PickerView {
    const current = state();
    return {
      title: "Belt review name directory",
      body: [
        el("p", {}, `Locate items by name in ${current.belt}.`),
        directorySection(current),
      ],
      announcement: formatAnnouncement(current),
    };
  }

  function reviewView(
    choices: readonly ViewNode[] = [],
    details: ReadonlyMap<string, ChangedItem> | NoticeReviewBinding = new Map(),
  ): PickerView {
    const current = state();
    const approval = beltApprovalView(directory.request, choices, details);
    const navSection = directorySection(current);
    const body: ViewNode[] =
      approval.body.length > 0
        ? [approval.body[0], navSection, ...approval.body.slice(1)]
        : [navSection];
    return {
      title: approval.title,
      body,
      announcement: formatAnnouncement(current) ?? approval.announcement,
    };
  }

  function focusOccurrenceByIndex(index: number): void {
    focusedIndex = index;
    lastStatus = "selected";
    lastAnnouncement = null;
  }

  return {
    state,
    occurrencesForName(name) {
      return (
        directory.groups.find((group) => group.name === name)?.occurrences ?? []
      );
    },
    view,
    reviewView,
    handle(values) {
      const postedRequest = singleValue(values, "request");
      if (postedRequest !== directory.request.requestId) {
        lastStatus = "stale";
        lastAnnouncement =
          "That navigation request is out of date. Showing the current review.";
        return view();
      }

      const action = singleValue(values, "action");
      if (action === BELT_REVIEW_NAME_FOCUS_ACTION) {
        const key = singleValue(values, "occurrence");
        const nextIndex =
          key === null
            ? -1
            : directory.occurrences.findIndex((occ) => occ.key === key);
        if (nextIndex !== -1) {
          focusOccurrenceByIndex(nextIndex);
        } else {
          lastStatus = "stale";
          lastAnnouncement =
            "That item occurrence changed or is no longer present.";
        }
        return view();
      }

      if (
        action === BELT_REVIEW_NAME_PREVIOUS_ACTION ||
        action === BELT_REVIEW_NAME_NEXT_ACTION
      ) {
        const focused =
          focusedIndex >= 0 && focusedIndex < directory.occurrences.length
            ? directory.occurrences[focusedIndex]
            : null;
        if (focused === null) return view();
        const group = directory.groups.find(
          (entry) => entry.name === focused.name,
        );
        if (group === undefined || group.count <= 1) return view();
        const siblingIndex = group.occurrences.findIndex(
          (entry) => entry.key === focused.key,
        );
        const delta = action === BELT_REVIEW_NAME_NEXT_ACTION ? 1 : -1;
        const targetSibling = group.occurrences[siblingIndex + delta];
        if (targetSibling !== undefined) {
          const nextIndex = directory.occurrences.findIndex(
            (entry) => entry.key === targetSibling.key,
          );
          if (nextIndex !== -1) focusOccurrenceByIndex(nextIndex);
        }
        return view();
      }

      return view();
    },
    refresh(nextRequest) {
      const previous =
        focusedIndex >= 0 && focusedIndex < directory.occurrences.length
          ? directory.occurrences[focusedIndex]
          : null;
      const previousSiblings =
        previous === null
          ? []
          : (directory.groups.find((group) => group.name === previous.name)
              ?.occurrences ?? []);
      const previousSiblingIndex =
        previous === null
          ? -1
          : previousSiblings.findIndex((occ) => occ.key === previous.key);

      directory = buildDirectory(nextRequest);

      if (directory.occurrences.length === 0) {
        focusedIndex = -1;
        lastStatus = "empty";
        lastAnnouncement =
          previous === null
            ? "No items in this belt review."
            : `Previously focused "${previous.name}" is no longer present.`;
        return view();
      }

      if (previous === null) {
        focusedIndex = 0;
        lastStatus = "ready";
        lastAnnouncement = null;
        return view();
      }

      const exactIndex = directory.occurrences.findIndex(
        (occ) => occ.id === previous.id && occ.version === previous.version,
      );
      if (exactIndex !== -1) {
        focusedIndex = exactIndex;
        lastStatus = "ready";
        lastAnnouncement = null;
        return view();
      }

      const sameIdIndex = directory.occurrences.findIndex(
        (occ) => occ.id === previous.id,
      );
      if (sameIdIndex !== -1) {
        focusedIndex = sameIdIndex;
        lastStatus = "stale";
        lastAnnouncement = `Previously focused "${previous.name}" changed version. Showing the updated version.`;
        return view();
      }

      const nextSibling = previousSiblings
        .slice(previousSiblingIndex + 1)
        .find((candidate) =>
          directory.occurrences.some((occ) => occ.id === candidate.id),
        );
      const fallbackSibling =
        nextSibling ??
        [...previousSiblings.slice(0, Math.max(previousSiblingIndex, 0))]
          .reverse()
          .find((candidate) =>
            directory.occurrences.some((occ) => occ.id === candidate.id),
          );
      if (fallbackSibling !== undefined) {
        focusedIndex = directory.occurrences.findIndex(
          (occ) => occ.id === fallbackSibling.id,
        );
      } else {
        focusedIndex = 0;
      }
      lastStatus = "stale";
      lastAnnouncement = `Previously focused "${previous.name}" was removed.`;
      return view();
    },
  };
}
