import { personIsPresent, readContext } from "./adapter-contract.ts";
import type {
  AgentAdapter,
  AgentId,
  ContextReport,
  Support,
} from "./adapter-contract.ts";

export type ContextPresenceOrder = "context-first" | "presence-first";

export type PresenceAnswer = "present" | "absent" | "unknown";

export type ContextPresenceAdapter = Pick<
  AgentAdapter,
  "agent" | "contextSize" | "presence"
>;

export type ControlledPromise<T> = {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
  readonly reject: (reason?: unknown) => void;
  readonly isSettled: () => boolean;
};

export type ExpectedContextOutcome =
  | {
      readonly status: "fulfilled";
      readonly report: ContextReport;
    }
  | {
      readonly status: "rejected";
      readonly errorType?: "any" | "range";
    };

export type ContextOutcome =
  | {
      readonly status: "fulfilled";
      readonly report: ContextReport;
    }
  | {
      readonly status: "rejected";
      readonly error: unknown;
    };

export type RecoveryCheck = {
  /** Optional hook run before post-overlap recovery reads. */
  readonly prepare?: () => void | Promise<void>;
  /** Expected context measurement after recovery. */
  readonly expectedContext?: ContextReport;
  /** Expected presence boolean after recovery. */
  readonly expectedPresence?: boolean;
};

export type ContextPresenceOverlapOptions = {
  readonly order: ContextPresenceOrder;
  readonly expectedContext?: ExpectedContextOutcome;
  readonly expectedPresence: boolean;
  /** Completes the held fake contextSize callback when supported. */
  readonly completeContext?: () => void | Promise<void>;
  /** Completes the held fake presence callback when supported. */
  readonly completePresence?: () => void | Promise<void>;
  /** Optional follow-up check for a new measurement and preserved presence after recovery. */
  readonly recovery?: RecoveryCheck;
};

export type ContextPresenceOverlapResult = {
  readonly problems: string[];
  readonly unsupported: string[];
  readonly order: ContextPresenceOrder;
  readonly overlapped: boolean;
  readonly completionOrder: readonly ("context" | "presence")[];
  readonly contextResult: ContextOutcome | null;
  readonly presenceResult: boolean | null;
  readonly recoveryContext: ContextOutcome | null;
  readonly recoveryPresence: boolean | null;
};

export type ContextPresenceSessionFixture = {
  readonly label: string;
  readonly adapter: ContextPresenceAdapter;
  readonly expectedContext?: ExpectedContextOutcome;
  readonly expectedPresence: boolean;
  readonly completeContext?: () => void | Promise<void>;
  readonly completePresence?: () => void | Promise<void>;
  readonly recovery?: RecoveryCheck;
};

export type PairedContextPresenceOverlapOptions = {
  readonly leftOrder: ContextPresenceOrder;
  readonly rightOrder: ContextPresenceOrder;
  /** Require opposite expected presence answers across the two sessions (default true). */
  readonly requireOppositePresence?: boolean;
  /** Require distinct expected context reports when both sessions fulfill (default true). */
  readonly requireDistinctContext?: boolean;
};

export type PairedContextPresenceOverlapResult = {
  readonly problems: string[];
  readonly unsupported: string[];
  readonly bothSessionsInFlight: boolean;
  readonly left: ContextPresenceOverlapResult;
  readonly right: ContextPresenceOverlapResult;
};

const NOT_CHECKED_REASON = "not checked by context-presence overlap kit";
const NULL_CONTEXT: ContextReport = { totalWindow: null, freeSpace: null };
const VALID_AGENTS: ReadonlySet<string> = new Set<AgentId>([
  "claude-code",
  "codex",
  "antigravity",
  "pi",
]);
const VALID_PRESENCE: ReadonlySet<string> = new Set<PresenceAnswer>([
  "present",
  "absent",
  "unknown",
]);

/** Creates a deterministic controlled promise with no timers. */
export function createControlledPromise<T = void>(): ControlledPromise<T> {
  let settled = false;
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = (value) => {
      settled = true;
      res(value);
    };
    reject = (reason) => {
      settled = true;
      rej(reason);
    };
  });
  return {
    promise,
    resolve,
    reject,
    isSettled: () => settled,
  };
}

function isSupport<T>(value: unknown): value is Support<T> {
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

function isSupportedFunction<T extends (...args: never[]) => unknown>(
  value: unknown,
): value is { supported: true; use: T } {
  return (
    isSupport<T>(value) && value.supported && typeof value.use === "function"
  );
}

function sameContext(actual: unknown, expected: ContextReport): boolean {
  if (actual === null || typeof actual !== "object") return false;
  const report = actual as Partial<ContextReport>;
  return (
    report.totalWindow === expected.totalWindow &&
    report.freeSpace === expected.freeSpace
  );
}

function formatContext(report: unknown): string {
  if (report === null || typeof report !== "object") return String(report);
  const value = report as Partial<ContextReport>;
  return `{totalWindow:${String(value.totalWindow)},freeSpace:${String(value.freeSpace)}}`;
}

function toFullAdapter(partial: ContextPresenceAdapter): AgentAdapter {
  const unused = { supported: false, reason: NOT_CHECKED_REASON } as const;
  return {
    agent: partial.agent,
    openPicker: unused,
    contextSize: partial.contextSize,
    rounds: unused,
    pinning: unused,
    reload: unused,
    presence: partial.presence,
  };
}

async function settleSafely<T>(
  promise: Promise<T>,
): Promise<PromiseSettledResult<T>> {
  try {
    return { status: "fulfilled", value: await promise };
  } catch (reason) {
    return { status: "rejected", reason };
  }
}

function toContextOutcome(
  settled: PromiseSettledResult<ContextReport>,
): ContextOutcome {
  return settled.status === "fulfilled"
    ? { status: "fulfilled", report: settled.value }
    : { status: "rejected", error: settled.reason };
}

function emptyOverlapResult(
  order: ContextPresenceOrder,
  problems: string[],
  unsupported: string[],
): ContextPresenceOverlapResult {
  return {
    problems,
    unsupported,
    order,
    overlapped: false,
    completionOrder: [],
    contextResult: null,
    presenceResult: null,
    recoveryContext: null,
    recoveryPresence: null,
  };
}

type OverlapSession = {
  readonly start: () => Promise<void>;
  readonly hasInFlightWork: () => boolean;
  readonly releaseFirst: () => Promise<void>;
  readonly releaseSecond: () => Promise<void>;
  readonly finish: () => Promise<ContextPresenceOverlapResult>;
  readonly forceRelease: () => void;
};

function createOverlapSession(
  adapter: ContextPresenceAdapter,
  options: ContextPresenceOverlapOptions,
): OverlapSession {
  const problems: string[] = [];
  const unsupported: string[] = [];
  const order = options.order;

  if (order !== "context-first" && order !== "presence-first") {
    problems.push("order must be context-first or presence-first");
  }

  if (!adapter || typeof adapter !== "object") {
    problems.push("adapter is missing");
    return {
      start: async () => {},
      hasInFlightWork: () => false,
      releaseFirst: async () => {},
      releaseSecond: async () => {},
      finish: async () => emptyOverlapResult(order, problems, unsupported),
      forceRelease: () => {},
    };
  }

  if (!VALID_AGENTS.has(adapter.agent)) {
    problems.push("agent is missing or invalid");
  }

  const contextCapability = adapter.contextSize;
  let contextUsable = false;
  let contextValid = false;
  if (!isSupport(contextCapability)) {
    problems.push("contextSize is missing or malformed");
  } else if (!contextCapability.supported) {
    if (!contextCapability.reason.trim()) {
      problems.push("contextSize has an empty unsupported reason");
    } else {
      unsupported.push(`contextSize unsupported (${contextCapability.reason})`);
      contextValid = true;
    }
  } else if (typeof contextCapability.use !== "function") {
    problems.push("contextSize is missing or malformed");
  } else {
    contextUsable = true;
    contextValid = true;
  }

  const presenceCapability = adapter.presence;
  let presenceUsable = false;
  let presenceValid = false;
  if (!isSupport(presenceCapability)) {
    problems.push("presence is missing or malformed");
  } else if (!presenceCapability.supported) {
    if (!presenceCapability.reason.trim()) {
      problems.push("presence has an empty unsupported reason");
    } else {
      unsupported.push(`presence unsupported (${presenceCapability.reason})`);
      presenceValid = true;
    }
  } else if (typeof presenceCapability.use !== "function") {
    problems.push("presence is missing or malformed");
  } else {
    presenceUsable = true;
    presenceValid = true;
  }

  if (contextUsable && options.expectedContext === undefined) {
    problems.push("expectedContext is required when contextSize is supported");
  } else if (
    isSupport(contextCapability) &&
    !contextCapability.supported &&
    options.expectedContext !== undefined &&
    (options.expectedContext.status !== "fulfilled" ||
      !sameContext(options.expectedContext.report, NULL_CONTEXT))
  ) {
    problems.push(
      "unsupported contextSize must expect null totalWindow and freeSpace",
    );
  }

  if (
    isSupport(presenceCapability) &&
    !presenceCapability.supported &&
    options.expectedPresence !== false
  ) {
    problems.push("unsupported presence must expect false");
  }

  const canRun =
    (order === "context-first" || order === "presence-first") &&
    contextValid &&
    presenceValid;

  const contextEntered = createControlledPromise<void>();
  const presenceEntered = createControlledPromise<void>();
  const contextRelease = createControlledPromise<void>();
  const presenceRelease = createControlledPromise<void>();

  let contextCalls = 0;
  let presenceCalls = 0;
  let contextRawSettled = false;
  let presenceRawSettled = false;
  let presenceRawInvalid = false;
  let contextPromiseSettled = false;
  let presencePromiseSettled = false;
  let enteredTogether = false;
  let secondStillPending = false;
  const completionOrder: ("context" | "presence")[] = [];

  let contextPromise: Promise<ContextReport> | undefined;
  let presencePromise: Promise<boolean> | undefined;
  let contextSettled: PromiseSettledResult<ContextReport> | undefined;
  let presenceSettled: PromiseSettledResult<boolean> | undefined;

  async function releaseContextCallback(): Promise<void> {
    if (contextUsable && options.completeContext !== undefined) {
      try {
        await options.completeContext();
      } catch {
        problems.push("completeContext threw an error");
      }
    }
    contextRelease.resolve();
  }

  async function releasePresenceCallback(): Promise<void> {
    if (presenceUsable && options.completePresence !== undefined) {
      try {
        await options.completePresence();
      } catch {
        problems.push("completePresence threw an error");
      }
    }
    presenceRelease.resolve();
  }

  return {
    async start(): Promise<void> {
      if (!canRun) return;

      const wrapped = toFullAdapter({
        agent: adapter.agent,
        contextSize: isSupportedFunction<() => Promise<ContextReport>>(
          contextCapability,
        )
          ? {
              supported: true,
              use: async () => {
                contextCalls += 1;
                let raw: Promise<ContextReport>;
                try {
                  raw = Promise.resolve(
                    contextCapability.use.call(contextCapability),
                  );
                } catch (error) {
                  contextRawSettled = true;
                  contextEntered.resolve();
                  await contextRelease.promise;
                  throw error;
                }
                contextEntered.resolve();
                void raw.then(
                  () => {
                    contextRawSettled = true;
                  },
                  () => {
                    contextRawSettled = true;
                  },
                );
                raw.catch(() => {});
                await contextRelease.promise;
                return raw;
              },
            }
          : contextCapability,
        presence: isSupportedFunction<() => Promise<PresenceAnswer>>(
          presenceCapability,
        )
          ? {
              supported: true,
              use: async () => {
                presenceCalls += 1;
                let raw: Promise<PresenceAnswer>;
                try {
                  raw = Promise.resolve(
                    presenceCapability.use.call(presenceCapability),
                  );
                } catch (error) {
                  presenceRawSettled = true;
                  presenceEntered.resolve();
                  await presenceRelease.promise;
                  throw error;
                }
                presenceEntered.resolve();
                void raw.then(
                  (value) => {
                    presenceRawSettled = true;
                    if (
                      typeof value !== "string" ||
                      !VALID_PRESENCE.has(value)
                    ) {
                      presenceRawInvalid = true;
                    }
                  },
                  () => {
                    presenceRawSettled = true;
                  },
                );
                raw.catch(() => {});
                await presenceRelease.promise;
                return raw;
              },
            }
          : presenceCapability,
      });

      contextPromise = readContext(wrapped).then(
        (report) => {
          contextPromiseSettled = true;
          completionOrder.push("context");
          return report;
        },
        (error: unknown) => {
          contextPromiseSettled = true;
          completionOrder.push("context");
          throw error;
        },
      );
      contextPromise.catch(() => {});

      presencePromise = personIsPresent(wrapped).then(
        (value) => {
          presencePromiseSettled = true;
          completionOrder.push("presence");
          return value;
        },
        (error: unknown) => {
          presencePromiseSettled = true;
          completionOrder.push("presence");
          throw error;
        },
      );
      presencePromise.catch(() => {});

      const entered: Promise<void>[] = [];
      if (contextUsable) entered.push(contextEntered.promise);
      if (presenceUsable) entered.push(presenceEntered.promise);
      await Promise.all(entered);
      // Let already-resolved raw promises flush so premature settlement is detected.
      await Promise.resolve();

      if (
        contextUsable &&
        options.completeContext !== undefined &&
        contextRawSettled
      ) {
        problems.push(
          "contextSize callback settled before completeContext was called",
        );
      }
      if (
        presenceUsable &&
        options.completePresence !== undefined &&
        presenceRawSettled
      ) {
        problems.push(
          "presence callback settled before completePresence was called",
        );
      }

      enteredTogether =
        contextUsable &&
        presenceUsable &&
        !contextPromiseSettled &&
        !presencePromiseSettled &&
        (options.completeContext === undefined || !contextRawSettled) &&
        (options.completePresence === undefined || !presenceRawSettled);
    },

    hasInFlightWork(): boolean {
      if (!canRun) return false;
      const contextInFlight =
        contextUsable &&
        !contextPromiseSettled &&
        (options.completeContext === undefined || !contextRawSettled);
      const presenceInFlight =
        presenceUsable &&
        !presencePromiseSettled &&
        (options.completePresence === undefined || !presenceRawSettled);
      return contextInFlight || presenceInFlight;
    },

    async releaseFirst(): Promise<void> {
      if (!canRun || !contextPromise || !presencePromise) return;
      if (order === "context-first") {
        await releaseContextCallback();
        contextSettled = await settleSafely(contextPromise);
        secondStillPending = presenceUsable
          ? !presencePromiseSettled &&
            (options.completePresence === undefined || !presenceRawSettled)
          : true;
        if (contextUsable && presenceUsable && !secondStillPending) {
          problems.push(
            "presence callback settled before context-first release completed",
          );
        }
      } else {
        await releasePresenceCallback();
        presenceSettled = await settleSafely(presencePromise);
        secondStillPending = contextUsable
          ? !contextPromiseSettled &&
            (options.completeContext === undefined || !contextRawSettled)
          : true;
        if (contextUsable && presenceUsable && !secondStillPending) {
          problems.push(
            "contextSize callback settled before presence-first release completed",
          );
        }
      }
    },

    async releaseSecond(): Promise<void> {
      if (!canRun || !contextPromise || !presencePromise) return;
      if (order === "context-first") {
        await releasePresenceCallback();
        presenceSettled = await settleSafely(presencePromise);
      } else {
        await releaseContextCallback();
        contextSettled = await settleSafely(contextPromise);
      }
    },

    async finish(): Promise<ContextPresenceOverlapResult> {
      if (!canRun || !contextSettled || !presenceSettled) {
        return emptyOverlapResult(order, problems, unsupported);
      }

      if (contextCalls !== (contextUsable ? 1 : 0)) {
        problems.push(
          `contextSize was called ${contextCalls} times, expected ${contextUsable ? 1 : 0}`,
        );
      }
      if (presenceCalls !== (presenceUsable ? 1 : 0)) {
        problems.push(
          `presence was called ${presenceCalls} times, expected ${presenceUsable ? 1 : 0}`,
        );
      }
      if (presenceRawInvalid) {
        problems.push("presence returned an invalid result");
      }

      if (contextUsable) {
        if (options.expectedContext !== undefined) {
          if (options.expectedContext.status === "fulfilled") {
            if (contextSettled.status !== "fulfilled") {
              problems.push(
                `contextSize rejected unexpectedly: ${String(contextSettled.reason)}`,
              );
            } else if (
              !sameContext(contextSettled.value, options.expectedContext.report)
            ) {
              problems.push(
                `contextSize returned wrong report (expected ${formatContext(options.expectedContext.report)}, got ${formatContext(contextSettled.value)})`,
              );
            }
          } else {
            if (contextSettled.status !== "rejected") {
              problems.push(
                `expected contextSize to reject, but it resolved with ${formatContext(contextSettled.value)}`,
              );
            } else if (
              options.expectedContext.errorType === "range" &&
              !(contextSettled.reason instanceof RangeError)
            ) {
              problems.push(
                `expected contextSize to reject with RangeError, got ${String(contextSettled.reason)}`,
              );
            }
          }
        }
      } else if (contextSettled.status !== "fulfilled") {
        problems.push("unsupported contextSize rejected unexpectedly");
      } else if (!sameContext(contextSettled.value, NULL_CONTEXT)) {
        problems.push(
          `unsupported contextSize did not return null fields (got ${formatContext(contextSettled.value)})`,
        );
      }

      if (presenceSettled.status !== "fulfilled") {
        problems.push("personIsPresent rejected unexpectedly");
      } else if (presenceSettled.value !== options.expectedPresence) {
        problems.push(
          `presence returned ${String(presenceSettled.value)}, expected ${String(options.expectedPresence)}`,
        );
      }

      let recoveryContext: ContextOutcome | null = null;
      let recoveryPresence: boolean | null = null;

      if (options.recovery !== undefined) {
        if (options.recovery.prepare !== undefined) {
          try {
            await options.recovery.prepare();
          } catch {
            problems.push("recovery prepare threw an error");
          }
        }

        let recoveryPresenceRawInvalid = false;
        const directAdapter = toFullAdapter({
          agent: adapter.agent,
          contextSize: isSupportedFunction<() => Promise<ContextReport>>(
            contextCapability,
          )
            ? {
                supported: true,
                use: async () => contextCapability.use.call(contextCapability),
              }
            : contextCapability,
          presence: isSupportedFunction<() => Promise<PresenceAnswer>>(
            presenceCapability,
          )
            ? {
                supported: true,
                use: async () => {
                  const value =
                    await presenceCapability.use.call(presenceCapability);
                  if (typeof value !== "string" || !VALID_PRESENCE.has(value)) {
                    recoveryPresenceRawInvalid = true;
                  }
                  return value;
                },
              }
            : presenceCapability,
        });

        if (options.recovery.expectedContext !== undefined) {
          const settled = await settleSafely(readContext(directAdapter));
          recoveryContext = toContextOutcome(settled);
          if (contextUsable) {
            if (settled.status !== "fulfilled") {
              problems.push(
                `recovery contextSize rejected unexpectedly: ${String(settled.reason)}`,
              );
            } else if (
              !sameContext(settled.value, options.recovery.expectedContext)
            ) {
              problems.push(
                `recovery contextSize returned wrong report (expected ${formatContext(options.recovery.expectedContext)}, got ${formatContext(settled.value)})`,
              );
            }
          } else if (
            settled.status !== "fulfilled" ||
            !sameContext(settled.value, NULL_CONTEXT)
          ) {
            problems.push(
              "unsupported recovery contextSize did not return null fields",
            );
          } else if (
            !sameContext(settled.value, options.recovery.expectedContext)
          ) {
            problems.push(
              `recovery contextSize returned wrong report (expected ${formatContext(options.recovery.expectedContext)}, got ${formatContext(settled.value)})`,
            );
          }
        }

        if (options.recovery.expectedPresence !== undefined) {
          const settled = await settleSafely(personIsPresent(directAdapter));
          if (recoveryPresenceRawInvalid) {
            problems.push("recovery presence returned an invalid result");
          }
          if (settled.status !== "fulfilled") {
            problems.push("recovery personIsPresent rejected unexpectedly");
          } else {
            recoveryPresence = settled.value;
            if (settled.value !== options.recovery.expectedPresence) {
              problems.push(
                `recovery presence returned ${String(settled.value)}, expected ${String(options.recovery.expectedPresence)}`,
              );
            }
          }
        }
      }

      return {
        problems,
        unsupported,
        order,
        overlapped:
          contextUsable &&
          presenceUsable &&
          enteredTogether &&
          secondStillPending,
        completionOrder: [...completionOrder],
        contextResult: toContextOutcome(contextSettled),
        presenceResult:
          presenceSettled.status === "fulfilled" ? presenceSettled.value : null,
        recoveryContext,
        recoveryPresence,
      };
    },

    forceRelease(): void {
      contextRelease.resolve();
      presenceRelease.resolve();
    },
  };
}

/**
 * Exercises readContext and personIsPresent in flight at the same time on one
 * adapter, releasing both callbacks in the requested order and optionally
 * verifying a post-recovery measurement and preserved presence answer.
 */
export async function checkContextPresenceOverlap(
  adapter: ContextPresenceAdapter,
  options: ContextPresenceOverlapOptions,
): Promise<ContextPresenceOverlapResult> {
  const session = createOverlapSession(adapter, options);
  try {
    await session.start();
    await session.releaseFirst();
    await session.releaseSecond();
    return await session.finish();
  } finally {
    session.forceRelease();
  }
}

/**
 * Exercises two concurrent sessions through a shared in-flight barrier so both
 * sessions' context reports and presence checks overlap at the same time,
 * verifying opposite presence answers, distinct capacities, unsupported
 * capabilities, and independent recovery.
 */
export async function checkPairedContextPresenceOverlap(
  fixtures: readonly [
    ContextPresenceSessionFixture,
    ContextPresenceSessionFixture,
  ],
  options: PairedContextPresenceOverlapOptions,
): Promise<PairedContextPresenceOverlapResult> {
  const [left, right] = fixtures;
  const pairProblems: string[] = [];
  const requireOppositePresence = options.requireOppositePresence ?? true;
  const requireDistinctContext = options.requireDistinctContext ?? true;

  if (!left.label.trim() || !right.label.trim()) {
    pairProblems.push("instances need non-empty labels");
  }
  if (left.label === right.label) {
    pairProblems.push("instances need distinct labels");
  }
  if (
    requireOppositePresence &&
    left.expectedPresence === right.expectedPresence
  ) {
    pairProblems.push(
      "paired sessions need opposite expected presence answers",
    );
  }
  if (
    requireDistinctContext &&
    isSupportedFunction(left.adapter?.contextSize) &&
    isSupportedFunction(right.adapter?.contextSize) &&
    left.expectedContext?.status === "fulfilled" &&
    right.expectedContext?.status === "fulfilled" &&
    sameContext(left.expectedContext.report, right.expectedContext.report)
  ) {
    pairProblems.push("paired sessions need distinct expected context reports");
  }

  if (pairProblems.length > 0) {
    return {
      problems: pairProblems,
      unsupported: [],
      bothSessionsInFlight: false,
      left: emptyOverlapResult(options.leftOrder, [], []),
      right: emptyOverlapResult(options.rightOrder, [], []),
    };
  }

  const leftSession = createOverlapSession(left.adapter, {
    order: options.leftOrder,
    expectedContext: left.expectedContext,
    expectedPresence: left.expectedPresence,
    completeContext: left.completeContext,
    completePresence: left.completePresence,
    recovery: left.recovery,
  });
  const rightSession = createOverlapSession(right.adapter, {
    order: options.rightOrder,
    expectedContext: right.expectedContext,
    expectedPresence: right.expectedPresence,
    completeContext: right.completeContext,
    completePresence: right.completePresence,
    recovery: right.recovery,
  });

  try {
    await Promise.all([leftSession.start(), rightSession.start()]);
    const bothSessionsInFlight =
      leftSession.hasInFlightWork() && rightSession.hasInFlightWork();
    await Promise.all([
      leftSession.releaseFirst(),
      rightSession.releaseFirst(),
    ]);
    await Promise.all([
      leftSession.releaseSecond(),
      rightSession.releaseSecond(),
    ]);
    const [leftResult, rightResult] = await Promise.all([
      leftSession.finish(),
      rightSession.finish(),
    ]);

    const problems = [
      ...leftResult.problems.map((problem) => `${left.label}: ${problem}`),
      ...rightResult.problems.map((problem) => `${right.label}: ${problem}`),
    ];
    const unsupported = [
      ...leftResult.unsupported.map((entry) => `${left.label}: ${entry}`),
      ...rightResult.unsupported.map((entry) => `${right.label}: ${entry}`),
    ];

    return {
      problems,
      unsupported,
      bothSessionsInFlight,
      left: leftResult,
      right: rightResult,
    };
  } finally {
    leftSession.forceRelease();
    rightSession.forceRelease();
  }
}
