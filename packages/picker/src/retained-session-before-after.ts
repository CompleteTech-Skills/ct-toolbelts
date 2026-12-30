import { el } from "./picker-view.ts";
import type { ViewElement } from "./picker-view.ts";
import { retainedAnnouncement, retainedSection } from "./retained-items.ts";
import type {
  ItemInSession,
  NewSessionSupport,
  RetainedItem,
} from "./retained-items.ts";

export type RetainedDepartureReason = "reloaded" | "left-context" | "unknown";

export type RetainedDeparture = {
  readonly item: RetainedItem;
  readonly reason: RetainedDepartureReason;
};

export type RetainedChangeDiff = {
  readonly added: readonly RetainedItem[];
  readonly stayed: readonly RetainedItem[];
  readonly departed: readonly RetainedDeparture[];
  readonly unchanged: boolean;
};

export type RetainedBeforeAfterOptions = {
  readonly before: readonly RetainedItem[];
  readonly after: readonly RetainedItem[];
  readonly newSession: NewSessionSupport;
  readonly currentSnapshot?: readonly ItemInSession[];
};

export type RetainedBeforeAfterView = {
  readonly diff: RetainedChangeDiff;
  readonly changeNote: ViewElement | null;
  readonly retained: ViewElement | null;
  readonly body: readonly ViewElement[];
  readonly announcement: string | null;
};

function compareItems(left: RetainedItem, right: RetainedItem): number {
  return (
    right.tokens - left.tokens ||
    (left.name < right.name ? -1 : left.name > right.name ? 1 : 0) ||
    (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  );
}

function indexChecked<T extends RetainedItem>(
  items: readonly T[],
): Map<string, T> {
  const byId = new Map<string, T>();
  for (const item of items) {
    if (!Number.isFinite(item.tokens) || item.tokens < 0) {
      throw new RangeError("Item tokens must be a finite, non-negative number");
    }
    if (byId.has(item.id)) {
      throw new RangeError(`Repeated item id: ${item.id}`);
    }
    byId.set(item.id, { ...item });
  }
  return byId;
}

function toRetained(item: RetainedItem): RetainedItem {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    tokens: item.tokens,
  };
}

function classifyDeparture(
  item: RetainedItem,
  snapshotById: ReadonlyMap<string, ItemInSession> | null,
): RetainedDepartureReason {
  if (snapshotById === null) return "unknown";
  const current = snapshotById.get(item.id);
  if (current === undefined || current.kind !== item.kind) return "unknown";
  if (current.loaded) return "reloaded";
  if (
    !current.inContext ||
    (current.kind === "tool" && current.definitionInContext === false)
  ) {
    return "left-context";
  }
  return "unknown";
}

function duplicateNames(diff: RetainedChangeDiff): Set<string> {
  const counts = new Map<string, number>();
  const all: RetainedItem[] = [
    ...diff.added,
    ...diff.stayed,
    ...diff.departed.map(({ item }) => item),
  ];
  for (const item of all) {
    counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
  }
  const duplicates = new Set<string>();
  for (const [name, count] of counts) {
    if (count > 1) duplicates.add(name);
  }
  return duplicates;
}

function formatItemList(
  items: readonly RetainedItem[],
  disambiguate: ReadonlySet<string>,
): string {
  return items
    .map((item) =>
      disambiguate.has(item.name)
        ? `${item.kind} ${item.name} (${item.id})`
        : `${item.kind} ${item.name}`,
    )
    .join(", ");
}

function changeLines(diff: RetainedChangeDiff): string[] {
  if (diff.unchanged) {
    return ["No change in retained items since the previous check."];
  }
  const disambiguate = duplicateNames(diff);
  const lines: string[] = [];
  if (diff.added.length > 0) {
    lines.push(`Newly retained: ${formatItemList(diff.added, disambiguate)}.`);
  }
  if (diff.stayed.length > 0) {
    lines.push(
      `Already retained: ${formatItemList(diff.stayed, disambiguate)}.`,
    );
  }
  const reloaded = diff.departed
    .filter(({ reason }) => reason === "reloaded")
    .map(({ item }) => item);
  const leftContext = diff.departed
    .filter(({ reason }) => reason === "left-context")
    .map(({ item }) => item);
  const unknown = diff.departed
    .filter(({ reason }) => reason === "unknown")
    .map(({ item }) => item);

  if (reloaded.length > 0) {
    lines.push(`Reloaded: ${formatItemList(reloaded, disambiguate)}.`);
  }
  if (leftContext.length > 0) {
    lines.push(`Left context: ${formatItemList(leftContext, disambiguate)}.`);
  }
  if (unknown.length > 0) {
    lines.push(
      `No longer retained (cause not in snapshot): ${formatItemList(unknown, disambiguate)}. Disappearance does not prove a restart.`,
    );
  }
  return lines;
}

export function compareRetained(
  before: readonly RetainedItem[],
  after: readonly RetainedItem[],
  currentSnapshot?: readonly ItemInSession[],
): RetainedChangeDiff {
  const beforeById = indexChecked(before);
  const afterById = indexChecked(after);
  const snapshotById =
    currentSnapshot === undefined ? null : indexChecked(currentSnapshot);

  const added: RetainedItem[] = [];
  const stayed: RetainedItem[] = [];
  const departed: RetainedDeparture[] = [];

  for (const [id, item] of afterById) {
    if (beforeById.has(id)) {
      stayed.push(toRetained(item));
    } else {
      added.push(toRetained(item));
    }
  }

  for (const [id, item] of beforeById) {
    if (!afterById.has(id)) {
      const retainedItem = toRetained(item);
      departed.push({
        item: retainedItem,
        reason: classifyDeparture(retainedItem, snapshotById),
      });
    }
  }

  added.sort(compareItems);
  stayed.sort(compareItems);
  departed.sort((left, right) => compareItems(left.item, right.item));

  return {
    added,
    stayed,
    departed,
    unchanged: added.length === 0 && departed.length === 0,
  };
}

export function retainedChangeNote(
  diff: RetainedChangeDiff,
): ViewElement | null {
  if (
    diff.added.length === 0 &&
    diff.stayed.length === 0 &&
    diff.departed.length === 0
  ) {
    return null;
  }
  const lines = changeLines(diff);
  return el(
    "section",
    { id: "retained-changes" },
    el("h3", {}, "Changes since the previous check"),
    ...lines.map((line) => el("p", {}, line)),
  );
}

export function retainedChangeAnnouncement(
  diff: RetainedChangeDiff,
): string | null {
  if (
    diff.added.length === 0 &&
    diff.stayed.length === 0 &&
    diff.departed.length === 0
  ) {
    return null;
  }
  return changeLines(diff).join(" ");
}

/**
 * Compare consecutive findRetained results by stable ID and render a short
 * change note alongside the current retainedSection. Preserves the existing
 * new-session offer when applicable and never starts a session.
 */
export function composeRetainedBeforeAfterView(
  options: RetainedBeforeAfterOptions,
): RetainedBeforeAfterView {
  const diff = compareRetained(
    options.before,
    options.after,
    options.currentSnapshot,
  );
  const changeNote = retainedChangeNote(diff);
  const retained = retainedSection(options.after, options.newSession);
  const body: ViewElement[] = [];
  if (changeNote !== null) body.push(changeNote);
  if (retained !== null) body.push(retained);

  const parts: string[] = [];
  const changeText = retainedChangeAnnouncement(diff);
  if (changeText !== null) parts.push(changeText);
  const currentText = retainedAnnouncement(options.after);
  if (currentText !== null) parts.push(currentText);

  return {
    diff,
    changeNote,
    retained,
    body,
    announcement: parts.length === 0 ? null : parts.join(" "),
  };
}
