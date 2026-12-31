import type { BeltViewInput, BeltViewItem } from "./belt-view.ts";
import { el, type ViewNode } from "./picker-view.ts";
import type { ScoreWarning } from "./score-warning.ts";

export type ResolverItemIdentity = {
  /** Stable identity supplied by the resolver; never inferred from display name. */
  readonly identity: string;
  /** Exact revision supplied by the resolver (for example a commit ID or fingerprint). */
  readonly revision?: string | null;
};

export type SelectionPreviewStatus =
  "resolved" | "pending" | "failed" | "unresolved";

export type SelectionPreviewSide = {
  readonly label: string;
  readonly selectionKey: string;
  readonly preview: BeltViewInput | null;
  readonly status?: SelectionPreviewStatus;
  readonly reason?: string;
  /** Resolver-supplied identities keyed by BeltViewItem.id. */
  readonly identities: ReadonlyMap<string, ResolverItemIdentity>;
  /** True when the preview represents only part of the belt. */
  readonly partial?: boolean;
};

export type SelectionOverlapReviewInput = {
  readonly belt: SelectionPreviewSide;
  readonly items: SelectionPreviewSide;
  /** Current selection keys used to detect stale previews resolved before a change. */
  readonly activeSelectionKey?: {
    readonly belt: string;
    readonly items: string;
  };
};

export type OverlapMatchKind =
  "exact-match" | "changed-revision" | "unknown-revision";

export type SharedOverlapItem = {
  readonly kind: BeltViewItem["kind"];
  readonly identity: string;
  readonly name: string;
  readonly description: string | null;
  readonly provider: string | null;
  readonly beltTrust: string;
  readonly itemsTrust: string;
  readonly beltRevision: string | null;
  readonly itemsRevision: string | null;
  readonly match: OverlapMatchKind;
  readonly beltItemIds: readonly string[];
  readonly itemsItemIds: readonly string[];
  readonly beltUnavailable: string | null;
  readonly itemsUnavailable: string | null;
};

export type UniqueOverlapItem = {
  readonly kind: BeltViewItem["kind"];
  readonly identity: string;
  readonly name: string;
  readonly description: string | null;
  readonly provider: string | null;
  readonly trust: string;
  readonly revision: string | null;
  readonly itemIds: readonly string[];
  readonly unavailable: string | null;
};

export type UnresolvedOverlapItem = {
  readonly side: "belt" | "items";
  readonly itemId: string;
  readonly kind: BeltViewItem["kind"];
  readonly name: string;
  readonly reason: string;
};

export type SelectionOverlapReviewSummary = {
  readonly status: "resolved" | "unresolved";
  readonly unresolvedReasons: readonly string[];
  readonly beltLabel: string;
  readonly itemsLabel: string;
  readonly beltSelectionKey: string;
  readonly itemsSelectionKey: string;
  readonly beltPartial: boolean;
  readonly beltScore: ScoreWarning | null;
  readonly itemsScore: ScoreWarning | null;
  readonly shared: readonly SharedOverlapItem[];
  readonly onlyInBelt: readonly UniqueOverlapItem[];
  readonly onlyInItems: readonly UniqueOverlapItem[];
  readonly unresolvedItems: readonly UnresolvedOverlapItem[];
  readonly combined: false;
  readonly trustInferred: false;
  readonly loadInvoked: false;
};

export type SelectionOverlapReviewView = {
  readonly summary: SelectionOverlapReviewSummary;
  readonly section: ViewNode;
};

type IndexedItem = {
  readonly kind: BeltViewItem["kind"];
  readonly identity: string;
  readonly name: string;
  readonly description: string | null;
  readonly provider: string | null;
  readonly trust: string;
  readonly revision: string | null;
  readonly hasRevisionConflict: boolean;
  readonly itemIds: string[];
  readonly unavailable: string | null;
};

type SideEvaluation = {
  readonly ok: boolean;
  readonly reason: string | null;
  readonly score: ScoreWarning | null;
  readonly partial: boolean;
};

const UNKNOWN_TRUST = "Trust not known";
const UNKNOWN_PROVIDER = "Provider not known";

function trimOrNull(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function stableKey(kind: BeltViewItem["kind"], identity: string): string {
  return JSON.stringify([kind, identity]);
}

function evaluateSide(
  side: SelectionPreviewSide,
  activeKey: string | undefined,
): SideEvaluation {
  if (activeKey !== undefined && side.selectionKey !== activeKey) {
    return {
      ok: false,
      reason: `${side.label} selection changed while the preview was pending.`,
      score: null,
      partial: false,
    };
  }

  const status =
    side.status ?? (side.preview !== null ? "resolved" : "unresolved");
  if (status !== "resolved" || side.preview === null) {
    const defaultReason =
      status === "pending"
        ? `${side.label} preview is still pending.`
        : status === "failed"
          ? `${side.label} preview failed to resolve.`
          : `${side.label} preview is unresolved.`;
    return {
      ok: false,
      reason: trimOrNull(side.reason) ?? defaultReason,
      score: null,
      partial: Boolean(side.partial),
    };
  }

  const hasUnavailableItem = side.preview.items.some(
    (item) => trimOrNull(item.unavailable) !== null,
  );
  return {
    ok: true,
    reason: null,
    score: side.preview.warning,
    partial: Boolean(side.partial) || hasUnavailableItem,
  };
}

function indexSide(
  sideName: "belt" | "items",
  side: SelectionPreviewSide,
): {
  readonly byKey: Map<string, IndexedItem>;
  readonly unresolved: UnresolvedOverlapItem[];
} {
  const byKey = new Map<string, IndexedItem>();
  const unresolved: UnresolvedOverlapItem[] = [];
  if (side.preview === null) return { byKey, unresolved };

  for (const item of side.preview.items) {
    const supplied = side.identities.get(item.id);
    const identity = trimOrNull(supplied?.identity);
    if (identity === null) {
      unresolved.push({
        side: sideName,
        itemId: item.id,
        kind: item.kind,
        name: item.name,
        reason: "Missing stable item identity from resolver.",
      });
      continue;
    }

    const revision = trimOrNull(supplied?.revision);
    const key = stableKey(item.kind, identity);
    const existing = byKey.get(key);
    const unavailable = trimOrNull(item.unavailable);
    if (existing === undefined) {
      byKey.set(key, {
        kind: item.kind,
        identity,
        name: item.name,
        description: trimOrNull(item.description),
        provider: trimOrNull(item.provider),
        trust: trimOrNull(item.trust) ?? UNKNOWN_TRUST,
        revision,
        hasRevisionConflict: false,
        itemIds: [item.id],
        unavailable,
      });
      continue;
    }

    if (!existing.itemIds.includes(item.id)) {
      existing.itemIds.push(item.id);
    }
    const revisionConflict =
      existing.hasRevisionConflict ||
      (existing.revision !== null &&
        revision !== null &&
        existing.revision !== revision);
    byKey.set(key, {
      ...existing,
      description: existing.description ?? trimOrNull(item.description),
      provider: existing.provider ?? trimOrNull(item.provider),
      revision: revisionConflict ? null : (existing.revision ?? revision),
      hasRevisionConflict: revisionConflict,
      unavailable: existing.unavailable ?? unavailable,
    });
  }

  return { byKey, unresolved };
}

function classifyMatch(
  beltItem: IndexedItem,
  itemsItem: IndexedItem,
): OverlapMatchKind {
  if (beltItem.hasRevisionConflict || itemsItem.hasRevisionConflict) {
    return "unknown-revision";
  }
  if (beltItem.revision === null || itemsItem.revision === null) {
    return "unknown-revision";
  }
  return beltItem.revision === itemsItem.revision
    ? "exact-match"
    : "changed-revision";
}

function toUniqueItem(entry: IndexedItem): UniqueOverlapItem {
  return {
    kind: entry.kind,
    identity: entry.identity,
    name: entry.name,
    description: entry.description,
    provider: entry.provider,
    trust: entry.trust,
    revision: entry.revision,
    itemIds: [...entry.itemIds],
    unavailable: entry.unavailable,
  };
}

/**
 * Compare two separately resolved picker previews using stable identities
 * supplied by the resolver. Never combines the alternatives, infers trust,
 * or triggers a load.
 */
export function reviewSelectionOverlap(
  input: SelectionOverlapReviewInput,
): SelectionOverlapReviewSummary {
  const beltEval = evaluateSide(input.belt, input.activeSelectionKey?.belt);
  const itemsEval = evaluateSide(input.items, input.activeSelectionKey?.items);

  const unresolvedReasons: string[] = [];
  if (beltEval.reason !== null) unresolvedReasons.push(beltEval.reason);
  if (itemsEval.reason !== null) unresolvedReasons.push(itemsEval.reason);

  if (!beltEval.ok || !itemsEval.ok) {
    return {
      status: "unresolved",
      unresolvedReasons,
      beltLabel: input.belt.label,
      itemsLabel: input.items.label,
      beltSelectionKey: input.belt.selectionKey,
      itemsSelectionKey: input.items.selectionKey,
      beltPartial: beltEval.partial,
      beltScore: beltEval.score,
      itemsScore: itemsEval.score,
      shared: [],
      onlyInBelt: [],
      onlyInItems: [],
      unresolvedItems: [],
      combined: false,
      trustInferred: false,
      loadInvoked: false,
    };
  }

  const beltIndex = indexSide("belt", input.belt);
  const itemsIndex = indexSide("items", input.items);
  const unresolvedItems = [...beltIndex.unresolved, ...itemsIndex.unresolved];

  const shared: SharedOverlapItem[] = [];
  const onlyInBelt: UniqueOverlapItem[] = [];
  const onlyInItems: UniqueOverlapItem[] = [];

  for (const [key, beltEntry] of beltIndex.byKey) {
    const itemsEntry = itemsIndex.byKey.get(key);
    if (itemsEntry === undefined) {
      onlyInBelt.push(toUniqueItem(beltEntry));
      continue;
    }
    shared.push({
      kind: beltEntry.kind,
      identity: beltEntry.identity,
      name: beltEntry.name,
      description: beltEntry.description ?? itemsEntry.description,
      provider: beltEntry.provider ?? itemsEntry.provider,
      beltTrust: beltEntry.trust,
      itemsTrust: itemsEntry.trust,
      beltRevision: beltEntry.revision,
      itemsRevision: itemsEntry.revision,
      match: classifyMatch(beltEntry, itemsEntry),
      beltItemIds: [...beltEntry.itemIds],
      itemsItemIds: [...itemsEntry.itemIds],
      beltUnavailable: beltEntry.unavailable,
      itemsUnavailable: itemsEntry.unavailable,
    });
  }

  for (const [key, itemsEntry] of itemsIndex.byKey) {
    if (!beltIndex.byKey.has(key)) {
      onlyInItems.push(toUniqueItem(itemsEntry));
    }
  }

  if (unresolvedItems.length > 0) {
    unresolvedReasons.push(
      "Some items are missing a stable identity from the resolver.",
    );
  }

  return {
    status: unresolvedItems.length > 0 ? "unresolved" : "resolved",
    unresolvedReasons,
    beltLabel: input.belt.label,
    itemsLabel: input.items.label,
    beltSelectionKey: input.belt.selectionKey,
    itemsSelectionKey: input.items.selectionKey,
    beltPartial: beltEval.partial,
    beltScore: beltEval.score,
    itemsScore: itemsEval.score,
    shared,
    onlyInBelt,
    onlyInItems,
    unresolvedItems,
    combined: false,
    trustInferred: false,
    loadInvoked: false,
  };
}

function renderScore(label: string, warning: ScoreWarning | null): ViewNode {
  if (warning === null) {
    return el("li", {}, `${label}: Score preview unavailable`);
  }
  const children: ViewNode[] = [
    el(
      "strong",
      {},
      `${label}: ${warning.symbol} ${warning.label}: ${warning.score}`,
    ),
  ];
  if (warning.message !== null) {
    children.push(el("p", {}, warning.message));
  }
  if (warning.note !== null) {
    children.push(el("p", {}, warning.note));
  }
  return el("li", {}, ...children);
}

function matchLabel(match: OverlapMatchKind): string {
  switch (match) {
    case "exact-match":
      return "Exact match";
    case "changed-revision":
      return "Changed revision";
    case "unknown-revision":
      return "Revision unknown";
  }
}

function renderSharedItem(item: SharedOverlapItem): ViewNode {
  const details: ViewNode[] = [
    el("strong", {}, `${item.kind}: ${item.name} — ${matchLabel(item.match)}`),
    el("p", {}, `Identity: ${item.identity}`),
  ];
  if (item.description !== null) {
    details.push(el("p", {}, item.description));
  }
  const revisionText =
    item.match === "exact-match"
      ? `Revision: ${item.beltRevision ?? "not known"}`
      : `Belt revision: ${item.beltRevision ?? "not known"} | Individual revision: ${item.itemsRevision ?? "not known"}`;
  details.push(
    el(
      "p",
      {},
      `${item.provider ?? UNKNOWN_PROVIDER} | ${revisionText} | Belt trust: ${item.beltTrust} | Individual trust: ${item.itemsTrust}`,
    ),
  );
  if (item.beltUnavailable !== null) {
    details.push(el("p", {}, `Belt item unavailable: ${item.beltUnavailable}`));
  }
  if (item.itemsUnavailable !== null) {
    details.push(
      el("p", {}, `Individual item unavailable: ${item.itemsUnavailable}`),
    );
  }
  return el("li", {}, ...details);
}

function renderUniqueItem(item: UniqueOverlapItem): ViewNode {
  const details: ViewNode[] = [
    el("strong", {}, `${item.kind}: ${item.name}`),
    el("p", {}, `Identity: ${item.identity}`),
  ];
  if (item.description !== null) {
    details.push(el("p", {}, item.description));
  }
  details.push(
    el(
      "p",
      {},
      `${item.provider ?? UNKNOWN_PROVIDER} | Revision: ${item.revision ?? "not known"} | Trust: ${item.trust}`,
    ),
  );
  if (item.unavailable !== null) {
    details.push(el("p", {}, `Unavailable: ${item.unavailable}`));
  }
  return el("li", {}, ...details);
}

/** Read-only plain-text view comparing a whole belt preview with individual search hits. */
export function selectionOverlapReviewSection(
  summary: SelectionOverlapReviewSummary,
): ViewNode {
  const children: ViewNode[] = [
    el("h2", {}, "Selection overlap review"),
    el(
      "p",
      {},
      "These alternatives are shown separately and are not combined. Trust labels come from the preview; no trust is inferred and nothing is loaded.",
    ),
  ];

  if (summary.beltPartial) {
    children.push(
      el(
        "p",
        {},
        "Partial belt: one or more belt items are unavailable or incomplete.",
      ),
    );
  }

  if (summary.status === "unresolved") {
    children.push(
      el("h3", {}, "Comparison unresolved"),
      el(
        "ul",
        {},
        ...summary.unresolvedReasons.map((reason) => el("li", {}, reason)),
      ),
    );
  }

  children.push(
    el("h3", {}, "Existing score previews"),
    el(
      "ul",
      {},
      renderScore(summary.beltLabel, summary.beltScore),
      renderScore(summary.itemsLabel, summary.itemsScore),
    ),
  );

  if (summary.shared.length > 0) {
    children.push(
      el("h3", {}, "Shared items"),
      el("ul", {}, ...summary.shared.map(renderSharedItem)),
    );
  } else if (summary.status === "resolved") {
    children.push(el("h3", {}, "Shared items"), el("p", {}, "None."));
  }

  if (summary.onlyInBelt.length > 0) {
    children.push(
      el("h3", {}, `Only in ${summary.beltLabel}`),
      el("ul", {}, ...summary.onlyInBelt.map(renderUniqueItem)),
    );
  } else if (summary.status === "resolved") {
    children.push(
      el("h3", {}, `Only in ${summary.beltLabel}`),
      el("p", {}, "None."),
    );
  }

  if (summary.onlyInItems.length > 0) {
    children.push(
      el("h3", {}, `Only in ${summary.itemsLabel}`),
      el("ul", {}, ...summary.onlyInItems.map(renderUniqueItem)),
    );
  } else if (summary.status === "resolved") {
    children.push(
      el("h3", {}, `Only in ${summary.itemsLabel}`),
      el("p", {}, "None."),
    );
  }

  if (summary.unresolvedItems.length > 0) {
    children.push(
      el("h3", {}, "Items without stable resolver identity"),
      el(
        "ul",
        {},
        ...summary.unresolvedItems.map((item) =>
          el(
            "li",
            {},
            `${item.side}: ${item.kind}: ${item.name} (${item.itemId}) — ${item.reason}`,
          ),
        ),
      ),
    );
  }

  return el(
    "section",
    { "aria-label": "Selection overlap review" },
    ...children,
  );
}

/** Build both the structured overlap summary and its safe read-only view. */
export function pickerSelectionOverlapReviewView(
  input: SelectionOverlapReviewInput,
): SelectionOverlapReviewView {
  const summary = reviewSelectionOverlap(input);
  return {
    summary,
    section: selectionOverlapReviewSection(summary),
  };
}

export type SelectionOverlapReviewOrder = {
  resolveBelt(
    selectionKey: string,
    loader: () => Promise<SelectionPreviewSide>,
  ): Promise<SelectionOverlapReviewSummary | null>;
  resolveItems(
    selectionKey: string,
    loader: () => Promise<SelectionPreviewSide>,
  ): Promise<SelectionOverlapReviewSummary | null>;
  review(): SelectionOverlapReviewSummary;
};

function pendingSide(
  label: string,
  selectionKey: string,
): SelectionPreviewSide {
  return {
    label,
    selectionKey,
    preview: null,
    status: "pending",
    reason: `${label} preview is still pending.`,
    identities: new Map(),
  };
}

function failedSide(label: string, selectionKey: string): SelectionPreviewSide {
  return {
    label,
    selectionKey,
    preview: null,
    status: "failed",
    reason: `${label} preview failed to resolve.`,
    identities: new Map(),
  };
}

/**
 * Coordinates two asynchronous preview resolutions so a selection change on
 * either side invalidates stale pending results instead of comparing mismatched
 * selections.
 */
export function createSelectionOverlapReviewOrder(
  beltLabel = "Whole belt",
  itemsLabel = "Individual hits",
): SelectionOverlapReviewOrder {
  let beltGeneration = 0;
  let itemsGeneration = 0;
  let beltKey = "";
  let itemsKey = "";
  let beltSide: SelectionPreviewSide = pendingSide(beltLabel, beltKey);
  let itemsSide: SelectionPreviewSide = pendingSide(itemsLabel, itemsKey);

  function currentSummary(): SelectionOverlapReviewSummary {
    return reviewSelectionOverlap({
      belt: beltSide,
      items: itemsSide,
      activeSelectionKey: {
        belt: beltKey,
        items: itemsKey,
      },
    });
  }

  return {
    async resolveBelt(selectionKey, loader) {
      const generation = ++beltGeneration;
      beltKey = selectionKey;
      beltSide = pendingSide(beltLabel, selectionKey);
      try {
        const resolved = await loader();
        if (generation !== beltGeneration || selectionKey !== beltKey) {
          return null;
        }
        beltSide = resolved;
        return currentSummary();
      } catch {
        if (generation !== beltGeneration || selectionKey !== beltKey) {
          return null;
        }
        beltSide = failedSide(beltLabel, selectionKey);
        return currentSummary();
      }
    },
    async resolveItems(selectionKey, loader) {
      const generation = ++itemsGeneration;
      itemsKey = selectionKey;
      itemsSide = pendingSide(itemsLabel, selectionKey);
      try {
        const resolved = await loader();
        if (generation !== itemsGeneration || selectionKey !== itemsKey) {
          return null;
        }
        itemsSide = resolved;
        return currentSummary();
      } catch {
        if (generation !== itemsGeneration || selectionKey !== itemsKey) {
          return null;
        }
        itemsSide = failedSide(itemsLabel, selectionKey);
        return currentSummary();
      }
    },
    review() {
      return currentSummary();
    },
  };
}
