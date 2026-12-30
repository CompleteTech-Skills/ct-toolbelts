import type { AgentAdapter, RoundEnd } from "./adapter-contract.ts";

export type RoundDisposalContractOptions = {
  adapter: Pick<AgentAdapter, "rounds">;
  endRound?: () => void;
  expectedSessionId?: string;
};

export type RoundDisposalContractResult =
  | {
      supported: false;
      reason: string;
      problems: string[];
    }
  | {
      supported: true;
      problems: string[];
    };

type Phase = "subscribing" | "round-1" | "round-2" | "after-cleanup";
type ConsumerName = "retiring" | "continuing" | "replacement";

const controlCharacters = /[\u0000-\u001f\u007f-\u009f]/u;
const maxSessionIdLength = 300;

function isValidSessionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maxSessionIdLength &&
    !controlCharacters.test(value)
  );
}

function isSupport(
  value: unknown,
): value is
  { supported: true; use: unknown } | { supported: false; reason: string } {
  if (typeof value !== "object" || value === null || !("supported" in value)) {
    return false;
  }
  const support = value as {
    supported?: unknown;
    use?: unknown;
    reason?: unknown;
  };
  return support.supported === true
    ? support.use !== undefined
    : support.supported === false && typeof support.reason === "string";
}

function recordSessionProblem(
  problems: string[],
  consumer: ConsumerName,
  phase: Phase,
  event: unknown,
  expectedSessionId: string | undefined,
): void {
  if (
    !event ||
    typeof event !== "object" ||
    !("sessionId" in event) ||
    !isValidSessionId((event as RoundEnd).sessionId)
  ) {
    problems.push(
      `${consumer} listener received an invalid sessionId on ${phase}`,
    );
    return;
  }
  const sessionId = (event as RoundEnd).sessionId;
  if (expectedSessionId !== undefined && sessionId !== expectedSessionId) {
    problems.push(
      `${consumer} listener received unexpected sessionId on ${phase}`,
    );
  }
}

export function checkRoundDisposalContract(
  options: RoundDisposalContractOptions,
): RoundDisposalContractResult {
  const { adapter, endRound, expectedSessionId } = options ?? {};
  if (!adapter || typeof adapter !== "object") {
    return {
      supported: false,
      reason: "adapter is missing",
      problems: ["adapter is missing"],
    };
  }

  const rounds: unknown = adapter.rounds;
  if (!isSupport(rounds)) {
    return {
      supported: false,
      reason: "rounds is missing or malformed",
      problems: ["rounds is missing or malformed"],
    };
  }

  if (!rounds.supported) {
    const problems =
      rounds.reason.trim().length === 0
        ? ["rounds has an empty unsupported reason"]
        : [];
    return {
      supported: false,
      reason: rounds.reason,
      problems,
    };
  }

  if (typeof rounds.use !== "function") {
    return {
      supported: true,
      problems: ["rounds is missing or malformed"],
    };
  }

  if (typeof endRound !== "function") {
    return {
      supported: true,
      problems: ["rounds needs an endRound trigger to be checked"],
    };
  }

  if (expectedSessionId !== undefined && !isValidSessionId(expectedSessionId)) {
    return {
      supported: true,
      problems: [
        "expectedSessionId must be a non-empty string without control characters",
      ],
    };
  }

  const problems: string[] = [];
  const calls: Record<ConsumerName, Record<Phase, number>> = {
    retiring: {
      subscribing: 0,
      "round-1": 0,
      "round-2": 0,
      "after-cleanup": 0,
    },
    continuing: {
      subscribing: 0,
      "round-1": 0,
      "round-2": 0,
      "after-cleanup": 0,
    },
    replacement: {
      subscribing: 0,
      "round-1": 0,
      "round-2": 0,
      "after-cleanup": 0,
    },
  };

  let phase: Phase = "subscribing";
  let unsubscribeRetiring: unknown;
  let unsubscribeContinuing: unknown;
  let unsubscribeReplacement: unknown;
  let retiringCleaned = false;
  let continuingCleaned = false;
  let replacementCleaned = false;
  let retiringSelfUnsubscribed = false;
  let threw = false;

  const cleanupConsumer = (
    name: ConsumerName,
    unsubscribe: unknown,
    alreadyCleaned: boolean,
  ): boolean => {
    if (alreadyCleaned) return true;
    if (typeof unsubscribe !== "function") return false;
    try {
      unsubscribe();
    } catch {
      problems.push(`${name} unsubscribe threw an error`);
    }
    return true;
  };

  try {
    unsubscribeRetiring = (
      rounds.use as (onEnd: (event: RoundEnd) => void) => unknown
    )((event: RoundEnd) => {
      calls.retiring[phase]++;
      recordSessionProblem(
        problems,
        "retiring",
        phase,
        event,
        expectedSessionId,
      );
      if (phase === "round-1" && !retiringSelfUnsubscribed) {
        retiringSelfUnsubscribed = true;
        if (typeof unsubscribeRetiring === "function") {
          retiringCleaned = true;
          try {
            unsubscribeRetiring();
          } catch {
            problems.push("retiring unsubscribe threw an error");
          }
        }
      }
    });
    if (calls.retiring.subscribing > 0) {
      problems.push("retiring listener was called during subscription");
    }
    if (typeof unsubscribeRetiring !== "function") {
      problems.push(
        "rounds did not return an unsubscribe function for retiring listener",
      );
    }

    unsubscribeContinuing = (
      rounds.use as (onEnd: (event: RoundEnd) => void) => unknown
    )((event: RoundEnd) => {
      calls.continuing[phase]++;
      recordSessionProblem(
        problems,
        "continuing",
        phase,
        event,
        expectedSessionId,
      );
    });
    if (calls.continuing.subscribing > 0) {
      problems.push("continuing listener was called during subscription");
    }
    if (typeof unsubscribeContinuing !== "function") {
      problems.push(
        "rounds did not return an unsubscribe function for continuing listener",
      );
    }

    phase = "round-1";
    endRound();
    if (calls.retiring["round-1"] !== 1) {
      problems.push(
        `retiring listener was not called exactly once on round-1 (got ${calls.retiring["round-1"]})`,
      );
    }
    if (calls.continuing["round-1"] !== 1) {
      problems.push(
        `continuing listener was not called exactly once on round-1 (got ${calls.continuing["round-1"]})`,
      );
    }

    phase = "subscribing";
    unsubscribeReplacement = (
      rounds.use as (onEnd: (event: RoundEnd) => void) => unknown
    )((event: RoundEnd) => {
      calls.replacement[phase]++;
      recordSessionProblem(
        problems,
        "replacement",
        phase,
        event,
        expectedSessionId,
      );
    });
    if (calls.replacement.subscribing > 0) {
      problems.push("replacement listener was called during subscription");
    }
    if (typeof unsubscribeReplacement !== "function") {
      problems.push(
        "rounds did not return an unsubscribe function for replacement listener",
      );
    }

    phase = "round-2";
    endRound();
    if (calls.retiring["round-2"] !== 0) {
      problems.push(
        `retired listener was called after unsubscribing on round-2 (got ${calls.retiring["round-2"]})`,
      );
    }
    if (calls.continuing["round-2"] !== 1) {
      problems.push(
        `continuing listener was not called exactly once on round-2 (got ${calls.continuing["round-2"]})`,
      );
    }
    if (calls.replacement["round-2"] !== 1) {
      problems.push(
        `replacement listener was not called exactly once on round-2 (got ${calls.replacement["round-2"]})`,
      );
    }
  } catch {
    threw = true;
    problems.push("rounds threw an error");
  } finally {
    phase = "after-cleanup";
    retiringCleaned = cleanupConsumer(
      "retiring",
      unsubscribeRetiring,
      retiringCleaned,
    );
    continuingCleaned = cleanupConsumer(
      "continuing",
      unsubscribeContinuing,
      continuingCleaned,
    );
    replacementCleaned = cleanupConsumer(
      "replacement",
      unsubscribeReplacement,
      replacementCleaned,
    );
  }

  if (!threw) {
    try {
      endRound();
    } catch {
      problems.push("rounds threw an error during cleanup verification");
    }
    for (const consumer of ["retiring", "continuing", "replacement"] as const) {
      if (calls[consumer]["after-cleanup"] !== 0) {
        problems.push(
          `${consumer} listener was called after cleanup (got ${calls[consumer]["after-cleanup"]})`,
        );
      }
    }
  }

  return {
    supported: true,
    problems,
  };
}
