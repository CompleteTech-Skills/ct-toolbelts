import { el, type ViewElement } from "./picker-view.ts";
import {
  findRetained,
  retainedAnnouncement,
  retainedSection,
  type ItemInSession,
  type NewSessionSupport,
  type RetainedItem,
} from "./retained-items.ts";
import type { SessionObservation } from "./retained-session-clearance.ts";

export type RetainedContextReentryOptions = {
  /** Complete snapshots in order. A null check supplies no evidence of absence. */
  readonly observations: readonly (SessionObservation | null)[];
  readonly newSession: NewSessionSupport;
};

export type RetainedReturn = {
  readonly item: RetainedItem;
  readonly lastRetainedAt: number;
  readonly retainedTokens: number;
  readonly returnedAt: number;
};

export type RetainedContextChange =
  | { readonly at: number; readonly state: "gap" }
  | {
      readonly at: number;
      readonly state: "loaded" | "retained" | "absent";
      readonly item: RetainedItem;
    }
  | ({ readonly at: number; readonly state: "returned" } & RetainedReturn);

export type RetainedContextReentryView = {
  readonly status: "observed" | "unavailable";
  readonly history: readonly RetainedContextChange[];
  readonly returned: readonly RetainedReturn[];
  readonly remaining: readonly RetainedItem[];
  readonly retained: ViewElement | null;
  readonly body: readonly ViewElement[];
  readonly announcement: string | null;
};

type Presence =
  | { state: "retained"; item: RetainedItem; at: number }
  | { state: "loaded"; item: RetainedItem }
  | { state: "returned"; row: RetainedReturn };

function activePresence(
  item: RetainedItem,
  previous: Presence | undefined,
  at: number,
): Presence {
  if (previous?.state === "retained") {
    return {
      state: "returned",
      row: {
        item,
        lastRetainedAt: previous.at,
        retainedTokens: previous.item.tokens,
        returnedAt: at,
      },
    };
  }
  if (previous?.state === "returned") {
    return { state: "returned", row: { ...previous.row, item } };
  }
  return { state: "loaded", item };
}

function identity(item: RetainedItem): string {
  return `${item.kind}:${item.id}`;
}

function observe(
  items: readonly ItemInSession[],
  remaining: readonly RetainedItem[],
  previous: ReadonlyMap<string, Presence>,
  at: number,
): Map<string, Presence> {
  const current = new Map<string, Presence>();
  for (const item of remaining) {
    current.set(identity(item), { state: "retained", item, at });
  }
  // As in the loaded-items view, load status is independent of text visibility.
  for (const { id, kind, name, tokens, loaded } of items) {
    if (!loaded) continue;
    const item = { id, kind, name, tokens };
    const key = identity(item);
    current.set(key, activePresence(item, previous.get(key), at));
  }
  return current;
}

function returnLine({
  item,
  lastRetainedAt,
  retainedTokens,
  returnedAt,
}: RetainedReturn): string {
  const gap =
    returnedAt > lastRetainedAt + 1
      ? " An observation gap leaves the time of the return unknown."
      : "";
  return `${item.kind} ${item.name} (${item.id}) was unloaded but still in context at check ${lastRetainedAt + 1} (about ${retainedTokens} tokens). It appeared loaded again at check ${returnedAt + 1}.${gap}`;
}

/**
 * Record transitions in the latest session using zero-based observation indices.
 * Refresh names and estimates even when the state does not change.
 */
export function composeRetainedContextReentry({
  observations,
  newSession,
}: RetainedContextReentryOptions): RetainedContextReentryView {
  const history: RetainedContextChange[] = [];
  let sessionId: string | undefined;
  let previous = new Map<string, Presence>();
  let remaining: RetainedItem[] = [];

  for (const [at, snapshot] of observations.entries()) {
    if (snapshot === null) {
      history.push({ at, state: "gap" });
      continue;
    }
    if (sessionId !== undefined && sessionId !== snapshot.sessionId) {
      history.length = 0;
      previous.clear();
    }
    sessionId = snapshot.sessionId;
    remaining = findRetained(snapshot.items);
    const current = observe(snapshot.items, remaining, previous, at);
    for (const [key, old] of previous) {
      if (!current.has(key)) {
        const item = old.state === "returned" ? old.row.item : old.item;
        history.push({ at, state: "absent", item });
      }
    }
    for (const [key, entry] of current) {
      if (previous.get(key)?.state === entry.state) continue;
      if (entry.state === "returned") {
        history.push({ at, state: "returned", ...entry.row });
      } else {
        history.push({ at, state: entry.state, item: entry.item });
      }
    }
    previous = current;
  }

  if (observations.at(-1) == null) {
    const announcement =
      "The current session snapshot is unavailable. Item status is unknown.";
    return {
      status: "unavailable",
      history,
      returned: [],
      remaining: [],
      retained: null,
      body: [el("p", {}, announcement)],
      announcement,
    };
  }

  const returned: RetainedReturn[] = [];
  for (const entry of previous.values()) {
    if (entry.state === "returned") returned.push(entry.row);
  }
  const lines = returned.map(returnLine);
  const body: ViewElement[] = [];
  if (lines.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Active again"),
        ...lines.map((line) => el("p", {}, line)),
      ),
    );
  }
  const retained = retainedSection(remaining, newSession);
  if (retained !== null) body.push(retained);
  const announcement =
    [...lines, retainedAnnouncement(remaining)].filter(Boolean).join(" ") ||
    null;
  return {
    status: "observed",
    history,
    returned,
    remaining,
    retained,
    body,
    announcement,
  };
}
