import type { AgentAdapter, AgentId, RoundEnd } from "./adapter-contract.ts";

export type RoundDispatchSession = {
  readonly label: string;
  readonly sessionId: string;
  readonly adapter: Pick<AgentAdapter, "agent" | "rounds">;
  /** Deliver the round-end event only to this session's adapter instance. */
  readonly deliverRound: (event: RoundEnd) => void | Promise<void>;
};

export type RoundListenersDuringDispatchOptions = {
  readonly primary: RoundDispatchSession;
  readonly secondary: RoundDispatchSession;
  /** Number of self-disposal and replacement cycles to run (default: 3). */
  readonly replacements?: number;
};

export type RoundListenersDuringDispatchResult =
  | {
      readonly supported: false;
      readonly reason: string;
      readonly problems: string[];
      readonly unsupported: string[];
    }
  | {
      readonly supported: true;
      readonly problems: string[];
      readonly unsupported: string[];
      readonly replacementsCompleted: number;
    };

type Phase =
  | "subscribing"
  | "replace-round"
  | "steady-round"
  | "secondary-round"
  | "after-primary-teardown"
  | "secondary-after-primary-teardown"
  | "after-secondary-teardown";

type SubscriptionEntry = {
  readonly name: string;
  unsubscribe: unknown;
  cleaned: boolean;
};

const validAgents = new Set<string>([
  "claude-code",
  "codex",
  "antigravity",
  "pi",
]);
const controlCharacters = /[\u0000-\u001f\u007f-\u009f]/u;
const maxSessionIdLength = 300;
const defaultReplacements = 3;

function isValidIdentifier(value: unknown): value is string {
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

function isValidAgent(value: unknown): value is AgentId {
  return typeof value === "string" && validAgents.has(value);
}

/**
 * Checks round-end subscriptions that dispose themselves and register a
 * replacement from inside a round callback.
 *
 * The check does not assume callback ordering or whether a newly registered
 * replacement receives the dispatch in which it was registered.
 */
export async function checkRoundListenersDuringDispatch(
  options: RoundListenersDuringDispatchOptions,
): Promise<RoundListenersDuringDispatchResult> {
  const problems: string[] = [];
  const unsupported: string[] = [];

  if (!options || typeof options !== "object") {
    return {
      supported: false,
      reason: "options are missing",
      problems: ["options are missing"],
      unsupported,
    };
  }

  const {
    primary,
    secondary,
    replacements = defaultReplacements,
  } = options as Partial<RoundListenersDuringDispatchOptions>;

  if (!primary || typeof primary !== "object") {
    return {
      supported: false,
      reason: "primary session is missing",
      problems: ["primary session is missing"],
      unsupported,
    };
  }

  if (!primary.adapter || typeof primary.adapter !== "object") {
    return {
      supported: false,
      reason: "primary adapter is missing",
      problems: ["primary adapter is missing"],
      unsupported,
    };
  }

  const primaryRounds: unknown = primary.adapter.rounds;
  if (!isSupport(primaryRounds)) {
    return {
      supported: false,
      reason: "primary rounds is missing or malformed",
      problems: ["primary rounds is missing or malformed"],
      unsupported,
    };
  }

  let secondaryRoundsUse:
    ((onEnd: (event: RoundEnd) => void) => unknown) | null = null;
  if (!secondary || typeof secondary !== "object") {
    problems.push("secondary session is missing");
  } else if (!secondary.adapter || typeof secondary.adapter !== "object") {
    problems.push("secondary adapter is missing");
  } else {
    const secondaryRounds: unknown = secondary.adapter.rounds;
    if (!isSupport(secondaryRounds)) {
      problems.push("secondary rounds is missing or malformed");
    } else if (!secondaryRounds.supported) {
      if (secondaryRounds.reason.trim().length === 0) {
        problems.push("secondary rounds has an empty unsupported reason");
      } else {
        unsupported.push(
          `${secondary.label || "secondary"}: rounds unsupported (${secondaryRounds.reason})`,
        );
      }
    } else if (typeof secondaryRounds.use !== "function") {
      problems.push("secondary rounds is missing or malformed");
    } else {
      secondaryRoundsUse = secondaryRounds.use as (
        onEnd: (event: RoundEnd) => void,
      ) => unknown;
    }
  }

  if (!primaryRounds.supported) {
    if (primaryRounds.reason.trim().length === 0) {
      problems.push("primary rounds has an empty unsupported reason");
    } else {
      unsupported.unshift(
        `${primary.label || "primary"}: rounds unsupported (${primaryRounds.reason})`,
      );
    }
    return {
      supported: false,
      reason: primaryRounds.reason,
      problems,
      unsupported,
    };
  }

  if (typeof primaryRounds.use !== "function") {
    return {
      supported: true,
      problems: [...problems, "primary rounds is missing or malformed"],
      unsupported,
      replacementsCompleted: 0,
    };
  }

  const primaryRoundsUse = primaryRounds.use as (
    onEnd: (event: RoundEnd) => void,
  ) => unknown;

  if (!isValidIdentifier(primary.label)) {
    problems.push(
      "primary label must be a non-empty string without control characters",
    );
  }
  if (!isValidIdentifier(primary.sessionId)) {
    problems.push(
      "primary sessionId must be a non-empty string without control characters",
    );
  }
  if (typeof primary.deliverRound !== "function") {
    problems.push("primary deliverRound must be a function");
  }
  if (!isValidAgent(primary.adapter.agent)) {
    problems.push("primary agent is missing or invalid");
  }

  if (secondary && typeof secondary === "object") {
    if (!isValidIdentifier(secondary.label)) {
      problems.push(
        "secondary label must be a non-empty string without control characters",
      );
    } else if (secondary.label === primary.label) {
      problems.push("primary and secondary sessions need distinct labels");
    }
    if (!isValidIdentifier(secondary.sessionId)) {
      problems.push(
        "secondary sessionId must be a non-empty string without control characters",
      );
    } else if (secondary.sessionId === primary.sessionId) {
      problems.push("primary and secondary sessions need distinct sessionIds");
    }
    if (secondary.adapter && typeof secondary.adapter === "object") {
      if (!isValidAgent(secondary.adapter.agent)) {
        problems.push("secondary agent is missing or invalid");
      } else if (
        isValidAgent(primary.adapter.agent) &&
        secondary.adapter.agent !== primary.adapter.agent
      ) {
        problems.push("primary and secondary sessions use different agents");
      }
    }
    if (
      secondaryRoundsUse !== null &&
      typeof secondary.deliverRound !== "function"
    ) {
      problems.push("secondary deliverRound must be a function");
    }
  }

  if (!Number.isSafeInteger(replacements) || replacements < 1) {
    problems.push("replacements must be a positive safe integer");
  }

  if (problems.length > 0) {
    return {
      supported: true,
      problems,
      unsupported,
      replacementsCompleted: 0,
    };
  }

  const primaryEntries: SubscriptionEntry[] = [];
  const generationEntries = new Map<number, SubscriptionEntry>();
  const disposedGenerations = new Set<number>();
  let continuingEntry: SubscriptionEntry | null = null;
  let secondaryEntry: SubscriptionEntry | null = null;

  let phase: Phase = "subscribing";
  let currentRound = 0;
  let currentGeneration = 0;
  let activeGenerationAtStart = 0;
  let replacedThisRound = false;
  let replacementsCompleted = 0;
  let fatalError = false;
  let inSubscribeCall = false;

  const roundCalls = new Map<string, number>();
  const bump = (name: string): void => {
    roundCalls.set(name, (roundCalls.get(name) ?? 0) + 1);
  };
  const callsFor = (name: string): number => roundCalls.get(name) ?? 0;

  const validateEvent = (
    name: string,
    event: unknown,
    expectedSessionId: string,
    context: string,
  ): void => {
    if (
      !event ||
      typeof event !== "object" ||
      !("sessionId" in event) ||
      !isValidIdentifier((event as RoundEnd).sessionId)
    ) {
      problems.push(
        `${name} listener received an invalid sessionId ${context}`,
      );
      return;
    }
    if ((event as RoundEnd).sessionId !== expectedSessionId) {
      problems.push(
        `${name} listener received unexpected sessionId ${(event as RoundEnd).sessionId} ${context}`,
      );
    }
  };

  const disposeEntry = (entry: SubscriptionEntry | null): void => {
    if (!entry || entry.cleaned) return;
    if (typeof entry.unsubscribe !== "function") return;
    entry.cleaned = true;
    try {
      entry.unsubscribe();
    } catch {
      problems.push(`${entry.name} unsubscribe threw an error`);
    }
  };

  const recordPrimaryEvent = (name: string, event: unknown): void => {
    bump(name);
    if (inSubscribeCall) {
      problems.push(`${name} listener was called during subscription`);
    }
    if (
      phase === "secondary-round" ||
      phase === "secondary-after-primary-teardown"
    ) {
      problems.push(
        `${name} listener was called on secondary session dispatch`,
      );
    } else if (
      phase === "after-primary-teardown" ||
      phase === "after-secondary-teardown"
    ) {
      problems.push(`${name} listener was called after teardown`);
    } else {
      const context =
        phase === "replace-round"
          ? `on replacement round ${currentRound}`
          : `on ${phase}`;
      validateEvent(name, event, primary.sessionId, context);
    }
  };

  const subscribeGeneration = (generation: number): SubscriptionEntry => {
    const name = `replacement-${generation}`;
    const entry: SubscriptionEntry = {
      name,
      unsubscribe: undefined,
      cleaned: false,
    };
    generationEntries.set(generation, entry);
    primaryEntries.push(entry);

    const prevInSubscribe = inSubscribeCall;
    inSubscribeCall = true;
    try {
      entry.unsubscribe = primaryRoundsUse((event: RoundEnd) => {
        recordPrimaryEvent(name, event);

        if (disposedGenerations.has(generation)) {
          problems.push(`${name} listener was called after disposal`);
          return;
        }

        if (
          phase === "replace-round" &&
          generation === activeGenerationAtStart &&
          !replacedThisRound &&
          generation < replacements
        ) {
          replacedThisRound = true;
          disposedGenerations.add(generation);
          disposeEntry(entry);
          currentGeneration = generation + 1;
          subscribeGeneration(currentGeneration);
          replacementsCompleted++;
        }
      });
    } finally {
      inSubscribeCall = prevInSubscribe;
    }

    if (typeof entry.unsubscribe !== "function") {
      problems.push(
        `rounds did not return an unsubscribe function for ${name}`,
      );
    }
    return entry;
  };

  try {
    phase = "subscribing";
    // Subscribe the swapping listener before the continuing listener so
    // in-place array removal bugs that skip the next listener are detected.
    subscribeGeneration(0);

    continuingEntry = {
      name: "continuing",
      unsubscribe: undefined,
      cleaned: false,
    };
    primaryEntries.push(continuingEntry);
    inSubscribeCall = true;
    try {
      continuingEntry.unsubscribe = primaryRoundsUse((event: RoundEnd) => {
        recordPrimaryEvent("continuing", event);
      });
    } finally {
      inSubscribeCall = false;
    }
    if (typeof continuingEntry.unsubscribe !== "function") {
      problems.push(
        "rounds did not return an unsubscribe function for continuing",
      );
    }

    if (secondary && secondaryRoundsUse !== null) {
      const activeSecondary = secondary;
      secondaryEntry = {
        name: "secondary",
        unsubscribe: undefined,
        cleaned: false,
      };
      inSubscribeCall = true;
      try {
        secondaryEntry.unsubscribe = secondaryRoundsUse((event: RoundEnd) => {
          bump("secondary");
          if (inSubscribeCall) {
            problems.push("secondary listener was called during subscription");
          }
          if (phase === "after-secondary-teardown") {
            problems.push("secondary listener was called after teardown");
          } else if (
            phase === "replace-round" ||
            phase === "steady-round" ||
            phase === "after-primary-teardown"
          ) {
            problems.push(
              "secondary listener was called on primary session dispatch",
            );
          } else {
            validateEvent(
              "secondary",
              event,
              activeSecondary.sessionId,
              `on ${phase}`,
            );
          }
        });
      } finally {
        inSubscribeCall = false;
      }
      if (typeof secondaryEntry.unsubscribe !== "function") {
        problems.push(
          "rounds did not return an unsubscribe function for secondary",
        );
      }
    }

    for (let round = 1; round <= replacements; round++) {
      phase = "replace-round";
      currentRound = round;
      activeGenerationAtStart = currentGeneration;
      replacedThisRound = false;
      roundCalls.clear();

      await primary.deliverRound({ sessionId: primary.sessionId });

      const activeName = `replacement-${activeGenerationAtStart}`;
      if (callsFor(activeName) !== 1) {
        problems.push(
          `${activeName} listener was not called exactly once on replacement round ${round} (got ${callsFor(activeName)})`,
        );
      }
      if (callsFor("continuing") !== 1) {
        problems.push(
          `continuing listener was not called exactly once on replacement round ${round} (got ${callsFor("continuing")})`,
        );
      }
      for (const disposed of disposedGenerations) {
        if (disposed === activeGenerationAtStart) continue;
        const disposedName = `replacement-${disposed}`;
        if (callsFor(disposedName) !== 0) {
          problems.push(
            `${disposedName} listener was called on replacement round ${round} after disposal (got ${callsFor(disposedName)})`,
          );
        }
      }
      if (replacedThisRound) {
        // Whether the newly registered replacement sees the current dispatch
        // is intentionally unspecified: allow 0 or 1 call, reject duplicates.
        const nextName = `replacement-${currentGeneration}`;
        if (callsFor(nextName) > 1) {
          problems.push(
            `${nextName} listener was called more than once during its registration dispatch on round ${round} (got ${callsFor(nextName)})`,
          );
        }
      }
      if (secondaryEntry !== null && callsFor("secondary") !== 0) {
        problems.push(
          `secondary listener was called on primary replacement round ${round} (got ${callsFor("secondary")})`,
        );
      }
    }

    phase = "steady-round";
    roundCalls.clear();
    await primary.deliverRound({ sessionId: primary.sessionId });

    const latestName = `replacement-${currentGeneration}`;
    if (callsFor(latestName) !== 1) {
      problems.push(
        `${latestName} listener was not called exactly once on steady round (got ${callsFor(latestName)})`,
      );
    }
    if (callsFor("continuing") !== 1) {
      problems.push(
        `continuing listener was not called exactly once on steady round (got ${callsFor("continuing")})`,
      );
    }
    for (const disposed of disposedGenerations) {
      const disposedName = `replacement-${disposed}`;
      if (callsFor(disposedName) !== 0) {
        problems.push(
          `${disposedName} listener was called on steady round after disposal (got ${callsFor(disposedName)})`,
        );
      }
    }
    if (secondaryEntry !== null && callsFor("secondary") !== 0) {
      problems.push(
        `secondary listener was called on primary steady round (got ${callsFor("secondary")})`,
      );
    }

    if (secondary && secondaryEntry !== null) {
      phase = "secondary-round";
      roundCalls.clear();
      await secondary.deliverRound({ sessionId: secondary.sessionId });
      if (callsFor("secondary") !== 1) {
        problems.push(
          `secondary listener was not called exactly once on secondary round (got ${callsFor("secondary")})`,
        );
      }
      for (const entry of primaryEntries) {
        if (callsFor(entry.name) !== 0) {
          problems.push(
            `${entry.name} listener was called on secondary round (got ${callsFor(entry.name)})`,
          );
        }
      }
    }
  } catch {
    fatalError = true;
    problems.push("round listener dispatch check threw an error");
  } finally {
    phase = "after-primary-teardown";
    for (const entry of primaryEntries) {
      disposeEntry(entry);
    }
  }

  if (!fatalError) {
    try {
      roundCalls.clear();
      await primary.deliverRound({ sessionId: primary.sessionId });
      for (const entry of primaryEntries) {
        if (callsFor(entry.name) !== 0) {
          problems.push(
            `${entry.name} listener fired after primary teardown (got ${callsFor(entry.name)})`,
          );
        }
      }
      if (secondaryEntry !== null && callsFor("secondary") !== 0) {
        problems.push(
          `secondary listener was called after primary teardown on primary dispatch (got ${callsFor("secondary")})`,
        );
      }

      if (secondary && secondaryEntry !== null) {
        phase = "secondary-after-primary-teardown";
        roundCalls.clear();
        await secondary.deliverRound({ sessionId: secondary.sessionId });
        if (callsFor("secondary") !== 1) {
          problems.push(
            `secondary listener was not called exactly once after primary teardown (got ${callsFor("secondary")})`,
          );
        }
        for (const entry of primaryEntries) {
          if (callsFor(entry.name) !== 0) {
            problems.push(
              `${entry.name} listener fired on secondary dispatch after primary teardown (got ${callsFor(entry.name)})`,
            );
          }
        }
      }
    } catch {
      fatalError = true;
      problems.push("round listener teardown verification threw an error");
    }
  }

  phase = "after-secondary-teardown";
  disposeEntry(secondaryEntry);

  if (!fatalError && secondary && secondaryEntry !== null) {
    try {
      roundCalls.clear();
      await secondary.deliverRound({ sessionId: secondary.sessionId });
      if (callsFor("secondary") !== 0) {
        problems.push(
          `secondary listener fired after secondary teardown (got ${callsFor("secondary")})`,
        );
      }
    } catch {
      problems.push("secondary teardown verification threw an error");
    }
  }

  return {
    supported: true,
    problems,
    unsupported,
    replacementsCompleted,
  };
}
