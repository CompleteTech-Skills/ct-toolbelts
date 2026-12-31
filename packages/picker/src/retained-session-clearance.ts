import { actionForm, el } from "./picker-view.ts";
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

export type SessionObservation = {
  readonly sessionId: string;
  readonly items: readonly ItemInSession[];
};

export type RetainedSessionClearanceOptions = {
  readonly previousSessionId: string;
  readonly previousItems: readonly ItemInSession[];
  readonly request: "declined" | "requested";
  readonly observation: SessionObservation | null;
  readonly newSession: NewSessionSupport;
};

export type RetainedSessionClearanceResult = {
  readonly state: "declined" | "unavailable" | "stale" | "reconciled";
  readonly remaining: readonly RetainedItem[];
  readonly active: readonly RetainedItem[];
  readonly activeObserved: readonly ItemInSession[];
  readonly absent: readonly RetainedItem[];
  readonly body: readonly ViewElement[];
  readonly announcement: string | null;
};

function byId(items: readonly RetainedItem[]): Map<string, RetainedItem> {
  return new Map(items.map((item) => [item.id, item]));
}

function itemLine(
  label: string,
  items: readonly Pick<RetainedItem, "kind" | "name">[],
): ViewElement | null {
  if (items.length === 0) return null;
  return el(
    "p",
    {},
    `${label}: ${items.map(({ kind, name }) => `${kind} ${name}`).join(", ")}.`,
  );
}

/**
 * Reconcile a user's new-session request with a supplied session observation.
 * A button request alone never proves a session changed; only a different
 * observed session ID can confirm that old items are absent.
 */
export function reconcileRetainedSessionClearance(
  options: RetainedSessionClearanceOptions,
): RetainedSessionClearanceResult {
  const previous = findRetained(options.previousItems);
  let state: RetainedSessionClearanceResult["state"];
  let remaining = previous;
  let active: RetainedItem[] = [];
  let activeObserved: ItemInSession[] = [];
  let absent: RetainedItem[] = [];

  if (options.request === "declined") {
    state = "declined";
  } else if (options.observation === null) {
    state = "unavailable";
  } else if (options.observation.sessionId === options.previousSessionId) {
    state = "stale";
  } else {
    state = "reconciled";
    const observed = options.observation.items;
    const retainedNow = findRetained(observed);
    const retainedById = byId(retainedNow);
    const observedById = new Map(observed.map((item) => [item.id, item]));
    remaining = [];

    for (const oldItem of previous) {
      const current = observedById.get(oldItem.id);
      if (
        current !== undefined &&
        current.loaded &&
        current.inContext !== false &&
        !(current.kind === "tool" && current.definitionInContext === false)
      ) {
        active.push(oldItem);
        activeObserved.push(current);
      } else if (retainedById.has(oldItem.id)) {
        remaining.push(retainedById.get(oldItem.id)!);
      } else {
        absent.push(oldItem);
      }
    }
    // New identities can also retain text, even when their display name is
    // identical to an item from the previous session.
    for (const item of retainedNow) {
      if (!previous.some((oldItem) => oldItem.id === item.id)) {
        remaining.push(item);
      }
    }
  }

  const body: ViewElement[] = [];
  if (state === "declined") {
    body.push(el("p", {}, "The new-session request was declined."));
  } else if (state === "unavailable") {
    body.push(
      el(
        "p",
        {},
        "Session status is unavailable; retained items may still be in context.",
      ),
    );
  } else if (state === "stale") {
    body.push(
      el(
        "p",
        {},
        "The observation is from the previous session; clearance is not confirmed.",
      ),
    );
  } else {
    const activeLine = itemLine("Active again", activeObserved);
    const absentLine = itemLine("Confirmed absent", absent);
    if (activeLine !== null) body.push(activeLine);
    if (absentLine !== null) body.push(absentLine);
  }

  const retained = retainedSection(remaining, options.newSession);
  if (retained !== null) {
    body.push(retained);
  } else if (active.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Items still in the conversation"),
        el(
          "p",
          {},
          "These items are active again and still use context. A new session clears this conversation.",
        ),
        options.newSession.supported
          ? actionForm(
              "new-session",
              { confirm: "yes" },
              el("button", { type: "submit" }, "Start a new session"),
              el("p", {}, "The new session starts without this conversation."),
            )
          : el(
              "div",
              {},
              el("p", {}, options.newSession.reason),
              el("p", {}, "Start a new session in your agent."),
            ),
      ),
    );
  }

  const status =
    state === "declined"
      ? "The new-session request was declined."
      : state === "unavailable"
        ? "Session status is unavailable; retained items may still be in context."
        : state === "stale"
          ? "The observation is from the previous session; clearance is not confirmed."
          : [
              itemLine("Active again", activeObserved),
              itemLine("Confirmed absent", absent),
            ]
              .filter((line): line is ViewElement => line !== null)
              .map((line) => line.children.join(""))
              .join(" ");
  const currentAnnouncement = retainedAnnouncement(remaining);

  return {
    state,
    remaining,
    active,
    activeObserved,
    absent,
    body,
    announcement:
      [status, currentAnnouncement]
        .filter((part): part is string => part !== "")
        .join(" ") || null,
  };
}
