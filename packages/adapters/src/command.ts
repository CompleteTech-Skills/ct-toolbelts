import type { AgentId } from "./adapter-contract.ts";
import { supportsNode } from "../../core/src/runtime.ts";
import { serve } from "../../server/src/mcp-server.ts";

export type Command =
  | { command: "serve"; agent: AgentId; session: string | null }
  | { command: "import"; from: string; mine: boolean; replace: boolean }
  | { command: "help" }
  | { command: "version" }
  | { command: "error"; message: string };

export const HELP = `Usage: ct-toolbelts serve --agent <agent> [--session <id>]
       ct-toolbelts import <file or https link> [--mine] [--replace]
       ct-toolbelts --help
       ct-toolbelts --version

Agents: claude-code, codex, antigravity, pi
Pi requires --session. Claude Code creates a session when one is not given.
import adds a belt to your library. It loads nothing. Use --mine for a file with
a belt you wrote yourself, which may name servers that only you have.
`;

const agents = new Set<AgentId>(["claude-code", "codex", "antigravity", "pi"]);
const failure = (message: string): Command => ({ command: "error", message });

export function parseCommand(args: readonly string[]): Command {
  if (args.length === 1 && args[0] === "--help") return { command: "help" };
  if (args.length === 1 && args[0] === "--version")
    return { command: "version" };
  if (args[0] === "import") {
    const options = args.slice(1).filter((arg) => arg.startsWith("--"));
    const from = args.slice(1).filter((arg) => !arg.startsWith("--"));
    const unknown = options.find(
      (option) => option !== "--mine" && option !== "--replace",
    );
    if (unknown) return failure(`Unknown argument: ${unknown}`);
    if (from.length !== 1 || !from[0]!.trim())
      return failure("import needs one file or https link.");
    if (options.includes("--mine") && /^https?:\/\//i.test(from[0]!))
      return failure(
        "--mine is for a file, because a link can hold somebody else's belt. Leave --mine out, or save the belt, read it, and import the file.",
      );
    return {
      command: "import",
      from: from[0]!,
      mine: options.includes("--mine"),
      replace: options.includes("--replace"),
    };
  }
  if (args[0] !== "serve")
    return failure("Expected serve, import, --help, or --version.");

  let agent: AgentId | undefined;
  let session: string | null = null;
  let hasSession = false;
  for (let i = 1; i < args.length; i += 1) {
    const option = args[i];
    if (option !== "--agent" && option !== "--session") {
      return failure(`Unknown argument: ${option}`);
    }
    const isAgent = option === "--agent";
    if ((isAgent && agent !== undefined) || (!isAgent && hasSession)) {
      return failure(`Repeated option: ${option}`);
    }
    const value = args[i + 1];
    if (value === undefined || value.startsWith("--")) {
      return failure(`Missing value for ${option}.`);
    }
    i += 1;
    if (isAgent) {
      if (!agents.has(value as AgentId))
        return failure(`Unknown agent: ${value}`);
      agent = value as AgentId;
    } else {
      hasSession = true;
      if (
        value.trim().length === 0 ||
        value.length > 300 ||
        /\p{Cc}/u.test(value)
      ) {
        return failure(
          "Session must be nonblank, contain no control characters, and be at most 300 characters.",
        );
      }
      session = value;
    }
  }

  if (agent === undefined) return failure("Missing required option: --agent.");
  if (agent === "pi" && !hasSession) return failure("Pi requires --session.");
  return { command: "serve", agent, session };
}

export async function runCommand(
  args: readonly string[],
  deps: {
    version: string;
    nodeVersion: string;
    newSessionId(): string;
    input: AsyncIterable<string>;
    output: { write(data: string): unknown };
    errors: { write(data: string): unknown };
    importBelt?(command: {
      from: string;
      mine: boolean;
      replace: boolean;
    }): Promise<number>;
    createHandler(o: {
      agent: AgentId;
      session: string | null;
    }): Promise<{ handle(message: unknown): Promise<object | null> }>;
  },
): Promise<number> {
  const command = parseCommand(args);
  if (command.command === "error") {
    deps.errors.write(`ct-toolbelts: ${command.message}\n`);
    return 2;
  }
  if (command.command === "help") {
    deps.output.write(HELP);
    return 0;
  }
  if (command.command === "version") {
    deps.output.write(`ct-toolbelts ${deps.version}\n`);
    return 0;
  }
  if (!supportsNode(deps.nodeVersion)) {
    deps.errors.write("ct-toolbelts: Node.js 22.19 or later is needed.\n");
    return 1;
  }

  const fail = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    deps.errors.write(
      `ct-toolbelts: ${message.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim()}\n`,
    );
    return 1;
  };
  if (command.command === "import") {
    if (!deps.importBelt) return fail("import is not available here.");
    try {
      return await deps.importBelt(command);
    } catch (error) {
      return fail(error);
    }
  }

  const session =
    command.agent === "claude-code"
      ? (command.session ?? deps.newSessionId())
      : command.session;
  let handler: { handle(message: unknown): Promise<object | null> };
  try {
    handler = await deps.createHandler({ agent: command.agent, session });
  } catch (error) {
    return fail(error);
  }
  await serve(handler, deps.input, deps.output);
  return 0;
}
