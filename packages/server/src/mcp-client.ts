import type { ToolDefinition } from "../../core/src/tool-fingerprint.ts";

export type Transport = {
  send(message: object): Promise<void>;
  onMessage(callback: (message: unknown) => void): void;
  close(): Promise<void>;
};

export type McpConnection = {
  listTools(): Promise<ToolDefinition[]>;
  callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  onToolsChanged(callback: () => void): void;
  close(): Promise<void>;
};

export class McpError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "McpError";
    this.code = code;
    this.data = data;
  }
}

type Pending = {
  resolve(value: Record<string, unknown>): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function connectMcp(
  transport: Transport,
  options: { timeoutMs: number },
): Promise<McpConnection> {
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
    throw new RangeError("timeoutMs must be a positive finite number");
  }
  let nextId = 0;
  const pending = new Map<number, Pending>();
  const changedListeners = new Set<() => void>();
  let failure: Error | undefined;

  const fail = (cause: unknown) => {
    if (failure) return;
    failure = cause instanceof Error ? cause : new Error(String(cause));
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(failure);
    }
    pending.clear();
    void Promise.resolve()
      .then(() => transport.close())
      .catch(() => {});
  };

  transport.onMessage((message) => {
    if (!record(message) || message.jsonrpc !== "2.0") return;
    if (message.method === "ping" && Object.hasOwn(message, "id")) {
      void Promise.resolve()
        .then(() =>
          transport.send({ jsonrpc: "2.0", id: message.id, result: {} }),
        )
        .catch(fail);
      return;
    }
    if (message.method === "notifications/tools/list_changed") {
      for (const listener of changedListeners) listener();
      return;
    }
    if (typeof message.id !== "number") return;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (record(message.error)) {
      request.reject(
        new McpError(
          typeof message.error.code === "number" ? message.error.code : -32603,
          typeof message.error.message === "string"
            ? message.error.message
            : "MCP request failed",
          message.error.data,
        ),
      );
    } else if (record(message.result)) {
      request.resolve(message.result);
    } else {
      request.reject(
        new TypeError("MCP response must contain an object result"),
      );
    }
  });

  const request = (method: string, params?: Record<string, unknown>) => {
    if (failure) return Promise.reject(failure);
    const id = ++nextId;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP request timed out: ${method}`));
      }, options.timeoutMs);
      pending.set(id, { resolve, reject, timer });
      void transport
        .send({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })
        .catch((error: unknown) => {
          const entry = pending.get(id);
          if (!entry) return;
          pending.delete(id);
          clearTimeout(entry.timer);
          entry.reject(
            error instanceof Error ? error : new Error(String(error)),
          );
        });
    });
  };

  await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "ct-toolbelts", version: "0.0.0" },
  });
  await transport.send({ jsonrpc: "2.0", method: "notifications/initialized" });

  return {
    async listTools() {
      const tools: ToolDefinition[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const result = await request(
          "tools/list",
          cursor === undefined ? {} : { cursor },
        );
        if (!Array.isArray(result.tools))
          throw new TypeError("MCP tools/list response must contain tools");
        for (const item of result.tools) {
          if (!record(item))
            throw new TypeError("MCP tool definition must be an object");
          tools.push(item as ToolDefinition);
        }
        const next = result.nextCursor;
        if (next === undefined) cursor = undefined;
        else {
          if (typeof next !== "string" || next.length === 0 || seen.has(next)) {
            throw new Error(
              "MCP tools/list repeated or invalid pagination cursor",
            );
          }
          seen.add(next);
          cursor = next;
        }
      } while (cursor !== undefined);
      return tools;
    },
    callTool(name, args) {
      return request("tools/call", { name, arguments: args });
    },
    onToolsChanged(callback) {
      changedListeners.add(callback);
    },
    close() {
      failure ??= new Error("MCP connection closed");
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("MCP connection closed"));
      }
      pending.clear();
      return transport.close();
    },
  };
}
