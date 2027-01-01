import type {
  AgentAdapter,
  ContextReport,
  RoundEnd,
  Support,
} from "./adapter-contract.ts";

export type PairedSessionFixture = {
  readonly label: string;
  readonly adapter: Pick<AgentAdapter, "agent" | "rounds" | "contextSize">;
  /** Deliver the supplied event only to this fixture's adapter instance. */
  readonly deliverRound: (event: RoundEnd) => void | Promise<void>;
  /** Apply a synthetic context observation to this fixture's measurement source. */
  readonly observeContext: (report: ContextReport) => void | Promise<void>;
};

export type PairedSessionCheckResult = {
  readonly problems: string[];
  readonly unsupported: string[];
};

function sameContext(actual: unknown, expected: ContextReport): boolean {
  if (actual === null || typeof actual !== "object") return false;
  const report = actual as Partial<ContextReport>;
  return (
    report.totalWindow === expected.totalWindow &&
    report.freeSpace === expected.freeSpace
  );
}

function cloneContext(report: ContextReport): ContextReport {
  return { totalWindow: report.totalWindow, freeSpace: report.freeSpace };
}

function supported<T>(value: Support<T>): value is { supported: true; use: T } {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { supported?: unknown }).supported === true &&
    typeof (value as { use?: unknown }).use === "function"
  );
}

function reason(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("supported" in value))
    return null;
  const support = value as { supported?: unknown; reason?: unknown };
  if (support.supported !== false) return null;
  return typeof support.reason === "string" && support.reason.trim()
    ? support.reason
    : "reason missing";
}

/** Checks isolation between two concurrently active instances of one agent adapter. */
export async function checkPairedAdapterSessions(
  fixtures: readonly [PairedSessionFixture, PairedSessionFixture],
): Promise<PairedSessionCheckResult> {
  const problems: string[] = [];
  const unsupported: string[] = [];
  const [left, right] = fixtures;
  if (left.label === right.label)
    problems.push("instances need distinct labels");
  if (left.adapter.agent !== right.adapter.agent)
    problems.push("instances use different agents");

  const roundFixtures = fixtures.filter((fixture) =>
    supported(fixture.adapter.rounds),
  );
  for (const fixture of fixtures) {
    const capability = fixture.adapter.rounds;
    const unsupportedReason = reason(capability);
    if (unsupportedReason !== null)
      unsupported.push(
        `${fixture.label}: rounds unsupported (${unsupportedReason})`,
      );
    else if (!supported(capability))
      problems.push(`${fixture.label}: rounds missing or malformed`);
  }

  if (roundFixtures.length > 0) {
    const counts = new Map(roundFixtures.map(({ label }) => [label, 0]));
    const unsubscribes: Array<{
      fixture: PairedSessionFixture;
      unsubscribe: () => void;
    }> = [];
    try {
      for (const fixture of roundFixtures) {
        const rounds = fixture.adapter.rounds as Extract<
          typeof fixture.adapter.rounds,
          { supported: true }
        >;
        const unsubscribe = rounds.use((event: RoundEnd) => {
          if (!event || typeof event.sessionId !== "string") {
            problems.push(`${fixture.label}: rounds received an invalid event`);
          } else if (event.sessionId === fixture.label) {
            counts.set(fixture.label, (counts.get(fixture.label) ?? 0) + 1);
          } else {
            problems.push(
              `${fixture.label}: rounds received the other instance session ${event.sessionId}`,
            );
          }
        });
        if (typeof unsubscribe !== "function") {
          problems.push(
            `${fixture.label}: rounds did not return an unsubscribe function`,
          );
        } else unsubscribes.push({ fixture, unsubscribe });
      }
      for (const fixture of roundFixtures)
        await fixture.deliverRound({ sessionId: fixture.label });
      for (const fixture of roundFixtures) {
        if (counts.get(fixture.label) !== 1) {
          problems.push(
            `${fixture.label}: rounds did not receive exactly its own session`,
          );
        }
      }
      const first = unsubscribes.shift();
      if (first) {
        const beforeUnsubscribe = new Map(counts);
        try {
          first.unsubscribe();
        } catch {
          problems.push(
            `${first.fixture.label}: round unsubscribe threw an error`,
          );
        }
        for (const fixture of roundFixtures)
          await fixture.deliverRound({ sessionId: fixture.label });
        if (
          (counts.get(first.fixture.label) ?? 0) !==
          (beforeUnsubscribe.get(first.fixture.label) ?? 0)
        )
          problems.push(
            `${first.fixture.label}: rounds fired after unsubscribing`,
          );
        for (const fixture of roundFixtures) {
          if (fixture === first.fixture) continue;
          if (
            (counts.get(fixture.label) ?? 0) !==
            (beforeUnsubscribe.get(fixture.label) ?? 0) + 1
          )
            problems.push(
              `${fixture.label}: rounds stopped after the other instance unsubscribed`,
            );
        }
      }
    } catch {
      problems.push("round isolation check threw an error");
    } finally {
      for (const entry of unsubscribes.reverse()) {
        try {
          entry.unsubscribe();
        } catch {
          problems.push(
            `${entry.fixture.label}: round unsubscribe threw an error`,
          );
        }
      }
    }
  }

  const contextFixtures = fixtures.filter((fixture) =>
    supported(fixture.adapter.contextSize),
  );
  for (const fixture of fixtures) {
    const capability = fixture.adapter.contextSize;
    const unsupportedReason = reason(capability);
    if (unsupportedReason !== null)
      unsupported.push(
        `${fixture.label}: contextSize unsupported (${unsupportedReason})`,
      );
    else if (!supported(capability))
      problems.push(`${fixture.label}: contextSize missing or malformed`);
  }
  if (contextFixtures.length > 0) {
    const initial = new Map<PairedSessionFixture, ContextReport>([
      [left, { totalWindow: 101, freeSpace: 71 }],
      [right, { totalWindow: 202, freeSpace: 142 }],
    ]);
    const updated = new Map<PairedSessionFixture, ContextReport>([
      [left, { totalWindow: 103, freeSpace: 69 }],
      [right, { totalWindow: 206, freeSpace: 138 }],
    ]);
    try {
      for (const fixture of contextFixtures)
        await fixture.observeContext(cloneContext(initial.get(fixture)!));
      for (const fixture of contextFixtures) {
        const contextSize = fixture.adapter.contextSize as Extract<
          typeof fixture.adapter.contextSize,
          { supported: true }
        >;
        const report = await contextSize.use();
        if (!sameContext(report, initial.get(fixture)!))
          problems.push(
            `${fixture.label}: contextSize did not return its own initial observation`,
          );
      }
      if (contextFixtures.length === 2) {
        await left.observeContext(cloneContext(updated.get(left)!));
        for (const fixture of contextFixtures) {
          const expected =
            fixture === left ? updated.get(left)! : initial.get(right)!;
          const contextSize = fixture.adapter.contextSize as Extract<
            typeof fixture.adapter.contextSize,
            { supported: true }
          >;
          if (!sameContext(await contextSize.use(), expected)) {
            problems.push(
              `${fixture.label}: contextSize changed after the other instance's interleaved update`,
            );
          }
        }
        await right.observeContext(cloneContext(updated.get(right)!));
        for (const fixture of contextFixtures) {
          const contextSize = fixture.adapter.contextSize as Extract<
            typeof fixture.adapter.contextSize,
            { supported: true }
          >;
          if (!sameContext(await contextSize.use(), updated.get(fixture)!)) {
            problems.push(
              `${fixture.label}: contextSize lost its observation after interleaved updates`,
            );
          }
        }
      } else {
        const only = contextFixtures[0];
        await only.observeContext(cloneContext(updated.get(only)!));
        const contextSize = only.adapter.contextSize as Extract<
          typeof only.adapter.contextSize,
          { supported: true }
        >;
        if (!sameContext(await contextSize.use(), updated.get(only)!)) {
          problems.push(
            `${only.label}: contextSize did not return its updated observation`,
          );
        }
      }
    } catch {
      problems.push("context isolation check threw an error");
    }
  }
  return { problems, unsupported };
}
