import type { LoadCause } from "../../core/src/session-events.ts";
import {
  createCommandEventRecorder,
  type CommandEventLog,
  type CommandEventRecorder,
} from "./command-event-records.ts";
import type { LoadedItem, SessionState } from "./session-state.ts";
import { itemKey } from "./unload-plan.ts";

type CompletedToolResult = {
  content?: readonly { text?: unknown }[];
  isError?: boolean;
  [key: string]: unknown;
};

type LoadExchange = {
  command: "load";
  name: string;
  cause: LoadCause;
  isBelt: boolean;
  result: CompletedToolResult;
  before: SessionState;
  after: SessionState;
};
type UnloadExchange = {
  command: "unload";
  name?: string;
  belts?: readonly string[];
  result: CompletedToolResult;
  before: SessionState;
  after: SessionState;
};
type RunToolExchange = {
  command: "run_tool";
  server: string;
  name: string;
  result: CompletedToolResult;
};
type ReadSkillExchange = {
  command: "read_skill";
  name: string;
  result: CompletedToolResult;
};

export type CompletedCommandExchange =
  LoadExchange | UnloadExchange | RunToolExchange | ReadSkillExchange;

function resultObject(
  result: CompletedToolResult,
): Record<string, unknown> | null {
  if (result.isError === true) return null;
  const text = result.content?.find(
    (part) => typeof part.text === "string",
  )?.text;
  if (typeof text !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function loadedItems(state: SessionState): LoadedItem[] {
  return Object.values(state.loads).flat();
}

function uniqueByKey(items: readonly LoadedItem[]): LoadedItem[] {
  const unique = new Map<string, LoadedItem>();
  for (const item of items) unique.set(itemKey(item), item);
  return [...unique.values()];
}

/** Adapt completed fixed-tool exchanges into the minimal session event log. */
export function createCommandEventDelivery(events: CommandEventLog): {
  record(exchange: CompletedCommandExchange): Promise<void>;
} {
  const recorder: CommandEventRecorder = createCommandEventRecorder(events);

  return {
    async record(exchange) {
      if (exchange.command === "load") {
        const body = resultObject(exchange.result);
        if (body?.status !== "loaded") return;
        const members = exchange.after.loads[exchange.name];
        if (!Array.isArray(members)) return;
        const afterKeys = new Set(loadedItems(exchange.after).map(itemKey));
        const removed = uniqueByKey(loadedItems(exchange.before)).filter(
          (item) => !afterKeys.has(itemKey(item)),
        );
        if (removed.length > 0) {
          await recorder.recordOutcome({
            command: "unload",
            status: "unloaded",
            removed: removed.map((item) =>
              item.kind === "tool"
                ? { kind: "tool", server: item.server, name: item.name }
                : { kind: "skill", name: item.name },
            ),
          });
        }
        await recorder.recordOutcome({
          command: "load",
          status: "loaded",
          name: exchange.name,
          cause: exchange.cause,
          isBelt: exchange.isBelt,
          items: uniqueByKey(members).map((item) =>
            item.kind === "tool"
              ? { kind: "tool", server: item.server, name: item.name }
              : { kind: "skill", name: item.name },
          ),
        });
        return;
      }

      if (exchange.command === "unload") {
        const body = resultObject(exchange.result);
        if (!body || typeof body.unloaded !== "string") return;
        const before = uniqueByKey(loadedItems(exchange.before));
        const afterKeys = new Set(loadedItems(exchange.after).map(itemKey));
        const removed = before.filter((item) => !afterKeys.has(itemKey(item)));
        await recorder.recordOutcome({
          command: "unload",
          status: "unloaded",
          ...(exchange.belts ? { belts: exchange.belts } : {}),
          removed: removed.map((item) =>
            item.kind === "tool"
              ? { kind: "tool", server: item.server, name: item.name }
              : { kind: "skill", name: item.name },
          ),
        });
        return;
      }

      if (exchange.command === "run_tool") {
        if (exchange.result.isError === true) return;
        await recorder.recordOutcome({
          command: "run_tool",
          status: "ok",
          server: exchange.server,
          name: exchange.name,
        });
        return;
      }

      if (exchange.result.isError === true) return;
      await recorder.recordOutcome({
        command: "read_skill",
        status: "ok",
        name: exchange.name,
      });
    },
  };
}
