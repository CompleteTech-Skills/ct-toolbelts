import {
  contextUsage,
  type SeenEvent,
  type UsageEventTrace,
} from "./estimated-usage.ts";

export type PinnedSkillEvent = (
  | {
      kind: "skill";
      skillId: string;
      serverId?: never;
    }
  | {
      kind: "tool";
      serverId: string;
      skillId?: never;
    }
) & {
  name: string;
  event: SeenEvent["event"];
  text?: string;
  /** "current" replaces prior context; otherwise distinct fragments accumulate. */
  textMode?: "current" | "additional";
  /** Identity of one file or other part in an additive observation. */
  part?: string;
  /** Mark this event's resulting context as the measurement-time resident snapshot. */
  resident?: boolean;
  /** Code-mode tools have no definition in context until shown. */
  codeMode?: boolean;
};

export type PinnedSkillUsageItem = (
  | {
      kind: "skill";
      skillId: string;
      serverId?: never;
    }
  | {
      kind: "tool";
      serverId: string;
      skillId?: never;
    }
) & {
  name: string;
  tokens: number;
  loaded: boolean;
  resident: boolean;
  /** Estimated tokens at the marked measurement, before later changes. */
  residentTokens?: number;
  /** Observed context can remain after an item is unloaded. */
  inContext?: boolean;
  definitionInContext?: boolean;
};

export type PinnedSkillUsageEventTrace = (
  | {
      kind: "skill";
      skillId: string;
      serverId?: never;
    }
  | {
      kind: "tool";
      serverId: string;
      skillId?: never;
    }
) & {
  position: number;
  name: string;
  event: SeenEvent["event"];
  beforeTokens: number;
  afterTokens: number;
  tokenDelta: number;
  contentEffect: UsageEventTrace["contentEffect"];
};

export type PinnedSkillUsage = {
  basis: "reported" | "estimated";
  items: PinnedSkillUsageItem[];
  /** Sum of per-item token counts (per-item ceilings when estimated). */
  totalTokens: number;
  /** Per-event estimated checkpoints, present only when explicitly requested. */
  eventTrace?: PinnedSkillUsageEventTrace[];
};

function assertNonEmptyString(label: string, value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function assertNonNegativeFinite(label: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite non-negative number`);
  }
  return value;
}

function validateReportedItem(
  item: PinnedSkillUsageItem,
): PinnedSkillUsageItem {
  if (item === null || typeof item !== "object") {
    throw new TypeError("Reported usage item must be an object");
  }
  assertNonEmptyString("Reported usage item name", item.name);
  assertNonNegativeFinite("Reported usage item tokens", item.tokens);
  if (item.residentTokens !== undefined) {
    assertNonNegativeFinite(
      "Reported usage item residentTokens",
      item.residentTokens,
    );
  }
  if (item.kind === "skill") {
    assertNonEmptyString("Reported skill item skillId", item.skillId);
    if (item.serverId !== undefined) {
      throw new TypeError("Reported skill item must not include serverId");
    }
    return { ...item };
  }
  if (item.kind === "tool") {
    assertNonEmptyString("Reported tool item serverId", item.serverId);
    if (item.skillId !== undefined) {
      throw new TypeError("Reported tool item must not include skillId");
    }
    return { ...item };
  }
  throw new TypeError("Unknown reported usage item kind");
}

function sumTokens(items: readonly { tokens: number }[]): number {
  let total = 0;
  for (const item of items) total += item.tokens;
  return total;
}

/**
 * Estimate or pass through reported context usage while keeping skills with
 * identical display labels separate by explicit stable skillId.
 *
 * When estimating, this adapter delegates to contextUsage (a character-count
 * heuristic, not real tokenizer counts) and maps items and trace positions back
 * to the caller's skillId and display label.
 */
export function pinnedSkillContextUsage(input: {
  reported?: readonly PinnedSkillUsageItem[];
  events: readonly PinnedSkillEvent[];
  trace?: boolean;
}): PinnedSkillUsage {
  if (input === null || typeof input !== "object") {
    throw new TypeError("Pinned skill usage input must be an object");
  }
  if (!Array.isArray(input.events)) {
    throw new TypeError("Pinned skill usage events must be an array");
  }

  const skillIdToKey = new Map<string, string>();
  const keyToIdentity = new Map<string, { skillId: string; label: string }>();
  const mappedEvents: SeenEvent[] = [];
  let nextSkillIndex = 0;

  for (const event of input.events) {
    if (event === null || typeof event !== "object") {
      throw new TypeError("Pinned skill usage event must be an object");
    }
    assertNonEmptyString("Usage event name", event.name);

    if (event.kind === "skill") {
      const skillId = assertNonEmptyString(
        "Skill event skillId",
        event.skillId,
      );
      if (event.serverId !== undefined) {
        throw new TypeError("Skill event must not include serverId");
      }

      let key = skillIdToKey.get(skillId);
      if (key === undefined) {
        key = `__ct_pinned_skill_${nextSkillIndex}`;
        nextSkillIndex += 1;
        skillIdToKey.set(skillId, key);
      }
      keyToIdentity.set(key, { skillId, label: event.name });

      const mapped: SeenEvent = {
        kind: "skill",
        name: key,
        event: event.event,
        ...(event.text !== undefined ? { text: event.text } : {}),
        ...(event.textMode !== undefined ? { textMode: event.textMode } : {}),
        ...(event.part !== undefined ? { part: event.part } : {}),
        ...(event.resident !== undefined ? { resident: event.resident } : {}),
        ...(event.codeMode !== undefined ? { codeMode: event.codeMode } : {}),
      };
      mappedEvents.push(mapped);
    } else if (event.kind === "tool") {
      const serverId = assertNonEmptyString(
        "Tool event serverId",
        event.serverId,
      );
      if (event.skillId !== undefined) {
        throw new TypeError("Tool event must not include skillId");
      }

      const mapped: SeenEvent = {
        kind: "tool",
        serverId,
        name: event.name,
        event: event.event,
        ...(event.text !== undefined ? { text: event.text } : {}),
        ...(event.textMode !== undefined ? { textMode: event.textMode } : {}),
        ...(event.part !== undefined ? { part: event.part } : {}),
        ...(event.resident !== undefined ? { resident: event.resident } : {}),
        ...(event.codeMode !== undefined ? { codeMode: event.codeMode } : {}),
      };
      mappedEvents.push(mapped);
    } else {
      throw new TypeError("Unknown usage event kind or event name");
    }
  }

  if (input.reported !== undefined) {
    if (!Array.isArray(input.reported)) {
      throw new TypeError("Reported usage items must be an array");
    }
    const reportedItems = input.reported.map(validateReportedItem);
    // Validate event shapes via contextUsage without running estimation.
    contextUsage({
      reported: [],
      events: mappedEvents,
      trace: input.trace,
    });
    return {
      basis: "reported",
      items: reportedItems,
      totalTokens: sumTokens(reportedItems),
      ...(input.trace ? { eventTrace: [] } : {}),
    };
  }

  const usage = contextUsage({
    events: mappedEvents,
    trace: input.trace,
  });

  const items: PinnedSkillUsageItem[] = usage.items.map((item) => {
    if (item.kind === "skill") {
      const identity = keyToIdentity.get(item.name);
      if (identity === undefined) {
        throw new Error("Missing pinned skill identity mapping for item");
      }
      return {
        ...item,
        skillId: identity.skillId,
        name: identity.label,
      };
    }
    return { ...item };
  });

  const eventTrace: PinnedSkillUsageEventTrace[] | undefined =
    usage.eventTrace?.map((entry) => {
      if (entry.kind === "skill") {
        const source = input.events[entry.position];
        if (source === undefined || source.kind !== "skill") {
          throw new Error("Missing source skill event for trace position");
        }
        return {
          ...entry,
          skillId: source.skillId,
          name: source.name,
        };
      }
      return { ...entry };
    });

  return {
    basis: "estimated",
    items,
    totalTokens: sumTokens(items),
    ...(eventTrace === undefined ? {} : { eventTrace }),
  };
}
