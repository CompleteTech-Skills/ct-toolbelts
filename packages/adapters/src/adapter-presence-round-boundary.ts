import { personIsPresent } from "./adapter-contract.ts";
import type { AgentAdapter, RoundEnd } from "./adapter-contract.ts";

export type PresenceRoundBoundaryResult = {
  problems: string[];
  unsupported: string[];
};

export type PresenceRoundBoundaryOptions = {
  deliverRound: (event: RoundEnd) => void | Promise<void>;
  settlePresence: () => void;
  expectedPresence: boolean;
  sessionId?: string;
};

/** Checks that a pending presence query does not interfere with round listeners. */
export async function checkAdapterPresenceRoundBoundary(
  adapter: Pick<AgentAdapter, "presence" | "rounds">,
  options: PresenceRoundBoundaryOptions,
): Promise<PresenceRoundBoundaryResult> {
  const problems: string[] = [];
  const unsupported: string[] = [];
  const presence = adapter.presence;
  const rounds = adapter.rounds;

  if (!presence || typeof presence !== "object") {
    problems.push("presence is missing or malformed");
  } else if (!presence.supported) {
    if (typeof presence.reason !== "string" || !presence.reason.trim())
      problems.push("presence has an empty unsupported reason");
    else unsupported.push(`presence unsupported (${presence.reason})`);
  } else if (typeof presence.use !== "function") {
    problems.push("presence is missing or malformed");
  }

  if (!rounds || typeof rounds !== "object") {
    problems.push("rounds is missing or malformed");
  } else if (!rounds.supported) {
    if (typeof rounds.reason !== "string" || !rounds.reason.trim())
      problems.push("rounds has an empty unsupported reason");
    else unsupported.push(`rounds unsupported (${rounds.reason})`);
  } else if (typeof rounds.use !== "function") {
    problems.push("rounds is missing or malformed");
  }

  if (!presence?.supported) return { problems, unsupported };

  let query: Promise<boolean>;
  try {
    query = personIsPresent(adapter as AgentAdapter);
  } catch {
    problems.push("presence query threw an error");
    return { problems, unsupported };
  }

  if (rounds?.supported) {
    const expectedSessions =
      options.sessionId !== undefined
        ? [options.sessionId, options.sessionId]
        : ["presence-round-1", "presence-round-2"];
    const received: string[] = [];
    let afterDispose = 0;
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = rounds.use((event) => {
        if (disposed) {
          afterDispose++;
          return;
        }
        if (!event || typeof event.sessionId !== "string") {
          problems.push("round listener received an invalid event");
          return;
        }
        received.push(event.sessionId);
      });
      if (typeof unsubscribe !== "function") {
        problems.push("rounds did not return an unsubscribe function");
      } else {
        await options.deliverRound({ sessionId: expectedSessions[0]! });
        await options.deliverRound({ sessionId: expectedSessions[1]! });
        if (
          received.length !== 2 ||
          received[0] !== expectedSessions[0] ||
          received[1] !== expectedSessions[1]
        ) {
          problems.push(
            "round listener did not receive each expected session exactly once",
          );
        }
        disposed = true;
        unsubscribe();
        unsubscribe = undefined;
        await options.deliverRound({
          sessionId:
            options.sessionId !== undefined
              ? options.sessionId
              : "presence-round-after-dispose",
        });
        if (afterDispose !== 0)
          problems.push("round listener was called after unsubscribing");
      }
    } catch {
      problems.push("presence round-boundary check threw an error");
    } finally {
      if (unsubscribe) {
        try {
          unsubscribe();
        } catch {
          problems.push("round unsubscribe threw an error");
        }
      }
    }
  }

  try {
    options.settlePresence();
    if ((await query) !== options.expectedPresence)
      problems.push("presence returned an unexpected result");
  } catch {
    problems.push("presence query did not settle as expected");
  }
  return { problems, unsupported };
}
