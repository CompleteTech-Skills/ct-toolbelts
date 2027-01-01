import {
  decideApproval,
  type ApprovalEvidence,
} from "../../core/src/approval-decisions.ts";
import { checkToolDefinition } from "../../core/src/tool-description-check.ts";
import {
  toolFingerprint,
  type ToolDefinition,
} from "../../core/src/tool-fingerprint.ts";
import { connectMcp, type McpConnection } from "./mcp-client.ts";
import type { ToolServerItem } from "../../core/src/belt-reader.ts";
import { prepareTools, type PreparedForBelt } from "./belt-item-prepare.ts";
import type { Backend } from "./mcp-server.ts";
import { createPassThrough, ToolServerRestartedError } from "./pass-through.ts";
import {
  plainLine,
  waiting,
  type AskPerson,
  type GrantStore,
} from "./skill-backend.ts";
import { startServer, type ServerProgram } from "./stdio-server.ts";

export type ServerEntry =
  | { kind: "program"; program: ServerProgram }
  | { kind: "not-yet"; reason: string };

export type SeenTool =
  | {
      outcome: "allowed" | "ask";
      fingerprint: string;
      about: string;
      readOnlyLabel: boolean;
    }
  | { outcome: "paused" | "missing"; reason: string };

/** What a belt needs from the tools part. Only a changed tool asks here. */
export type ToolParts = {
  /** Looks at the named tools of one of the user's servers. */
  look(
    server: string,
    names: readonly string[],
  ): Promise<ReadonlyMap<string, SeenTool>>;
  grantFor(name: string, fingerprint: string): ApprovalEvidence;
  /** Loads tools with approvals that were given for the whole belt. */
  prepare(
    item: ToolServerItem,
    given: ReadonlyMap<string, ApprovalEvidence>,
  ): Promise<PreparedForBelt>;
};

export type ToolBackendDeps = {
  servers: ReadonlyMap<string, ServerEntry>;
  /** Why the list of servers could not be read, if it could not. */
  problem?: string;
  surroundings: Readonly<Record<string, string | undefined>>;
  ask: AskPerson;
  grants: GrantStore;
  /** The approved fingerprint of each loaded tool, kept for the session. */
  fingerprints: {
    get(name: string): Promise<string | undefined>;
    set(name: string, fingerprint: string): Promise<void>;
  };
  timeoutMs: number;
  /** Maximum time a tool search waits for each user's server. */
  searchTimeoutMs?: number;
};

const MAX_TOOLS = 10;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Reads the "mcpServers" shape that agents use, so an entry can be copied over. */
export function readServers(value: unknown): Map<string, ServerEntry> {
  const servers = new Map<string, ServerEntry>();
  if (value === undefined) return servers;
  const named = record(value) ? value.mcpServers : undefined;
  if (!record(named)) throw new Error('It needs an "mcpServers" object.');
  for (const [name, entry] of Object.entries(named)) {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name))
      throw new Error(`Server name not allowed: ${plainLine(name, 80)}`);
    if (!record(entry)) throw new Error(`${name} is not a valid server.`);
    if (typeof entry.command !== "string" || !entry.command.trim()) {
      if (typeof entry.url !== "string")
        throw new Error(`${name} needs a command.`);
      servers.set(name, {
        kind: "not-yet",
        reason: "servers with a web address are not available yet",
      });
      continue;
    }
    const args = entry.args ?? [];
    const env = entry.env ?? {};
    if (
      !Array.isArray(args) ||
      !args.every((arg) => typeof arg === "string") ||
      !record(env) ||
      !Object.values(env).every((setting) => typeof setting === "string")
    )
      throw new Error(`${name} has arguments or settings that are not text.`);
    servers.set(name, {
      kind: "program",
      program: {
        command: entry.command,
        args,
        env: env as Record<string, string>,
      },
    });
  }
  return servers;
}

/**
 * One connection that starts its server when needed, and again after a stop.
 * A call only goes to a server that was already running: one that is still
 * starting may offer other tools than those that were checked.
 */
export function lastingConnection(
  start: () => Promise<{ connection: McpConnection; closed: Promise<void> }>,
): McpConnection {
  const listeners = new Set<() => void>();
  let current: Promise<McpConnection> | undefined;
  let startedBefore = false;
  let running: Promise<McpConnection> | undefined;
  let finished = false;
  const live = () => {
    if (finished) return Promise.reject(new Error("The session has ended."));
    if (current) return current;
    const starting = start().then(({ connection, closed }) => {
      connection.onToolsChanged(() => listeners.forEach((tell) => tell()));
      void closed.then(() => {
        if (current === starting) current = undefined;
      });
      // A server that came back may offer other tools, so they are checked again.
      if (startedBefore) listeners.forEach((tell) => tell());
      startedBefore = true;
      running = starting;
      return connection;
    });
    current = starting;
    starting.catch(() => {
      if (current === starting) current = undefined;
    });
    return starting;
  };
  return {
    listTools: async () => (await live()).listTools(),
    callTool: async (name, args) => {
      // Another call may have started it again already, so "current" alone is
      // not enough.
      const restarting =
        startedBefore && (current === undefined || current !== running);
      const connection = await live();
      if (restarting) throw new ToolServerRestartedError();
      return connection.callTool(name, args);
    },
    onToolsChanged: (callback) => void listeners.add(callback),
    async close() {
      finished = true;
      const open = await current?.catch(() => undefined);
      await open?.close();
    },
  };
}

const words = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter((word) => word.length > 2)
      .map((word) => word.replace(/s$/, "")),
  );

export function createToolBackend(deps: ToolBackendDeps): {
  owns(name: string): boolean;
  search(query: string): Promise<{ lines: string[]; missed: string[] }>;
  load: Backend["load"];
  runTool: Backend["runTool"];
  parts: ToolParts;
  close(): Promise<void>;
} {
  const connections = new Map<string, McpConnection>();
  const outcome = new Map<string, { waiting: boolean; message: string }>();
  const ready = new Map<string, string>();

  const connect = (server: string): McpConnection => {
    const entry = deps.servers.get(server);
    if (!entry) throw new Error(`${server} is not one of the user's servers.`);
    if (entry.kind === "not-yet")
      throw new Error(`${server}: ${entry.reason}.`);
    let connection = connections.get(server);
    if (!connection) {
      connection = lastingConnection(async () => {
        const { transport, closed } = startServer(
          entry.program,
          deps.surroundings,
        );
        try {
          return {
            closed,
            connection: await connectMcp(transport, {
              timeoutMs: deps.timeoutMs,
            }),
          };
        } catch (error) {
          await transport.close();
          throw error;
        }
      });
      connections.set(server, connection);
    }
    return connection;
  };

  /**
   * Tools that are being prepared for a belt, with what the person allowed for
   * them so far. It is saved when the belt loads, and forgotten otherwise.
   */
  const forBelt = new Map<string, ApprovalEvidence | undefined>();

  const grantFor = (name: string, fingerprint: string): ApprovalEvidence => ({
    valid: true,
    scope: "skill",
    scopeId: `tool:${name}`,
    setting: "one-time",
    operations: ["load"],
    itemId: `tool:${name}`,
    approvedVersion: fingerprint,
  });

  async function judge(name: string, tool: ToolDefinition) {
    const id = `tool:${name}`;
    const fingerprint = await toolFingerprint(tool);
    const check = checkToolDefinition(tool);
    const decide = (evidence: ApprovalEvidence | undefined) =>
      decideApproval({
        operation: "load",
        scope: "skill",
        scopeId: id,
        itemId: id,
        currentVersion: fingerprint,
        isNewItem: evidence === undefined,
        setting: evidence?.setting ?? "one-time",
        // No connected scanner can read a tool definition, whatever the user
        // chose. So every tool counts as unscanned, and each exact version asks.
        scan: check.evidence === "failed" ? "failed" : "disabled",
        ...(evidence ? { evidence } : {}),
      });
    const saved = forBelt.get(name) ?? (await deps.grants.find("skill", id));
    return {
      fingerprint,
      decide,
      saved,
      decision: decide(saved),
      readOnlyLabel:
        record(tool.annotations) && tool.annotations.readOnlyHint === true,
      // Only our own names for what was found: the rest can quote the server.
      why: `its description did not pass the check. It found: ${[
        ...new Set(
          check.findings
            .filter((f) => f.severity === "high" || f.severity === "critical")
            .map((f) => f.rule),
        ),
      ].join(", ")}.`,
    };
  }

  async function review(
    server: string,
    tool: ToolDefinition,
  ): Promise<"load" | "warn" | "hold"> {
    const name = `${server}/${String(tool.name)}`;
    const seen = await judge(name, tool);
    const { fingerprint, saved, decide } = seen;
    let { decision } = seen;
    if (decision.outcome === "paused") {
      outcome.set(name, {
        waiting: false,
        message: `${name} is paused and was not loaded, because ${seen.why} Tell the user.`,
      });
      return "hold";
    }
    if (decision.outcome === "approval-required") {
      const answer = await deps.ask({
        kind: "tool",
        message: `${saved ? "This tool changed since you approved it. " : ""}Let the agent use the tool ${String(tool.name)} from your server ${server}? This tool was not scanned. The agent can run it without asking again until its definition changes. A matching definition fingerprint cannot show whether the server changed what the tool does. The server describes it as: "${plainLine(String(tool.description ?? "no description"), 300)}"${seen.readOnlyLabel ? " The server says it only reads, which Tool Belts cannot check." : ""}`,
      });
      if (answer !== "this-version") {
        outcome.set(
          name,
          answer === "no"
            ? { waiting: false, message: `The user did not allow ${name}.` }
            : { waiting: true, message: `${name} was not loaded. ${waiting}` },
        );
        return "hold";
      }
      const grant = grantFor(name, fingerprint);
      decision = decide(grant);
      if (decision.outcome === "allowed") {
        if (forBelt.has(name)) forBelt.set(name, grant);
        else await deps.grants.save(grant, `Tool ${name}`);
      }
    }
    if (decision.outcome === "allowed") {
      return "load";
    }
    if (decision.outcome === "soft-warning") {
      return "warn";
    }
    outcome.set(name, {
      waiting: false,
      message: `${name} was not loaded. ${decision.reason}`,
    });
    return "hold";
  }

  const passThrough = createPassThrough({
    connect: async (server) => connect(server),
    review,
    // A tool only gets this far after the person approved it by name.
    approve: async () => true,
  });

  const split = (name: string) => {
    const at = name.indexOf("/");
    if (at <= 0) return { server: "", tool: name };
    return { server: name.slice(0, at), tool: name.slice(at + 1) };
  };

  async function bring(name: string, fingerprint: string) {
    const { server, tool } = split(name);
    outcome.delete(name);
    forBelt.delete(name);
    const result = await passThrough.load(server, [
      { name: tool, fingerprint },
    ]);
    if (result.items.length) ready.set(name, fingerprint);
    else ready.delete(name);
    return result.items[0];
  }

  const parts: ToolParts = {
    async look(server, names) {
      const seen = new Map<string, SeenTool>();
      let offered: ToolDefinition[] = [];
      let reason = `your server ${server} does not have it`;
      try {
        offered = await connect(server).listTools();
      } catch (error) {
        reason = deps.servers.has(server)
          ? plainLine(error instanceof Error ? error.message : "no answer", 200)
          : `you have no server named ${server}`;
      }
      for (const name of names) {
        const tool = offered.find((entry) => entry.name === name);
        if (!tool) {
          seen.set(name, { outcome: "missing", reason });
          continue;
        }
        const { fingerprint, decision, why, readOnlyLabel } = await judge(
          `${server}/${name}`,
          tool,
        );
        seen.set(
          name,
          decision.outcome === "allowed" ||
            decision.outcome === "approval-required"
            ? {
                outcome: decision.outcome === "allowed" ? "allowed" : "ask",
                fingerprint,
                about: plainLine(
                  String(tool.description ?? "no description"),
                  300,
                ),
                readOnlyLabel,
              }
            : {
                outcome: "paused",
                reason: decision.outcome === "paused" ? why : decision.reason,
              },
        );
      }
      return seen;
    },
    grantFor,
    async prepare(item, given) {
      const names = item.tools.map(({ name }) => `${item.server}/${name}`);
      for (const name of names) {
        outcome.delete(name);
        forBelt.set(name, given.get(`tool:${name}`));
      }
      const result = await prepareTools(item, {
        load: async (server, tools) => {
          const loaded = await passThrough.load(server, tools);
          for (const tool of loaded.items)
            ready.set(
              tool.name,
              tools.find(({ name }) => `${server}/${name}` === tool.name)!
                .fingerprint,
            );
          return loaded;
        },
        unload(name) {
          passThrough.unload(name);
          ready.delete(name);
        },
        isLoaded: (name) => ready.has(name),
        listLoaded: () => [...ready.keys()],
      });
      const usable = new Set(
        result.ready.map((tool) => `${item.server}/${tool.name}`),
      );
      for (const name of names) if (!usable.has(name)) forBelt.delete(name);
      return {
        ...result,
        ready: result.ready.map((tool) => ({
          ...tool,
          shown: `${tool.shown} (Not scanned.)`,
        })),
        failed: result.failed.map((failure) => {
          const why = outcome.get(failure.label);
          return why
            ? {
                ...failure,
                status: why.waiting ? "waiting" : "failed",
                reason: why.message,
              }
            : failure;
        }),
        async release() {
          for (const name of names) forBelt.delete(name);
          await result.release();
        },
        async keep(name) {
          const grant = forBelt.get(name);
          if (grant) await deps.grants.save(grant, `Tool ${name}`);
          forBelt.delete(name);
          await deps.fingerprints.set(name, ready.get(name)!);
        },
      };
    },
  };

  return {
    parts,

    owns(name) {
      const at = name.indexOf("/");
      if (at <= 0) return false;
      const { server, tool } = split(name);
      return deps.servers.has(server) && tool !== "" && !tool.includes("/");
    },

    async search(query) {
      const wanted = words(query);
      const missed: string[] = deps.problem ? [deps.problem] : [];
      const matches: { score: number; line: string }[] = [];
      await Promise.all(
        [...deps.servers.keys()].map(async (server) => {
          let tools: ToolDefinition[];
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            tools = await Promise.race([
              connect(server).listTools(),
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => reject(new Error("search timed out")),
                  deps.searchTimeoutMs ?? 3_000,
                );
              }),
            ]);
          } catch (error) {
            missed.push(
              `${server}: ${plainLine(error instanceof Error ? error.message : "not available", 120)}`,
            );
            return;
          } finally {
            if (timer) clearTimeout(timer);
          }
          for (const tool of tools) {
            if (
              typeof tool.name !== "string" ||
              !/^[A-Za-z0-9_.-]{1,128}$/.test(tool.name)
            )
              continue;
            const about = String(tool.description ?? "");
            const check = checkToolDefinition(tool);
            const own = words(
              `${server} ${tool.name.replace(/[_.-]/g, " ")} ${about}`,
            );
            const score = [...wanted].filter((word) => own.has(word)).length;
            if (score > 0)
              matches.push({
                score,
                line:
                  check.evidence === "failed"
                    ? `tool ${server}/${tool.name}: paused: its description did not pass the check`
                    : `tool ${server}/${tool.name}: ${plainLine(about, 160)} (Not scanned.)`,
              });
          }
        }),
      );
      matches.sort((a, b) => b.score - a.score || (a.line < b.line ? -1 : 1));
      const lines = matches.slice(0, MAX_TOOLS).map(({ line }) => line);
      if (lines.length)
        lines.unshift(
          "To load an unpaused tool, use the name before the colon.",
        );
      return { lines, missed: missed.sort() };
    },

    async load(name) {
      const { server, tool } = split(name);
      const definition = (await connect(server).listTools()).find(
        (entry) => entry.name === tool,
      );
      if (!definition)
        return {
          status: "refused",
          message: `${server} has no tool named ${plainLine(tool, 128)}.`,
        };
      const fingerprint = await toolFingerprint(definition);
      const item = await bring(name, fingerprint);
      if (!item) {
        const why = outcome.get(name);
        return {
          status: why?.waiting ? "waiting" : "refused",
          message: why?.message ?? `${name} was not loaded.`,
        };
      }
      await deps.fingerprints.set(name, fingerprint);
      return {
        status: "loaded",
        items: [
          {
            kind: "tool",
            server,
            name: tool,
            shown: `${item.shown} (Not scanned.)`,
          },
        ],
      };
    },

    async runTool(server, tool, args) {
      const name = `${server}/${tool}`;
      const approved = await deps.fingerprints.get(name);
      if (!approved) throw new Error(`${name} has to be loaded again first.`);
      if (ready.get(name) !== approved && !(await bring(name, approved)))
        throw new Error(
          outcome.get(name)?.message ?? `${name} is no longer available.`,
        );
      const result = await passThrough.run(name, args);
      if (!Array.isArray(result.content)) return { ...result, content: [] };
      return result as Awaited<ReturnType<Backend["runTool"]>>;
    },

    async close() {
      await Promise.all(
        [...connections.values()].map((connection) =>
          connection.close().catch(() => undefined),
        ),
      );
    },
  };
}

/** Puts the user's own tools beside the skills, behind the same six tools. */
export function withTools(
  skills: Backend,
  tools: ReturnType<typeof createToolBackend>,
): Backend {
  return {
    ...skills,
    async search(args) {
      if (args.type === "skill" || args.type === "belt")
        return skills.search(args);
      const [own, skillsResult] = await Promise.all([
        tools.search(String(args.query)),
        args.type === "tool" ? Promise.resolve(undefined) : skills.search(args),
      ]);
      const notes = own.missed.length
        ? [`Servers not searched: ${own.missed.join("; ")}`]
        : [];
      if (args.type === "tool")
        return [
          ...(own.lines.length
            ? own.lines
            : ["No tool found. Tools come from the servers the user added."]),
          ...notes,
        ].join("\n");
      return [...own.lines, ...notes, skillsResult].join("\n");
    },
    load: (name) => (tools.owns(name) ? tools.load(name) : skills.load(name)),
    runTool: tools.runTool,
  };
}
