import type { Belt } from "../../core/src/belt-reader.ts";
import type { LoadedItem } from "../../server/src/session-state.ts";

export type PartialLoadFailure = {
  readonly label: string;
  readonly status: "failed" | "waiting";
  readonly reason: string;
};

export type PartialLoadServerFailure = PartialLoadFailure & {
  readonly scope: "server";
};

export type PartialLoadToolFailure = PartialLoadFailure & {
  readonly scope: "tool";
  readonly tool: string;
};

export type PartialLoadServerEntry = {
  readonly server: string;
  readonly readyTools: readonly string[];
  readonly failures: readonly (
    PartialLoadServerFailure | PartialLoadToolFailure
  )[];
};

export type PartialLoadServerBreakdown = {
  readonly servers: readonly PartialLoadServerEntry[];
  readonly ambiguousFailures: readonly PartialLoadFailure[];
};

export type PartialLoadServerBreakdownOptions = {
  readonly belt: Belt;
  readonly ready: readonly LoadedItem[];
  readonly failures: readonly PartialLoadFailure[];
};

/** Describe ready tools and preparation failures using the original belt inventory. */
export function partialLoadServerBreakdown(
  options: PartialLoadServerBreakdownOptions,
): PartialLoadServerBreakdown {
  const toolItems = options.belt.items.filter((item) => item.kind === "tool");
  const servers: string[] = [];
  const toolsByServer = new Map<string, Set<string>>();
  for (const item of toolItems) {
    let tools = toolsByServer.get(item.server);
    if (tools === undefined) {
      tools = new Set<string>();
      toolsByServer.set(item.server, tools);
      servers.push(item.server);
    }
    for (const tool of item.tools) tools.add(tool.name);
  }

  const readyByServer = new Map<string, Set<string>>();
  for (const item of options.ready) {
    if (item.kind !== "tool" || !toolsByServer.has(item.server)) continue;
    const ready = readyByServer.get(item.server) ?? new Set<string>();
    ready.add(item.name);
    readyByServer.set(item.server, ready);
  }

  const failuresByServer = new Map<
    string,
    (PartialLoadServerFailure | PartialLoadToolFailure)[]
  >();
  const ambiguousFailures: PartialLoadFailure[] = [];
  const skillNames = new Set(
    options.belt.items
      .filter((item) => item.kind === "skill")
      .map((item) => item.name),
  );

  for (const failure of options.failures) {
    const exactServerMatches = servers.filter(
      (server) => failure.label === server,
    );
    if (exactServerMatches.length === 1 && !skillNames.has(failure.label)) {
      const server = exactServerMatches[0]!;
      const entry: PartialLoadServerFailure = { ...failure, scope: "server" };
      const entries = failuresByServer.get(server) ?? [];
      entries.push(entry);
      failuresByServer.set(server, entries);
      continue;
    }
    if (exactServerMatches.length > 0) {
      ambiguousFailures.push(failure);
      continue;
    }

    const toolMatches: { server: string; tool: string }[] = [];
    for (const [server, tools] of toolsByServer) {
      const prefix = `${server}/`;
      if (!failure.label.startsWith(prefix)) continue;
      const tool = failure.label.slice(prefix.length);
      if (tools.has(tool)) toolMatches.push({ server, tool });
    }
    if (toolMatches.length === 1) {
      const match = toolMatches[0]!;
      const entry: PartialLoadToolFailure = {
        ...failure,
        scope: "tool",
        tool: match.tool,
      };
      const entries = failuresByServer.get(match.server) ?? [];
      entries.push(entry);
      failuresByServer.set(match.server, entries);
    } else {
      ambiguousFailures.push(failure);
    }
  }

  return {
    servers: servers.map((server) => ({
      server,
      readyTools: [...(readyByServer.get(server) ?? [])].filter((tool) =>
        toolsByServer.get(server)!.has(tool),
      ),
      failures: failuresByServer.get(server) ?? [],
    })),
    ambiguousFailures,
  };
}
