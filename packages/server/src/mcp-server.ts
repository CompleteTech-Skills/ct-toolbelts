import { estimateItemSize } from "../../core/src/item-size.ts";
import {
  openSession,
  withSession,
  type LoadedItem,
  type SessionState,
} from "./session-state.ts";

export type Backend = {
  search(a: Record<string, unknown>): Promise<string>;
  load(
    name: string,
  ): Promise<
    | { status: "loaded"; items: LoadedItem[] }
    | { status: "waiting" | "refused"; message: string }
  >;
  runTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  readSkill(name: string, file?: string): Promise<string>;
  status(s: SessionState): Promise<string>;
  lookUpTool?(a: Record<string, unknown>): Promise<unknown>;
  // The script backend must sandbox scripts and route every tool call through this callback.
  runScript?(
    a: Record<string, unknown>,
    runTool: (
      name: string,
      args: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>,
  ): Promise<unknown>;
};

const instructions =
  "Find and load skills, tools and ready-made sets for the user. Search before looking through files when a request needs something you were not given.";
const stringField = (description: string) => ({ type: "string", description });
const baseTools = [
  {
    name: "search",
    description: "Find skills, tools and ready-made belts.",
    inputSchema: {
      type: "object",
      properties: {
        query: stringField("Search terms"),
        category: stringField("Optional category"),
        type: { type: "string", enum: ["skill", "tool", "belt"] },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "load",
    description: "Load a skill, tool or belt returned by search.",
    inputSchema: {
      type: "object",
      properties: { name: stringField("Name from search") },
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
      properties: { name: stringField("Optional loaded name") },
      additionalProperties: false,
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "run_tool",
    description: "Run a loaded tool.",
    inputSchema: {
      type: "object",
      properties: {
        name: stringField("Loaded tool name"),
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
        name: stringField("Loaded skill name"),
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
    description: "Look up a loaded tool's definition.",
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
export const fixedTools = (codeMode: boolean) => [
  ...baseTools,
  ...(codeMode ? codeTools : []),
];
export function ownToolTokens(codeMode: boolean): number {
  return estimateItemSize(
    JSON.stringify({ tools: fixedTools(codeMode), instructions }),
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
const keyFor = (item: Pick<LoadedItem, "kind" | "name">) =>
  `${item.kind}:${item.name}`;
const loaded = (state: SessionState, kind: "skill" | "tool", name: string) =>
  Object.values(state.loads)
    .flat()
    .some((item) => item.kind === kind && item.name === name);

export async function createServer({
  backend,
  root,
  sessionId,
  codeMode = false,
}: {
  backend: Backend;
  root: string;
  sessionId: string;
  codeMode?: boolean;
}): Promise<{ handle(message: unknown): Promise<object | null> }> {
  await openSession(root, sessionId);
  codeMode = codeMode && !!backend.lookUpTool && !!backend.runScript;
  const tools = fixedTools(codeMode);
  const call = async (
    name: string,
    raw: unknown,
    session: Awaited<ReturnType<typeof openSession>>,
  ): Promise<unknown> => {
    const state = session.state;
    if (name === "search") {
      const a = validate(raw, ["query"], ["category", "type"]);
      str(a, "query");
      str(a, "category", true);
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
      const itemName = str(a, "name")!;
      const result = await backend.load(itemName);
      if (result.status === "loaded") {
        state.loads[itemName] = result.items;
        for (const item of result.items) {
          if (codeMode && item.kind === "tool") continue;
          const key = keyFor(item);
          const size = estimateItemSize(item.shown);
          if (item.kind === "skill") {
            state.contextParts ??= {};
            const parts = (state.contextParts[key] ??= state.inContext[key]
              ? { legacy: state.inContext[key].tokens }
              : {});
            parts.shown = Math.max(parts.shown ?? 0, size);
            const total = Object.values(parts).reduce((a, b) => a + b, 0);
            state.inContext[key] = {
              kind: item.kind,
              name: item.name,
              tokens: Math.max(state.inContext[key]?.tokens ?? 0, total),
            };
          } else
            state.inContext[key] = {
              kind: item.kind,
              name: item.name,
              tokens: Math.max(state.inContext[key]?.tokens ?? 0, size),
            };
        }
        await session.save();
      }
      return result;
    }
    if (name === "unload") {
      const a = validate(raw, [], ["name"]);
      const itemName = str(a, "name", true);
      if (itemName !== undefined) delete state.loads[itemName];
      else state.loads = {};
      await session.save();
      return { unloaded: itemName ?? "all", loads: state.loads };
    }
    if (name === "run_tool") {
      const a = validate(raw, ["name", "arguments"]);
      let itemName = str(a, "name")!;
      if (!isRecord(a.arguments))
        throw new Error("arguments must be an object");
      if (itemName === "tool" && !loaded(state, "tool", itemName)) {
        const candidates = [
          ...new Set(
            Object.values(state.loads)
              .flat()
              .filter((item) => item.kind === "tool")
              .map((item) => item.name),
          ),
        ];
        if (candidates.length !== 1)
          throw new Error(
            `tool is ambiguous; loaded tool candidates: ${candidates.join(", ") || "none"}`,
          );
        itemName = candidates[0]!;
      }
      if (!loaded(state, "tool", itemName))
        throw new Error(`${itemName} is not loaded`);
      return backend.runTool(itemName, a.arguments);
    }
    if (name === "read_skill") {
      const a = validate(raw, ["name"], ["file"]);
      const itemName = str(a, "name")!;
      const file = str(a, "file", true);
      if (!loaded(state, "skill", itemName))
        throw new Error(`${itemName} is not loaded`);
      const text = await backend.readSkill(itemName, file);
      const key = keyFor({ kind: "skill", name: itemName });
      state.contextParts ??= {};
      const parts = (state.contextParts[key] ??= state.inContext[key]
        ? { legacy: state.inContext[key].tokens }
        : {});
      const part = file === undefined ? "instructions" : `file:${file}`;
      parts[part] = Math.max(parts[part] ?? 0, estimateItemSize(text));
      const total = Object.values(parts).reduce((a, b) => a + b, 0);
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
      if (!loaded(state, "tool", itemName))
        throw new Error(`${itemName} is not loaded`);
      const result = await backend.lookUpTool(a);
      const text = typeof result === "string" ? result : JSON.stringify(result);
      if (typeof text !== "string") throw new Error("invalid tool definition");
      const key = keyFor({ kind: "tool", name: itemName });
      state.inContext[key] = {
        kind: "tool",
        name: itemName,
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
          if (
            !active ||
            typeof toolName !== "string" ||
            !isRecord(args) ||
            !loaded(state, "tool", toolName)
          )
            throw new Error(`${toolName} is not loaded`);
          return backend.runTool(toolName, args);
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
            instructions,
          },
        };
      if (message.method === "ping") return { jsonrpc: "2.0", id, result: {} };
      if (message.method === "tools/list")
        return { jsonrpc: "2.0", id, result: { tools } };
      if (message.method === "tools/call") {
        const p = validate(message.params, ["name"], ["arguments"]);
        const name = str(p, "name")!;
        try {
          const result = await withSession(root, sessionId, (session) =>
            call(name, "arguments" in p ? p.arguments : {}, session),
          );
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [
                {
                  type: "text",
                  text:
                    typeof result === "string"
                      ? result
                      : JSON.stringify(result),
                },
              ],
              ...(name === "run_tool" ? { structuredContent: result } : {}),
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
      const result = queue.then(() => handleMessage(message));
      queue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}

export async function serve(
  server: { handle(message: unknown): Promise<object | null> },
  input: AsyncIterable<string>,
  output: { write(data: string): unknown },
): Promise<void> {
  const processLine = async (line: string) => {
    if (!line.trim()) return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      output.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
      );
      return;
    }
    const response = await server.handle(message);
    if (response) output.write(`${JSON.stringify(response)}\n`);
  };
  let pending = "";
  for await (const chunk of input) {
    pending += chunk;
    let boundary: number;
    while ((boundary = pending.indexOf("\n")) !== -1) {
      await processLine(pending.slice(0, boundary));
      pending = pending.slice(boundary + 1);
    }
  }
  if (pending.trim()) await processLine(pending);
}
