import { el, actionForm } from "./picker-view.ts";
import type { PickerView, ViewNode, ActionValues } from "./picker-view.ts";
import type { ApprovalDecision } from "../../core/src/approval-decisions.ts";
import { createUpdateNotice } from "../../core/src/update-notice.ts";
import type { ChangedItem } from "../../core/src/update-notice.ts";
import {
  bindNoticeReviewChanges,
  type NoticeReviewBinding,
} from "./notice-review-binding.ts";

export type ApprovalOrigin =
  | { kind: "skill"; repo: string; path: string }
  | { kind: "tool"; server: string };

export type ApprovalItem = {
  id: string;
  kind: "skill" | "tool";
  name: string;
  version: string;
  provider: string | null;
  trust: string;
  flags: readonly string[];
  decision: ApprovalDecision;
  origin?: ApprovalOrigin;
};

export type ApprovalRequest = {
  requestId: string;
  belt: string;
  items: readonly ApprovalItem[];
};

type SortedApproval = {
  ask: ApprovalItem[];
  covered: ApprovalItem[];
  blocked: ApprovalItem[];
};

const FALLBACK_PROVIDER_LABEL = "Provider not known";

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function collapseHtmlWhitespace(value: string): string {
  return value
    .replace(/^[ \t\n\f\r]+|[ \t\n\f\r]+$/g, "")
    .replace(/[ \t\n\f\r]+/g, " ");
}

function compareDisplayProviders(left: string, right: string): number {
  const leftExact = left === collapseHtmlWhitespace(left);
  const rightExact = right === collapseHtmlWhitespace(right);
  if (leftExact !== rightExact) return leftExact ? -1 : 1;
  return compareCodeUnits(left, right);
}

export function providerGroupKey(provider: string | null): string {
  return provider === null ? "\0unknown" : `p:${provider}`;
}

export function hasFallbackLabelCollision(
  items: readonly Pick<ApprovalItem, "provider">[],
): boolean {
  return items.some(
    (item) =>
      item.provider !== null &&
      collapseHtmlWhitespace(item.provider) === FALLBACK_PROVIDER_LABEL,
  );
}

export function providerDisplayLabels(
  items: readonly Pick<ApprovalItem, "provider">[],
): ReadonlyMap<string, string> {
  const byCollapsed = new Map<string, string[]>();
  const distinctProviders = new Set<string>();
  for (const item of items) {
    if (item.provider === null || distinctProviders.has(item.provider)) {
      continue;
    }
    distinctProviders.add(item.provider);
    const collapsed = collapseHtmlWhitespace(item.provider);
    const group = byCollapsed.get(collapsed);
    if (group === undefined) byCollapsed.set(collapsed, [item.provider]);
    else group.push(item.provider);
  }

  for (const group of byCollapsed.values()) {
    group.sort(compareDisplayProviders);
  }

  const fallbackProviders = byCollapsed.get(FALLBACK_PROVIDER_LABEL) ?? [];
  const hasCollision = fallbackProviders.length > 0;
  const reserved = new Set<string>();
  const labels = new Map<string, string>();

  for (const [collapsed, group] of byCollapsed) {
    if (collapsed !== FALLBACK_PROVIDER_LABEL && group.length === 1) {
      reserved.add(collapsed);
      labels.set(providerGroupKey(group[0]!), group[0]!);
    }
  }

  function uniqueGeneratedLabel(candidate: string): string {
    const collapsedCandidate = collapseHtmlWhitespace(candidate);
    if (!reserved.has(collapsedCandidate)) {
      reserved.add(collapsedCandidate);
      return candidate;
    }
    let suffix = 2;
    while (true) {
      const next =
        collapsedCandidate === ""
          ? `${suffix}`
          : `${collapsedCandidate} ${suffix}`;
      if (!reserved.has(next)) {
        reserved.add(next);
        return next;
      }
      suffix += 1;
    }
  }

  if (hasCollision) {
    for (const provider of fallbackProviders) {
      labels.set(
        providerGroupKey(provider),
        uniqueGeneratedLabel(`${FALLBACK_PROVIDER_LABEL} (named provider)`),
      );
    }
    labels.set(
      providerGroupKey(null),
      uniqueGeneratedLabel(`${FALLBACK_PROVIDER_LABEL} (unknown publisher)`),
    );
  } else if (items.some((item) => item.provider === null)) {
    labels.set(providerGroupKey(null), FALLBACK_PROVIDER_LABEL);
  }

  const collidingGroups = [...byCollapsed.entries()]
    .filter(
      ([collapsed, group]) =>
        collapsed !== FALLBACK_PROVIDER_LABEL && group.length > 1,
    )
    .sort(([left], [right]) => compareCodeUnits(left, right));

  for (const [collapsed, group] of collidingGroups) {
    reserved.add(collapsed);
    labels.set(providerGroupKey(group[0]!), collapsed);
  }
  for (const [collapsed, group] of collidingGroups) {
    for (const provider of group.slice(1)) {
      labels.set(providerGroupKey(provider), uniqueGeneratedLabel(collapsed));
    }
  }

  return new Map(
    [...labels.entries()].sort(([left], [right]) =>
      compareCodeUnits(left, right),
    ),
  );
}

export function sortForApproval(
  items: readonly ApprovalItem[],
): SortedApproval {
  const ask: ApprovalItem[] = [];
  const covered: ApprovalItem[] = [];
  const blocked: ApprovalItem[] = [];

  for (const item of items) {
    if (item.decision.outcome === "approval-required") ask.push(item);
    else if (
      item.decision.outcome === "allowed" ||
      item.decision.outcome === "soft-warning"
    )
      covered.push(item);
    else blocked.push(item);
  }

  ask.sort((left, right) => {
    const leftUnknown = left.provider === null;
    const rightUnknown = right.provider === null;
    if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
    return (
      compareCodeUnits(left.provider ?? "", right.provider ?? "") ||
      compareCodeUnits(left.name, right.name) ||
      compareCodeUnits(left.id, right.id)
    );
  });
  return { ask, covered, blocked };
}

function ambiguityKey(item: ApprovalItem): string {
  return JSON.stringify([item.provider, item.name, item.version]);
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

function itemDetails(item: ApprovalItem, showOrigin = false): ViewNode[] {
  const flags = item.flags.length === 0 ? ["No flags"] : item.flags;
  return [
    el("p", {}, `${item.kind}: `, el("strong", {}, item.name)),
    ...(showOrigin ? originDetails(item) : []),
    el("p", {}, "Version: ", item.version),
    el("p", {}, "Trust: ", item.trust),
    el("p", {}, "Flags: ", flags.join(", ")),
  ];
}

function labelCounts(items: readonly ApprovalItem[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = ambiguityKey(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function readOnlyItem(
  item: ApprovalItem,
  displayLabel: string,
  showOrigin: boolean,
  ...extra: ViewNode[]
): ViewNode {
  return el(
    "section",
    {},
    el("p", {}, "Provider: ", displayLabel),
    ...itemDetails(item, showOrigin),
    ...extra,
  );
}

function askGroups(
  items: readonly ApprovalItem[],
  labels: ReadonlyMap<string, string>,
  counts: ReadonlyMap<string, number>,
): ViewNode[] {
  const groups: ViewNode[] = [];
  let activeKey: string | null = null;
  for (const item of items) {
    const key = providerGroupKey(item.provider);
    if (key !== activeKey) {
      activeKey = key;
      groups.push(el("h3", {}, labels.get(key) ?? FALLBACK_PROVIDER_LABEL));
    }
    const showOrigin = (counts.get(ambiguityKey(item)) ?? 0) > 1;
    groups.push(el("section", {}, ...itemDetails(item, showOrigin)));
  }
  return groups;
}

export function beltApprovalView(
  request: ApprovalRequest,
  choices: readonly ViewNode[],
  details: ReadonlyMap<string, ChangedItem> | NoticeReviewBinding = new Map(),
  submitOptions?: {
    readonly submitAction: string;
    readonly submitLabel: string;
  },
): PickerView {
  const changes =
    details instanceof Map
      ? details
      : bindNoticeReviewChanges(request.items, details as NoticeReviewBinding);
  const { ask, covered, blocked } = sortForApproval(request.items);
  const labels = providerDisplayLabels(request.items);
  const counts = labelCounts(request.items);
  const showOrigin = (item: ApprovalItem) =>
    (counts.get(ambiguityKey(item)) ?? 0) > 1;
  const body: ViewNode[] = [
    el("p", {}, `Review new items in ${request.belt}.`),
  ];

  if (covered.length > 0) {
    body.push(el("h2", {}, `Covered items: ${covered.length}`));
    for (const item of covered) {
      const extra: ViewNode[] = [];
      if (item.decision.outcome === "soft-warning") {
        const notice = changes.has(item.id)
          ? createUpdateNotice(item.decision, changes.get(item.id)!)
          : null;
        extra.push(
          el(
            "p",
            {},
            `${item.name}: ${item.decision.reason}`,
            ...(notice === null
              ? []
              : [
                  " ",
                  notice.changesUrl === null
                    ? notice.text
                    : el(
                        "span",
                        {},
                        notice.text.slice(
                          0,
                          notice.text.indexOf(notice.changesUrl),
                        ),
                        el("a", { href: notice.changesUrl }, notice.changesUrl),
                      ),
                ]),
          ),
        );
      }
      body.push(
        readOnlyItem(
          item,
          labels.get(providerGroupKey(item.provider)) ??
            FALLBACK_PROVIDER_LABEL,
          showOrigin(item),
          ...extra,
        ),
      );
    }
  }

  if (blocked.length > 0) {
    body.push(el("h2", {}, `Blocked items: ${blocked.length}`));
    for (const item of blocked) {
      body.push(
        readOnlyItem(
          item,
          labels.get(providerGroupKey(item.provider)) ??
            FALLBACK_PROVIDER_LABEL,
          showOrigin(item),
          el("p", {}, `${item.kind}: ${item.name} — ${item.decision.reason}`),
        ),
      );
    }
  }

  if (ask.length > 0) {
    body.push(el("h2", {}, `Items needing approval: ${ask.length}`));
    body.push(
      actionForm(
        submitOptions?.submitAction ?? "approve-belt",
        { request: request.requestId },
        ...ask.flatMap((item) => [
          el("input", {
            type: "hidden",
            name: "item",
            value: JSON.stringify([item.id, item.version]),
          }),
        ]),
        ...askGroups(ask, labels, counts),
        ...choices,
        el(
          "button",
          submitOptions === undefined
            ? { type: "submit" }
            : {
                type: "submit",
                name: "page-action",
                value: submitOptions.submitAction,
              },
          submitOptions?.submitLabel ?? `Approve these ${ask.length} items`,
        ),
      ),
    );
  }

  body.push(
    actionForm(
      "refuse-belt",
      { request: request.requestId },
      el("button", { type: "submit" }, "Do not approve"),
    ),
  );
  return {
    title: "Approve belt items",
    body,
    announcement: ask.length > 0 ? `${ask.length} items need approval.` : null,
  };
}

function changedList(): { ok: false; message: string } {
  return { ok: false, message: "The list changed and must be read again." };
}

export function readBeltApproval(
  values: ActionValues,
  current: ApprovalRequest,
):
  | { ok: true; approved: { id: string; version: string }[] }
  | { ok: false; message: string } {
  const postedRequest = values.request;
  const postedItems = values.item;
  if (
    !Array.isArray(postedRequest) ||
    postedRequest.length !== 1 ||
    postedRequest[0] !== current.requestId ||
    !Array.isArray(postedItems)
  ) {
    return changedList();
  }

  const ask = sortForApproval(current.items).ask;
  const expected = new Map<string, string>();
  for (const item of ask) {
    if (expected.has(item.id)) return changedList();
    expected.set(item.id, item.version);
  }
  const received = new Map<string, string>();
  for (const encoded of postedItems) {
    if (typeof encoded !== "string") return changedList();
    let parsed: unknown;
    try {
      parsed = JSON.parse(encoded);
    } catch {
      return changedList();
    }
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      typeof parsed[0] !== "string" ||
      typeof parsed[1] !== "string" ||
      received.has(parsed[0])
    ) {
      return changedList();
    }
    received.set(parsed[0], parsed[1]);
  }
  if (
    received.size !== expected.size ||
    [...expected].some(([id, version]) => received.get(id) !== version)
  ) {
    return changedList();
  }
  return {
    ok: true,
    approved: ask.map(({ id, version }) => ({ id, version })),
  };
}
