export const HEADLESS_TOOLS = ["load", "unload", "run_tool"] as const;

export function headlessPermissions(): {
  toml: string;
  explanation: string;
  confirmed: false;
} {
  const toml = HEADLESS_TOOLS.map(
    (tool) =>
      `[mcp_servers.ct-toolbelts.tools.${tool}]\napproval_mode = "approve"`,
  ).join("\n\n");

  return {
    toml,
    explanation:
      "`codex exec` refuses these tools because nobody can answer its approval requests. Allowing `run_tool` lets Codex call every belt tool without asking. Tool Belts still asks for each belt tool, and with nobody there an unapproved tool is refused. These lines have not been tested in a live headless run.",
    confirmed: false,
  };
}

export type ServerSighting = "running" | "stopped" | "unknown";

export function serverNotice(
  sighting: ServerSighting,
  threadId: string | null,
): string | null {
  if (sighting === "running") return null;

  if (sighting === "unknown") {
    return "The server state could not be checked.";
  }

  const resumeCommand =
    threadId !== null && /^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/.test(threadId)
      ? `codex resume ${threadId}`
      : "codex resume";

  return `Codex does not start the server again in this session. The loaded belt is saved. Continue with ${resumeCommand}.`;
}
