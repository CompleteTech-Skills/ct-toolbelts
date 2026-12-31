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

function isInContextNow(item: ItemInSession): boolean {
  return (
    item.inContext &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function duplicateNames(
  reloaded: readonly ReloadedRetainedItem[],
  leftConversation: readonly LeftRetainedItem[],
  changedStillRetained: readonly StillRetainedChange[],
): Set<string> {
  const counts = new Map<string, number>();
  const all: Array<{ name: string }> = [
    ...reloaded,
    ...leftConversation.map(({ item }) => item),
    ...changedStillRetained.map(({ item }) => item),
  ];
  for (const entry of all) {
    counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1);
  }
  const duplicates = new Set<string>();
  for (const [name, count] of counts) {
    if (count > 1) duplicates.add(name);
  }
  return duplicates;
}

function formatItem(
  item: Pick<RetainedItem, "id" | "kind" | "name">,
  disambiguate: ReadonlySet<string>,
): string {
  return disambiguate.has(item.name)
    ? `${item.kind} ${item.name} (${item.id})`
    : `${item.kind} ${item.name}`;
}

function buildSummaryLines(
  reloaded: readonly ReloadedRetainedItem[],
  leftConversation: readonly LeftRetainedItem[],
  stillRetained: readonly StillRetainedChange[],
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

  const disambiguate = duplicateNames(
    reloaded,
    leftConversation,
    changedEstimates,
  );
  const lines: string[] = [];

  if (reloaded.length > 0) {
    lines.push(
      `Loaded again: ${reloaded
        .map((item) => formatItem(item, disambiguate))
        .join(", ")}.`,
    );
  }

  const leftContext = leftConversation.filter(
    (entry) => entry.reason === "left-context",
  );
  if (leftContext.length > 0) {
    lines.push(
      `Left the conversation: ${leftContext
        .map(({ item }) => formatItem(item, disambiguate))
        .join(", ")}.`,
    );
  }

  const notInSnapshot = leftConversation.filter(
    (entry) => entry.reason !== "left-context",
  );
  if (notInSnapshot.length > 0) {
    lines.push(
      `No longer in the latest snapshot: ${notInSnapshot
        .map(({ item }) => formatItem(item, disambiguate))
        .join(
          ", ",
        )}. Missing measurements do not confirm that anything was cleared.`,
    );
  }

  for (const entry of changedEstimates) {
    lines.push(
      `Estimate changed for ${formatItem(entry.item, disambiguate)}: ${entry.previousTokens} to ${entry.currentTokens} tokens (${signed(entry.tokenDifference)}).`,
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

  for (const prev of previousRetained) {
    const current = currentSnapshotById.get(prev.id);
    if (current === undefined) {
      leftConversation.push({ item: prev, reason: "not-in-snapshot" });
      continue;
    }
    if (current.kind !== prev.kind) {
      leftConversation.push({ item: prev, reason: "kind-mismatch" });
      continue;
    }
    if (currentRetainedById.has(prev.id)) {
      continue;
    }
    if (current.loaded && isInContextNow(current)) {
      reloaded.push({
        id: prev.id,
        kind: prev.kind,
        name: current.name,
        previousTokens: prev.tokens,
        currentTokens: current.tokens,
        tokenDifference: current.tokens - prev.tokens,
      });
    } else {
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

  const summaryLines =
    previousRetained.length > 0
      ? buildSummaryLines(reloaded, leftConversation, stillRetained)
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

  const retained = retainedSection(currentRetained, options.newSession);

  const body: ViewElement[] = [];
  if (summarySection !== null) body.push(summarySection);
  if (retained !== null) body.push(retained);

  const announcementParts: string[] = [];
  if (summaryLines.length > 0) {
    announcementParts.push(summaryLines.join(" "));
  }
  const retainedText = retainedAnnouncement(currentRetained);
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
