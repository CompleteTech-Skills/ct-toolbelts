import { toolFingerprint } from "../../core/src/tool-fingerprint.ts";
import type { ToolDefinition } from "../../core/src/tool-fingerprint.ts";
import type { McpConnection } from "./mcp-client.ts";

export type ServerRef = {
  name: string;
  origin: "agent" | "address";
  url?: string;
};
export type Review = (
  server: string,
  tool: ToolDefinition,
  expectedFingerprint: string,
) => Promise<"load" | "warn" | "hold">;
export type Approve = (
  server: string,
  tool: ToolDefinition,
  args: Record<string, unknown>,
) => Promise<boolean>;

export class ToolServerRestartedError extends Error {
  constructor() {
    super("Tool server restarted; review its tools before calling again.");
    this.name = "ToolServerRestartedError";
  }
}

export function serversFromConfig(
  agent: "claude-code" | "codex" | "antigravity" | "pi",
  parsed: unknown,
): ServerRef[] {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    return [];
  const root = parsed as Record<string, unknown>;
  const field = agent === "codex" ? "mcp_servers" : "mcpServers";
  const servers = root[field];
  if (servers === null || typeof servers !== "object" || Array.isArray(servers))
    return [];
  return Object.keys(servers).map((name) => ({ name, origin: "agent" }));
}

export function serverFromAddress(name: string, address: string): ServerRef {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new TypeError("Server address must be a valid HTTPS URL");
  }
  if (url.protocol !== "https:")
    throw new TypeError("Server address must use HTTPS");
  if (url.username || url.password)
    throw new TypeError("Server address must not contain credentials");
  return { name, origin: "address", url: url.href };
}

type NamedTool = { name: string; fingerprint: string };
type LoadedTool = {
  server: string;
  tool: ToolDefinition;
  expectedFingerprint: string;
};

function displayTool(tool: ToolDefinition, warning = false): string {
  const schema = tool.inputSchema;
  const properties =
    schema !== null && typeof schema === "object" && !Array.isArray(schema)
      ? (schema as Record<string, unknown>).properties
      : undefined;
  const required =
    schema !== null && typeof schema === "object" && !Array.isArray(schema)
      ? (schema as Record<string, unknown>).required
      : undefined;
  const requiredNames = new Set(
    Array.isArray(required)
      ? required.filter((name): name is string => typeof name === "string")
      : [],
  );
  const inputs =
    properties !== null &&
    typeof properties === "object" &&
    !Array.isArray(properties)
      ? Object.entries(properties as Record<string, unknown>).map(
          ([name, property]) => {
            const type =
              property !== null &&
              typeof property === "object" &&
              !Array.isArray(property)
                ? (property as Record<string, unknown>).type
                : undefined;
            return `${name}: ${typeof type === "string" ? type : "unknown"}${requiredNames.has(name) ? " (required)" : ""}`;
          },
        )
      : [];
  const description =
    typeof tool.description === "string"
      ? tool.description.replace(/\s+/g, " ").trim().split("\n", 1)[0]
      : "";
  return `${warning ? "Warning: " : ""}${String(tool.name)}(${inputs.join(", ")})${description ? ` — ${description}` : ""}`;
}

export function createPassThrough(deps: {
  connect(server: string): Promise<McpConnection>;
  review: Review;
  approve: Approve;
}) {
  const connections = new Map<string, Promise<McpConnection>>();
  const loaded = new Map<string, LoadedTool>();
  const held = new Set<string>();
  const reloadRequired = new Set<string>();
  const dirty = new Set<string>();
  const refreshes = new Map<string, Promise<void>>();
  const generations = new Map<string, number>();
  const revisions = new Map<string, number>();

  const invalidate = (key: string) => {
    const generation = (generations.get(key) ?? 0) + 1;
    generations.set(key, generation);
    return generation;
  };

  const connectionFor = (server: string) => {
    let connection = connections.get(server);
    if (!connection) {
      connection = Promise.resolve()
        .then(() => deps.connect(server))
        .then((connected) => {
          connected.onToolsChanged(() => {
            dirty.add(server);
            revisions.set(server, (revisions.get(server) ?? 0) + 1);
          });
          return connected;
        })
        .catch((error: unknown) => {
          connections.delete(server);
          throw error;
        });
      connections.set(server, connection);
    }
    return connection;
  };

  async function refresh(server: string): Promise<void> {
    while (true) {
      let active = refreshes.get(server);
      if (!active) {
        if (!dirty.has(server)) return;
        dirty.delete(server);
        active = (async () => {
          try {
            const connection = await connectionFor(server);
            const tools = await connection.listTools();
            const byName = new Map(
              tools
                .filter((tool) => typeof tool.name === "string")
                .map((tool) => [tool.name as string, tool]),
            );
            for (const [key, entry] of loaded) {
              if (entry.server !== server) continue;
              const current = byName.get(entry.tool.name as string);
              if (!current) {
                if (loaded.get(key) === entry) loaded.delete(key);
                continue;
              }
              const decision = await deps.review(
                server,
                current,
                entry.expectedFingerprint,
              );
              if (loaded.get(key) !== entry) continue;
              if (decision === "hold") {
                loaded.delete(key);
                held.add(key);
              } else if (decision === "warn") {
                loaded.delete(key);
                reloadRequired.add(key);
              } else {
                loaded.set(key, { ...entry, tool: current });
              }
            }
          } catch (error) {
            dirty.add(server);
            throw error;
          }
        })();
        refreshes.set(server, active);
      }
      try {
        await active;
      } finally {
        if (refreshes.get(server) === active) refreshes.delete(server);
      }
    }
  }

  return {
    async load(server: string, namedTools: NamedTool[]) {
      const tokens = namedTools.map((requested) => {
        const key = `${server}/${requested.name}`;
        const token = invalidate(key);
        loaded.delete(key);
        held.delete(key);
        reloadRequired.delete(key);
        return token;
      });
      const connection = await connectionFor(server);
      await refresh(server);
      const revision = revisions.get(server) ?? 0;
      const definitions = await connection.listTools();
      const byName = new Map(
        definitions
          .filter((tool) => typeof tool.name === "string")
          .map((tool) => [tool.name as string, tool]),
      );
      const items: { kind: "tool"; name: string; shown: string }[] = [];
      const missing: string[] = [];
      const newlyHeld: string[] = [];
      const reviewed: {
        key: string;
        tool: ToolDefinition;
        fingerprint: string;
      }[] = [];
      const ensureCurrent = () => {
        if (
          namedTools.some(
            (requested, index) =>
              generations.get(`${server}/${requested.name}`) !== tokens[index],
          ) ||
          (revisions.get(server) ?? 0) !== revision
        )
          throw new Error("Tool load was superseded");
      };
      for (const requested of namedTools) {
        const tool = byName.get(requested.name);
        const key = `${server}/${requested.name}`;
        ensureCurrent();
        if (!tool) {
          missing.push(requested.name);
          continue;
        }
        const decision = await deps.review(server, tool, requested.fingerprint);
        ensureCurrent();
        if (decision === "hold") {
          newlyHeld.push(requested.name);
          continue;
        }
        reviewed.push({ key, tool, fingerprint: requested.fingerprint });
        items.push({
          kind: "tool",
          name: key,
          shown: displayTool(tool, decision === "warn"),
        });
      }
      ensureCurrent();
      for (const name of newlyHeld) held.add(`${server}/${name}`);
      for (const { key, tool, fingerprint } of reviewed)
        loaded.set(key, { server, tool, expectedFingerprint: fingerprint });
      return { items, missing, held: newlyHeld };
    },
    unload(name: string) {
      invalidate(name);
      loaded.delete(name);
      held.delete(name);
      reloadRequired.delete(name);
    },
    async run(name: string, args: Record<string, unknown>) {
      while (true) {
        const entry = loaded.get(name);
        if (!entry)
          throw new Error(
            held.has(name)
              ? "Tool is held"
              : reloadRequired.has(name)
                ? "Tool requires reload to display warning"
                : "Tool is not loaded",
          );
        await refresh(entry.server);
        const current = loaded.get(name);
        if (!current)
          throw new Error(
            held.has(name)
              ? "Tool is held"
              : reloadRequired.has(name)
                ? "Tool requires reload to display warning"
                : "Tool is not loaded",
          );
        const connection = await connectionFor(current.server);
        const revision = revisions.get(current.server) ?? 0;
        const definitions = await connection.listTools();
        const latest = definitions.find(
          (tool) => tool.name === current.tool.name,
        );
        if (!latest) {
          if (loaded.get(name) === current) loaded.delete(name);
          throw new Error("Tool is not loaded");
        }
        if (
          (await toolFingerprint(latest)) !==
          (await toolFingerprint(current.tool))
        ) {
          const decision = await deps.review(
            current.server,
            latest,
            current.expectedFingerprint,
          );
          if (loaded.get(name) !== current) continue;
          if (decision === "hold") {
            loaded.delete(name);
            held.add(name);
            throw new Error("Tool is held");
          }
          if (decision === "warn") {
            loaded.delete(name);
            reloadRequired.add(name);
            throw new Error("Tool requires reload to display warning");
          }
          loaded.set(name, { ...current, tool: latest });
          continue;
        }
        if (
          loaded.get(name) !== current ||
          dirty.has(current.server) ||
          refreshes.has(current.server) ||
          (revisions.get(current.server) ?? 0) !== revision
        )
          continue;
        if ((await deps.approve(current.server, current.tool, args)) !== true)
          throw new Error("Tool call requires approval");
        if (
          loaded.get(name) !== current ||
          dirty.has(current.server) ||
          refreshes.has(current.server)
        )
          continue;
        try {
          return await connection.callTool(current.tool.name as string, args);
        } catch (error) {
          if (error instanceof ToolServerRestartedError) continue;
          throw error;
        }
      }
    },
  };
}
