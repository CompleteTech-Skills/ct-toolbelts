export function headlessSetupGuidance(): {
  explanation: string;
  confirmed: false;
} {
  return {
    explanation:
      "Do not approve `run_tool` for headless use yet. That lets Codex call every belt tool without asking, and Tool Belts does not yet check each belt tool's approval. Per-tool approval is planned but not implemented. These setup instructions have not been tested in a live headless run.",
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
