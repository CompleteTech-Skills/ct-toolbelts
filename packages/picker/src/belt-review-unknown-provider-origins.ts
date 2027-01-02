/**
 * Read-only summary and view helpers that improve the unknown-provider portion
 * of a mixed belt review. Within the existing fallback group, items with a
 * supplied repository or server are distinguished from items without origin
 * details while showing the available origin and version beside each name.
 * Preserves trust text, flags, and the existing ask, covered, and blocked
 * sections. Keeps real providers whose label resembles the fallback separate.
 * Origin text never establishes a publisher. Performs no permission writes or
 * identity lookups.
 */

import {
  hasFallbackLabelCollision,
  providerDisplayLabels,
  providerGroupKey,
  sortForApproval,
  type ApprovalItem,
  type ApprovalRequest,
} from "./belt-approval.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  createUpdateNotice,
  type ChangedItem,
} from "../../core/src/update-notice.ts";
import {
  bindNoticeReviewChanges,
  type NoticeReviewBinding,
} from "./notice-review-binding.ts";

const FALLBACK_PROVIDER_LABEL = "Provider not known";
const ORIGIN_NOTE =
  "Supplied origin details help distinguish items, but origin text does not establish a publisher.";

export type ReviewSectionName = "ask" | "covered" | "blocked";

export type UnknownProviderOriginDetail =
  | {
      readonly kind: "skill";
      readonly hasOrigin: true;
      readonly repo: string;
      readonly path: string | null;
      readonly label: string;
    }
  | {
      readonly kind: "tool";
      readonly hasOrigin: true;
      readonly server: string;
      readonly label: string;
    }
  | {
      readonly kind: ApprovalItem["kind"];
      readonly hasOrigin: false;
      readonly reason: string;
      readonly label: string;
    };

export type UnknownProviderOriginEntry = {
  readonly id: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly version: string;
  readonly provider: null;
  readonly trust: string;
  readonly flags: readonly string[];
  readonly section: ReviewSectionName;
  readonly outcome: ApprovalItem["decision"]["outcome"];
  readonly reason: string;
  readonly origin: UnknownProviderOriginDetail;
};

export type UnknownProviderSectionSplit = {
  readonly withOrigin: readonly UnknownProviderOriginEntry[];
  readonly withoutOrigin: readonly UnknownProviderOriginEntry[];
};

export type UnknownProviderGroupSummary = {
  readonly key: string;
  readonly label: string;
  readonly publisherEstablished: false;
  readonly totalCount: number;
  readonly withOriginCount: number;
  readonly withoutOriginCount: number;
  readonly sections: {
    readonly ask: UnknownProviderSectionSplit;
    readonly covered: UnknownProviderSectionSplit;
    readonly blocked: UnknownProviderSectionSplit;
  };
  readonly questionIds: readonly string[];
};

export type NamedProviderSummary = {
  readonly key: string;
  readonly provider: string;
  readonly label: string;
  readonly ask: readonly ApprovalItem[];
  readonly covered: readonly ApprovalItem[];
  readonly blocked: readonly ApprovalItem[];
};

export type UnknownProviderOriginsSummary = {
  readonly readOnly: true;
  readonly requestId: string;
  readonly belt: string;
  readonly fallbackGroupKey: string;
  readonly fallbackGroupLabel: string;
  readonly hasFallbackCollision: boolean;
  readonly namedProviders: readonly NamedProviderSummary[];
  readonly unknownProvider: UnknownProviderGroupSummary;
  readonly allQuestionIds: readonly string[];
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function hasText(value: string): boolean {
  return value.trim().length > 0;
}

function classifyOrigin(item: ApprovalItem): UnknownProviderOriginDetail {
  const origin = item.origin;
  if (origin === undefined) {
    const reason = "No origin details supplied";
    return Object.freeze({
      kind: item.kind,
      hasOrigin: false as const,
      reason,
      label: reason,
    });
  }

  if (origin.kind !== item.kind) {
    const reason = `Origin does not match item kind (item is ${item.kind}, origin is ${origin.kind})`;
    return Object.freeze({
      kind: item.kind,
      hasOrigin: false as const,
      reason,
      label: reason,
    });
  }

  if (origin.kind === "skill") {
    if (!hasText(origin.repo)) {
      const reason = "No origin details supplied (repository is blank)";
      return Object.freeze({
        kind: "skill" as const,
        hasOrigin: false as const,
        reason,
        label: reason,
      });
    }
    const path = hasText(origin.path) ? origin.path : null;
    const label =
      path === null
        ? `Repository: ${origin.repo} (folder not supplied)`
        : `Repository: ${origin.repo}, Folder: ${path}`;
    return Object.freeze({
      kind: "skill" as const,
      hasOrigin: true as const,
      repo: origin.repo,
      path,
      label,
    });
  }

  if (!hasText(origin.server)) {
    const reason = "No origin details supplied (server is blank)";
    return Object.freeze({
      kind: "tool" as const,
      hasOrigin: false as const,
      reason,
      label: reason,
    });
  }

  return Object.freeze({
    kind: "tool" as const,
    hasOrigin: true as const,
    server: origin.server,
    label: `Server: ${origin.server}`,
  });
}

function originSortKey(origin: UnknownProviderOriginDetail): string {
  if (!origin.hasOrigin) return `~missing:${origin.reason}`;
  if (origin.kind === "skill") {
    return `skill:${origin.repo}\0${origin.path ?? ""}`;
  }
  return `tool:${origin.server}`;
}

function compareEntries(
  left: UnknownProviderOriginEntry,
  right: UnknownProviderOriginEntry,
): number {
  return (
    compareCodeUnits(left.name, right.name) ||
    compareCodeUnits(left.kind, right.kind) ||
    compareCodeUnits(originSortKey(left.origin), originSortKey(right.origin)) ||
    compareCodeUnits(left.version, right.version) ||
    compareCodeUnits(left.id, right.id)
  );
}

function makeUnknownEntry(
  item: ApprovalItem,
  section: ReviewSectionName,
): UnknownProviderOriginEntry {
  return Object.freeze({
    id: item.id,
    kind: item.kind,
    name: item.name,
    version: item.version,
    provider: null,
    trust: item.trust,
    flags: Object.freeze([...item.flags]),
    section,
    outcome: item.decision.outcome,
    reason: item.decision.reason,
    origin: classifyOrigin(item),
  });
}

function splitSection(
  items: readonly ApprovalItem[],
  section: ReviewSectionName,
): UnknownProviderSectionSplit {
  const withOrigin: UnknownProviderOriginEntry[] = [];
  const withoutOrigin: UnknownProviderOriginEntry[] = [];

  for (const item of items) {
    if (item.provider !== null) continue;
    const entry = makeUnknownEntry(item, section);
    if (entry.origin.hasOrigin) withOrigin.push(entry);
    else withoutOrigin.push(entry);
  }

  withOrigin.sort(compareEntries);
  withoutOrigin.sort(compareEntries);
  return Object.freeze({
    withOrigin: Object.freeze(withOrigin),
    withoutOrigin: Object.freeze(withoutOrigin),
  });
}

/**
 * Derive a pure, immutable summary of the unknown-provider fallback group
 * split by supplied repository/server versus missing origin details, while
 * keeping every real named provider (even one whose label resembles the
 * fallback) strictly separate.
 */
export function summarizeUnknownProviderOrigins(
  request: ApprovalRequest,
): UnknownProviderOriginsSummary {
  const { ask, covered, blocked } = sortForApproval(request.items);
  const labels = providerDisplayLabels(request.items);
  const fallbackKey = providerGroupKey(null);
  const fallbackLabel = labels.get(fallbackKey) ?? FALLBACK_PROVIDER_LABEL;

  const askSplit = splitSection(ask, "ask");
  const coveredSplit = splitSection(covered, "covered");
  const blockedSplit = splitSection(blocked, "blocked");

  const withOriginCount =
    askSplit.withOrigin.length +
    coveredSplit.withOrigin.length +
    blockedSplit.withOrigin.length;
  const withoutOriginCount =
    askSplit.withoutOrigin.length +
    coveredSplit.withoutOrigin.length +
    blockedSplit.withoutOrigin.length;

  const namedMap = new Map<
    string,
    {
      key: string;
      provider: string;
      label: string;
      ask: ApprovalItem[];
      covered: ApprovalItem[];
      blocked: ApprovalItem[];
    }
  >();

  const recordNamed = (
    section: ReviewSectionName,
    items: readonly ApprovalItem[],
  ) => {
    for (const item of items) {
      if (item.provider === null) continue;
      const key = providerGroupKey(item.provider);
      let group = namedMap.get(key);
      if (group === undefined) {
        group = {
          key,
          provider: item.provider,
          label: labels.get(key) ?? item.provider,
          ask: [],
          covered: [],
          blocked: [],
        };
        namedMap.set(key, group);
      }
      group[section].push(item);
    }
  };

  recordNamed("ask", ask);
  recordNamed("covered", covered);
  recordNamed("blocked", blocked);

  const namedProviders = [...namedMap.values()]
    .sort((left, right) => compareCodeUnits(left.provider, right.provider))
    .map((group): NamedProviderSummary =>
      Object.freeze({
        key: group.key,
        provider: group.provider,
        label: group.label,
        ask: Object.freeze(group.ask),
        covered: Object.freeze(group.covered),
        blocked: Object.freeze(group.blocked),
      }),
    );

  const unknownQuestionIds = [...askSplit.withOrigin, ...askSplit.withoutOrigin]
    .map((entry) => entry.id)
    .sort(compareCodeUnits);

  const allQuestionIds = ask.map((item) => item.id).sort(compareCodeUnits);

  return Object.freeze({
    readOnly: true as const,
    requestId: request.requestId,
    belt: request.belt,
    fallbackGroupKey: fallbackKey,
    fallbackGroupLabel: fallbackLabel,
    hasFallbackCollision: hasFallbackLabelCollision(request.items),
    namedProviders: Object.freeze(namedProviders),
    unknownProvider: Object.freeze({
      key: fallbackKey,
      label: fallbackLabel,
      publisherEstablished: false as const,
      totalCount: withOriginCount + withoutOriginCount,
      withOriginCount,
      withoutOriginCount,
      sections: Object.freeze({
        ask: askSplit,
        covered: coveredSplit,
        blocked: blockedSplit,
      }),
      questionIds: Object.freeze(unknownQuestionIds),
    }),
    allQuestionIds: Object.freeze(allQuestionIds),
  });
}

function renderEntrySummary(
  entry: UnknownProviderOriginEntry,
  ...extra: ViewNode[]
): ViewNode {
  const flagsText =
    entry.flags.length === 0 ? "No flags" : entry.flags.join(", ");
  return el(
    "section",
    {},
    el(
      "p",
      {},
      `${entry.kind}: `,
      el("strong", {}, entry.name),
      ` — Version: ${entry.version} — ${entry.origin.label}`,
    ),
    el("p", {}, "ID: ", el("code", {}, entry.id)),
    el("p", {}, "Trust: ", entry.trust),
    el("p", {}, "Flags: ", flagsText),
    ...extra,
  );
}

function renderUnknownSubgroups(
  split: UnknownProviderSectionSplit,
  extraFor?: (entry: UnknownProviderOriginEntry) => readonly ViewNode[],
): ViewNode[] {
  const nodes: ViewNode[] = [];
  if (split.withOrigin.length > 0) {
    nodes.push(
      el("h4", {}, `With supplied origin (${split.withOrigin.length})`),
      ...split.withOrigin.map((entry) =>
        renderEntrySummary(entry, ...(extraFor?.(entry) ?? [])),
      ),
    );
  }
  if (split.withoutOrigin.length > 0) {
    nodes.push(
      el("h4", {}, `Without origin details (${split.withoutOrigin.length})`),
      ...split.withoutOrigin.map((entry) =>
        renderEntrySummary(entry, ...(extraFor?.(entry) ?? [])),
      ),
    );
  }
  return nodes;
}

function sectionDisplayLabel(section: ReviewSectionName): string {
  if (section === "ask") return "Needs approval";
  if (section === "covered") return "Covered";
  return "Blocked";
}

/**
 * Render a read-only companion section summarizing the unknown-provider
 * fallback group split by supplied origin versus missing origin details.
 * Contains no form controls and keeps real providers whose label resembles
 * the fallback separate.
 */
export function unknownProviderOriginsSection(
  request: ApprovalRequest,
): ViewNode {
  const summary = summarizeUnknownProviderOrigins(request);
  const { unknownProvider } = summary;
  const children: ViewNode[] = [
    el(
      "h2",
      {},
      `${unknownProvider.label}: origin details (${unknownProvider.totalCount})`,
    ),
    el("p", {}, ORIGIN_NOTE),
  ];

  if (summary.hasFallbackCollision) {
    const colliding = summary.namedProviders.find(
      (group) => group.provider === FALLBACK_PROVIDER_LABEL,
    );
    if (colliding !== undefined) {
      children.push(
        el(
          "p",
          {},
          `Named provider "${colliding.provider}" is shown separately as "${colliding.label}".`,
        ),
      );
    }
  }

  if (unknownProvider.totalCount === 0) {
    children.push(
      el("p", {}, "No items are in the unknown-provider fallback group."),
    );
    return el("section", {}, ...children);
  }

  const order: readonly ReviewSectionName[] = ["covered", "blocked", "ask"];
  for (const section of order) {
    const split = unknownProvider.sections[section];
    const count = split.withOrigin.length + split.withoutOrigin.length;
    if (count === 0) continue;
    children.push(
      el("h3", {}, `${sectionDisplayLabel(section)}: ${count}`),
      ...renderUnknownSubgroups(split),
    );
  }

  return el("section", {}, ...children);
}

function namedItemDetails(item: ApprovalItem): ViewNode[] {
  const flags = item.flags.length === 0 ? ["No flags"] : item.flags;
  const originNodes: ViewNode[] = [];
  if (item.kind === "skill" && item.origin?.kind === "skill") {
    originNodes.push(
      el("p", {}, "Repository: ", item.origin.repo),
      el("p", {}, "Folder: ", item.origin.path),
    );
  } else if (item.kind === "tool" && item.origin?.kind === "tool") {
    originNodes.push(el("p", {}, "Server: ", item.origin.server));
  }
  return [
    el("p", {}, `${item.kind}: `, el("strong", {}, item.name)),
    ...originNodes,
    el("p", {}, "Version: ", item.version),
    el("p", {}, "Trust: ", item.trust),
    el("p", {}, "Flags: ", flags.join(", ")),
  ];
}

function softWarningExtra(
  item: ApprovalItem,
  changes: ReadonlyMap<string, ChangedItem>,
): ViewNode[] {
  if (item.decision.outcome !== "soft-warning") return [];
  const notice = changes.has(item.id)
    ? createUpdateNotice(item.decision, changes.get(item.id)!)
    : null;
  return [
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
                  notice.text.slice(0, notice.text.indexOf(notice.changesUrl)),
                  el("a", { href: notice.changesUrl }, notice.changesUrl),
                ),
          ]),
    ),
  ];
}

/**
 * Render a belt approval view preserving the existing covered, blocked, and
 * approval-required sections and form submission contract, while splitting the
 * unknown-provider fallback group into supplied-origin and missing-origin
 * subgroups with origin and version beside each name.
 */
export function unknownProviderOriginsView(
  request: ApprovalRequest,
  choices: readonly ViewNode[] = [],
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
  const summary = summarizeUnknownProviderOrigins(request);
  const { ask, covered, blocked } = sortForApproval(request.items);
  const labels = providerDisplayLabels(request.items);
  const itemById = new Map(request.items.map((item) => [item.id, item]));

  const body: ViewNode[] = [
    el("p", {}, `Review new items in ${request.belt}.`),
  ];

  const renderUnknownBlock = (
    section: ReviewSectionName,
    extraFor?: (entry: UnknownProviderOriginEntry) => readonly ViewNode[],
  ): ViewNode[] => {
    const split = summary.unknownProvider.sections[section];
    if (split.withOrigin.length === 0 && split.withoutOrigin.length === 0) {
      return [];
    }
    return [
      el("h3", {}, summary.fallbackGroupLabel),
      el("p", {}, ORIGIN_NOTE),
      ...renderUnknownSubgroups(split, extraFor),
    ];
  };

  if (covered.length > 0) {
    body.push(el("h2", {}, `Covered items: ${covered.length}`));
    for (const item of covered) {
      if (item.provider === null) continue;
      body.push(
        el(
          "section",
          {},
          el(
            "p",
            {},
            "Provider: ",
            labels.get(providerGroupKey(item.provider)) ?? item.provider,
          ),
          ...namedItemDetails(item),
          ...softWarningExtra(item, changes),
        ),
      );
    }
    body.push(
      ...renderUnknownBlock("covered", (entry) => {
        const item = itemById.get(entry.id);
        return item === undefined ? [] : softWarningExtra(item, changes);
      }),
    );
  }

  if (blocked.length > 0) {
    body.push(el("h2", {}, `Blocked items: ${blocked.length}`));
    for (const item of blocked) {
      if (item.provider === null) continue;
      body.push(
        el(
          "section",
          {},
          el(
            "p",
            {},
            "Provider: ",
            labels.get(providerGroupKey(item.provider)) ?? item.provider,
          ),
          ...namedItemDetails(item),
          el("p", {}, `${item.kind}: ${item.name} — ${item.decision.reason}`),
        ),
      );
    }
    body.push(
      ...renderUnknownBlock("blocked", (entry) => [
        el("p", {}, `${entry.kind}: ${entry.name} — ${entry.reason}`),
      ]),
    );
  }

  if (ask.length > 0) {
    const namedAskGroups: ViewNode[] = [];
    for (const provider of summary.namedProviders) {
      if (provider.ask.length === 0) continue;
      namedAskGroups.push(el("h3", {}, provider.label));
      for (const item of provider.ask) {
        namedAskGroups.push(el("section", {}, ...namedItemDetails(item)));
      }
    }

    body.push(el("h2", {}, `Items needing approval: ${ask.length}`));
    body.push(
      actionForm(
        submitOptions?.submitAction ?? "approve-belt",
        { request: request.requestId },
        ...ask.map((item) =>
          el("input", {
            type: "hidden",
            name: "item",
            value: JSON.stringify([item.id, item.version]),
          }),
        ),
        ...namedAskGroups,
        ...renderUnknownBlock("ask"),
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
