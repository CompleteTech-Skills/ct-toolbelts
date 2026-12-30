import type {
  ItemRef,
  LoadCause,
  NewSessionEvent,
  SessionEvent,
} from "../../core/src/session-events.ts";
import type { LoadedItem } from "./session-state.ts";
import { itemKey } from "./unload-plan.ts";

export type CommandEventLog = {
  record(event: NewSessionEvent): Promise<SessionEvent | null>;
};

export type CommandEventItem =
  | { kind: "skill"; name: string }
  | { kind: "tool"; server: string; name: string };

export type LoadCommandOutcome =
  | {
      command: "load";
      status: "loaded";
      /** Name supplied to the load command (belt name when isBelt is true). */
      name: string;
      /** Distinguishes user-initiated loads from automatic reloads. */
      cause?: LoadCause;
      /** When true, records belt membership separately from individual items. */
      isBelt?: boolean;
      items: readonly CommandEventItem[];
    }
  | {
      command: "load";
      status: "waiting" | "refused" | "failed" | "timed-out";
      name: string;
      cause?: LoadCause;
      isBelt?: boolean;
    };

export type UnloadCommandOutcome =
  | {
      command: "unload";
      status: "unloaded";
      /** Belt names unloaded by this command, if any. */
      belts?: readonly string[];
      /** Items removed by unload (excluding shared items kept by other loads). */
      removed: readonly CommandEventItem[];
    }
  | {
      command: "unload";
      status: "failed" | "refused";
    };

export type UseCommandOutcome =
  | {
      command: "run_tool";
      status: "ok";
      server: string;
      name: string;
    }
  | {
      command: "read_skill";
      status: "ok";
      name: string;
    }
  | {
      command: "run_tool" | "read_skill";
      status: "error";
    };

export type ServerCommandOutcome =
  LoadCommandOutcome | UnloadCommandOutcome | UseCommandOutcome;

export type CommandEventRecorder = {
  recordOutcome(outcome: ServerCommandOutcome): Promise<SessionEvent[]>;
};

const VALID_CAUSES = new Set<LoadCause>(["user", "automatic"]);

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

/**
 * Convert a loaded skill or tool into a stable session event ItemRef using
 * the server's canonical itemKey identity.
 */
export function toItemRef(item: CommandEventItem): ItemRef {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new TypeError("Command event item must be an object");
  }
  if (item.kind === "skill") {
    const name = assertNonEmptyString(item.name, "Skill name");
    const loaded: LoadedItem = { kind: "skill", name, shown: "" };
    return { kind: "skill", id: itemKey(loaded) };
  }
  if (item.kind === "tool") {
    const server = assertNonEmptyString(item.server, "Tool server");
    const name = assertNonEmptyString(item.name, "Tool name");
    const loaded: LoadedItem = { kind: "tool", server, name, shown: "" };
    return { kind: "tool", id: itemKey(loaded) };
  }
  throw new TypeError("Command event item kind must be skill or tool");
}

/**
 * Convert a belt name into a stable session event ItemRef.
 */
export function beltItemRef(name: string): ItemRef {
  return {
    kind: "belt",
    id: `belt:${assertNonEmptyString(name, "Belt name")}`,
  };
}

function refKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

function resolveCause(cause: LoadCause | undefined): LoadCause {
  if (cause === undefined) return "user";
  if (!VALID_CAUSES.has(cause)) {
    throw new TypeError("Load cause must be user or automatic");
  }
  return cause;
}

function uniqueRefs(refs: readonly ItemRef[]): ItemRef[] {
  const seen = new Set<string>();
  const out: ItemRef[] = [];
  for (const ref of refs) {
    const key = refKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

function eventsForOutcome(outcome: ServerCommandOutcome): NewSessionEvent[] {
  if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) {
    throw new TypeError("Command outcome must be an object");
  }
  if (outcome.command === "load") {
    if (outcome.status !== "loaded") return [];
    const cause = resolveCause(outcome.cause);
    const events: NewSessionEvent[] = [];
    if (outcome.isBelt === true) {
      events.push({ type: "load", item: beltItemRef(outcome.name), cause });
    }
    const members = uniqueRefs(outcome.items.map(toItemRef));
    for (const item of members) {
      events.push({ type: "load", item, cause });
    }
    return events;
  }
  if (outcome.command === "unload") {
    if (outcome.status !== "unloaded") return [];
    const events: NewSessionEvent[] = [];
    if (outcome.belts) {
      for (const item of uniqueRefs(outcome.belts.map(beltItemRef))) {
        events.push({ type: "unload", item });
      }
    }
    for (const item of uniqueRefs(outcome.removed.map(toItemRef))) {
      events.push({ type: "unload", item });
    }
    return events;
  }
  if (outcome.command === "run_tool") {
    if (outcome.status !== "ok") return [];
    return [
      {
        type: "use",
        item: toItemRef({
          kind: "tool",
          server: outcome.server,
          name: outcome.name,
        }),
      },
    ];
  }
  if (outcome.command === "read_skill") {
    if (outcome.status !== "ok") return [];
    return [
      {
        type: "use",
        item: toItemRef({ kind: "skill", name: outcome.name }),
      },
    ];
  }
  throw new TypeError("Unsupported server command outcome");
}

/**
 * Create a small injectable recorder that maps successful server command
 * outcomes into minimal session events without arguments, output, instructions
 * or conversation text.
 */
export function createCommandEventRecorder(
  events: CommandEventLog,
): CommandEventRecorder {
  if (!events || typeof events.record !== "function") {
    throw new TypeError("Event store must provide a record function");
  }

  let queue: Promise<void> = Promise.resolve();

  return {
    recordOutcome(outcome: ServerCommandOutcome): Promise<SessionEvent[]> {
      let planned: NewSessionEvent[];
      try {
        planned = eventsForOutcome(outcome);
      } catch (error) {
        return Promise.reject(error);
      }
      const pending = queue.then(async () => {
        const recorded: SessionEvent[] = [];
        for (const event of planned) {
          const stored = await events.record(event);
          if (stored !== null) recorded.push(stored);
        }
        return recorded;
      });
      queue = pending.then(
        () => undefined,
        () => undefined,
      );
      return pending;
    },
  };
}
