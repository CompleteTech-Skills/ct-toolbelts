import type { AgentAdapter, RoundEnd } from "./adapter-contract.ts";

export type RoundDisposalContractOptions = {
  adapter: Pick<AgentAdapter, "rounds">;
  endRound?: () => void;
  expectedSessionId?: string;
  detailedDiagnostics?: boolean;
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
type Operation = "subscribe" | "end-round" | "cleanup";
type SessionObservation = {
  consumer: ConsumerName;
  sessionId: string;
};

const controlCharacters = /[\u0000-\u001f\u007f-\u009f]/u;
const controlCharactersGlobal = /[\u0000-\u001f\u007f-\u009f]/gu;
const maxSessionIdLength = 300;
const maxErrorDetailLength = 120;

function formatErrorDetail(error: unknown): string | null {
  let raw: string | null = null;
  if (error instanceof Error && typeof error.message === "string") {
    raw = error.message;
  } else if (typeof error === "string") {
    raw = error;
  }
  if (raw === null) return null;
  const cleaned = raw
    .replace(controlCharactersGlobal, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length === 0) return null;
  return cleaned.length > maxErrorDetailLength
    ? `${cleaned.slice(0, maxErrorDetailLength - 3)}...`
    : cleaned;
}

function formatThrownProblem(
  detailedDiagnostics: boolean,
  defaultMessage: string,
  detailedMessage: string,
  error: unknown,
): string {
  if (!detailedDiagnostics) return defaultMessage;
  const detail = formatErrorDetail(error);
  return detail === null ? detailedMessage : `${detailedMessage}: ${detail}`;
}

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
  observedByPhase: Partial<Record<Phase, SessionObservation>>,
): void {
  if (!event || typeof event !== "object" || !("sessionId" in event)) {
    problems.push(
      `${consumer} listener received an invalid sessionId on ${phase}`,
    );
    return;
  }
  const sessionId: unknown = (event as RoundEnd).sessionId;
  if (!isValidSessionId(sessionId)) {
    problems.push(
      `${consumer} listener received an invalid sessionId on ${phase}`,
    );
    return;
  }
  if (expectedSessionId !== undefined && sessionId !== expectedSessionId) {
    problems.push(
      `${consumer} listener received unexpected sessionId on ${phase}`,
    );
  }
  if (phase === "round-1" || phase === "round-2") {
    const first = observedByPhase[phase];
    if (!first) {
      observedByPhase[phase] = { consumer, sessionId };
    } else if (sessionId !== first.sessionId) {
      problems.push(
        `${consumer} listener disagreed with ${first.consumer} listener on sessionId during ${phase}`,
      );
    }
  }
}

export function checkRoundDisposalContract(
  options: RoundDisposalContractOptions,
): RoundDisposalContractResult {
  const {
    adapter,
    endRound,
    expectedSessionId,
    detailedDiagnostics = false,
  } = options ?? {};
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
  const observedByPhase: Partial<Record<Phase, SessionObservation>> = {};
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
  let operation: Operation = "subscribe";
  let activeConsumer: ConsumerName | null = null;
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
    } catch (error) {
      problems.push(
        formatThrownProblem(
          detailedDiagnostics,
          `${name} unsubscribe threw an error`,
          `${name} unsubscribe threw an error during ${phase}`,
          error,
        ),
      );
    }
    return true;
  };

  try {
    phase = "subscribing";
    operation = "subscribe";
    activeConsumer = "retiring";
    unsubscribeRetiring = (
      rounds.use as (onEnd: (event: RoundEnd) => void) => unknown
    )((event: RoundEnd) => {
      calls.retiring[phase]++;
      if (phase === "subscribing") {
        problems.push("retiring listener was called during subscription");
      }
      recordSessionProblem(
        problems,
        "retiring",
        phase,
        event,
        expectedSessionId,
        observedByPhase,
      );
      if (phase === "round-1" && !retiringSelfUnsubscribed) {
        retiringSelfUnsubscribed = true;
        if (typeof unsubscribeRetiring === "function") {
          retiringCleaned = true;
          try {
            unsubscribeRetiring();
          } catch (error) {
            problems.push(
              formatThrownProblem(
                detailedDiagnostics,
                "retiring unsubscribe threw an error",
                `retiring unsubscribe threw an error during ${phase}`,
                error,
              ),
            );
          }
        }
      }
    });
    if (typeof unsubscribeRetiring !== "function") {
      problems.push(
        "rounds did not return an unsubscribe function for retiring listener",
      );
    }

    phase = "subscribing";
    operation = "subscribe";
    activeConsumer = "continuing";
    unsubscribeContinuing = (
      rounds.use as (onEnd: (event: RoundEnd) => void) => unknown
    )((event: RoundEnd) => {
      calls.continuing[phase]++;
      if (phase === "subscribing") {
        problems.push("continuing listener was called during subscription");
      }
      recordSessionProblem(
        problems,
        "continuing",
        phase,
        event,
        expectedSessionId,
        observedByPhase,
      );
    });
    if (typeof unsubscribeContinuing !== "function") {
      problems.push(
        "rounds did not return an unsubscribe function for continuing listener",
      );
    }

    phase = "round-1";
    operation = "end-round";
    activeConsumer = null;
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
    operation = "subscribe";
    activeConsumer = "replacement";
    unsubscribeReplacement = (
      rounds.use as (onEnd: (event: RoundEnd) => void) => unknown
    )((event: RoundEnd) => {
      calls.replacement[phase]++;
      if (phase === "subscribing") {
        problems.push("replacement listener was called during subscription");
      }
      recordSessionProblem(
        problems,
        "replacement",
        phase,
        event,
        expectedSessionId,
        observedByPhase,
      );
    });
    if (typeof unsubscribeReplacement !== "function") {
      problems.push(
        "rounds did not return an unsubscribe function for replacement listener",
      );
    }

    phase = "round-2";
    operation = "end-round";
    activeConsumer = null;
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
  } catch (error) {
    threw = true;
    const detailedMessage =
      operation === "subscribe" && activeConsumer !== null
        ? `${activeConsumer} subscription threw an error during ${phase}`
        : `endRound threw an error during ${phase}`;
    problems.push(
      formatThrownProblem(
        detailedDiagnostics,
        "rounds threw an error",
        detailedMessage,
        error,
      ),
    );
  } finally {
    phase = "after-cleanup";
    operation = "cleanup";
    activeConsumer = null;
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
    } catch (error) {
      problems.push(
        formatThrownProblem(
          detailedDiagnostics,
          "rounds threw an error during cleanup verification",
          `endRound threw an error during ${phase}`,
          error,
        ),
      );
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
