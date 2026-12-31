import {
  summarizeUseBeforeRemoval,
  type UseBeforeRemovalReport,
} from "../../core/src/event-use-before-removal.ts";
import type { SessionEvent } from "../../core/src/session-events.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";
import {
  findRetained,
  retainedAnnouncement,
  retainedSection,
  type NewSessionSupport,
  type RetainedItem,
} from "./retained-items.ts";
import type { SessionObservation } from "./retained-session-clearance.ts";

export type RetainedUnloadHistory = {
  readonly sessionId: string;
  /** All events from session start through the snapshot, including any open round. */
  readonly complete: boolean;
  readonly events: readonly SessionEvent[];
};

export type RetainedUnloadRow = {
  readonly item: RetainedItem;
  readonly unloadRound: number | null;
};

function latestUnloads(
  sessionId: string,
  history: RetainedUnloadHistory | null,
): ReadonlyMap<string, number | null> {
  const rounds = new Map<string, number | null>();
  if (
    history?.complete !== true ||
    !sessionId.trim() ||
    history.sessionId !== sessionId
  ) {
    return rounds;
  }

  let report: UseBeforeRemovalReport;
  try {
    report = summarizeUseBeforeRemoval(history.events);
  } catch (error) {
    // A gap or invalid record makes the history unreliable for attribution.
    if (error instanceof TypeError) return rounds;
    throw error;
  }

  // Intervals follow append order. An open reload overwrites the old round with null.
  for (const { qualifiedId, removedRound } of report.intervals) {
    rounds.set(qualifiedId, removedRound);
  }
  return rounds;
}

function withUnloadRounds(
  section: ViewElement,
  rows: readonly RetainedUnloadRow[],
): ViewElement {
  // retainedSection uses the same sorted order as findRetained, including name ties.
  const children = section.children.map((child) => {
    if (typeof child === "string" || child.tag !== "ul") return child;
    const entries = child.children.map((entry, index) => {
      if (typeof entry === "string" || entry.tag !== "li") return entry;
      const round = rows[index].unloadRound;
      const label =
        round === null
          ? "Unload round unknown."
          : `Unloaded in round ${round}.`;
      return el("li", entry.attrs, ...entry.children, el("p", {}, label));
    });
    return el("ul", child.attrs, ...entries);
  });
  return { ...section, children };
}

/** Only the current snapshot determines membership. Event IDs must match exactly. */
export function buildRetainedItemsByUnloadRoundView({
  snapshot,
  history,
  newSession,
}: {
  readonly snapshot: SessionObservation;
  readonly history: RetainedUnloadHistory | null;
  readonly newSession: NewSessionSupport;
}): PickerView & { readonly rows: readonly RetainedUnloadRow[] } {
  const title = "Retained items by unload round";
  const items = findRetained(snapshot.items);
  const section = retainedSection(items, newSession);
  if (!section) return { title, rows: [], body: [], announcement: null };

  const rounds = latestUnloads(snapshot.sessionId, history);
  const rows = items.map((item) => ({
    item,
    unloadRound: rounds.get(`${item.kind}:${item.id}`) ?? null,
  }));
  return {
    title,
    rows,
    body: [withUnloadRounds(section, rows)],
    announcement: retainedAnnouncement(items),
  };
}
