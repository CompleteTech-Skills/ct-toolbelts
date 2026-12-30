import { spawn } from "node:child_process";
import type { Transport } from "./mcp-client.ts";

export type ServerProgram = {
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
};

const MAX_LINE = 32 * 1024 * 1024;
// A server gets what it needs to run, not everything in this process.
const passedOn = [
  "HOME",
  "LANG",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TERM",
  "TMPDIR",
  "USER",
  "APPDATA",
  "COMSPEC",
  "HOMEDRIVE",
  "HOMEPATH",
  "LOCALAPPDATA",
  "PATHEXT",
  "PROGRAMFILES",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "USERNAME",
  "USERPROFILE",
];

/** Starts an MCP server that the user added, and talks to it line by line. */
export function startServer(
  program: ServerProgram,
  surroundings: Readonly<Record<string, string | undefined>>,
): { transport: Transport; closed: Promise<void> } {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(surroundings))
    if (value !== undefined && passedOn.includes(name.toUpperCase()))
      env[name] = value;
  const child = spawn(program.command, [...program.args], {
    env: { ...env, ...program.env },
    // Its error text goes where this program's own goes: to the agent's log.
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });

  const waiting = new Set<number | string>();
  let receive: ((message: unknown) => void) | undefined;
  let reason = "";
  let markClosed!: () => void;
  const closed = new Promise<void>((resolve) => (markClosed = resolve));

  const stop = (message: string) => {
    if (reason) return;
    reason = message;
    // Calls in progress fail now, instead of waiting for their time limit.
    for (const id of waiting)
      receive?.({ jsonrpc: "2.0", id, error: { code: -32000, message } });
    waiting.clear();
    markClosed();
  };
  child.on("error", () => stop("The server could not be started."));
  child.on("exit", (code) =>
    stop(
      code
        ? `The server stopped with code ${code}. The agent's MCP log may say why.`
        : "The server stopped.",
    ),
  );
  // The exit that follows says more, so a broken pipe alone is not reported.
  child.stdin.on("error", () => {});

  let rest = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (data: string) => {
    rest += data;
    if (rest.length > MAX_LINE) {
      stop("The server sent too much at once.");
      child.kill();
      return;
    }
    let end: number;
    while ((end = rest.indexOf("\n")) !== -1) {
      const line = rest.slice(0, end);
      rest = rest.slice(end + 1);
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        continue; // Some servers print other text before they start.
      }
      const id = (message as { id?: unknown } | null)?.id;
      if (typeof id === "number" || typeof id === "string") waiting.delete(id);
      receive?.(message);
    }
  });

  return {
    closed,
    transport: {
      onMessage(callback) {
        receive = callback;
      },
      async send(message) {
        if (reason) throw new Error(reason);
        const { id, method } = message as { id?: unknown; method?: unknown };
        if (
          method !== undefined &&
          (typeof id === "number" || typeof id === "string")
        )
          waiting.add(id);
        child.stdin.write(`${JSON.stringify(message)}\n`);
      },
      async close() {
        if (reason) return;
        child.stdin.end();
        const force = setTimeout(() => child.kill("SIGKILL"), 2000);
        const ask = setTimeout(() => child.kill(), 500);
        await closed;
        clearTimeout(ask);
        clearTimeout(force);
      },
    },
  };
}
