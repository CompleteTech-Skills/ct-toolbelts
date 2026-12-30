import type {
  AgentAdapter,
  ContextReport,
  Pin,
  PinDelivery,
  RoundEnd,
} from "../../src/adapter-contract.ts";

export type AntigravityDeps = {
  surface: "app" | "terminal";
  conversationId: string;
  openPage(url: string): Promise<"opened" | "link-shown">;
  savePin(pin: Pin): Promise<void>;
  rounds?: (onEnd: (event: RoundEnd) => void) => () => void;
  presence?: () => Promise<"present" | "absent" | "unknown">;
};

export function createAntigravityAdapter(deps: AntigravityDeps): {
  adapter: AgentAdapter;
  receiveStatusLine(raw: unknown, conversationId: string): void;
} {
  let totalWindow: number | null = null;

  const adapter: AgentAdapter = {
    agent: "antigravity",
    openPicker: {
      supported: true,
      use: (url: string) => deps.openPage(url),
    },
    contextSize:
      deps.surface === "terminal"
        ? {
            supported: true,
            use: async (): Promise<ContextReport> => ({
              totalWindow,
              // Research could not confirm which status line token field
              // measures the current window. Never derive free space from
              // the percentages.
              freeSpace: null,
            }),
          }
        : {
            supported: false,
            reason:
              "Antigravity App does not share the context window size; please enter the size.",
          },
    rounds: deps.rounds
      ? {
          supported: true,
          use: deps.rounds,
        }
      : {
          supported: false,
          reason:
            "Round end notifications are not provided for this Antigravity adapter.",
        },
    pinning: {
      supported: true,
      use: {
        select: async (): Promise<PinDelivery> => ({ by: "server" }),
        deliver: async (pin: Pin, destination: PinDelivery): Promise<void> => {
          if (
            typeof destination !== "object" ||
            destination === null ||
            destination.by !== "server"
          ) {
            throw new Error(
              "Antigravity pins may only be delivered to the server.",
            );
          }
          // Never write .agents/skills because Codex reads it too.
          await deps.savePin({
            belt: pin.belt,
            agent: pin.agent,
            project: pin.project,
          });
        },
      },
    },
    reload: {
      supported: false,
      reason: "The Antigravity tool list never changes.",
    },
    presence: deps.presence
      ? {
          supported: true,
          use: deps.presence,
        }
      : {
          supported: false,
          reason:
            "Presence detection is not provided for this Antigravity adapter.",
        },
  };

  function receiveStatusLine(raw: unknown, conversationId: string): void {
    if (conversationId !== deps.conversationId) return;
    try {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        totalWindow = null;
        return;
      }
      const cw = (raw as { context_window?: unknown }).context_window;
      if (typeof cw !== "object" || cw === null || Array.isArray(cw)) {
        totalWindow = null;
        return;
      }
      const size = (cw as { context_window_size?: unknown })
        .context_window_size;
      if (typeof size === "number" && Number.isFinite(size) && size > 0) {
        totalWindow = size;
      } else {
        totalWindow = null;
      }
    } catch {
      // Malformed status line input clears the cached size and never throws
      // or exposes account data.
      totalWindow = null;
    }
  }

  return { adapter, receiveStatusLine };
}
