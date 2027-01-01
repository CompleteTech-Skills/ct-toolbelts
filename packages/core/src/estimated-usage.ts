export type SeenEvent = (
  { kind: "skill"; serverId?: never } | { kind: "tool"; serverId: string }
) & {
  name: string;
  event:
    "loaded" | "instructions-read" | "definition-shown" | "called" | "unloaded";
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

export type UsageItem = (
  { kind: "skill"; serverId?: never } | { kind: "tool"; serverId: string }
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

export type Usage = {
  basis: "reported" | "estimated";
  items: UsageItem[];
  /** Per-event estimated checkpoints, present only when explicitly requested. */
  eventTrace?: UsageEventTrace[];
};

export type UsageEventTrace = (
  { kind: "skill"; serverId?: never } | { kind: "tool"; serverId: string }
) & {
  position: number;
  name: string;
  event: SeenEvent["event"];
  beforeTokens: number;
  afterTokens: number;
  tokenDelta: number;
  contentEffect: "none" | "replaced" | "added" | "repeated";
};

const kinds = new Set(["skill", "tool"]);
const eventNames = new Set([
  "loaded",
  "instructions-read",
  "definition-shown",
  "called",
  "unloaded",
]);

type EstimatedItem = {
  item: UsageItem;
  codePoints: number;
  lastCodeUnit?: number;
  /** Non-prefix fragments retained from additional/part events or shifted matches. */
  represented: Set<string>;
  parts: Map<string, Set<string>>;
  codeMode: boolean;
  /**
   * Latest `textMode: "current"` snapshot. Extending current snapshots keep
   * only this single string plus integer UTF-16 prefix lengths below, so
   * storage is O(|currentText| + distinct delivered prefix lengths) instead of
   * retaining every full snapshot string (O(sum of snapshot lengths)).
   */
  currentText?: string;
  /** Distinct UTF-16 lengths of delivered current snapshots that are prefixes of `currentText`. */
  currentPrefixLengths: Set<number>;
  currentOnly: boolean;
};

function hasRepresented(estimate: EstimatedItem, text: string): boolean {
  if (estimate.represented.has(text)) return true;
  return (
    estimate.currentText !== undefined &&
    estimate.currentPrefixLengths.has(text.length) &&
    estimate.currentText.startsWith(text)
  );
}

function commonPrefixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
  return i;
}

function replaceCurrentText(estimate: EstimatedItem, text: string): void {
  const previous = estimate.currentText;
  const nextRepresented = new Set(
    [...estimate.represented].filter((fragment) => text.includes(fragment)),
  );
  const nextPrefixLengths = new Set<number>();

  if (previous !== undefined) {
    const shared = commonPrefixLength(previous, text);
    for (const length of estimate.currentPrefixLengths) {
      if (length <= shared) {
        nextPrefixLengths.add(length);
      } else if (length <= text.length) {
        const fragment = previous.slice(0, length);
        if (text.includes(fragment)) nextRepresented.add(fragment);
      }
    }
  }
  nextPrefixLengths.add(text.length);

  estimate.codePoints = countCodePoints(text);
  estimate.lastCodeUnit =
    text.length === 0 ? undefined : text.charCodeAt(text.length - 1);
  estimate.represented = nextRepresented;
  for (const [part, fragments] of estimate.parts) {
    const retained = new Set(
      [...fragments].filter((fragment) => text.includes(fragment)),
    );
    if (retained.size === 0) estimate.parts.delete(part);
    else estimate.parts.set(part, retained);
  }
  estimate.currentText = text;
  estimate.currentPrefixLengths = nextPrefixLengths;
  estimate.currentOnly = true;
}

function countCodePoints(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

function appendText(estimate: EstimatedItem, text: string): void {
  estimate.codePoints += countCodePoints(text);
  if (text.length === 0) return;

  const first = text.charCodeAt(0);
  if (
    estimate.lastCodeUnit !== undefined &&
    estimate.lastCodeUnit >= 0xd800 &&
    estimate.lastCodeUnit <= 0xdbff &&
    first >= 0xdc00 &&
    first <= 0xdfff
  ) {
    estimate.codePoints -= 1;
  }
  estimate.lastCodeUnit = text.charCodeAt(text.length - 1);
}

/** Report agent usage when available; otherwise estimate it from observed events. */
export function contextUsage(input: {
  reported?: readonly UsageItem[];
  events: readonly SeenEvent[];
  trace?: boolean;
}): Usage {
  for (const event of input.events) {
    if (
      !kinds.has(event.kind) ||
      !eventNames.has(event.event) ||
      (event.kind === "tool" &&
        (typeof event.serverId !== "string" || event.serverId.length === 0)) ||
      (event.textMode !== undefined &&
        event.textMode !== "current" &&
        event.textMode !== "additional") ||
      (event.part !== undefined &&
        (typeof event.part !== "string" || event.part.length === 0))
    ) {
      throw new TypeError("Unknown usage event kind or event name");
    }
  }

  if (input.reported !== undefined) {
    return {
      basis: "reported",
      items: input.reported.map((item) => ({ ...item })),
      ...(input.trace ? { eventTrace: [] } : {}),
    };
  }

  const byKind = new Map<
    SeenEvent["kind"],
    Map<string, Map<string, EstimatedItem>>
  >();
  const items: EstimatedItem[] = [];
  const eventTrace: UsageEventTrace[] | undefined = input.trace
    ? []
    : undefined;

  for (const [position, event] of input.events.entries()) {
    let byName = byKind.get(event.kind);
    if (byName === undefined) {
      byName = new Map();
      byKind.set(event.kind, byName);
    }

    const serverId = event.kind === "tool" ? event.serverId : "";
    let byServer = byName.get(serverId);
    if (byServer === undefined) {
      byServer = new Map();
      byName.set(serverId, byServer);
    }
    let estimate = byServer.get(event.name);
    if (estimate === undefined) {
      estimate = {
        item: {
          ...(event.kind === "tool"
            ? { kind: "tool" as const, serverId: event.serverId }
            : { kind: "skill" as const }),
          name: event.name,
          tokens: 0,
          loaded: false,
          resident: event.resident ?? false,
          inContext: false,
          ...(event.kind === "tool" ? { definitionInContext: false } : {}),
        },
        codePoints: 0,
        represented: new Set(),
        parts: new Map(),
        codeMode: event.codeMode ?? false,
        currentPrefixLengths: new Set(),
        currentOnly: false,
      };
      byServer.set(event.name, estimate);
      items.push(estimate);
    }

    const beforeTokens = estimate.item.tokens;
    let contentEffect: UsageEventTrace["contentEffect"] = "none";

    if (event.codeMode !== undefined) estimate.codeMode = event.codeMode;
    if (event.resident !== undefined) estimate.item.resident = event.resident;
    if (event.event === "loaded") {
      estimate.item.loaded = true;
      estimate.item.inContext = true;
    }
    if (event.kind === "tool") {
      if (
        event.event === "definition-shown" ||
        (event.event === "loaded" &&
          (!estimate.codeMode || event.text !== undefined))
      ) {
        estimate.item.definitionInContext = true;
      }
    }
    if (
      event.event === "instructions-read" ||
      event.event === "definition-shown"
    )
      estimate.item.inContext = true;
    if (event.event === "unloaded") estimate.item.loaded = false;

    if (event.text !== undefined) {
      const text = event.text;
      if (event.textMode === "current") {
        contentEffect = "replaced";
        const previous = estimate.currentText;
        if (
          estimate.currentOnly &&
          previous !== undefined &&
          text.length >= previous.length &&
          text.startsWith(previous)
        ) {
          if (text.length > previous.length) {
            appendText(estimate, text.slice(previous.length));
            estimate.currentText = text;
            estimate.currentPrefixLengths.add(text.length);
          }
        } else {
          replaceCurrentText(estimate, text);
        }
        estimate.item.inContext = text.length > 0;
        if (event.kind === "tool" && text.length === 0) {
          estimate.item.definitionInContext = false;
        }
      } else if (event.part !== undefined) {
        let fragments = estimate.parts.get(event.part);
        if (fragments === undefined) {
          fragments = new Set();
          estimate.parts.set(event.part, fragments);
        }
        if (!fragments.has(text)) {
          contentEffect = "added";
          appendText(estimate, text);
          fragments.add(text);
          estimate.represented.add(text);
          estimate.currentOnly = false;
        } else contentEffect = "repeated";
      } else if (!hasRepresented(estimate, text)) {
        contentEffect = "added";
        appendText(estimate, text);
        estimate.represented.add(text);
        estimate.currentOnly = false;
      } else contentEffect = "repeated";
      estimate.item.tokens = Math.ceil(estimate.codePoints / 4);
    }
    if (event.resident === true) {
      estimate.item.residentTokens = estimate.item.tokens;
    } else if (event.resident === false) {
      delete estimate.item.residentTokens;
    }

    if (eventTrace !== undefined) {
      const checkpoint = {
        position,
        name: event.name,
        event: event.event,
        beforeTokens,
        afterTokens: estimate.item.tokens,
        tokenDelta: estimate.item.tokens - beforeTokens,
        contentEffect,
      };
      if (event.kind === "tool") {
        eventTrace.push({
          ...checkpoint,
          kind: "tool",
          serverId: event.serverId,
        });
      } else {
        eventTrace.push({ ...checkpoint, kind: "skill" });
      }
    }
  }

  return {
    basis: "estimated",
    items: items.map(({ item }) => item),
    ...(eventTrace === undefined ? {} : { eventTrace }),
  };
}
