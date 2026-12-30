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
  pinning: Support<{
    // Selection is side-effect-free; only deliver may write the pin.
    select: (pin: Pin) => Promise<PinDelivery>;
    deliver: (pin: Pin, destination: PinDelivery) => Promise<void>;
  }>;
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
  // Selection must not write. No folder is established as exclusive by this
  // contract yet, so every folder destination is rejected before delivery.
  const delivery: unknown = await adapter.pinning.use.select(pin);
  if (
    typeof delivery !== "object" ||
    delivery === null ||
    !("by" in delivery) ||
    delivery.by !== "server"
  ) {
    return { by: "unavailable", reason: "unverified-destination" };
  }
  const destination: PinDelivery = { by: "server" };
  await adapter.pinning.use.deliver(pin, destination);
  return destination;
}
