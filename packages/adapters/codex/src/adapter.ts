import type {
  AgentAdapter,
  Pin,
  RoundEnd,
} from "../../src/adapter-contract.ts";

export type CodexDeps = {
  threadId: string;
  openPage(url: string): Promise<"opened" | "link-shown">;
  savePin(pin: Pin): Promise<void>;
  manualWindow(): Promise<number | null>;
  rounds?: (onEnd: (event: RoundEnd) => void) => () => void;
  presence?: () => Promise<"present" | "absent" | "unknown">;
};

const unsupported = (reason: string) => ({ supported: false as const, reason });

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function positive(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

export function createCodexAdapter(deps: CodexDeps): {
  adapter: AgentAdapter;
  receiveUsage(raw: unknown): void;
  receiveStatusLine(meta: unknown): void;
} {
  let reportedWindow: number | null = null;
  let latestTokens: number | null = null;

  const receiveUsage = (raw: unknown): void => {
    try {
      const event = record(raw);
      if (
        !event ||
        event.kind !== "sampling" ||
        event.session !== deps.threadId ||
        event.thread !== deps.threadId
      ) {
        return;
      }
      const usage = record(event.usage);
      const count = usage ? tokenCount(usage.total_tokens) : null;
      if (count !== null) latestTokens = count;
    } catch {
      // Hook input is external and can be malformed.
    }
  };

  const receiveStatusLine = (meta: unknown): void => {
    try {
      const root = record(meta);
      const state = root?.["com.openai/codex-statusline-state"];
      const thread = record(record(state)?.thread);
      const usage = record(thread?.usage);
      const context = record(usage?.context);
      if (!context) return;
      const size = positive(context.context_window_size);
      const count = tokenCount(context.used_tokens);
      if (size !== null) reportedWindow = size;
      if (count !== null) latestTokens = count;
    } catch {
      // Status line metadata is external and can be malformed.
    }
  };

  const adapter: AgentAdapter = {
    agent: "codex",
    openPicker: {
      supported: true,
      use: (url) => deps.openPage(url),
    },
    contextSize: {
      supported: true,
      use: async () => {
        let windowSize = reportedWindow;
        if (windowSize === null) {
          let manualSize: number | null;
          try {
            manualSize = positive(await deps.manualWindow());
          } catch {
            manualSize = null;
          }
          windowSize = reportedWindow ?? manualSize;
        }
        return {
          totalWindow: windowSize,
          freeSpace:
            windowSize !== null && latestTokens !== null
              ? Math.max(0, windowSize - latestTokens)
              : null,
        };
      },
    },
    rounds: deps.rounds
      ? { supported: true, use: deps.rounds }
      : unsupported("Codex round events are not available"),
    pinning: {
      supported: true,
      use: {
        select: async () => ({ by: "server" }),
        deliver: async (pin, destination) => {
          if (!destination || destination.by !== "server") {
            throw new Error("Codex pins can only be delivered to the server");
          }
          await deps.savePin(pin);
        },
      },
    },
    reload: {
      supported: true,
      use: async () => "new-session-needed",
    },
    presence: deps.presence
      ? { supported: true, use: deps.presence }
      : unsupported("Codex presence is not available"),
  };

  return { adapter, receiveUsage, receiveStatusLine };
}
