/** Rank unresolved recipient availability checks by the omissions they affect. */

import type {
  Availability,
  LoadableItem,
} from "../../core/src/unavailable-items.ts";
import {
  recipientChoiceView,
  type RecipientChoiceReview,
} from "./recipient-choice-screen.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

type UnknownReason = "repo-not-checked" | "server-presence-not-checked";
type ConfirmedReason = "repo-no-access" | "server-without-address";

export type RecipientRecheckPriorityCheck = {
  readonly source:
    | { readonly kind: "repository"; readonly repo: string }
    | { readonly kind: "server"; readonly server: string };
  readonly reason: UnknownReason;
  /** Number of skill entries or individual named tools affected. */
  readonly count: number;
  /** One-based positions in the original input item list. */
  readonly positions: readonly number[];
  readonly skills: readonly {
    readonly name: string;
    readonly path: string;
    readonly position: number;
  }[];
  readonly tools: readonly string[];
};

export type RecipientConfirmedUnavailable = {
  readonly reason: ConfirmedReason;
  readonly label: string;
  readonly message: string;
  readonly positions: readonly number[];
  readonly tools: readonly string[];
};

export type RecipientAvailabilityRecheckPriority = {
  readonly checks: readonly RecipientRecheckPriorityCheck[];
  readonly confirmedUnavailable: readonly RecipientConfirmedUnavailable[];
  readonly remainder: readonly LoadableItem[];
  readonly choices: readonly Availability<LoadableItem>["choices"][number][];
};

function itemKey(item: LoadableItem): string {
  return item.kind === "skill"
    ? JSON.stringify(["skill", item.name, item.repo, item.path, item.commit])
    : JSON.stringify([
        "tool",
        item.server,
        item.package ?? null,
        item.url ?? null,
        item.tools.map(({ name, fingerprint }) => [name, fingerprint]),
      ]);
}

/** Use exact input item identities to recover their original one-based positions. */
function positionsByKey(items: readonly LoadableItem[]): Map<string, number[]> {
  const positions = new Map<string, number[]>();
  items.forEach((item, index) => {
    const key = itemKey(item);
    const found = positions.get(key) ?? [];
    found.push(index + 1);
    positions.set(key, found);
  });
  return positions;
}

function takePosition(
  positions: Map<string, number[]>,
  item: LoadableItem,
): number | undefined {
  return positions.get(itemKey(item))?.shift();
}

/** Rank only unknown outcomes; equal counts retain first appearance in the input. */
export function buildRecipientAvailabilityRecheckPriority(
  items: readonly LoadableItem[],
  availability: Availability<LoadableItem>,
): RecipientAvailabilityRecheckPriority {
  const positions = positionsByKey(items);
  const groups = new Map<
    string,
    {
      source: RecipientRecheckPriorityCheck["source"];
      reason: UnknownReason;
      positions: number[];
      skills: RecipientRecheckPriorityCheck["skills"][number][];
      tools: string[];
      firstPosition: number;
    }
  >();
  const confirmedUnavailable: RecipientConfirmedUnavailable[] = [];

  for (const entry of availability.unavailable) {
    const position = takePosition(positions, entry.item);
    if (position === undefined) continue;
    if (entry.reason === "repo-not-checked" && entry.item.kind === "skill") {
      const key = JSON.stringify([entry.reason, entry.item.repo]);
      let group = groups.get(key);
      if (!group) {
        group = {
          source: { kind: "repository", repo: entry.item.repo },
          reason: entry.reason,
          positions: [],
          skills: [],
          tools: [],
          firstPosition: position,
        };
        groups.set(key, group);
      }
      group.positions.push(position);
      group.skills.push({
        name: entry.item.name,
        path: entry.item.path,
        position,
      });
      continue;
    }
    if (
      entry.reason === "server-presence-not-checked" &&
      entry.item.kind === "tool"
    ) {
      const key = JSON.stringify([entry.reason, entry.item.server]);
      let group = groups.get(key);
      if (!group) {
        group = {
          source: { kind: "server", server: entry.item.server },
          reason: entry.reason,
          positions: [],
          skills: [],
          tools: [],
          firstPosition: position,
        };
        groups.set(key, group);
      }
      group.positions.push(position);
      group.tools.push(...entry.tools);
      continue;
    }
    if (
      entry.reason === "repo-no-access" ||
      entry.reason === "server-without-address"
    ) {
      confirmedUnavailable.push({
        reason: entry.reason,
        label: entry.label,
        message: entry.message,
        positions: [position],
        tools: [...entry.tools],
      });
    }
  }

  const checks = [...groups.values()]
    .map((group) => ({
      source: group.source,
      reason: group.reason,
      count:
        group.reason === "repo-not-checked"
          ? group.skills.length
          : group.tools.length,
      positions: Object.freeze([...group.positions]),
      skills: Object.freeze([...group.skills]),
      tools: Object.freeze([...group.tools]),
      firstPosition: group.firstPosition,
    }))
    .sort(
      (left, right) =>
        right.count - left.count || left.firstPosition - right.firstPosition,
    )
    .map(({ firstPosition: _firstPosition, ...check }) => Object.freeze(check));

  return Object.freeze({
    checks: Object.freeze(checks),
    confirmedUnavailable: Object.freeze(
      confirmedUnavailable.map((entry) =>
        Object.freeze({
          ...entry,
          positions: Object.freeze([...entry.positions]),
          tools: Object.freeze([...entry.tools]),
        }),
      ),
    ),
    remainder: Object.freeze(
      availability.available.map((item) => item as LoadableItem),
    ),
    choices: Object.freeze([...availability.choices]),
  });
}

function cleanText(value: string): string {
  return value.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function checkRow(check: RecipientRecheckPriorityCheck): ViewNode {
  const target =
    check.source.kind === "repository"
      ? `Repository ${cleanText(check.source.repo)}`
      : `Local server ${cleanText(check.source.server)}`;
  const affected =
    check.source.kind === "repository"
      ? check.skills.map(
          ({ name, path, position }) =>
            `${cleanText(name)} (${cleanText(path)}), item ${position}`,
        )
      : check.tools.map((name) => cleanText(name)).join(", ");
  const countLabel =
    check.reason === "repo-not-checked"
      ? `${check.count} ${check.count === 1 ? "skill entry" : "skill entries"}`
      : `${check.count} ${check.count === 1 ? "named tool" : "named tools"}`;
  return el(
    "li",
    {},
    `${target}: could clarify ${countLabel}; original item positions ${check.positions.join(", ")}. ${affected}`,
  );
}

function confirmedRow(entry: RecipientConfirmedUnavailable): ViewNode {
  return el(
    "li",
    {},
    `${cleanText(entry.message)} Original item position ${entry.positions.join(", ")}.${entry.tools.length ? ` Tools: ${entry.tools.map(cleanText).join(", ")}.` : ""}`,
  );
}

/** Add a passive ranked summary while keeping the ordinary choice forms intact. */
export function recipientAvailabilityRecheckPriorityView<
  T extends LoadableItem,
>(items: readonly T[], review: RecipientChoiceReview<T>): PickerView {
  const priority = buildRecipientAvailabilityRecheckPriority(
    items,
    review.availability,
  );
  const base = recipientChoiceView(review);
  const body = [...base.body];
  const choiceForms = priority.choices.length;
  const insertion = Math.max(0, body.length - choiceForms);
  const sections: ViewNode[] = [
    el(
      "section",
      {},
      el("h2", {}, "Checks that could clarify missing items"),
      priority.checks.length
        ? el("ol", {}, ...priority.checks.map(checkRow))
        : el("p", {}, "No unresolved availability checks remain."),
    ),
  ];
  if (priority.confirmedUnavailable.length) {
    sections.push(
      el(
        "section",
        {},
        el("h2", {}, "Confirmed unavailable"),
        el("ul", {}, ...priority.confirmedUnavailable.map(confirmedRow)),
      ),
    );
  }
  body.splice(insertion, 0, ...sections);
  return { ...base, body };
}
