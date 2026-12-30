import type { AgentAdapter, RoundEnd } from "./adapter-contract.ts";

export type RoundReloadOverlapOutcome =
  "reloaded" | "new-session-needed" | "rejected";

export type RoundReloadOverlapOptions = {
  emitRound: (sessionId: string) => void;
  reloadGate: {
    resolve: (outcome: "reloaded" | "new-session-needed") => void;
    reject: (error: Error) => void;
  };
  beforeSessionId: string;
  afterSessionId: string;
  outcome: RoundReloadOverlapOutcome;
};

export type RoundReloadOverlapResult = {
  problems: string[];
  skips: string[];
};

/** Checks round delivery on both sides of a pending reload and always unsubscribes. */
export async function checkRoundReloadOverlap(
  adapter: AgentAdapter,
  options: RoundReloadOverlapOptions,
): Promise<RoundReloadOverlapResult> {
  const problems: string[] = [];
  const skips: string[] = [];
  if (!adapter.rounds.supported) {
    skips.push(`rounds skipped: ${adapter.rounds.reason}`);
  }
  if (!adapter.reload.supported) {
    skips.push(`reload skipped: ${adapter.reload.reason}`);
  }
  if (!adapter.rounds.supported || !adapter.reload.supported) {
    return { problems, skips };
  }

  if (
    !options.beforeSessionId.trim() ||
    !options.afterSessionId.trim() ||
    options.beforeSessionId === options.afterSessionId
  ) {
    return {
      problems: ["round/reload scenario needs distinct non-empty session IDs"],
      skips,
    };
  }

  const received: RoundEnd[] = [];
  let unsubscribe: (() => void) | undefined;
  let cleaned = false;
  try {
    unsubscribe = adapter.rounds.use((event) => received.push(event));
    const reload = adapter.reload.use();
    void reload.catch(() => {});
    options.emitRound(options.beforeSessionId);
    if (
      received.length !== 1 ||
      received[0]?.sessionId !== options.beforeSessionId
    ) {
      problems.push(
        "round listener received incorrect ends before reload settled",
      );
    }

    if (options.outcome === "rejected") {
      options.reloadGate.reject(new Error("synthetic reload rejection"));
    } else {
      options.reloadGate.resolve(options.outcome);
    }
    try {
      await reload;
    } catch {
      // A rejected reload still ends the overlap window and must not leak listeners.
    }

    options.emitRound(options.afterSessionId);
    if (
      received.length !== 2 ||
      received[1]?.sessionId !== options.afterSessionId
    ) {
      problems.push(
        "round listener received incorrect ends after reload settled",
      );
    }
  } catch {
    problems.push("round/reload overlap scenario threw an error");
  } finally {
    if (typeof unsubscribe === "function") {
      try {
        cleaned = true;
        unsubscribe();
      } catch {
        problems.push("round listener cleanup threw an error");
      }
    }
    if (!cleaned) problems.push("round listener could not be removed");
  }

  return { problems, skips };
}
