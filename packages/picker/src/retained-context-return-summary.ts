import { el } from "./picker-view.ts";
import type { ViewElement } from "./picker-view.ts";
import {
  findRetained,
  retainedAnnouncement,
  retainedSection,
} from "./retained-items.ts";
import type {
  ItemInSession,
  NewSessionSupport,
  RetainedItem,
} from "./retained-items.ts";

export type LeftConversationReason =
  "left-context" | "not-in-snapshot" | "kind-mismatch";

export type ReloadedRetainedItem = {
  readonly id: string;
  readonly kind: RetainedItem["kind"];
  readonly name: string;
  readonly previousTokens: number;
  readonly currentTokens: number;
  readonly tokenDifference: number;
};

export type LeftRetainedItem = {
  readonly item: RetainedItem;
  readonly reason: LeftConversationReason;
};

export type StillRetainedChange = {
  readonly item: RetainedItem;
  readonly previousTokens: number;
  readonly currentTokens: number;
  readonly tokenDifference: number;
};

export type RetainedContextReturnSummaryOptions = {
  readonly previousSnapshot: readonly ItemInSession[];
  readonly currentSnapshot: readonly ItemInSession[];
  readonly newSession: NewSessionSupport;
};

export type RetainedContextReturnSummary = {
  readonly reloaded: readonly ReloadedRetainedItem[];
  readonly leftConversation: readonly LeftRetainedItem[];
  readonly stillRetained: readonly StillRetainedChange[];
  readonly newlyRetained: readonly RetainedItem[];
  readonly currentRetained: readonly RetainedItem[];
  readonly summarySection: ViewElement | null;
  readonly retained: ViewElement | null;
  readonly body: readonly ViewElement[];
  readonly announcement: string | null;
};

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function duplicateNames(
  items: readonly Pick<RetainedItem, "id" | "name">[],
): Set<string> {
  const firstId = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const { id, name } of items) {
    const first = firstId.get(name);
    if (first === undefined) firstId.set(name, id);
    else if (first !== id) duplicates.add(name);
  }
  return duplicates;
}

function displayName(
  item: Pick<RetainedItem, "id" | "name">,
  disambiguate: ReadonlySet<string>,
): string {
  return disambiguate.has(item.name) ? `${item.name} (${item.id})` : item.name;
}

type KindMismatchEntry = {
  readonly item: RetainedItem;
  readonly replacement: ItemInSession;
};

function buildSummaryLines(
  reloaded: readonly ReloadedRetainedItem[],
  leftConversation: readonly LeftRetainedItem[],
  kindMismatches: readonly KindMismatchEntry[],
  stillRetained: readonly StillRetainedChange[],
  disambiguate: ReadonlySet<string>,
): string[] {
  const changedEstimates = stillRetained.filter(
    (entry) => entry.tokenDifference !== 0,
  );
  if (
    reloaded.length === 0 &&
    leftConversation.length === 0 &&
    changedEstimates.length === 0
  ) {
    return [
      "No previously retained items were reloaded or left the conversation since the previous snapshot.",
    ];
  }

  const formatItem = (item: Pick<RetainedItem, "id" | "kind" | "name">) =>
    `${item.kind} ${displayName(item, disambiguate)}`;
  const lines: string[] = [];

  if (reloaded.length > 0) {
    lines.push(`Loaded again: ${reloaded.map(formatItem).join(", ")}.`);
  }

  const leftContext = leftConversation.filter(
    (entry) => entry.reason === "left-context",
  );
  if (leftContext.length > 0) {
    lines.push(
      `Left the conversation: ${leftContext
        .map(({ item }) => formatItem(item))
        .join(", ")}.`,
    );
  }

  const notInSnapshot = leftConversation.filter(
    (entry) => entry.reason === "not-in-snapshot",
  );
  if (notInSnapshot.length > 0) {
    lines.push(
      `No longer in the latest snapshot: ${notInSnapshot
        .map(({ item }) => formatItem(item))
        .join(
          ", ",
        )}. Missing measurements do not confirm that anything was cleared.`,
    );
  }

  if (kindMismatches.length > 0) {
    lines.push(
      `Same ID now describes another kind: ${kindMismatches
        .map(
          ({ item, replacement }) =>
            `${item.id}: ${item.kind} ${item.name} is now ${replacement.kind} ${replacement.name}`,
        )
        .join(
          "; ",
        )}. This does not confirm that the earlier item was cleared or that its size changed.`,
    );
  }

  for (const entry of changedEstimates) {
    lines.push(
      `Estimate changed for ${formatItem(entry.item)}: ${entry.previousTokens} to ${entry.currentTokens} tokens (${signed(entry.tokenDifference)}).`,
    );
  }

  return lines;
}

/**
 * Compare two complete session snapshots using retained-items helpers and
 * stable item identifiers. Summarizes previously retained items that are now
 * loaded again versus those that left the conversation, keeps currently
 * retained items in the existing retainedSection, and never creates a session
 * or computes a load score.
 */
export function summarizeRetainedContextReturn(
  options: RetainedContextReturnSummaryOptions,
): RetainedContextReturnSummary {
  const previousRetained = findRetained(options.previousSnapshot);
  const currentRetained = findRetained(options.currentSnapshot);

  const previousById = new Map(previousRetained.map((item) => [item.id, item]));
  const currentRetainedById = new Map(
    currentRetained.map((item) => [item.id, item]),
  );
  const currentSnapshotById = new Map(
    options.currentSnapshot.map((item) => [item.id, item]),
  );

  const reloaded: ReloadedRetainedItem[] = [];
  const leftConversation: LeftRetainedItem[] = [];
  const kindMismatches: KindMismatchEntry[] = [];

  for (const prev of previousRetained) {
    const current = currentSnapshotById.get(prev.id);
    if (current === undefined) {
      leftConversation.push({ item: prev, reason: "not-in-snapshot" });
      continue;
    }
    if (current.kind !== prev.kind) {
      leftConversation.push({ item: prev, reason: "kind-mismatch" });
      kindMismatches.push({ item: prev, replacement: current });
      continue;
    }
    if (current.loaded) {
      reloaded.push({
        id: prev.id,
        kind: prev.kind,
        name: current.name,
        previousTokens: prev.tokens,
        currentTokens: current.tokens,
        tokenDifference: current.tokens - prev.tokens,
      });
    } else if (!currentRetainedById.has(prev.id)) {
      leftConversation.push({ item: prev, reason: "left-context" });
    }
  }

  const stillRetained: StillRetainedChange[] = [];
  const newlyRetained: RetainedItem[] = [];

  for (const curr of currentRetained) {
    const prev = previousById.get(curr.id);
    if (prev !== undefined && prev.kind === curr.kind) {
      stillRetained.push({
        item: curr,
        previousTokens: prev.tokens,
        currentTokens: curr.tokens,
        tokenDifference: curr.tokens - prev.tokens,
      });
    } else {
      newlyRetained.push(curr);
    }
  }

  // Current items already include every changed estimate.
  const disambiguate = duplicateNames([
    ...reloaded,
    ...leftConversation.map(({ item }) => item),
    ...kindMismatches.map(({ replacement }) => replacement),
    ...currentRetained,
  ]);
  const summaryLines =
    previousRetained.length > 0
      ? buildSummaryLines(
          reloaded,
          leftConversation,
          kindMismatches,
          stillRetained,
          disambiguate,
        )
      : [];

  const summarySection =
    summaryLines.length > 0
      ? el(
          "section",
          { id: "retained-return-summary" },
          el("h2", {}, "Since your previous check"),
          ...summaryLines.map((line) => el("p", {}, line)),
        )
      : null;

  const retainedForDisplay = currentRetained.map((item) => ({
    ...item,
    name: displayName(item, disambiguate),
  }));
  const retained = retainedSection(retainedForDisplay, options.newSession);

  const body: ViewElement[] = [];
  if (summarySection !== null) body.push(summarySection);
  if (retained !== null) body.push(retained);

  const announcementParts: string[] = [];
  if (summaryLines.length > 0) {
    announcementParts.push(summaryLines.join(" "));
  }
  const retainedText = retainedAnnouncement(retainedForDisplay);
  if (retainedText !== null) {
    announcementParts.push(retainedText);
  }

  return {
    reloaded,
    leftConversation,
    stillRetained,
    newlyRetained,
    currentRetained,
    summarySection,
    retained,
    body,
    announcement:
      announcementParts.length > 0 ? announcementParts.join(" ") : null,
  };
}
