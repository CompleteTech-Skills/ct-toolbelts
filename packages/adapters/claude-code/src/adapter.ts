import type {
  AgentAdapter,
  ContextReport,
  Pin,
  PinDelivery,
  RoundEnd,
} from "../../src/adapter-contract.ts";

export type ClaudeCodeDeps = {
  sessionId: string;
  openPage(url: string): Promise<"opened" | "link-shown">;
  savePin(pin: Pin): Promise<void>;
  presence?: () => Promise<"present" | "absent" | "unknown">;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePositiveFinite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function parseNonNegativeFinite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

export function createClaudeCodeAdapter(deps: ClaudeCodeDeps): {
  adapter: AgentAdapter;
  receiveStatus(raw: unknown): void;
  receiveHook(raw: unknown): void;
} {
  const { sessionId, openPage, savePin, presence } = deps;
  let context: ContextReport = { totalWindow: null, freeSpace: null };
  const roundListeners = new Set<(event: RoundEnd) => void>();

  function receiveStatus(raw: unknown): void {
    try {
      if (!isRecord(raw)) return;
      if (raw.session_id !== sessionId) return;
      const contextWindow = raw.context_window;
      if (!isRecord(contextWindow)) {
        context = { totalWindow: null, freeSpace: null };
        return;
      }

      const size = parsePositiveFinite(contextWindow.context_window_size);
      const tokens = parseNonNegativeFinite(contextWindow.total_input_tokens);

      context = {
        totalWindow: size,
        freeSpace:
          size !== null && tokens !== null ? Math.max(0, size - tokens) : null,
      };
    } catch {
      // Malformed input changes nothing and never throws.
    }
  }

  function receiveHook(raw: unknown): void {
    try {
      if (!isRecord(raw)) return;
      if (raw.session_id !== sessionId) return;
      if (raw.hook_event_name !== "Stop") return;

      for (const listener of [...roundListeners]) {
        const event: RoundEnd = { sessionId };
        try {
          const result: unknown = listener(event);
          void Promise.resolve(result).catch(() => {});
        } catch {
          // One throwing listener must not stop the others.
        }
      }
    } catch {
      // Malformed input changes nothing and never throws.
    }
  }

  const adapter: AgentAdapter = {
    agent: "claude-code",
    openPicker: {
      supported: true,
      use: async (url: string) => openPage(url),
    },
    contextSize: {
      supported: true,
      use: async () => ({ ...context }),
    },
    rounds: {
      supported: true,
      use: (onEnd: (event: RoundEnd) => void) => {
        roundListeners.add(onEnd);
        return () => {
          roundListeners.delete(onEnd);
        };
      },
    },
    pinning: {
      supported: true,
      use: {
        select: async (): Promise<PinDelivery> => ({ by: "server" }),
        deliver: async (pin: Pin, destination: PinDelivery): Promise<void> => {
          if (pin.agent !== "claude-code") {
            throw new Error("Claude Code can only pin Claude Code belts");
          }
          if (
            typeof destination !== "object" ||
            destination === null ||
            destination.by !== "server"
          ) {
            throw new Error(
              "Claude Code pinning only delivers through the server",
            );
          }
          await savePin({
            belt: pin.belt,
            agent: pin.agent,
            project: pin.project,
          });
        },
      },
    },
    reload: {
      supported: false,
      reason: "The tool list never changes in Tool Belts.",
    },
    presence:
      presence !== undefined
        ? {
            supported: true,
            use: async () => presence(),
          }
        : {
            supported: false,
            reason:
              "Claude Code does not report whether a person is present unless provided.",
          },
  };

  return { adapter, receiveStatus, receiveHook };
}
