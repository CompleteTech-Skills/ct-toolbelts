import { estimateItemSize } from "./item-size.ts";

export type SeenEvent = {
  kind: "skill" | "tool";
  name: string;
  event:
    "loaded" | "instructions-read" | "definition-shown" | "called" | "unloaded";
  text?: string;
};

export type UsageItem = {
  kind: "skill" | "tool";
  name: string;
  tokens: number;
  loaded: boolean;
  resident: true;
};

export type Usage = {
  basis: "reported" | "estimated";
  items: UsageItem[];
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
  texts: Set<string>;
};

/** Report agent usage when available; otherwise estimate it from observed events. */
export function contextUsage(input: {
  reported?: readonly UsageItem[];
  events: readonly SeenEvent[];
}): Usage {
  for (const event of input.events) {
    if (!kinds.has(event.kind) || !eventNames.has(event.event)) {
      throw new TypeError("Unknown usage event kind or event name");
    }
  }

  if (input.reported !== undefined) {
    return { basis: "reported", items: input.reported as UsageItem[] };
  }

  const byKind = new Map<SeenEvent["kind"], Map<string, EstimatedItem>>();
  const items: EstimatedItem[] = [];

  for (const event of input.events) {
    let byName = byKind.get(event.kind);
    if (byName === undefined) {
      byName = new Map();
      byKind.set(event.kind, byName);
    }

    let estimate = byName.get(event.name);
    if (estimate === undefined) {
      estimate = {
        item: {
          kind: event.kind,
          name: event.name,
          tokens: 0,
          loaded: false,
          resident: true,
        },
        texts: new Set(),
      };
      byName.set(event.name, estimate);
      items.push(estimate);
    }

    if (event.event === "loaded") estimate.item.loaded = true;
    if (event.event === "unloaded") estimate.item.loaded = false;

    if (event.text !== undefined && !estimate.texts.has(event.text)) {
      estimate.texts.add(event.text);
      estimate.item.tokens += estimateItemSize(event.text);
    }
  }

  return { basis: "estimated", items: items.map(({ item }) => item) };
}
