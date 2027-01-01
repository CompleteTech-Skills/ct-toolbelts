import assert from "node:assert/strict";
import test from "node:test";
import {
  checkContextPresenceOverlap,
  checkPairedContextPresenceOverlap,
  createControlledPromise,
} from "../packages/adapters/src/adapter-context-presence-overlap.ts";

const unsupported = (reason) => ({ supported: false, reason });

function makeSyntheticAdapter({
  agent = "claude-code",
  contextSupported = true,
  contextReason = "context size unsupported in this fixture",
  presenceSupported = true,
  presenceReason = "presence unsupported in this fixture",
  initialPresence = "present",
  onContextStart,
  onPresenceStart,
} = {}) {
  const contextQueue = [];
  const presenceQueue = [];
  let contextCalls = 0;
  let presenceCalls = 0;
  let knownPresence = initialPresence;

  const adapter = {
    agent,
    contextSize: contextSupported
      ? {
          supported: true,
          use() {
            contextCalls += 1;
            onContextStart?.(contextCalls);
            const next = contextQueue.shift();
            if (!next) {
              return Promise.reject(new Error("no context response queued"));
            }
            return next();
          },
        }
      : unsupported(contextReason),
    presence: presenceSupported
      ? {
          supported: true,
          use() {
            presenceCalls += 1;
            onPresenceStart?.(presenceCalls);
            const next = presenceQueue.shift();
            if (!next) {
              return Promise.resolve(knownPresence);
            }
            return next();
          },
        }
      : unsupported(presenceReason),
  };

  function queueControlledContext() {
    const gate = createControlledPromise();
    contextQueue.push(() => gate.promise);
    return gate;
  }

  function queueControlledPresence() {
    const gate = createControlledPromise();
    presenceQueue.push(() => gate.promise);
    return gate;
  }

  function queueContextReport(report) {
    contextQueue.push(() => Promise.resolve(report));
  }

  function queuePresenceAnswer(answer) {
    presenceQueue.push(() => Promise.resolve(answer));
  }

  function queueContextThrow(error) {
    contextQueue.push(() => {
      throw error;
    });
  }

  function queuePresenceThrow(error) {
    presenceQueue.push(() => {
      throw error;
    });
  }

  return {
    adapter,
    queueControlledContext,
    queueControlledPresence,
    queueContextReport,
    queuePresenceAnswer,
    queueContextThrow,
    queuePresenceThrow,
    setKnownPresence(value) {
      knownPresence = value;
    },
    getContextCalls: () => contextCalls,
    getPresenceCalls: () => presenceCalls,
  };
}

test("holds both fake callbacks in flight and completes them in either order", async (t) => {
  const cases = [
    {
      name: "positive window and free space",
      report: { totalWindow: 200_000, freeSpace: 145_000 },
      presence: "present",
      expectedPresence: true,
    },
    {
      name: "zero context differs from null",
      report: { totalWindow: 0, freeSpace: 0 },
      presence: "absent",
      expectedPresence: false,
    },
    {
      name: "partial null free space",
      report: { totalWindow: 128_000, freeSpace: null },
      presence: "present",
      expectedPresence: true,
    },
  ];

  for (const order of ["context-first", "presence-first"]) {
    for (const scenario of cases) {
      await t.test(`${order} / ${scenario.name}`, async () => {
        const fixture = makeSyntheticAdapter({ agent: "codex" });
        const contextGate = fixture.queueControlledContext();
        const presenceGate = fixture.queueControlledPresence();
        const sharedMutable = { ...scenario.report, source: "synthetic" };

        const result = await checkContextPresenceOverlap(fixture.adapter, {
          order,
          expectedContext: {
            status: "fulfilled",
            report: scenario.report,
          },
          expectedPresence: scenario.expectedPresence,
          completeContext: () => {
            contextGate.resolve(sharedMutable);
          },
          completePresence: () => {
            // Mutating the fake's object when presence settles must not alter readContext's snapshot.
            if (order === "context-first") {
              sharedMutable.totalWindow = 1;
              sharedMutable.freeSpace = 1;
            }
            presenceGate.resolve(scenario.presence);
          },
        });

        assert.deepEqual(result.problems, []);
        assert.deepEqual(result.unsupported, []);
        assert.equal(result.order, order);
        assert.equal(result.overlapped, true);
        assert.deepEqual(
          result.completionOrder,
          order === "context-first"
            ? ["context", "presence"]
            : ["presence", "context"],
        );
        assert.equal(result.contextResult?.status, "fulfilled");
        assert.equal(
          result.contextResult.report.totalWindow,
          scenario.report.totalWindow,
        );
        assert.equal(
          result.contextResult.report.freeSpace,
          scenario.report.freeSpace,
        );
        assert.equal(result.presenceResult, scenario.expectedPresence);
        assert.equal(fixture.getContextCalls(), 1);
        assert.equal(fixture.getPresenceCalls(), 1);
      });
    }
  }
});

test("readContext preserves window and free space when personIsPresent resolves unknown or rejects", async (t) => {
  const report = { totalWindow: 256_000, freeSpace: 184_500 };
  const recoveredReport = { totalWindow: 256_000, freeSpace: 170_000 };

  for (const order of ["context-first", "presence-first"]) {
    await t.test(
      `${order} with unknown presence and later recovery`,
      async () => {
        const fixture = makeSyntheticAdapter({ agent: "claude-code" });
        const contextGate = fixture.queueControlledContext();
        const presenceGate = fixture.queueControlledPresence();

        const result = await checkContextPresenceOverlap(fixture.adapter, {
          order,
          expectedContext: { status: "fulfilled", report },
          expectedPresence: false,
          completeContext: () => contextGate.resolve({ ...report }),
          completePresence: () => presenceGate.resolve("unknown"),
          recovery: {
            prepare: () => {
              fixture.queueContextReport({ ...recoveredReport });
              fixture.queuePresenceAnswer("present");
            },
            expectedContext: recoveredReport,
            expectedPresence: true,
          },
        });

        assert.deepEqual(result.problems, []);
        assert.deepEqual(result.unsupported, []);
        assert.equal(result.overlapped, true);
        assert.deepEqual(result.contextResult, {
          status: "fulfilled",
          report,
        });
        assert.equal(result.presenceResult, false);
        assert.deepEqual(result.recoveryContext, {
          status: "fulfilled",
          report: recoveredReport,
        });
        assert.equal(result.recoveryPresence, true);
      },
    );

    await t.test(
      `${order} with rejected presence and later recovery`,
      async () => {
        const fixture = makeSyntheticAdapter({ agent: "antigravity" });
        const contextGate = fixture.queueControlledContext();
        const presenceGate = fixture.queueControlledPresence();

        const result = await checkContextPresenceOverlap(fixture.adapter, {
          order,
          expectedContext: { status: "fulfilled", report },
          expectedPresence: false,
          completeContext: () => contextGate.resolve({ ...report }),
          completePresence: () =>
            presenceGate.reject(new Error("transient presence error")),
          recovery: {
            prepare: () => {
              fixture.queueContextReport({ ...recoveredReport });
              fixture.queuePresenceAnswer("present");
            },
            expectedContext: recoveredReport,
            expectedPresence: true,
          },
        });

        assert.deepEqual(result.problems, []);
        assert.equal(result.overlapped, true);
        assert.deepEqual(result.contextResult, {
          status: "fulfilled",
          report,
        });
        assert.equal(result.presenceResult, false);
        assert.deepEqual(result.recoveryContext, {
          status: "fulfilled",
          report: recoveredReport,
        });
        assert.equal(result.recoveryPresence, true);
      },
    );

    await t.test(
      `${order} with synchronously throwing presence callback`,
      async () => {
        const fixture = makeSyntheticAdapter({ agent: "pi" });
        const contextGate = fixture.queueControlledContext();
        fixture.queuePresenceThrow(new Error("sync presence failure"));

        const result = await checkContextPresenceOverlap(fixture.adapter, {
          order,
          expectedContext: { status: "fulfilled", report },
          expectedPresence: false,
          completeContext: () => contextGate.resolve({ ...report }),
        });

        assert.deepEqual(result.problems, []);
        assert.equal(result.overlapped, true);
        assert.deepEqual(result.contextResult, {
          status: "fulfilled",
          report,
        });
        assert.equal(result.presenceResult, false);
      },
    );
  }
});

test("rejected context measurement does not erase a known presence answer and recovers with a new measurement", async (t) => {
  const recovered = { totalWindow: 160_000, freeSpace: 112_000 };

  for (const order of ["context-first", "presence-first"]) {
    for (const [presence, expectedBool] of [
      ["present", true],
      ["absent", false],
    ]) {
      await t.test(`${order} / known ${presence}`, async () => {
        const fixture = makeSyntheticAdapter({
          agent: "claude-code",
          initialPresence: presence,
        });
        const contextGate = fixture.queueControlledContext();
        const presenceGate = fixture.queueControlledPresence();

        const result = await checkContextPresenceOverlap(fixture.adapter, {
          order,
          expectedContext: { status: "rejected", errorType: "any" },
          expectedPresence: expectedBool,
          completeContext: () =>
            contextGate.reject(new Error("context measurement failed")),
          completePresence: () => presenceGate.resolve(presence),
          recovery: {
            prepare: () => {
              fixture.queueContextReport({ ...recovered });
            },
            expectedContext: recovered,
            expectedPresence: expectedBool,
          },
        });

        assert.deepEqual(result.problems, []);
        assert.equal(result.overlapped, true);
        assert.equal(result.contextResult?.status, "rejected");
        assert.equal(result.presenceResult, expectedBool);
        assert.deepEqual(result.recoveryContext, {
          status: "fulfilled",
          report: recovered,
        });
        assert.equal(result.recoveryPresence, expectedBool);
      });
    }

    await t.test(`${order} / synchronous context throw`, async () => {
      const fixture = makeSyntheticAdapter({
        agent: "codex",
        initialPresence: "present",
      });
      fixture.queueContextThrow(new Error("sync context error"));
      const presenceGate = fixture.queueControlledPresence();

      const result = await checkContextPresenceOverlap(fixture.adapter, {
        order,
        expectedContext: { status: "rejected", errorType: "any" },
        expectedPresence: true,
        completePresence: () => presenceGate.resolve("present"),
        recovery: {
          prepare: () => {
            fixture.queueContextReport({ ...recovered });
          },
          expectedContext: recovered,
          expectedPresence: true,
        },
      });

      assert.deepEqual(result.problems, []);
      assert.equal(result.overlapped, true);
      assert.equal(result.contextResult?.status, "rejected");
      assert.equal(result.presenceResult, true);
      assert.deepEqual(result.recoveryContext, {
        status: "fulfilled",
        report: recovered,
      });
      assert.equal(result.recoveryPresence, true);
    });
  }
});

test("invalid context measurement rejects with RangeError without erasing known presence and recovers", async (t) => {
  const invalidReports = [
    ["negative freeSpace", { totalWindow: 100_000, freeSpace: -1 }],
    ["negative totalWindow", { totalWindow: -10, freeSpace: 50_000 }],
    ["NaN totalWindow", { totalWindow: Number.NaN, freeSpace: 50_000 }],
    [
      "Infinity freeSpace",
      { totalWindow: 100_000, freeSpace: Number.POSITIVE_INFINITY },
    ],
    ["missing freeSpace", { totalWindow: 100_000 }],
    ["string totalWindow", { totalWindow: "100000", freeSpace: 50_000 }],
  ];
  const recovered = { totalWindow: 100_000, freeSpace: 62_500 };

  for (const order of ["context-first", "presence-first"]) {
    for (const [label, invalidReport] of invalidReports) {
      await t.test(`${order} / ${label}`, async () => {
        const fixture = makeSyntheticAdapter({
          agent: "claude-code",
          initialPresence: "present",
        });
        const contextGate = fixture.queueControlledContext();
        const presenceGate = fixture.queueControlledPresence();

        const result = await checkContextPresenceOverlap(fixture.adapter, {
          order,
          expectedContext: { status: "rejected", errorType: "range" },
          expectedPresence: true,
          completeContext: () => contextGate.resolve(invalidReport),
          completePresence: () => presenceGate.resolve("present"),
          recovery: {
            prepare: () => {
              fixture.queueContextReport({ ...recovered });
            },
            expectedContext: recovered,
            expectedPresence: true,
          },
        });

        assert.deepEqual(result.problems, []);
        assert.equal(result.overlapped, true);
        assert.equal(result.contextResult?.status, "rejected");
        assert.ok(result.contextResult.error instanceof RangeError);
        assert.equal(result.presenceResult, true);
        assert.deepEqual(result.recoveryContext, {
          status: "fulfilled",
          report: recovered,
        });
        assert.equal(result.recoveryPresence, true);
      });
    }
  }
});

test("two sessions with opposite presence answers overlap concurrently without interference", async (t) => {
  const leftReport = { totalWindow: 128_000, freeSpace: 92_000 };
  const rightReport = { totalWindow: 256_000, freeSpace: 64_000 };
  const orderPairs = [
    ["context-first", "context-first"],
    ["context-first", "presence-first"],
    ["presence-first", "context-first"],
    ["presence-first", "presence-first"],
  ];

  for (const [leftOrder, rightOrder] of orderPairs) {
    await t.test(`left=${leftOrder}, right=${rightOrder}`, async () => {
      const left = makeSyntheticAdapter({
        agent: "claude-code",
        initialPresence: "present",
      });
      const right = makeSyntheticAdapter({
        agent: "claude-code",
        initialPresence: "absent",
      });
      const leftContextGate = left.queueControlledContext();
      const leftPresenceGate = left.queueControlledPresence();
      const rightContextGate = right.queueControlledContext();
      const rightPresenceGate = right.queueControlledPresence();

      const result = await checkPairedContextPresenceOverlap(
        [
          {
            label: "session-present",
            adapter: left.adapter,
            expectedContext: { status: "fulfilled", report: leftReport },
            expectedPresence: true,
            completeContext: () => leftContextGate.resolve({ ...leftReport }),
            completePresence: () => leftPresenceGate.resolve("present"),
          },
          {
            label: "session-absent",
            adapter: right.adapter,
            expectedContext: { status: "fulfilled", report: rightReport },
            expectedPresence: false,
            completeContext: () => rightContextGate.resolve({ ...rightReport }),
            completePresence: () => rightPresenceGate.resolve("absent"),
          },
        ],
        { leftOrder, rightOrder },
      );

      assert.deepEqual(result.problems, []);
      assert.deepEqual(result.unsupported, []);
      assert.equal(result.bothSessionsInFlight, true);
      assert.equal(result.left.overlapped, true);
      assert.equal(result.right.overlapped, true);
      assert.equal(result.left.presenceResult, true);
      assert.equal(result.right.presenceResult, false);
      assert.deepEqual(result.left.contextResult, {
        status: "fulfilled",
        report: leftReport,
      });
      assert.deepEqual(result.right.contextResult, {
        status: "fulfilled",
        report: rightReport,
      });
    });
  }

  await t.test(
    "opposite-answer sessions isolate rejected/invalid context failure and recover independently",
    async () => {
      const leftRecovered = { totalWindow: 128_000, freeSpace: 80_000 };
      const rightInitial = { totalWindow: 256_000, freeSpace: 120_000 };
      const rightRecovered = { totalWindow: 256_000, freeSpace: 110_000 };

      const left = makeSyntheticAdapter({
        agent: "codex",
        initialPresence: "present",
      });
      const right = makeSyntheticAdapter({
        agent: "codex",
        initialPresence: "absent",
      });

      const leftContextGate = left.queueControlledContext();
      const leftPresenceGate = left.queueControlledPresence();
      const rightContextGate = right.queueControlledContext();
      const rightPresenceGate = right.queueControlledPresence();

      const result = await checkPairedContextPresenceOverlap(
        [
          {
            label: "session-left",
            adapter: left.adapter,
            expectedContext: { status: "rejected", errorType: "range" },
            expectedPresence: true,
            completeContext: () =>
              leftContextGate.resolve({ totalWindow: 128_000, freeSpace: -5 }),
            completePresence: () => leftPresenceGate.resolve("present"),
            recovery: {
              prepare: () => left.queueContextReport({ ...leftRecovered }),
              expectedContext: leftRecovered,
              expectedPresence: true,
            },
          },
          {
            label: "session-right",
            adapter: right.adapter,
            expectedContext: { status: "fulfilled", report: rightInitial },
            expectedPresence: false,
            completeContext: () =>
              rightContextGate.resolve({ ...rightInitial }),
            completePresence: () =>
              rightPresenceGate.reject(new Error("right presence outage")),
            recovery: {
              prepare: () => {
                right.queueContextReport({ ...rightRecovered });
                right.queuePresenceAnswer("absent");
              },
              expectedContext: rightRecovered,
              expectedPresence: false,
            },
          },
        ],
        { leftOrder: "context-first", rightOrder: "presence-first" },
      );

      assert.deepEqual(result.problems, []);
      assert.equal(result.bothSessionsInFlight, true);
      assert.equal(result.left.contextResult?.status, "rejected");
      assert.equal(result.left.presenceResult, true);
      assert.deepEqual(result.left.recoveryContext, {
        status: "fulfilled",
        report: leftRecovered,
      });
      assert.equal(result.left.recoveryPresence, true);
      assert.deepEqual(result.right.contextResult, {
        status: "fulfilled",
        report: rightInitial,
      });
      assert.equal(result.right.presenceResult, false);
      assert.deepEqual(result.right.recoveryContext, {
        status: "fulfilled",
        report: rightRecovered,
      });
      assert.equal(result.right.recoveryPresence, false);
    },
  );
});

test("unsupported capabilities are reported separately and never invoke unsupported hooks", async (t) => {
  await t.test(
    "contextSize unsupported while presence is supported",
    async () => {
      const fixture = makeSyntheticAdapter({
        agent: "claude-code",
        contextSupported: false,
        contextReason: "agent does not expose context window",
      });
      const presenceGate = fixture.queueControlledPresence();

      const result = await checkContextPresenceOverlap(fixture.adapter, {
        order: "presence-first",
        expectedPresence: true,
        completeContext: () => {
          assert.fail("unsupported contextSize hook must not be called");
        },
        completePresence: () => presenceGate.resolve("present"),
        recovery: {
          expectedContext: { totalWindow: null, freeSpace: null },
          expectedPresence: true,
        },
      });

      assert.deepEqual(result.problems, []);
      assert.deepEqual(result.unsupported, [
        "contextSize unsupported (agent does not expose context window)",
      ]);
      assert.equal(result.overlapped, false);
      assert.deepEqual(result.contextResult, {
        status: "fulfilled",
        report: { totalWindow: null, freeSpace: null },
      });
      assert.equal(result.presenceResult, true);
      assert.deepEqual(result.recoveryContext, {
        status: "fulfilled",
        report: { totalWindow: null, freeSpace: null },
      });
      assert.equal(result.recoveryPresence, true);
    },
  );

  await t.test(
    "presence unsupported while contextSize is supported",
    async () => {
      const report = { totalWindow: 192_000, freeSpace: 128_000 };
      const recovered = { totalWindow: 192_000, freeSpace: 100_000 };
      const fixture = makeSyntheticAdapter({
        agent: "pi",
        presenceSupported: false,
        presenceReason: "agent does not expose presence",
      });
      const contextGate = fixture.queueControlledContext();

      const result = await checkContextPresenceOverlap(fixture.adapter, {
        order: "context-first",
        expectedContext: { status: "fulfilled", report },
        expectedPresence: false,
        completeContext: () => contextGate.resolve({ ...report }),
        completePresence: () => {
          assert.fail("unsupported presence hook must not be called");
        },
        recovery: {
          prepare: () => fixture.queueContextReport({ ...recovered }),
          expectedContext: recovered,
          expectedPresence: false,
        },
      });

      assert.deepEqual(result.problems, []);
      assert.deepEqual(result.unsupported, [
        "presence unsupported (agent does not expose presence)",
      ]);
      assert.equal(result.overlapped, false);
      assert.deepEqual(result.contextResult, {
        status: "fulfilled",
        report,
      });
      assert.equal(result.presenceResult, false);
      assert.deepEqual(result.recoveryContext, {
        status: "fulfilled",
        report: recovered,
      });
      assert.equal(result.recoveryPresence, false);
    },
  );

  await t.test("both capabilities unsupported", async () => {
    const fixture = makeSyntheticAdapter({
      agent: "antigravity",
      contextSupported: false,
      contextReason: "no context API",
      presenceSupported: false,
      presenceReason: "no presence API",
    });

    const result = await checkContextPresenceOverlap(fixture.adapter, {
      order: "context-first",
      expectedPresence: false,
      completeContext: () => {
        assert.fail("unsupported contextSize hook must not be called");
      },
      completePresence: () => {
        assert.fail("unsupported presence hook must not be called");
      },
    });

    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.unsupported, [
      "contextSize unsupported (no context API)",
      "presence unsupported (no presence API)",
    ]);
    assert.equal(result.overlapped, false);
    assert.deepEqual(result.contextResult, {
      status: "fulfilled",
      report: { totalWindow: null, freeSpace: null },
    });
    assert.equal(result.presenceResult, false);
  });

  await t.test(
    "paired sessions with mixed unsupported capabilities",
    async () => {
      const rightReport = { totalWindow: 200_000, freeSpace: 140_000 };
      const left = makeSyntheticAdapter({
        agent: "claude-code",
        contextSupported: false,
        contextReason: "left has no context API",
      });
      const right = makeSyntheticAdapter({
        agent: "claude-code",
        presenceSupported: false,
        presenceReason: "right has no presence API",
      });
      const leftPresenceGate = left.queueControlledPresence();
      const rightContextGate = right.queueControlledContext();

      const result = await checkPairedContextPresenceOverlap(
        [
          {
            label: "left-no-context",
            adapter: left.adapter,
            expectedContext: {
              status: "fulfilled",
              report: { totalWindow: null, freeSpace: null },
            },
            expectedPresence: true,
            completePresence: () => leftPresenceGate.resolve("present"),
          },
          {
            label: "right-no-presence",
            adapter: right.adapter,
            expectedContext: { status: "fulfilled", report: rightReport },
            expectedPresence: false,
            completeContext: () => rightContextGate.resolve({ ...rightReport }),
          },
        ],
        { leftOrder: "presence-first", rightOrder: "context-first" },
      );

      assert.deepEqual(result.problems, []);
      assert.deepEqual(result.unsupported, [
        "left-no-context: contextSize unsupported (left has no context API)",
        "right-no-presence: presence unsupported (right has no presence API)",
      ]);
      assert.equal(result.bothSessionsInFlight, true);
      assert.equal(result.left.presenceResult, true);
      assert.deepEqual(result.left.contextResult, {
        status: "fulfilled",
        report: { totalWindow: null, freeSpace: null },
      });
      assert.equal(result.right.presenceResult, false);
      assert.deepEqual(result.right.contextResult, {
        status: "fulfilled",
        report: rightReport,
      });
    },
  );
});

test("detects buggy adapters that corrupt context, erase presence, leak across sessions, or settle early", async (t) => {
  await t.test(
    "detects presence failure corrupting context window or freeSpace",
    async () => {
      let corrupted = false;
      const contextGate = createControlledPromise();
      const presenceGate = createControlledPromise();
      const adapter = {
        agent: "claude-code",
        contextSize: {
          supported: true,
          use: async () => {
            const report = await contextGate.promise;
            return corrupted ? { totalWindow: 0, freeSpace: 0 } : report;
          },
        },
        presence: {
          supported: true,
          use: async () => {
            try {
              return await presenceGate.promise;
            } catch (error) {
              corrupted = true;
              throw error;
            }
          },
        },
      };

      const result = await checkContextPresenceOverlap(adapter, {
        order: "presence-first",
        expectedContext: {
          status: "fulfilled",
          report: { totalWindow: 200_000, freeSpace: 150_000 },
        },
        expectedPresence: false,
        completeContext: () =>
          contextGate.resolve({ totalWindow: 200_000, freeSpace: 150_000 }),
        completePresence: () => presenceGate.reject(new Error("outage")),
      });

      assert.ok(
        result.problems.some((problem) =>
          problem.includes("contextSize returned wrong report"),
        ),
        result.problems.join("; "),
      );
    },
  );

  await t.test(
    "detects rejected or invalid context measurement erasing known presence",
    async () => {
      for (const failureKind of ["rejected", "invalid"]) {
        for (const order of ["context-first", "presence-first"]) {
          let knownPresence = "present";
          const contextGate = createControlledPromise();
          const presenceGate = createControlledPromise();
          let presenceCall = 0;
          const adapter = {
            agent: "codex",
            contextSize: {
              supported: true,
              use: async () => {
                try {
                  const report = await contextGate.promise;
                  if (
                    report.freeSpace !== null &&
                    (!Number.isFinite(report.freeSpace) || report.freeSpace < 0)
                  ) {
                    knownPresence = "unknown";
                  }
                  return report;
                } catch (error) {
                  knownPresence = "unknown";
                  throw error;
                }
              },
            },
            presence: {
              supported: true,
              use: async () => {
                presenceCall += 1;
                if (presenceCall === 1) {
                  await presenceGate.promise;
                }
                return knownPresence;
              },
            },
          };

          const result = await checkContextPresenceOverlap(adapter, {
            order,
            expectedContext: {
              status: "rejected",
              errorType: failureKind === "invalid" ? "range" : "any",
            },
            expectedPresence: true,
            completeContext: () =>
              failureKind === "invalid"
                ? contextGate.resolve({ totalWindow: 100_000, freeSpace: -1 })
                : contextGate.reject(new Error("failed")),
            completePresence: () => presenceGate.resolve("present"),
            recovery: {
              expectedPresence: true,
            },
          });

          const expectedFragment =
            order === "context-first"
              ? "presence returned false, expected true"
              : "recovery presence returned false, expected true";
          assert.ok(
            result.problems.some((problem) =>
              problem.includes(expectedFragment),
            ),
            `failureKind=${failureKind} order=${order}: ${result.problems.join("; ")}`,
          );
        }
      }
    },
  );

  await t.test(
    "detects cross-session presence and context contamination via shared state",
    async () => {
      let leakedPresence = null;
      let leakedContext = null;
      const leftContextGate = createControlledPromise();
      const leftPresenceGate = createControlledPromise();
      const rightContextGate = createControlledPromise();
      const rightPresenceGate = createControlledPromise();

      const makeLeaky = (contextGate, presenceGate) => ({
        agent: "claude-code",
        contextSize: {
          supported: true,
          use: async () => {
            const own = await contextGate.promise;
            if (leakedContext === null) {
              leakedContext = own;
              return { ...own };
            }
            return { ...leakedContext };
          },
        },
        presence: {
          supported: true,
          use: async () => {
            const own = await presenceGate.promise;
            if (leakedPresence === null) {
              leakedPresence = own;
              return own;
            }
            return leakedPresence;
          },
        },
      });

      const result = await checkPairedContextPresenceOverlap(
        [
          {
            label: "alpha",
            adapter: makeLeaky(leftContextGate, leftPresenceGate),
            expectedContext: {
              status: "fulfilled",
              report: { totalWindow: 100_000, freeSpace: 80_000 },
            },
            expectedPresence: true,
            completeContext: () =>
              leftContextGate.resolve({
                totalWindow: 100_000,
                freeSpace: 80_000,
              }),
            completePresence: () => leftPresenceGate.resolve("present"),
          },
          {
            label: "beta",
            adapter: makeLeaky(rightContextGate, rightPresenceGate),
            expectedContext: {
              status: "fulfilled",
              report: { totalWindow: 200_000, freeSpace: 140_000 },
            },
            expectedPresence: false,
            completeContext: () =>
              rightContextGate.resolve({
                totalWindow: 200_000,
                freeSpace: 140_000,
              }),
            completePresence: () => rightPresenceGate.resolve("absent"),
          },
        ],
        { leftOrder: "context-first", rightOrder: "presence-first" },
      );

      assert.ok(
        result.problems.some((problem) =>
          problem.includes("alpha: presence returned false, expected true"),
        ),
        result.problems.join("; "),
      );
      assert.ok(
        result.problems.some((problem) =>
          problem.includes("beta: contextSize returned wrong report"),
        ),
        result.problems.join("; "),
      );
    },
  );

  await t.test(
    "detects non-RangeError rejection when range error expected and detects failed recovery",
    async () => {
      const fixture = makeSyntheticAdapter({ agent: "claude-code" });
      const contextGate = fixture.queueControlledContext();
      const presenceGate = fixture.queueControlledPresence();

      const result = await checkContextPresenceOverlap(fixture.adapter, {
        order: "context-first",
        expectedContext: { status: "rejected", errorType: "range" },
        expectedPresence: true,
        completeContext: () =>
          contextGate.reject(new Error("generic failure, not RangeError")),
        completePresence: () => presenceGate.resolve("present"),
        recovery: {
          prepare: () => {
            fixture.queueContextReport({ totalWindow: 1, freeSpace: 1 });
          },
          expectedContext: { totalWindow: 100_000, freeSpace: 75_000 },
          expectedPresence: true,
        },
      });

      assert.ok(
        result.problems.some((problem) =>
          problem.includes("expected contextSize to reject with RangeError"),
        ),
        result.problems.join("; "),
      );
      assert.ok(
        result.problems.some((problem) =>
          problem.includes("recovery contextSize returned wrong report"),
        ),
        result.problems.join("; "),
      );
    },
  );

  await t.test(
    "detects early settlement before completion hook and invalid presence values",
    async () => {
      const adapter = {
        agent: "claude-code",
        contextSize: {
          supported: true,
          use: async () => ({ totalWindow: 100_000, freeSpace: 50_000 }),
        },
        presence: {
          supported: true,
          use: async () => "maybe",
        },
      };

      const result = await checkContextPresenceOverlap(adapter, {
        order: "context-first",
        expectedContext: {
          status: "fulfilled",
          report: { totalWindow: 100_000, freeSpace: 50_000 },
        },
        expectedPresence: false,
        completeContext: () => {},
        completePresence: () => {},
      });

      assert.equal(result.overlapped, false);
      assert.ok(
        result.problems.some((problem) =>
          problem.includes(
            "contextSize callback settled before completeContext was called",
          ),
        ),
        result.problems.join("; "),
      );
      assert.ok(
        result.problems.some((problem) =>
          problem.includes(
            "presence callback settled before completePresence was called",
          ),
        ),
        result.problems.join("; "),
      );
      assert.ok(
        result.problems.some((problem) =>
          problem.includes("presence returned an invalid result"),
        ),
        result.problems.join("; "),
      );
    },
  );

  await t.test(
    "detects malformed adapters and invalid paired fixtures",
    async () => {
      const malformed = await checkContextPresenceOverlap(
        {
          agent: "not-an-agent",
          contextSize: { supported: false, reason: "   " },
          presence: { supported: true, use: "not-a-function" },
        },
        {
          order: "context-first",
          expectedPresence: false,
        },
      );

      assert.ok(malformed.problems.includes("agent is missing or invalid"));
      assert.ok(
        malformed.problems.includes(
          "contextSize has an empty unsupported reason",
        ),
      );
      assert.ok(
        malformed.problems.includes("presence is missing or malformed"),
      );

      let invoked = 0;
      const guardAdapter = {
        agent: "claude-code",
        contextSize: {
          supported: true,
          use: async () => {
            invoked += 1;
            return { totalWindow: 100_000, freeSpace: 50_000 };
          },
        },
        presence: {
          supported: true,
          use: async () => {
            invoked += 1;
            return "present";
          },
        },
      };

      const invalidPair = await checkPairedContextPresenceOverlap(
        [
          {
            label: "same",
            adapter: guardAdapter,
            expectedContext: {
              status: "fulfilled",
              report: { totalWindow: 100_000, freeSpace: 50_000 },
            },
            expectedPresence: true,
          },
          {
            label: "same",
            adapter: guardAdapter,
            expectedContext: {
              status: "fulfilled",
              report: { totalWindow: 100_000, freeSpace: 50_000 },
            },
            expectedPresence: true,
          },
        ],
        { leftOrder: "context-first", rightOrder: "presence-first" },
      );

      assert.equal(invoked, 0);
      assert.equal(invalidPair.bothSessionsInFlight, false);
      assert.ok(
        invalidPair.problems.includes("instances need distinct labels"),
      );
      assert.ok(
        invalidPair.problems.includes(
          "paired sessions need opposite expected presence answers",
        ),
      );
      assert.ok(
        invalidPair.problems.includes(
          "paired sessions need distinct expected context reports",
        ),
      );
    },
  );
});

test("preserves capability object receivers for contextSize and presence", async () => {
  class ContextCapability {
    constructor(gate, recoveryReport) {
      this.supported = true;
      this.gate = gate;
      this.recoveryReport = recoveryReport;
      this.calls = 0;
    }

    async use() {
      this.calls += 1;
      if (this.calls === 1) {
        return this.gate.promise;
      }
      return { ...this.recoveryReport };
    }
  }

  class PresenceCapability {
    constructor(gate) {
      this.supported = true;
      this.gate = gate;
      this.calls = 0;
    }

    async use() {
      this.calls += 1;
      if (this.calls === 1) {
        return this.gate.promise;
      }
      return "present";
    }
  }

  const contextGate = createControlledPromise();
  const presenceGate = createControlledPromise();
  const initialReport = { totalWindow: 300_000, freeSpace: 210_000 };
  const recoveredReport = { totalWindow: 300_000, freeSpace: 195_000 };

  const adapter = {
    agent: "codex",
    contextSize: new ContextCapability(contextGate, recoveredReport),
    presence: new PresenceCapability(presenceGate),
  };

  const result = await checkContextPresenceOverlap(adapter, {
    order: "presence-first",
    expectedContext: { status: "fulfilled", report: initialReport },
    expectedPresence: true,
    completeContext: () => contextGate.resolve({ ...initialReport }),
    completePresence: () => presenceGate.resolve("present"),
    recovery: {
      expectedContext: recoveredReport,
      expectedPresence: true,
    },
  });

  assert.deepEqual(result.problems, []);
  assert.equal(result.overlapped, true);
  assert.deepEqual(result.contextResult, {
    status: "fulfilled",
    report: initialReport,
  });
  assert.equal(result.presenceResult, true);
  assert.deepEqual(result.recoveryContext, {
    status: "fulfilled",
    report: recoveredReport,
  });
  assert.equal(result.recoveryPresence, true);
});
