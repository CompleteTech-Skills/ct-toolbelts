export type RetainedItem = {
  readonly id: string;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly tokens: number;
};

export type SessionObservation = RetainedItem & {
  readonly loaded: boolean;
  readonly inContext: boolean;
  readonly definitionInContext?: boolean;
};

export type NewSessionSupport =
  | { readonly supported: true }
  | { readonly supported: false; readonly reason: string };

export type DepartureState = "reloaded" | "observed-gone" | "unknown";

export type RetainedAnnouncementDelta = {
  readonly newlyRetained: readonly RetainedItem[];
  readonly stayed: readonly RetainedItem[];
  readonly reloaded: readonly RetainedItem[];
  readonly observedGone: readonly RetainedItem[];
  readonly unknown: readonly RetainedItem[];
  readonly totalRetained: number;
  readonly changedCount: number;
  readonly unchanged: boolean;
  readonly switchedSession: boolean;
};

export type RetainedAnnouncementDeltaOptions = {
  readonly previous: readonly RetainedItem[];
  readonly current: readonly RetainedItem[];
  readonly newSession: NewSessionSupport;
  readonly observations?: readonly SessionObservation[];
  readonly previousSessionId?: string;
  readonly currentSessionId?: string;
  readonly maxNamedItems?: number;
};

const DEFAULT_MAX_NAMED_ITEMS = 3;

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
  observationsById: ReadonlyMap<string, SessionObservation> | null,
): DepartureState {
  if (observationsById === null) return "unknown";
  const observed = observationsById.get(item.id);
  if (observed === undefined || observed.kind !== item.kind) return "unknown";
  if (observed.loaded) return "reloaded";
  if (
    !observed.inContext ||
    (observed.kind === "tool" && observed.definitionInContext === false)
  ) {
    return "observed-gone";
  }
  return "unknown";
}

function countPlural(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function duplicateNames(delta: RetainedAnnouncementDelta): Set<string> {
  const counts = new Map<string, number>();
  const all = [
    ...delta.newlyRetained,
    ...delta.stayed,
    ...delta.reloaded,
    ...delta.observedGone,
    ...delta.unknown,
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

function formatItemNames(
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

function newSessionGuidance(newSession: NewSessionSupport): string {
  if (newSession.supported) {
    return "These unloaded items still use context and count in the load score until a new session starts.";
  }
  const reason = newSession.reason.trim();
  const base =
    reason.length === 0
      ? "Starting a new session is not supported here."
      : reason.endsWith(".")
        ? reason
        : `${reason}.`;
  return `${base} Start a new session in your agent.`;
}

function isSessionSwitch(
  previousSessionId: string | undefined,
  currentSessionId: string | undefined,
): boolean {
  return (
    previousSessionId !== undefined &&
    currentSessionId !== undefined &&
    previousSessionId !== currentSessionId
  );
}

/**
 * Compute a structured delta between consecutive findRetained results using
 * stable IDs and optional current session observations. Never infers released
 * context from missing observations and never performs a restart.
 */
export function computeRetainedAnnouncementDelta(
  options: RetainedAnnouncementDeltaOptions,
): RetainedAnnouncementDelta {
  const previousById = indexChecked(options.previous);
  const currentById = indexChecked(options.current);
  const observationsById =
    options.observations === undefined
      ? null
      : indexChecked(options.observations);

  const switchedSession = isSessionSwitch(
    options.previousSessionId,
    options.currentSessionId,
  );

  if (switchedSession) {
    const newlyRetained = [...currentById.values()]
      .map(toRetained)
      .sort(compareItems);
    return {
      newlyRetained,
      stayed: [],
      reloaded: [],
      observedGone: [],
      unknown: [],
      totalRetained: newlyRetained.length,
      changedCount: newlyRetained.length,
      unchanged: newlyRetained.length === 0,
      switchedSession: true,
    };
  }

  const newlyRetained: RetainedItem[] = [];
  const stayed: RetainedItem[] = [];
  const reloaded: RetainedItem[] = [];
  const observedGone: RetainedItem[] = [];
  const unknown: RetainedItem[] = [];

  for (const [id, item] of currentById) {
    if (previousById.has(id)) {
      stayed.push(toRetained(item));
    } else {
      newlyRetained.push(toRetained(item));
    }
  }

  for (const [id, item] of previousById) {
    if (!currentById.has(id)) {
      const retained = toRetained(item);
      const state = classifyDeparture(retained, observationsById);
      if (state === "reloaded") {
        reloaded.push(retained);
      } else if (state === "observed-gone") {
        observedGone.push(retained);
      } else {
        unknown.push(retained);
      }
    }
  }

  newlyRetained.sort(compareItems);
  stayed.sort(compareItems);
  reloaded.sort(compareItems);
  observedGone.sort(compareItems);
  unknown.sort(compareItems);

  const changedCount =
    newlyRetained.length +
    reloaded.length +
    observedGone.length +
    unknown.length;

  return {
    newlyRetained,
    stayed,
    reloaded,
    observedGone,
    unknown,
    totalRetained: currentById.size,
    changedCount,
    unchanged: changedCount === 0,
    switchedSession: false,
  };
}

/**
 * Build an optional compact announcement from consecutive findRetained results
 * and current session observations. Returns null when nothing changed within
 * the same session so callers do not re-read a long unchanged inventory.
 */
export function buildRetainedAnnouncementDelta(
  options: RetainedAnnouncementDeltaOptions,
): string | null {
  const maxNamedItems = options.maxNamedItems ?? DEFAULT_MAX_NAMED_ITEMS;
  if (!Number.isInteger(maxNamedItems) || maxNamedItems < 1) {
    throw new RangeError("maxNamedItems must be a positive integer");
  }

  const delta = computeRetainedAnnouncementDelta(options);
  const disambiguate = duplicateNames(delta);
  const parts: string[] = [];

  if (delta.switchedSession) {
    parts.push("Started a new session.");
    if (delta.totalRetained === 0) {
      parts.push("No unloaded items are still in the conversation.");
      return parts.join(" ");
    }
    if (delta.totalRetained <= maxNamedItems) {
      parts.push(
        `Still in the conversation: ${formatItemNames(delta.newlyRetained, disambiguate)}.`,
      );
    } else {
      parts.push(
        `${countPlural(delta.totalRetained, "unloaded item", "unloaded items")} still in the conversation. See the Still in the conversation section for the full list.`,
      );
    }
    parts.push(newSessionGuidance(options.newSession));
    return parts.join(" ");
  }

  if (delta.unchanged) {
    return null;
  }

  if (delta.changedCount <= maxNamedItems) {
    if (delta.newlyRetained.length > 0) {
      parts.push(
        `Newly left in context: ${formatItemNames(delta.newlyRetained, disambiguate)}.`,
      );
    }
    if (delta.reloaded.length > 0) {
      parts.push(`Reloaded: ${formatItemNames(delta.reloaded, disambiguate)}.`);
    }
    if (delta.observedGone.length > 0) {
      parts.push(
        `Observed gone: ${formatItemNames(delta.observedGone, disambiguate)}.`,
      );
    }
    if (delta.unknown.length > 0) {
      parts.push(
        `State unknown: ${formatItemNames(delta.unknown, disambiguate)}. A missing report does not prove released context or a restart.`,
      );
    }
  } else {
    const counts: string[] = [];
    if (delta.newlyRetained.length > 0) {
      counts.push(`${delta.newlyRetained.length} newly left in context`);
    }
    if (delta.reloaded.length > 0) {
      counts.push(`${delta.reloaded.length} reloaded`);
    }
    if (delta.observedGone.length > 0) {
      counts.push(`${delta.observedGone.length} observed gone`);
    }
    if (delta.unknown.length > 0) {
      counts.push(`${delta.unknown.length} state unknown`);
    }
    parts.push(`Retained items updated: ${counts.join(", ")}.`);
    if (delta.totalRetained > 0) {
      parts.push(
        `See the Still in the conversation section for the ${countPlural(delta.totalRetained, "item", "items")} still in the conversation.`,
      );
    }
    if (delta.unknown.length > 0) {
      parts.push(
        "A missing report does not prove released context or a restart.",
      );
    }
  }

  if (delta.totalRetained > 0) {
    parts.push(
      `${countPlural(delta.totalRetained, "item", "items")} still in the conversation.`,
    );
    parts.push(newSessionGuidance(options.newSession));
  } else if (delta.unknown.length === 0) {
    parts.push("No unloaded items remain in context.");
  }

  return parts.join(" ");
}
