export type AgentId = "claude-code" | "codex" | "antigravity" | "pi";

export type Support<T> =
  { supported: true; use: T } | { supported: false; reason: string };

export type ContextReport = {
  totalWindow: number | null;
  freeSpace: number | null;
};

export type RoundEnd = { sessionId: string };

export type Pin = {
  belt: string;
  agent: AgentId;
  project: string | null;
};

export type PinDelivery =
  { by: "server" } | { by: "agent-folder"; folder: string };

export type AgentAdapter = {
  agent: AgentId;
  openPicker: Support<(url: string) => Promise<"opened" | "link-shown">>;
  contextSize: Support<() => Promise<ContextReport>>;
  rounds: Support<(onEnd: (event: RoundEnd) => void) => () => void>;
  pinning: Support<(pin: Pin) => Promise<PinDelivery>>;
  reload: Support<() => Promise<"reloaded" | "new-session-needed">>;
  presence: Support<() => Promise<"present" | "absent" | "unknown">>;
};

export type UnavailablePin = { by: "unavailable"; reason: string };

export async function personIsPresent(adapter: AgentAdapter): Promise<boolean> {
  if (!adapter.presence.supported) return false;
  try {
    return (await adapter.presence.use()) === "present";
  } catch {
    return false;
  }
}

export async function readContext(
  adapter: AgentAdapter,
): Promise<ContextReport> {
  if (!adapter.contextSize.supported) {
    return { totalWindow: null, freeSpace: null };
  }
  const report = await adapter.contextSize.use();
  for (const [key, value] of Object.entries(report)) {
    if (value !== null && (!Number.isFinite(value) || value < 0)) {
      throw new RangeError(
        `${key} must be a finite non-negative number or null`,
      );
    }
  }
  return report;
}

export async function pinBelt(
  adapter: AgentAdapter,
  pin: Pin,
): Promise<PinDelivery | UnavailablePin> {
  if (pin.agent !== adapter.agent) {
    return { by: "unavailable", reason: "agent-mismatch" };
  }
  if (!adapter.pinning.supported) {
    return { by: "unavailable", reason: adapter.pinning.reason };
  }
  const delivery = await adapter.pinning.use(pin);
  if (
    delivery.by === "agent-folder" &&
    /(?:^|[\\/])\.agents[\\/]skills(?:[\\/]|$)/.test(delivery.folder)
  ) {
    return { by: "unavailable", reason: "shared-agent-folder" };
  }
  return delivery;
}
