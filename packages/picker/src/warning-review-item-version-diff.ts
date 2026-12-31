/**
 * Read-only item version comparison between two warning review snapshots.
 * Pairs items by identity (kind and id), separates added/removed rows from
 * changed versions and missing version information, and renders the summary
 * alongside the current snapshot's warning view without transferring
 * confirmations, altering controls, mutating snapshots, or loading items.
 */

import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import type {
  WarningReviewItem,
  WarningReviewSnapshot,
} from "./warning-confirmation-review.ts";

export type MissingVersionSide = "previous" | "current" | "both";

export type WarningReviewItemVersionAdded = {
  readonly id: string;
  readonly kind: WarningReviewItem["kind"];
  readonly name: string | null;
  readonly version: string | null;
};

export type WarningReviewItemVersionRemoved = {
  readonly id: string;
  readonly kind: WarningReviewItem["kind"];
  readonly name: string | null;
  readonly version: string | null;
};

export type WarningReviewItemVersionChanged = {
  readonly id: string;
  readonly kind: WarningReviewItem["kind"];
  readonly previousName: string | null;
  readonly currentName: string | null;
  readonly nameChanged: boolean;
  readonly previousVersion: string;
  readonly currentVersion: string;
};

export type WarningReviewItemVersionMissing = {
  readonly id: string;
  readonly kind: WarningReviewItem["kind"];
  readonly previousName: string | null;
  readonly currentName: string | null;
  readonly nameChanged: boolean;
  readonly previousVersion: string | null;
  readonly currentVersion: string | null;
  readonly missingSide: MissingVersionSide;
};

export type WarningReviewItemVersionUnchanged = {
  readonly id: string;
  readonly kind: WarningReviewItem["kind"];
  readonly previousName: string | null;
  readonly currentName: string | null;
  readonly nameChanged: boolean;
  readonly version: string;
};

export type WarningReviewItemVersionDiff = {
  readonly readOnly: true;
  readonly confirmationTransferred: false;
  readonly loaded: false;
  readonly previousProposalId: string;
  readonly currentProposalId: string;
  readonly previousProposalToken: string;
  readonly currentProposalToken: string;
  readonly proposalChanged: boolean;
  readonly previousScore: string;
  readonly currentScore: string;
  readonly sameDisplayedScore: boolean;
  readonly previousLevel: WarningReviewSnapshot["warning"]["level"];
  readonly currentLevel: WarningReviewSnapshot["warning"]["level"];
  readonly sameLevel: boolean;
  readonly isStrongWarning: boolean;
  readonly previousPersonPresent: boolean;
  readonly currentPersonPresent: boolean;
  readonly presenceChanged: boolean;
  readonly previousConfirm: WarningReviewSnapshot["warning"]["confirm"];
  readonly currentConfirm: WarningReviewSnapshot["warning"]["confirm"];
  readonly confirmChanged: boolean;
  readonly reordered: boolean;
  readonly hasChanges: boolean;
  readonly added: readonly WarningReviewItemVersionAdded[];
  readonly removed: readonly WarningReviewItemVersionRemoved[];
  readonly versionChanged: readonly WarningReviewItemVersionChanged[];
  readonly missingVersion: readonly WarningReviewItemVersionMissing[];
  readonly unchanged: readonly WarningReviewItemVersionUnchanged[];
};

export type WarningReviewItemVersionDiffView = {
  readonly readOnly: true;
  readonly confirmationTransferred: false;
  readonly loaded: false;
  readonly diff: WarningReviewItemVersionDiff;
  readonly view: PickerView;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function identityKey(kind: WarningReviewItem["kind"], id: string): string {
  return JSON.stringify([kind, id]);
}

function normalizeOptionalText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function assertSnapshot(
  snapshot: unknown,
  label: string,
): asserts snapshot is WarningReviewSnapshot {
  if (
    snapshot === null ||
    typeof snapshot !== "object" ||
    Array.isArray(snapshot)
  ) {
    throw new TypeError(`${label} must be a warning review snapshot object`);
  }
  const candidate = snapshot as Partial<WarningReviewSnapshot>;
  if (
    typeof candidate.proposalId !== "string" ||
    candidate.proposalId.trim().length === 0
  ) {
    throw new TypeError(`${label}.proposalId must be a non-empty string`);
  }
  if (
    typeof candidate.proposalToken !== "string" ||
    candidate.proposalToken.trim().length === 0
  ) {
    throw new TypeError(`${label}.proposalToken must be a non-empty string`);
  }
  if (!Array.isArray(candidate.items)) {
    throw new TypeError(`${label}.items must be an array`);
  }
  if (
    candidate.warning === null ||
    typeof candidate.warning !== "object" ||
    Array.isArray(candidate.warning)
  ) {
    throw new TypeError(`${label}.warning must be an object`);
  }
  if (typeof candidate.personPresent !== "boolean") {
    throw new TypeError(`${label}.personPresent must be a boolean`);
  }
  if (
    candidate.view === null ||
    typeof candidate.view !== "object" ||
    Array.isArray(candidate.view) ||
    !Array.isArray(candidate.view.body)
  ) {
    throw new TypeError(`${label}.view must be a picker view object`);
  }
}

function indexItems(
  items: readonly WarningReviewItem[],
  label: string,
): {
  readonly byKey: Map<string, WarningReviewItem>;
  readonly order: string[];
} {
  const byKey = new Map<string, WarningReviewItem>();
  const order: string[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new TypeError(`${label}.items[${index}] must be an object`);
    }
    if (typeof item.id !== "string" || item.id.trim().length === 0) {
      throw new TypeError(
        `${label}.items[${index}].id must be a non-empty string`,
      );
    }
    if (item.kind !== "skill" && item.kind !== "tool") {
      throw new TypeError(
        `${label}.items[${index}].kind must be "skill" or "tool"`,
      );
    }
    if (item.name !== undefined && typeof item.name !== "string") {
      throw new TypeError(`${label}.items[${index}].name must be a string`);
    }
    if (item.version !== undefined && typeof item.version !== "string") {
      throw new TypeError(`${label}.items[${index}].version must be a string`);
    }
    const key = identityKey(item.kind, item.id);
    if (byKey.has(key)) {
      throw new TypeError(
        `${label}.items contains duplicate ${item.kind} identity "${item.id}"`,
      );
    }
    byKey.set(key, item);
    order.push(key);
  }
  return { byKey, order };
}

function compareEntriesByIdentity(
  left: { readonly kind: string; readonly id: string },
  right: { readonly kind: string; readonly id: string },
): number {
  const kindOrder = compareCodeUnits(left.kind, right.kind);
  return kindOrder !== 0 ? kindOrder : compareCodeUnits(left.id, right.id);
}

/**
 * Compare two warning review snapshots by item identity (kind and id).
 * Returns read-only comparison data only; never mutates snapshots, transfers
 * confirmations, or executes any load.
 */
export function compareWarningReviewItemVersions(
  previous: WarningReviewSnapshot,
  current: WarningReviewSnapshot,
): WarningReviewItemVersionDiff {
  assertSnapshot(previous, "previous");
  assertSnapshot(current, "current");

  const prevIndex = indexItems(previous.items, "previous");
  const currIndex = indexItems(current.items, "current");

  const added: WarningReviewItemVersionAdded[] = [];
  const removed: WarningReviewItemVersionRemoved[] = [];
  const versionChanged: WarningReviewItemVersionChanged[] = [];
  const missingVersion: WarningReviewItemVersionMissing[] = [];
  const unchanged: WarningReviewItemVersionUnchanged[] = [];

  for (const [key, prevItem] of prevIndex.byKey) {
    const currItem = currIndex.byKey.get(key);
    const previousName = normalizeOptionalText(prevItem.name);
    const previousVersion = normalizeOptionalText(prevItem.version);

    if (currItem === undefined) {
      removed.push(
        Object.freeze({
          id: prevItem.id,
          kind: prevItem.kind,
          name: previousName,
          version: previousVersion,
        }),
      );
      continue;
    }

    const currentName = normalizeOptionalText(currItem.name);
    const currentVersion = normalizeOptionalText(currItem.version);
    const nameChanged = previousName !== currentName;

    if (previousVersion === null || currentVersion === null) {
      const missingSide: MissingVersionSide =
        previousVersion === null && currentVersion === null
          ? "both"
          : previousVersion === null
            ? "previous"
            : "current";
      missingVersion.push(
        Object.freeze({
          id: prevItem.id,
          kind: prevItem.kind,
          previousName,
          currentName,
          nameChanged,
          previousVersion,
          currentVersion,
          missingSide,
        }),
      );
    } else if (previousVersion !== currentVersion) {
      versionChanged.push(
        Object.freeze({
          id: prevItem.id,
          kind: prevItem.kind,
          previousName,
          currentName,
          nameChanged,
          previousVersion,
          currentVersion,
        }),
      );
    } else {
      unchanged.push(
        Object.freeze({
          id: prevItem.id,
          kind: prevItem.kind,
          previousName,
          currentName,
          nameChanged,
          version: currentVersion,
        }),
      );
    }
  }

  for (const [key, currItem] of currIndex.byKey) {
    if (prevIndex.byKey.has(key)) continue;
    added.push(
      Object.freeze({
        id: currItem.id,
        kind: currItem.kind,
        name: normalizeOptionalText(currItem.name),
        version: normalizeOptionalText(currItem.version),
      }),
    );
  }

  added.sort(compareEntriesByIdentity);
  removed.sort(compareEntriesByIdentity);
  versionChanged.sort(compareEntriesByIdentity);
  missingVersion.sort(compareEntriesByIdentity);
  unchanged.sort(compareEntriesByIdentity);

  const prevSharedOrder = prevIndex.order.filter((key) =>
    currIndex.byKey.has(key),
  );
  const currSharedOrder = currIndex.order.filter((key) =>
    prevIndex.byKey.has(key),
  );
  const reordered = prevSharedOrder.some(
    (key, index) => key !== currSharedOrder[index],
  );

  const hasChanges =
    added.length > 0 ||
    removed.length > 0 ||
    versionChanged.length > 0 ||
    missingVersion.length > 0;

  return Object.freeze({
    readOnly: true,
    confirmationTransferred: false,
    loaded: false,
    previousProposalId: previous.proposalId,
    currentProposalId: current.proposalId,
    previousProposalToken: previous.proposalToken,
    currentProposalToken: current.proposalToken,
    proposalChanged:
      previous.proposalId !== current.proposalId ||
      previous.proposalToken !== current.proposalToken,
    previousScore: previous.warning.score,
    currentScore: current.warning.score,
    sameDisplayedScore: previous.warning.score === current.warning.score,
    previousLevel: previous.warning.level,
    currentLevel: current.warning.level,
    sameLevel: previous.warning.level === current.warning.level,
    isStrongWarning: current.warning.level === "strong-warning",
    previousPersonPresent: previous.personPresent,
    currentPersonPresent: current.personPresent,
    presenceChanged: previous.personPresent !== current.personPresent,
    previousConfirm: previous.warning.confirm,
    currentConfirm: current.warning.confirm,
    confirmChanged: previous.warning.confirm !== current.warning.confirm,
    reordered,
    hasChanges,
    added: Object.freeze(added),
    removed: Object.freeze(removed),
    versionChanged: Object.freeze(versionChanged),
    missingVersion: Object.freeze(missingVersion),
    unchanged: Object.freeze(unchanged),
  });
}

function formatIdentity(
  kind: WarningReviewItem["kind"],
  id: string,
  name: string | null,
): string {
  const kindLabel = kind === "skill" ? "Skill" : "Tool";
  const safeId = cleanText(id);
  if (name === null) {
    return `${kindLabel}: ${safeId}`;
  }
  return `${kindLabel}: ${cleanText(name)} (${safeId})`;
}

function formatConfirmState(
  confirm: WarningReviewSnapshot["warning"]["confirm"],
): string {
  if (confirm === "waiting") return "waiting (person absent)";
  if (confirm === "click") return "click required (person present)";
  return "none";
}

function formatPresence(present: boolean): string {
  return present ? "present" : "absent";
}

function hasNameChanges(diff: WarningReviewItemVersionDiff): boolean {
  return [
    ...diff.versionChanged,
    ...diff.missingVersion,
    ...diff.unchanged,
  ].some((entry) => entry.nameChanged);
}

function summarizeCounts(diff: WarningReviewItemVersionDiff): string {
  const parts: string[] = [];
  if (diff.versionChanged.length > 0) {
    parts.push(
      `${diff.versionChanged.length} ${diff.versionChanged.length === 1 ? "version" : "versions"} changed`,
    );
  }
  if (diff.added.length > 0) {
    parts.push(`${diff.added.length} added`);
  }
  if (diff.removed.length > 0) {
    parts.push(`${diff.removed.length} removed`);
  }
  if (diff.missingVersion.length > 0) {
    parts.push(
      `${diff.missingVersion.length} missing ${diff.missingVersion.length === 1 ? "version" : "versions"}`,
    );
  }
  if (parts.length > 0) {
    return `${parts.join(", ")}.`;
  }
  if (diff.reordered) {
    return hasNameChanges(diff)
      ? "Item order changed; no item versions changed."
      : "Item order changed only; no item versions changed.";
  }
  return "No item version changes between the previous and current proposals.";
}

function buildDiffSection(diff: WarningReviewItemVersionDiff): ViewNode {
  const children: ViewNode[] = [el("h3", {}, "Item version changes")];

  if (diff.sameDisplayedScore) {
    children.push(
      el(
        "p",
        {},
        `Displayed score stayed ${cleanText(diff.currentScore)}. Comparing previous proposal to current proposal by item identity and kind.`,
      ),
    );
  } else {
    children.push(
      el(
        "p",
        {},
        `Displayed score changed from ${cleanText(diff.previousScore)} to ${cleanText(diff.currentScore)}. Comparing previous proposal to current proposal by item identity and kind.`,
      ),
    );
  }

  if (diff.confirmChanged) {
    children.push(
      el(
        "p",
        {},
        `Confirmation state changed from ${formatConfirmState(diff.previousConfirm)} to ${formatConfirmState(diff.currentConfirm)}. No earlier confirmation was transferred.`,
      ),
    );
  } else if (diff.presenceChanged) {
    children.push(
      el(
        "p",
        {},
        `Person presence changed from ${formatPresence(diff.previousPersonPresent)} to ${formatPresence(diff.currentPersonPresent)}.`,
      ),
    );
  }

  if (!diff.hasChanges) {
    children.push(
      el(
        "p",
        {},
        diff.reordered
          ? hasNameChanges(diff)
            ? "Item order changed. No items were added, removed, missing a version, or given a different version."
            : "Item order changed only. No items were added, removed, missing a version, or given a different version."
          : "No item versions, additions, removals, or missing versions changed.",
      ),
    );
    return el("section", {}, ...children);
  }

  if (diff.reordered) {
    children.push(el("p", {}, "Shared item order also changed."));
  }

  if (diff.versionChanged.length > 0) {
    children.push(
      el("h4", {}, `Changed versions (${diff.versionChanged.length})`),
      el(
        "ul",
        {},
        ...diff.versionChanged.map((entry) => {
          const label = formatIdentity(
            entry.kind,
            entry.id,
            entry.currentName ?? entry.previousName,
          );
          return el(
            "li",
            {},
            `${label}: ${cleanText(entry.previousVersion)} to ${cleanText(entry.currentVersion)}`,
          );
        }),
      ),
    );
  }

  if (diff.missingVersion.length > 0) {
    children.push(
      el("h4", {}, `Missing version info (${diff.missingVersion.length})`),
      el(
        "ul",
        {},
        ...diff.missingVersion.map((entry) => {
          const label = formatIdentity(
            entry.kind,
            entry.id,
            entry.currentName ?? entry.previousName,
          );
          const detail =
            entry.missingSide === "both"
              ? "previous and current versions missing"
              : entry.missingSide === "previous"
                ? `previous version missing; now ${cleanText(entry.currentVersion ?? "")}`
                : `was ${cleanText(entry.previousVersion ?? "")}; current version missing`;
          return el("li", {}, `${label}: ${detail}`);
        }),
      ),
    );
  }

  if (diff.added.length > 0) {
    children.push(
      el("h4", {}, `Added items (${diff.added.length})`),
      el(
        "ul",
        {},
        ...diff.added.map((entry) => {
          const label = formatIdentity(entry.kind, entry.id, entry.name);
          const version =
            entry.version === null
              ? "version missing"
              : `version ${cleanText(entry.version)}`;
          return el("li", {}, `${label}: ${version}`);
        }),
      ),
    );
  }

  if (diff.removed.length > 0) {
    children.push(
      el("h4", {}, `Removed items (${diff.removed.length})`),
      el(
        "ul",
        {},
        ...diff.removed.map((entry) => {
          const label = formatIdentity(entry.kind, entry.id, entry.name);
          const version =
            entry.version === null
              ? "version missing"
              : `version ${cleanText(entry.version)}`;
          return el("li", {}, `${label}: ${version}`);
        }),
      ),
    );
  }

  return el("section", {}, ...children);
}

/**
 * Render item version changes alongside the current warning review view.
 * Keeps the current snapshot's warning message, presence handling, and form
 * controls intact without transferring any confirmation or executing a load.
 */
export function renderWarningReviewItemVersionDiffView(
  previous: WarningReviewSnapshot,
  current: WarningReviewSnapshot,
): WarningReviewItemVersionDiffView {
  const diff = compareWarningReviewItemVersions(previous, current);
  const diffSection = buildDiffSection(diff);
  const countSummary = summarizeCounts(diff);
  const scoreSummary = diff.sameDisplayedScore
    ? `Displayed score stayed ${cleanText(diff.currentScore)}.`
    : `Displayed score changed from ${cleanText(diff.previousScore)} to ${cleanText(diff.currentScore)}.`;
  const confirmSummary = diff.confirmChanged
    ? `Confirmation state changed from ${formatConfirmState(diff.previousConfirm)} to ${formatConfirmState(diff.currentConfirm)}.`
    : null;
  const presenceSummary =
    diff.presenceChanged && !diff.confirmChanged
      ? `Person presence changed from ${formatPresence(diff.previousPersonPresent)} to ${formatPresence(diff.currentPersonPresent)}.`
      : null;

  const announcement = [
    current.view.announcement,
    scoreSummary,
    countSummary,
    confirmSummary,
    presenceSummary,
  ]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(" ");

  const view: PickerView = {
    title: current.view.title,
    body: [...current.view.body, diffSection],
    announcement,
  };

  return Object.freeze({
    readOnly: true,
    confirmationTransferred: false,
    loaded: false,
    diff,
    view,
  });
}
