/** Keyboard-accessible provider group navigation for the single belt review screen. */

import { createHash } from "node:crypto";
import {
  providerDisplayLabels,
  providerGroupKey,
  sortForApproval,
  type ApprovalItem,
  type ApprovalRequest,
} from "./belt-approval.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const BELT_REVIEW_PROVIDER_FOCUS_ACTION = "belt-review-provider-focus";
export const BELT_REVIEW_PROVIDER_PREVIOUS_ACTION =
  "belt-review-provider-previous";
export const BELT_REVIEW_PROVIDER_NEXT_ACTION = "belt-review-provider-next";

const FALLBACK_PROVIDER_LABEL = "Provider not known";

export type BeltReviewProviderGroup = {
  readonly key: string;
  readonly targetId: string;
  readonly provider: string | null;
  readonly label: string;
  readonly count: number;
  readonly items: readonly ApprovalItem[];
};

export type BeltReviewProviderNavigationState = {
  readonly requestId: string;
  readonly belt: string;
  readonly groups: readonly BeltReviewProviderGroup[];
  readonly focusedKey: string | null;
  readonly focusedIndex: number;
  readonly focusedTargetId: string | null;
  readonly totalOutstanding: number;
};

export type BeltReviewProviderNavigation = {
  state(): BeltReviewProviderNavigationState;
  view(): PickerView;
  handle(values: ActionValues): PickerView;
  refresh(request: ApprovalRequest): PickerView;
};

function singleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  return Array.isArray(entry) && entry.length === 1 ? (entry[0] ?? null) : null;
}

function ambiguityKey(item: ApprovalItem): string {
  return JSON.stringify([item.provider, item.name, item.version]);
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

function uniqueTargetId(groupKey: string, used: Set<string>): string {
  const digest = createHash("sha256")
    .update(groupKey, "utf8")
    .digest("hex")
    .slice(0, 16);
  const base = `provider-group-${digest}`;
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

/** Derive ordered provider groups and outstanding counts from existing review rows. */
export function deriveBeltReviewProviderGroups(
  request: ApprovalRequest,
): readonly BeltReviewProviderGroup[] {
  const seenIds = new Set<string>();
  const clonedItems = request.items.map((item) => {
    if (seenIds.has(item.id)) {
      throw new TypeError("Review rows must have unique identities");
    }
    seenIds.add(item.id);
    return cloneItem(item);
  });

  const { ask } = sortForApproval(clonedItems);
  const labels = providerDisplayLabels(clonedItems);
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
    entry.items.push(item);
  }

  const usedTargets = new Set<string>();
  return Object.freeze(
    [...grouped.entries()].map(([key, entry]) =>
      Object.freeze({
        key,
        targetId: uniqueTargetId(key, usedTargets),
        provider: entry.provider,
        label: entry.label,
        count: entry.items.length,
        items: Object.freeze(entry.items),
      }),
    ),
  );
}

function originDetails(item: ApprovalItem): ViewNode[] {
  if (item.kind === "skill" && item.origin?.kind === "skill") {
    return [
      el("p", {}, "Repository: ", item.origin.repo),
      el("p", {}, "Folder: ", item.origin.path),
    ];
  }
  if (item.kind === "tool" && item.origin?.kind === "tool") {
    return [el("p", {}, "Server: ", item.origin.server)];
  }
  return [];
}

function itemRow(item: ApprovalItem, showOrigin: boolean): ViewNode {
  const flags = item.flags.length === 0 ? ["No flags"] : item.flags;
  return el(
    "section",
    {},
    el("p", {}, `${item.kind}: `, el("strong", {}, item.name)),
    ...(showOrigin ? originDetails(item) : []),
    el("p", {}, "Version: ", item.version),
    el("p", {}, "Trust: ", item.trust),
    el("p", {}, "Flags: ", flags.join(", ")),
  );
}

function countPhrase(count: number): string {
  return `${count} ${count === 1 ? "item" : "items"}`;
}

/**
 * Create a read-only keyboard navigation controller for provider groups on the
 * single belt review screen. Never makes approval decisions or writes settings.
 */
export function createBeltReviewProviderNavigation(
  initialRequest: ApprovalRequest,
): BeltReviewProviderNavigation {
  let requestId = initialRequest.requestId;
  let belt = initialRequest.belt;
  let groups = deriveBeltReviewProviderGroups(initialRequest);
  let focusedIndex = groups.length > 0 ? 0 : -1;

  function state(): BeltReviewProviderNavigationState {
    const focused =
      focusedIndex >= 0 && focusedIndex < groups.length
        ? groups[focusedIndex]
        : null;
    return Object.freeze({
      requestId,
      belt,
      groups,
      focusedKey: focused?.key ?? null,
      focusedIndex: focused === null ? -1 : focusedIndex,
      focusedTargetId: focused?.targetId ?? null,
      totalOutstanding: groups.reduce((sum, group) => sum + group.count, 0),
    });
  }

  function view(): PickerView {
    const current = state();
    if (current.groups.length === 0) {
      return {
        title: "Review belt providers",
        body: [
          el("p", {}, `Review new items in ${current.belt}.`),
          el("p", {}, "No items need approval."),
        ],
        announcement: "No items need approval.",
      };
    }

    const counts = new Map<string, number>();
    for (const group of current.groups) {
      for (const item of group.items) {
        const key = ambiguityKey(item);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }

    const navControls: ViewNode[] = [
      el("h2", {}, `Providers (${current.groups.length})`),
      el(
        "ul",
        {},
        ...current.groups.map((group) => {
          const isFocused = group.key === current.focusedKey;
          return el(
            "li",
            {},
            actionForm(
              BELT_REVIEW_PROVIDER_FOCUS_ACTION,
              { request: current.requestId, group: group.targetId },
              el(
                "button",
                {
                  type: "submit",
                  ...(isFocused ? { "aria-current": "true" } : {}),
                },
                `${group.label} (${group.count})`,
              ),
            ),
          );
        }),
      ),
    ];

    if (current.focusedIndex > 0) {
      navControls.push(
        actionForm(
          BELT_REVIEW_PROVIDER_PREVIOUS_ACTION,
          { request: current.requestId },
          el("button", { type: "submit" }, "Previous provider group"),
        ),
      );
    }
    if (current.focusedIndex + 1 < current.groups.length) {
      navControls.push(
        actionForm(
          BELT_REVIEW_PROVIDER_NEXT_ACTION,
          { request: current.requestId },
          el("button", { type: "submit" }, "Next provider group"),
        ),
      );
    }

    const groupSections = current.groups.map((group) => {
      const isFocused = group.key === current.focusedKey;
      return el(
        "section",
        {},
        el(
          "h3",
          {
            id: group.targetId,
            tabindex: "-1",
            ...(isFocused ? { "aria-current": "true" } : {}),
          },
          `${group.label} (${group.count})`,
        ),
        ...group.items.map((item) =>
          itemRow(item, (counts.get(ambiguityKey(item)) ?? 0) > 1),
        ),
      );
    });

    const focused = current.groups[current.focusedIndex];
    const announcement =
      focused === undefined
        ? null
        : `Focused ${focused.label} (${countPhrase(focused.count)}), group ${current.focusedIndex + 1} of ${current.groups.length}.`;

    return {
      title: "Review belt providers",
      body: [
        el("p", {}, `Review new items in ${current.belt}.`),
        el("section", { "aria-label": "Provider groups" }, ...navControls),
        ...groupSections,
      ],
      announcement,
    };
  }

  return {
    state,
    view,
    handle(values) {
      const postedRequest = singleValue(values, "request");
      if (postedRequest !== requestId) return view();
      const action = singleValue(values, "action");
      if (action === BELT_REVIEW_PROVIDER_FOCUS_ACTION) {
        const requestedTargetId = singleValue(values, "group");
        if (requestedTargetId !== null) {
          const nextIndex = groups.findIndex(
            (group) => group.targetId === requestedTargetId,
          );
          if (nextIndex !== -1) focusedIndex = nextIndex;
        }
      } else if (
        action === BELT_REVIEW_PROVIDER_PREVIOUS_ACTION &&
        focusedIndex > 0
      ) {
        focusedIndex -= 1;
      } else if (
        action === BELT_REVIEW_PROVIDER_NEXT_ACTION &&
        focusedIndex >= 0 &&
        focusedIndex + 1 < groups.length
      ) {
        focusedIndex += 1;
      }
      return view();
    },
    refresh(nextRequest) {
      const previousKey =
        focusedIndex >= 0 && focusedIndex < groups.length
          ? groups[focusedIndex].key
          : null;
      const previousKeys = groups.map((group) => group.key);
      const previousIndex = focusedIndex;
      requestId = nextRequest.requestId;
      belt = nextRequest.belt;
      groups = deriveBeltReviewProviderGroups(nextRequest);

      if (groups.length === 0) {
        focusedIndex = -1;
      } else if (previousKey === null) {
        focusedIndex = 0;
      } else {
        const preservedIndex = groups.findIndex(
          (group) => group.key === previousKey,
        );
        if (preservedIndex !== -1) {
          focusedIndex = preservedIndex;
        } else {
          const nextKey = previousKeys
            .slice(previousIndex + 1)
            .find((key) => groups.some((group) => group.key === key));
          const fallbackKey =
            nextKey ??
            [...previousKeys.slice(0, previousIndex)]
              .reverse()
              .find((key) => groups.some((group) => group.key === key));
          focusedIndex =
            fallbackKey === undefined
              ? Math.min(Math.max(previousIndex, 0), groups.length - 1)
              : groups.findIndex((group) => group.key === fallbackKey);
        }
      }
      return view();
    },
  };
}
