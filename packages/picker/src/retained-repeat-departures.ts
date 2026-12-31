import { actionForm, el } from "./picker-view.ts";
import type { ViewElement } from "./picker-view.ts";
import type {
  ItemInSession,
  NewSessionSupport,
  RetainedItem,
} from "./retained-items.ts";

export type RetainedRepeatObservation = {
  readonly items: readonly RetainedItem[];
  /** A supplied snapshot explains disappearance; without it departure is unknown. */
  readonly snapshot?: readonly ItemInSession[];
  /** True only when the agent confirms that a different session has started. */
  readonly confirmedNewSession?: boolean;
};

export type RetainedStayDeparture =
  "reloaded" | "released" | "unknown" | "session-cleared";

export type RetainedStay = {
  readonly item: RetainedItem;
  readonly beganAt: number;
  readonly endedAt: number | null;
  readonly departure: RetainedStayDeparture | null;
};

export type RetainedRepeatDeparturesOptions = {
  readonly observations: readonly RetainedRepeatObservation[];
  readonly newSession: NewSessionSupport;
  readonly restart?: "not-requested" | "failed";
};

export type RetainedRepeatDeparturesView = {
  readonly history: readonly RetainedStay[];
  readonly current: readonly RetainedItem[];
  readonly retained: ViewElement | null;
  readonly body: readonly ViewElement[];
  readonly announcement: string | null;
};

function checked(items: readonly RetainedItem[]): Map<string, RetainedItem> {
  const result = new Map<string, RetainedItem>();
  for (const item of items) {
    if (!Number.isFinite(item.tokens) || item.tokens < 0) {
      throw new RangeError("Item tokens must be a finite, non-negative number");
    }
    if (result.has(item.id))
      throw new RangeError(`Repeated item id: ${item.id}`);
    result.set(item.id, { ...item });
  }
  return result;
}

function departureFor(
  item: RetainedItem,
  snapshot: readonly ItemInSession[] | undefined,
): RetainedStayDeparture {
  if (snapshot === undefined) return "unknown";
  const found = checked(snapshot).get(item.id);
  if (found === undefined || found.kind !== item.kind) return "unknown";
  const sessionItem = snapshot.find((candidate) => candidate.id === item.id);
  if (sessionItem?.loaded) return "reloaded";
  if (
    sessionItem !== undefined &&
    (!sessionItem.inContext ||
      (sessionItem.kind === "tool" &&
        sessionItem.definitionInContext === false))
  ) {
    return "released";
  }
  return "unknown";
}

function itemText(
  item: RetainedItem,
  disambiguate: ReadonlySet<string>,
): string {
  return `${item.kind} ${item.name}${disambiguate.has(`${item.kind}\0${item.name}`) ? ` (${item.id})` : ""}`;
}

function stayText(
  stay: RetainedStay,
  disambiguate: ReadonlySet<string>,
): string {
  const start = `began at check ${stay.beganAt + 1}`;
  if (stay.endedAt === null)
    return `${itemText(stay.item, disambiguate)} ${start}; still retained.`;
  const end = `ended at check ${stay.endedAt + 1}`;
  const reason =
    stay.departure === "released"
      ? "verified release"
      : stay.departure === "session-cleared"
        ? "confirmed new session"
        : stay.departure === "reloaded"
          ? "reloaded"
          : "departure unknown";
  return `${itemText(stay.item, disambiguate)} ${start}; ${end} through ${reason}.`;
}

function currentSection(
  current: readonly RetainedItem[],
  active: readonly RetainedStay[],
  newSession: NewSessionSupport,
  disambiguate: ReadonlySet<string>,
): ViewElement | null {
  if (current.length === 0) return null;
  const startById = new Map(active.map((stay) => [stay.item.id, stay.beganAt]));
  const action = newSession.supported
    ? actionForm(
        "new-session",
        { confirm: "yes" },
        el("button", { type: "submit" }, "Start a new session"),
        el("p", {}, "The new session starts without this conversation."),
      )
    : el(
        "div",
        {},
        el("p", {}, newSession.reason),
        el("p", {}, "Start a new session in your agent."),
      );
  return el(
    "section",
    {},
    el("h2", {}, "Still in the conversation"),
    el(
      "p",
      {},
      "Current retained items still use context and count in the load score.",
    ),
    el(
      "ul",
      {},
      ...current.map((item) =>
        el(
          "li",
          {},
          `${itemText(item, disambiguate)}; this stay began at check ${(startById.get(item.id) ?? 0) + 1}.`,
        ),
      ),
    ),
    action,
  );
}

/** Compose retained comparisons as read-only stays, ending only with evidence. */
export function composeRetainedRepeatDepartures(
  options: RetainedRepeatDeparturesOptions,
): RetainedRepeatDeparturesView {
  let active = new Map<string, RetainedStay>();
  const history: RetainedStay[] = [];
  let current: RetainedItem[] = [];

  for (const [index, observation] of options.observations.entries()) {
    const now = checked(observation.items);
    if (observation.confirmedNewSession) {
      for (const [id, stay] of active) {
        history.push({ ...stay, endedAt: index, departure: "session-cleared" });
        active.delete(id);
      }
    }
    for (const [id, stay] of active) {
      if (!now.has(id) || now.get(id)?.kind !== stay.item.kind) {
        history.push({
          ...stay,
          endedAt: index,
          departure: departureFor(stay.item, observation.snapshot),
        });
        active.delete(id);
      }
    }
    for (const [id, item] of now) {
      if (!active.has(id)) {
        active.set(id, {
          item,
          beganAt: index,
          endedAt: null,
          departure: null,
        });
      }
    }
    current = [...now.values()];
  }

  history.push(...active.values());
  history.sort(
    (left, right) =>
      left.beganAt - right.beganAt ||
      (left.endedAt ?? Number.POSITIVE_INFINITY) -
        (right.endedAt ?? Number.POSITIVE_INFINITY) ||
      left.item.id.localeCompare(right.item.id),
  );
  const activeStays = [...active.values()];
  const nameIds = new Map<string, Set<string>>();
  for (const stay of history) {
    const key = `${stay.item.kind}\0${stay.item.name}`;
    const ids = nameIds.get(key) ?? new Set<string>();
    ids.add(stay.item.id);
    nameIds.set(key, ids);
  }
  const disambiguate = new Set(
    [...nameIds].filter(([, ids]) => ids.size > 1).map(([key]) => key),
  );
  const currentSorted = [...current].sort(
    (left, right) =>
      right.tokens - left.tokens ||
      left.name.localeCompare(right.name) ||
      left.id.localeCompare(right.id),
  );
  const retained = currentSection(
    currentSorted,
    activeStays,
    options.newSession,
    disambiguate,
  );
  const body: ViewElement[] = [];
  if (options.restart === "failed")
    body.push(
      el(
        "p",
        {},
        "Restart failed; retained items remain in this conversation.",
      ),
    );
  const endedHistory = history.filter((stay) => stay.endedAt !== null);
  if (endedHistory.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Retained history"),
        ...endedHistory.map((stay) =>
          el("p", {}, stayText(stay, disambiguate)),
        ),
      ),
    );
  }
  if (retained !== null) body.push(retained);
  const announcement =
    currentSorted.length === 0
      ? null
      : `Currently retained: ${currentSorted.map((item) => itemText(item, disambiguate)).join(", ")}.`;

  return { history, current: currentSorted, retained, body, announcement };
}
