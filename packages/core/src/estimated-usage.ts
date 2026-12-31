import { createUsageAccumulator } from "./usage-accumulator.ts";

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

export { createUsageAccumulator };
export type { UsageAccumulator } from "./usage-accumulator.ts";

/** Report agent usage when available; otherwise estimate it from observed events. */
export function contextUsage(input: {
  reported?: readonly UsageItem[];
  events: readonly SeenEvent[];
}): Usage {
  const accumulator = createUsageAccumulator();
  for (const event of input.events) accumulator.observe(event);
  return accumulator.snapshot(input.reported);
}
