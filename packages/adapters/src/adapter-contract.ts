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
  const snapshot = { ...report };
  for (const key of ["totalWindow", "freeSpace"] as const) {
    const value = snapshot[key];
    if (value !== null && (!Number.isFinite(value) || value < 0)) {
      throw new RangeError(
        `${key} must be a finite non-negative number or null`,
      );
    }
  }
  return snapshot;
}

export async function pinBelt(
  adapter: AgentAdapter,
  pin: Pin,
): Promise<PinDelivery | UnavailablePin> {
  const original: Pin = {
    belt: pin.belt,
    agent: pin.agent,
    project: pin.project,
  };
  if (original.agent !== adapter.agent) {
    return { by: "unavailable", reason: "agent-mismatch" };
  }
  const initialPinning = adapter.pinning;
  if (!initialPinning.supported) {
    return { by: "unavailable", reason: initialPinning.reason };
  }
  const initialImplementation = initialPinning.use;
  const select = initialImplementation.select;
  const deliver = initialImplementation.deliver;
  // Selection must not write. No folder is established as exclusive by this
  // contract yet, so every folder destination is rejected before delivery.
  const selectionPin = { ...original };
  const delivery: unknown = await select.call(
    initialImplementation,
    selectionPin,
  );
  if (
    selectionPin.agent !== original.agent ||
    selectionPin.belt !== original.belt ||
    selectionPin.project !== original.project
  ) {
    return { by: "unavailable", reason: "pin-changed" };
  }
  if (
    typeof delivery !== "object" ||
    delivery === null ||
    !("by" in delivery) ||
    delivery.by !== "server"
  ) {
    return { by: "unavailable", reason: "unverified-destination" };
  }
  if (adapter.agent !== original.agent) {
    return { by: "unavailable", reason: "agent-mismatch" };
  }
  const currentPinning = adapter.pinning;
  if (!currentPinning.supported) {
    return { by: "unavailable", reason: currentPinning.reason };
  }
  const currentImplementation = currentPinning.use;
  if (
    currentImplementation !== initialImplementation ||
    currentImplementation.select !== select ||
    currentImplementation.deliver !== deliver
  ) {
    return { by: "unavailable", reason: "pinning-changed" };
  }
  const destination: PinDelivery = { by: "server" };
  await deliver.call(
    currentImplementation,
    { ...original },
    { ...destination },
  );
  return destination;
}
