import {
  applyItemText,
  createItemTextAccumulator,
  estimateTokensFromCodePoints,
  type ItemTextAccumulator,
  type TextContentEffect,
} from "./item-text-accumulator.ts";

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
  textState: ItemTextAccumulator;
  codeMode: boolean;
};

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
        textState: createItemTextAccumulator(),
        codeMode: event.codeMode ?? false,
      };
      byServer.set(event.name, estimate);
      items.push(estimate);
    }

    const beforeTokens = estimate.item.tokens;
    let contentEffect: TextContentEffect = "none";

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

    contentEffect = applyItemText(estimate.textState, event);
    if (event.text !== undefined) {
      if (event.textMode === "current") {
        estimate.item.inContext = event.text.length > 0;
        if (event.kind === "tool" && event.text.length === 0) {
          estimate.item.definitionInContext = false;
        }
      }
      estimate.item.tokens = estimateTokensFromCodePoints(
        estimate.textState.codePoints,
      );
    }
    if (event.resident === true) {
      estimate.item.residentTokens = estimateTokensFromCodePoints(
        estimate.textState.residentCodePoints ?? 0,
      );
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
