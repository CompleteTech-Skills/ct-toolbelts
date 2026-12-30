import type {
  AgentAdapter,
  ContextReport,
  Pin,
  PinDelivery,
  RoundEnd,
} from "./adapter-contract.ts";

type CheckOptions = { endRound?: () => void };

const parts = [
  "openPicker",
  "contextSize",
  "rounds",
  "pinning",
  "reload",
  "presence",
] as const;

function isSupport(
  value: unknown,
): value is
  | { supported: true; use: (...args: never[]) => unknown }
  | { supported: false; reason: string } {
  if (typeof value !== "object" || value === null || !("supported" in value)) {
    return false;
  }
  const support = value as {
    supported?: unknown;
    use?: unknown;
    reason?: unknown;
  };
  return support.supported === true
    ? typeof support.use === "function"
    : support.supported === false && typeof support.reason === "string";
}

function isContextReport(value: unknown): value is ContextReport {
  if (typeof value !== "object" || value === null) return false;
  const report = value as ContextReport;
  return [report.totalWindow, report.freeSpace].every(
    (n) =>
      n === null || (typeof n === "number" && Number.isFinite(n) && n >= 0),
  );
}

function isPinDelivery(value: unknown): value is PinDelivery {
  if (typeof value !== "object" || value === null || !("by" in value)) {
    return false;
  }
  const delivery = value as { by?: unknown; folder?: unknown };
  return (
    delivery.by === "server" ||
    (delivery.by === "agent-folder" && typeof delivery.folder === "string")
  );
}

export async function checkAdapter(
  adapter: AgentAdapter,
  options: CheckOptions = {},
): Promise<string[]> {
  const problems: string[] = [];
  if (!adapter || typeof adapter !== "object") return ["adapter is missing"];
  if (!["claude-code", "codex", "antigravity", "pi"].includes(adapter.agent)) {
    problems.push("agent is missing or invalid");
  }

  for (const part of parts) {
    const support: unknown = adapter[part];
    if (!isSupport(support)) {
      problems.push(`${part} is missing or malformed`);
    } else if (!support.supported && support.reason.trim().length === 0) {
      problems.push(`${part} has an empty unsupported reason`);
    }
  }

  const picker = adapter.openPicker;
  if (isSupport(picker) && picker.supported) {
    try {
      const result = await picker.use("http://127.0.0.1:1/");
      if (result !== "opened" && result !== "link-shown") {
        problems.push("openPicker returned an invalid result");
      }
    } catch {
      problems.push("openPicker threw an error");
    }
  }

  const context = adapter.contextSize;
  if (isSupport(context) && context.supported) {
    try {
      if (!isContextReport(await context.use())) {
        problems.push("contextSize returned invalid values");
      }
    } catch {
      problems.push("contextSize threw an error");
    }
  }

  const rounds = adapter.rounds;
  if (isSupport(rounds) && rounds.supported) {
    if (!options.endRound) {
      problems.push("rounds needs an endRound trigger to be checked");
    } else {
      let calls = 0;
      let unsubscribe: (() => void) | undefined;
      try {
        unsubscribe = rounds.use((_event: RoundEnd) => calls++);
        if (typeof unsubscribe !== "function") {
          problems.push("rounds did not return an unsubscribe function");
        } else {
          options.endRound();
          if (calls !== 1)
            problems.push("round listener was not called exactly once");
          unsubscribe();
          const afterUnsubscribe = calls;
          options.endRound();
          if (calls !== afterUnsubscribe) {
            problems.push("round listener was called after unsubscribing");
          }
        }
      } catch {
        problems.push("rounds threw an error");
      } finally {
        try {
          unsubscribe?.();
        } catch {
          problems.push("round unsubscribe threw an error");
        }
      }
    }
  }

  const pinning = adapter.pinning;
  if (isSupport(pinning) && pinning.supported) {
    const pin: Pin = {
      belt: "adapter-test-belt",
      agent: adapter.agent,
      project: "/adapter-test-project",
    };
    try {
      if (!isPinDelivery(await pinning.use(pin))) {
        problems.push("pinning returned an invalid delivery");
      }
    } catch {
      problems.push("pinning threw an error");
    }
  }

  const reload = adapter.reload;
  if (isSupport(reload) && reload.supported) {
    try {
      const result = await reload.use();
      if (result !== "reloaded" && result !== "new-session-needed") {
        problems.push("reload returned an invalid result");
      }
    } catch {
      problems.push("reload threw an error");
    }
  }

  const presence = adapter.presence;
  if (isSupport(presence) && presence.supported) {
    try {
      const result = await presence.use();
      if (!["present", "absent", "unknown"].includes(result)) {
        problems.push("presence returned an invalid result");
      }
    } catch {
      problems.push("presence threw an error");
    }
  }

  return problems;
}
