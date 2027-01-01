import { estimateItemSize } from "../../core/src/item-size.ts";
import { loadPinnedBelts, pinnedInstructions } from "./pinned-load.ts";
import {
  loadDescription,
  searchDescription,
  serverInstructions,
} from "./search-guidance.ts";
import {
  openSession,
  withSession,
  type LoadedItem,
  type SessionState,
} from "./session-state.ts";
import { planUnload } from "./unload-plan.ts";

export type ToolResult = {
  content: Array<Record<string, unknown>>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  [key: string]: unknown;
};

export type Backend = {
  search(a: Record<string, unknown>): Promise<string>;
  load(
    name: string,
    options?: { cause: "user" | "automatic"; signal?: AbortSignal },
  ): Promise<
    | { status: "loaded"; items: LoadedItem[]; message?: string }
    | { status: "waiting" | "refused"; message: string }
  >;
  /** Like load, for a backend that scores what the session already has. */
  loadInto?(name: string, state: SessionState): ReturnType<Backend["load"]>;
  unload?(items: readonly LoadedItem[]): Promise<void>;
  runTool(
    server: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolResult>;
  readSkill(name: string, file?: string): Promise<string>;
  status(s: SessionState): Promise<string>;
  lookUpTool?(a: { server: string; name: string }): Promise<unknown>;
  // The script backend must sandbox scripts and route every tool call through this callback.
  runScript?(
    a: Record<string, unknown>,
    runTool: (
      name: string,
      args: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>,
  ): Promise<unknown>;
};

const instructions = serverInstructions;
const stringField = (description: string) => ({ type: "string", description });
const itemNameField = (description: string) => ({
  type: "string",
  minLength: 1,
  pattern: "\\S",
  description,
});
const baseTools = [
  {
    name: "search",
    description: searchDescription,
    inputSchema: {
      type: "object",
      properties: {
        query: stringField("Search terms"),
        category: stringField("Optional category"),
        type: { type: "string", enum: ["skill", "tool", "belt"] },
        task: stringField("Optional task"),
        use_case: stringField("Optional use case"),
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "load",
    description: loadDescription,
    inputSchema: {
      type: "object",
      properties: { name: itemNameField("Name from search") },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "unload",
    description: "Unload a named load, or everything when name is omitted.",
    inputSchema: {
      type: "object",
      properties: { name: itemNameField("Optional loaded name") },
      additionalProperties: false,
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "run_tool",
    description:
      "Run a loaded tool. Use server/name to distinguish tools with the same name.",
    inputSchema: {
      type: "object",
      properties: {
        name: itemNameField("Loaded tool name"),
        arguments: {
          type: "object",
          description: "Tool inputs",
          additionalProperties: true,
        },
      },
      required: ["name", "arguments"],
      additionalProperties: false,
    },
  },
  {
    name: "read_skill",
    description: "Read a loaded skill's instructions.",
    inputSchema: {
      type: "object",
      properties: {
        name: itemNameField("Loaded skill name"),
        file: stringField("Optional file within the skill"),
      },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "status",
    description: "Show loaded items and context use.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];
const codeTools = [
  {
    name: "look_up_tool",
    description: "Look up a loaded tool's definition using server/name.",
    inputSchema: {
      type: "object",
      properties: { name: stringField("Tool name") },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "run_script",
    description: "Run a script using approved loaded tools.",
    inputSchema: {
      type: "object",
      properties: { script: stringField("Script source") },
      required: ["script"],
      additionalProperties: false,
    },
  },
];
export const fixedTools = (codeMode: boolean) =>
  structuredClone([
    ...baseTools,
    ...(codeMode ? [codeTools[0]!] : []),
    ...(codeMode ? [codeTools[1]!] : []),
  ]);
export function ownToolTokens(codeMode: boolean): number {
  return estimateItemSize(
    JSON.stringify({
      tools: fixedTools(codeMode),
      instructions,
    }),
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
function validate(
  args: unknown,
  required: string[],
  optional: string[] = [],
): Record<string, unknown> {
  if (!isRecord(args)) throw new Error("arguments must be an object");
  const allowed = new Set([...required, ...optional]);
  const unknown = Object.keys(args).filter((key) => !allowed.has(key));
  if (unknown.length)
    throw new Error(
      `Unknown argument${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}`,
    );
  const missing = required.filter((key) => !(key in args));
  if (missing.length)
    throw new Error(
      `Missing required argument${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}`,
    );
  return args;
}
function str(
  args: Record<string, unknown>,
  key: string,
  optional = false,
): string | undefined {
  const value = args[key];
  if (value === undefined && optional) return undefined;
  if (typeof value !== "string") throw new Error(`${key} must be a string`);
  return value;
}
function nonBlankStr(
  args: Record<string, unknown>,
  key: string,
  optional = false,
): string | undefined {
  const value = str(args, key, optional);
  if (value === undefined) return undefined;
  if (!/\S/.test(value))
    throw new Error(`${key} must not be empty or whitespace`);
  return value;
}
const toolName = (item: Extract<LoadedItem, { kind: "tool" }>) =>
  `${item.server}/${item.name}`;
const keyFor = (item: LoadedItem) =>
  item.kind === "tool" ? `tool:${toolName(item)}` : `skill:${item.name}`;
const loadedItems = (state: SessionState) => Object.values(state.loads).flat();
const loaded = (state: SessionState, kind: "skill", name: string) =>
  loadedItems(state).some((item) => item.kind === kind && item.name === name);
/** A skill's own name, also when it is called by the name it was loaded with. */
function resolveSkill(state: SessionState, name: string): string {
  if (loaded(state, "skill", name)) return name;
  const items = Object.hasOwn(state.loads, name) ? state.loads[name]! : [];
  if (items.length === 1 && items[0]!.kind === "skill") return items[0]!.name;
  throw new Error(`${name} is not loaded`);
}
function resolveTool(
  state: SessionState,
  name: string,
): Extract<LoadedItem, { kind: "tool" }> {
  const tools = loadedItems(state).filter(
    (item): item is Extract<LoadedItem, { kind: "tool" }> =>
      item.kind === "tool",
  );
  const unique = [
    ...new Map(tools.map((item) => [toolName(item), item])).values(),
  ];
  const exact = unique.find((item) => toolName(item) === name);
  if (exact) return exact;
  const named = unique.filter((item) => item.name === name);
  if (named.length === 1) return named[0]!;
  if (named.length > 1)
    throw new Error(
      `${name} is ambiguous; loaded tool candidates: ${named.map(toolName).join(", ")}`,
    );
  if (name === "tool") {
    if (unique.length === 1) return unique[0]!;
    throw new Error(
      `tool is ambiguous; loaded tool candidates: ${unique.map(toolName).join(", ") || "none"}`,
    );
  }
  throw new Error(`${name} is not loaded`);
}
const partTotal = (parts: Record<string, number>) =>
  Math.ceil(Object.values(parts).reduce((a, b) => a + b, 0) / 4);
function normalizeContextParts(state: SessionState): void {
  if (state.contextParts && state.contextPartsUnit !== "characters") {
    for (const parts of Object.values(state.contextParts))
      for (const part of Object.keys(parts)) parts[part] = parts[part]! * 4;
    state.contextPartsUnit = "characters";
  }
}
function recordLoad(
  state: SessionState,
  itemName: string,
  items: LoadedItem[],
  includeToolDefinitions = true,
): void {
  normalizeContextParts(state);
  for (const item of items) {
    if (
      item.kind === "tool" &&
      (!/^[A-Za-z0-9_.-]+$/.test(item.server) ||
        !/^[A-Za-z0-9_.-]+$/.test(item.name))
    )
      throw new Error("invalid tool identity");
  }
  state.loads[itemName] = items;
  for (const item of items) {
    const key = keyFor(item);
    const size = estimateItemSize(item.shown);
    if (item.kind === "skill") {
      state.contextParts ??= {};
      state.contextPartsUnit = "characters";
      const parts = (state.contextParts[key] ??= state.inContext[key]
        ? { legacy: state.inContext[key].tokens * 4 }
        : {});
      parts.shown = Math.max(parts.shown ?? 0, [...item.shown].length);
      const total = partTotal(parts);
      state.inContext[key] = {
        kind: item.kind,
        name: item.name,
        tokens: Math.max(state.inContext[key]?.tokens ?? 0, total),
      };
    } else if (includeToolDefinitions)
      state.inContext[key] = {
        kind: item.kind,
        name: toolName(item),
        tokens: Math.max(state.inContext[key]?.tokens ?? 0, size),
      };
  }
}

export async function createServer({
  backend,
  root,
  sessionId,
  codeMode = false,
  pinned,
}: {
  backend: Backend;
  root: string;
  sessionId: string;
  codeMode?: boolean;
  pinned?: { belts: readonly string[]; timeoutMs?: number };
}): Promise<{ handle(message: unknown): Promise<object | null> }> {
  await openSession(root, sessionId);
  let initInstructions = instructions;
  codeMode = codeMode && !!backend.lookUpTool && !!backend.runScript;
  const canLookUpTool = codeMode;
  if (pinned) {
    const pinnedResult = await withSession(root, sessionId, async (session) => {
      const result = await loadPinnedBelts({
        belts: pinned.belts,
        timeoutMs: pinned.timeoutMs,
        load: (belt, options) => backend.load(belt, options),
      });
      const loaded: typeof result.loaded = [];
      const notLoaded = [...result.notLoaded];
      let changed = false;
      for (const entry of result.loaded) {
        try {
          recordLoad(session.state, entry.belt, entry.items, false);
          loaded.push(entry);
          changed = true;
        } catch {
          notLoaded.push({
            belt: entry.belt,
            status: "failed",
            reason: "Load returned an invalid tool identity.",
          });
        }
      }
      if (changed) await session.save();
      return { loaded, notLoaded };
    });
    initInstructions = pinnedInstructions(
      instructions,
      pinnedResult,
      250,
      canLookUpTool,
    );
  }
  const tools = fixedTools(codeMode);
  const call = async (
    name: string,
    raw: unknown,
    session: Awaited<ReturnType<typeof openSession>>,
  ): Promise<unknown> => {
    const state = session.state;
    normalizeContextParts(state);
    if (name === "search") {
      const a = validate(
        raw,
        ["query"],
        ["category", "type", "task", "use_case"],
      );
      str(a, "query");
      str(a, "category", true);
      str(a, "task", true);
      str(a, "use_case", true);
      if (
        a.type !== undefined &&
        a.type !== "skill" &&
        a.type !== "tool" &&
        a.type !== "belt"
      )
        throw new Error("type must be skill, tool or belt");
      return backend.search(a);
    }
    if (name === "load") {
      const a = validate(raw, ["name"]);
      const itemName = nonBlankStr(a, "name")!;
      const result = await (backend.loadInto
        ? backend.loadInto(itemName, state)
        : backend.load(itemName));
      if (result.status === "loaded") {
        recordLoad(state, itemName, result.items);
        await session.save();
      }
      return result.status === "loaded"
        ? {
            ...result,
            items: result.items.map((item) =>
              item.kind === "tool" ? { ...item, name: toolName(item) } : item,
            ),
          }
        : result;
    }
    if (name === "unload") {
      const a = validate(raw, [], ["name"]);
      const itemName = nonBlankStr(a, "name", true);
      const plan = planUnload(state, itemName);
      state.loads = plan.loads;
      await session.save();
      let message = plan.message;
      if (backend.unload && plan.removed.length > 0) {
        try {
          await backend.unload(plan.removed);
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          message = `${message} Cleanup failed: ${detail}`;
        }
      }
      return {
        unloaded: itemName ?? "all",
        loads: plan.loads,
        stillLoaded: plan.stillLoaded,
        sharedKept: plan.sharedKept,
        staysInContext: plan.staysInContext,
        message,
      };
    }
    if (name === "run_tool") {
      const a = validate(raw, ["name", "arguments"]);
      const itemName = nonBlankStr(a, "name")!;
      if (!isRecord(a.arguments))
        throw new Error("arguments must be an object");
      const item = resolveTool(state, itemName);
      return backend.runTool(item.server, item.name, a.arguments);
    }
    if (name === "read_skill") {
      const a = validate(raw, ["name"], ["file"]);
      const itemName = resolveSkill(state, nonBlankStr(a, "name")!);
      const file = str(a, "file", true);
      const text = await backend.readSkill(itemName, file);
      const key = keyFor({ kind: "skill", name: itemName, shown: "" });
      state.contextParts ??= {};
      state.contextPartsUnit = "characters";
      const parts = (state.contextParts[key] ??= state.inContext[key]
        ? { legacy: state.inContext[key].tokens * 4 }
        : {});
      const part = file === undefined ? "instructions" : `file:${file}`;
      parts[part] = Math.max(parts[part] ?? 0, [...text].length);
      const total = partTotal(parts);
      state.inContext[key] = {
        kind: "skill",
        name: itemName,
        tokens: Math.max(state.inContext[key]?.tokens ?? 0, total),
      };
      await session.save();
      return text;
    }
    if (name === "status") {
      validate(raw, []);
      return `${await backend.status(state)}\nOwn tools: ${ownToolTokens(codeMode)} tokens`;
    }
    if (name === "look_up_tool" && codeMode && backend.lookUpTool) {
      const a = validate(raw, ["name"]);
      const itemName = str(a, "name")!;
      const item = resolveTool(state, itemName);
      const result = await backend.lookUpTool({
        server: item.server,
        name: item.name,
      });
      const text = typeof result === "string" ? result : JSON.stringify(result);
      if (typeof text !== "string") throw new Error("invalid tool definition");
      const key = keyFor(item);
      state.inContext[key] = {
        kind: "tool",
        name: toolName(item),
        tokens: Math.max(
          state.inContext[key]?.tokens ?? 0,
          estimateItemSize(text),
        ),
      };
      await session.save();
      return result;
    }
    if (name === "run_script" && codeMode && backend.runScript) {
      const a = validate(raw, ["script"]);
      str(a, "script");
      let active = true;
      try {
        return await backend.runScript(a, async (toolName, args) => {
          if (!active || typeof toolName !== "string" || !isRecord(args))
            throw new Error(`${toolName} is not loaded`);
          const item = resolveTool(state, toolName);
          return backend.runTool(item.server, item.name, args);
        });
      } finally {
        active = false;
      }
    }
    throw new Error(`Unknown tool: ${name}`);
  };
  const handleMessage = async (message: unknown): Promise<object | null> => {
    if (
      !isRecord(message) ||
      message.jsonrpc !== "2.0" ||
      typeof message.method !== "string"
    )
      return null;
    if (message.id === undefined) return null;
    const id = message.id;
    try {
      if (message.method === "initialize")
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2025-11-25",
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "ct-toolbelts", version: "0.0.0" },
            instructions: initInstructions,
          },
        };
      if (message.method === "ping") return { jsonrpc: "2.0", id, result: {} };
      if (message.method === "tools/list")
        return {
          jsonrpc: "2.0",
          id,
          result: { tools: structuredClone(tools) },
        };
      if (message.method === "tools/call") {
        const p = validate(message.params, ["name"], ["arguments", "_meta"]);
        const name = str(p, "name")!;
        try {
          const result = await withSession(root, sessionId, (session) =>
            call(name, "arguments" in p ? p.arguments : {}, session),
          );
          return {
            jsonrpc: "2.0",
            id,
            result:
              name === "run_tool"
                ? result
                : {
                    content: [
                      {
                        type: "text",
                        text:
                          typeof result === "string"
                            ? result
                            : JSON.stringify(result),
                      },
                    ],
                  },
          };
        } catch (error) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [
                {
                  type: "text",
                  text: error instanceof Error ? error.message : String(error),
                },
              ],
              isError: true,
            },
          };
        }
      }
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32601,
          message: `Method not found: ${message.method}`,
        },
      };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32602,
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  };
  let queue: Promise<void> = Promise.resolve();
  return {
    handle(message: unknown) {
      let submitted: unknown;
      try {
        submitted = structuredClone(message);
      } catch {
        submitted = message;
      }
      const result = queue.then(() => handleMessage(submitted));
      queue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}

type ServeOutput = {
  write(data: string): unknown;
  once?(event: "drain" | "close" | "finish", listener: () => void): unknown;
  once?(event: "error", listener: (error: unknown) => void): unknown;
  off?(event: "drain" | "close" | "finish", listener: () => void): unknown;
  off?(event: "error", listener: (error: unknown) => void): unknown;
  removeListener?(
    event: "drain" | "close" | "finish",
    listener: () => void,
  ): unknown;
  removeListener?(event: "error", listener: (error: unknown) => void): unknown;
  destroyed?: boolean;
  writableEnded?: boolean;
};

function isOutputClosed(output: ServeOutput): boolean {
  return output.destroyed === true || output.writableEnded === true;
}

function waitForDrain(output: ServeOutput): Promise<boolean> {
  if (typeof output.once !== "function") return Promise.resolve(true);
  if (isOutputClosed(output)) return Promise.resolve(false);
  const once = output.once.bind(output);
  const remove =
    typeof output.off === "function"
      ? output.off.bind(output)
      : typeof output.removeListener === "function"
        ? output.removeListener.bind(output)
        : undefined;
  return new Promise<boolean>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      if (!remove) return;
      remove("drain", onDrain);
      remove("close", onClose);
      remove("finish", onClose);
      remove("error", onError);
    };
    const settle = (action: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      action();
    };
    const onDrain = () => settle(() => resolve(true));
    const onClose = () => settle(() => resolve(false));
    const onError = (error: unknown) =>
      settle(() => reject(error ?? new Error("Output stream error")));
    once("drain", onDrain);
    if (!settled) once("close", onClose);
    if (!settled) once("finish", onClose);
    if (!settled) once("error", onError);
  });
}

async function writeLine(
  output: ServeOutput,
  payload: unknown,
): Promise<boolean> {
  if (isOutputClosed(output)) return false;
  const line = `${JSON.stringify(payload)}\n`;
  if (output.write(line) === false) return waitForDrain(output);
  return true;
}

export async function serve(
  server: { handle(message: unknown): Promise<object | null> },
  input: AsyncIterable<string>,
  output: ServeOutput,
): Promise<void> {
  const processLine = async (line: string): Promise<boolean> => {
    if (!line.trim()) return true;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return writeLine(output, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
    }
    const response = await server.handle(message);
    if (!response) return true;
    return writeLine(output, response);
  };
  let pending = "";
  for await (const chunk of input) {
    pending += chunk;
    let boundary: number;
    while ((boundary = pending.indexOf("\n")) !== -1) {
      if (!(await processLine(pending.slice(0, boundary)))) return;
      pending = pending.slice(boundary + 1);
    }
  }
  if (pending.trim()) await processLine(pending);
}
