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
};

export type UsageAccumulator = {
  /** Apply one validated observation to the in-memory session estimate. */
  observe(event: SeenEvent): void;
  /** Return a detached usage snapshot; reported items take precedence when provided. */
  snapshot(reported?: readonly UsageItem[]): Usage;
  /** Reset all accumulated session state for a new session. */
  clear(): void;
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
  represented: Set<string>;
  parts: Map<string, Set<string>>;
  codeMode: boolean;
};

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

function validateEvent(event: SeenEvent): void {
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

function reportedUsage(reported: readonly UsageItem[]): Usage {
  return {
    basis: "reported",
    items: reported.map((item) => ({ ...item })),
  };
}

/** Report agent usage when available; otherwise estimate it from observed events. */
export function contextUsage(input: {
  reported?: readonly UsageItem[];
  events: readonly SeenEvent[];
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
    };
  }

  const byKind = new Map<
    SeenEvent["kind"],
    Map<string, Map<string, EstimatedItem>>
  >();
  const items: EstimatedItem[] = [];

  for (const event of input.events) {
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
      };
      byServer.set(event.name, estimate);
      items.push(estimate);
    }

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
        estimate.codePoints = countCodePoints(text);
        estimate.lastCodeUnit =
          text.length === 0 ? undefined : text.charCodeAt(text.length - 1);
        estimate.represented = new Set(
          [...estimate.represented].filter((fragment) =>
            text.includes(fragment),
          ),
        );
        for (const [part, fragments] of estimate.parts) {
          const retained = new Set(
            [...fragments].filter((fragment) => text.includes(fragment)),
          );
          if (retained.size === 0) estimate.parts.delete(part);
          else estimate.parts.set(part, retained);
        }
        estimate.represented.add(text);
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
          appendText(estimate, text);
          fragments.add(text);
          estimate.represented.add(text);
        }
      } else if (!estimate.represented.has(text)) {
        appendText(estimate, text);
        estimate.represented.add(text);
      }
      estimate.item.tokens = Math.ceil(estimate.codePoints / 4);
    }
    if (event.resident === true) {
      estimate.item.residentTokens = estimate.item.tokens;
    } else if (event.resident === false) {
      delete estimate.item.residentTokens;
    }
  }

  return { basis: "estimated", items: items.map(({ item }) => item) };
}

/** Create an in-memory accumulator that estimates usage incrementally as events arrive. */
export function createUsageAccumulator(): UsageAccumulator {
  const byKind = new Map<
    SeenEvent["kind"],
    Map<string, Map<string, EstimatedItem>>
  >();
  const items: EstimatedItem[] = [];

  return {
    observe(event: SeenEvent): void {
      validateEvent(event);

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
        };
        byServer.set(event.name, estimate);
        items.push(estimate);
      }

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
          estimate.codePoints = countCodePoints(text);
          estimate.lastCodeUnit =
            text.length === 0 ? undefined : text.charCodeAt(text.length - 1);
          estimate.represented = new Set(
            [...estimate.represented].filter((fragment) =>
              text.includes(fragment),
            ),
          );
          for (const [part, fragments] of estimate.parts) {
            const retained = new Set(
              [...fragments].filter((fragment) => text.includes(fragment)),
            );
            if (retained.size === 0) estimate.parts.delete(part);
            else estimate.parts.set(part, retained);
          }
          estimate.represented.add(text);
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
            appendText(estimate, text);
            fragments.add(text);
            estimate.represented.add(text);
          }
        } else if (!estimate.represented.has(text)) {
          appendText(estimate, text);
          estimate.represented.add(text);
        }
        estimate.item.tokens = Math.ceil(estimate.codePoints / 4);
      }
      if (event.resident === true) {
        estimate.item.residentTokens = estimate.item.tokens;
      } else if (event.resident === false) {
        delete estimate.item.residentTokens;
      }
    },

    snapshot(reported?: readonly UsageItem[]): Usage {
      if (reported !== undefined) {
        return reportedUsage(reported);
      }
      return {
        basis: "estimated",
        items: items.map(({ item }) => ({ ...item })),
      };
    },

    clear(): void {
      byKind.clear();
      items.length = 0;
    },
  };
}
