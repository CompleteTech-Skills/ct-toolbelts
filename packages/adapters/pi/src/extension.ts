import type {
  AgentAdapter,
  Pin,
  RoundEnd,
} from "../../src/adapter-contract.ts";

export type PiContext = {
  mode: string;
  sessionId: string;
  getContextUsage():
    { contextWindow?: number; tokens?: number | null } | undefined;
};

export type PiHost = {
  registerServer(
    name: string,
    config: { command: string; args: string[]; exposure: "direct" },
  ): void;
  unregisterServer(name: string): void;
};

export function startPiSession(o: {
  host: PiHost;
  context: PiContext;
  server: { command: string; args: readonly string[] };
  showPicker(): Promise<void>;
  savePin(pin: Pin): Promise<void>;
  presence?: () => Promise<"present" | "absent" | "unknown">;
}): { adapter: AgentAdapter; settled(): void; stop(): void } {
  const sessionId = o.context.sessionId;
  if (!sessionId.trim() || /[\u0000-\u001f\u007f]/u.test(sessionId)) {
    throw new TypeError(
      "Pi session id must be non-blank and contain no controls",
    );
  }

  const serverName = "ct-toolbelts";
  const listeners = new Set<(event: RoundEnd) => void>();
  let stopped = false;
  o.host.registerServer(serverName, {
    command: o.server.command,
    args: [...o.server.args, "--session", sessionId],
    exposure: "direct",
  });

  const adapter: AgentAdapter = {
    agent: "pi",
    openPicker:
      o.context.mode === "tui"
        ? {
            supported: true,
            use: async (_address) => {
              await o.showPicker();
              return "opened";
            },
          }
        : { supported: false, reason: "Pi keyboard screen requires TUI mode" },
    contextSize: {
      supported: true,
      use: async () => {
        const usage = o.context.getContextUsage();
        if (!usage) return { totalWindow: null, freeSpace: null };
        const totalWindow = usage.contextWindow ?? null;
        const tokens = usage.tokens ?? null;
        return {
          totalWindow,
          freeSpace:
            totalWindow !== null && tokens !== null
              ? Math.max(0, totalWindow - tokens)
              : null,
        };
      },
    },
    rounds: {
      supported: true,
      use: (onEnd) => {
        if (stopped) return () => {};
        listeners.add(onEnd);
        let subscribed = true;
        return () => {
          if (!subscribed) return;
          subscribed = false;
          listeners.delete(onEnd);
        };
      },
    },
    pinning: {
      supported: true,
      use: {
        select: async (_pin) => ({ by: "server" }),
        deliver: async (pin, _destination) => {
          await o.savePin({ ...pin });
        },
      },
    },
    reload: {
      supported: false,
      reason: "Reload restarts the server and skills arrive as text",
    },
    presence: o.presence
      ? { supported: true, use: o.presence }
      : {
          supported: false,
          reason: "Pi does not report whether a person is present",
        },
  };

  return {
    adapter,
    settled() {
      if (stopped) return;
      for (const listener of [...listeners]) {
        try {
          const result: unknown = listener({ sessionId });
          void Promise.resolve(result).catch(() => {});
        } catch {
          // One throwing listener must not stop the others.
        }
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      listeners.clear();
      o.host.unregisterServer(serverName);
    },
  };
}
