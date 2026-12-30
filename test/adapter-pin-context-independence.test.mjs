import assert from "node:assert/strict";
import test from "node:test";
import { checkPinContextIndependence } from "../packages/adapters/src/adapter-pin-context-independence.ts";

const unsupported = (reason) => ({ supported: false, reason });

const LEFT_SPEC = {
  label: "session-alpha",
  project: "/work/project-alpha",
  expectedContext: { totalWindow: 120000, freeSpace: 84000 },
};

const RIGHT_SPEC = {
  label: "session-beta",
  project: "/work/project-beta",
  expectedContext: { totalWindow: 240000, freeSpace: 175000 },
};

function makePair({
  misrouteContextToPendingPin = false,
  latchMisroutedSession = false,
  unsupportedPinOn = null,
  unsupportedContextOn = null,
  rejectNextContextOn = null,
} = {}) {
  const specs = [
    { key: "left", ...LEFT_SPEC },
    { key: "right", ...RIGHT_SPEC },
  ];
  const byProject = new Map(specs.map((spec) => [spec.project, spec]));
  let activePendingPinProject = null;
  let latchedProject = null;
  const rejectedOnce = new Set();

  const fixtures = specs.map((spec) => {
    const deliveredPins = [];
    const adapter = {
      agent: "claude-code",
      pinning:
        unsupportedPinOn === spec.key
          ? unsupported("pinning not supported in this session")
          : {
              supported: true,
              use: {
                select: async (pin) => {
                  activePendingPinProject = pin.project;
                  return { by: "server" };
                },
                deliver: async (pin) => {
                  deliveredPins.push({ ...pin });
                  if (activePendingPinProject === pin.project) {
                    activePendingPinProject = null;
                  }
                },
              },
            },
      contextSize:
        unsupportedContextOn === spec.key
          ? unsupported("context size not supported in this session")
          : {
              supported: true,
              use: async () => {
                if (
                  rejectNextContextOn === spec.key &&
                  !rejectedOnce.has(spec.key)
                ) {
                  rejectedOnce.add(spec.key);
                  throw new Error(`context read failed on ${spec.label}`);
                }
                if (
                  misrouteContextToPendingPin &&
                  activePendingPinProject !== null
                ) {
                  if (latchMisroutedSession) {
                    latchedProject = activePendingPinProject;
                  }
                  const wrong = byProject.get(activePendingPinProject);
                  if (wrong) return { ...wrong.expectedContext };
                }
                if (latchMisroutedSession && latchedProject !== null) {
                  const wrong = byProject.get(latchedProject);
                  if (wrong) return { ...wrong.expectedContext };
                }
                return { ...spec.expectedContext };
              },
            },
    };
    return {
      label: spec.label,
      project: spec.project,
      expectedContext: spec.expectedContext,
      adapter,
      inspectDeliveredPins: () => deliveredPins.map((pin) => ({ ...pin })),
    };
  });

  return [fixtures[0], fixtures[1]];
}

test("paired independent sessions pass in both resolution orders and follow-up reads", async () => {
  const result = await checkPinContextIndependence(makePair());
  assert.deepEqual(result, {
    problems: [],
    unsupported: [],
    checkedOrders: ["pin-first", "context-first"],
  });
});

test("unsupported pinning on one session preserves unavailable reason and other session context", async () => {
  const result = await checkPinContextIndependence(
    makePair({ unsupportedPinOn: "left" }),
  );
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.unsupported, [
    "session-alpha: pinning unsupported (pinning not supported in this session)",
  ]);
  assert.deepEqual(result.checkedOrders, ["pin-first", "context-first"]);
});

test("unsupported contextSize on one session returns nulls without affecting the other session", async () => {
  const result = await checkPinContextIndependence(
    makePair({ unsupportedContextOn: "right" }),
  );
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.unsupported, [
    "session-beta: contextSize unsupported (context size not supported in this session)",
  ]);
  assert.deepEqual(result.checkedOrders, ["pin-first", "context-first"]);
});

test("rejected observation on one session does not corrupt the other session or later reads", async (t) => {
  await t.test(
    "rejection on right during pin-first then recovery",
    async () => {
      const result = await checkPinContextIndependence(
        makePair({ rejectNextContextOn: "right" }),
        {
          orders: ["pin-first"],
          expectContextRejectionOn: "right",
        },
      );
      assert.deepEqual(result.problems, []);
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(result.checkedOrders, ["pin-first"]);
    },
  );

  await t.test(
    "rejection on left during context-first then recovery",
    async () => {
      const result = await checkPinContextIndependence(
        makePair({ rejectNextContextOn: "left" }),
        {
          orders: ["context-first"],
          expectContextRejectionOn: "left",
        },
      );
      assert.deepEqual(result.problems, []);
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(result.checkedOrders, ["context-first"]);
    },
  );
});

test("deliberately misrouted fake is detected in both resolution orders", async () => {
  const result = await checkPinContextIndependence(
    makePair({ misrouteContextToPendingPin: true }),
  );
  assert.ok(
    result.problems.some((problem) =>
      problem.includes(
        "(pin-first): contextSize returned wrong session report",
      ),
    ),
    `expected pin-first misroute problem, got: ${result.problems.join("; ")}`,
  );
  assert.ok(
    result.problems.some((problem) =>
      problem.includes(
        "(context-first): contextSize returned wrong session report",
      ),
    ),
    `expected context-first misroute problem, got: ${result.problems.join("; ")}`,
  );
});

test("detects a misroute during a pin lookup that clears after one microtask", async () => {
  let pendingProject = null;
  const specs = [LEFT_SPEC, RIGHT_SPEC];
  const byProject = new Map(specs.map((spec) => [spec.project, spec]));
  const fixtures = specs.map((spec) => ({
    ...spec,
    adapter: {
      agent: "claude-code",
      pinning: {
        supported: true,
        use: {
          async select(pin) {
            pendingProject = pin.project;
            await Promise.resolve();
            pendingProject = null;
            return { by: "server" };
          },
          async deliver() {},
        },
      },
      contextSize: {
        supported: true,
        async use() {
          if (pendingProject !== null) {
            return { ...byProject.get(pendingProject).expectedContext };
          }
          return { ...spec.expectedContext };
        },
      },
    },
  }));

  const result = await checkPinContextIndependence(fixtures);
  assert.ok(
    result.problems.some((problem) =>
      problem.includes(
        "(pin-first): contextSize returned wrong session report",
      ),
    ),
    `expected pin-first misroute problem, got: ${result.problems.join("; ")}`,
  );
  assert.ok(
    result.problems.some((problem) =>
      problem.includes(
        "(context-first): contextSize returned wrong session report",
      ),
    ),
    `expected context-first misroute problem, got: ${result.problems.join("; ")}`,
  );
});

test("starts context reads inside a selector pending window after its first await", async () => {
  let pendingProject = null;
  const specs = [LEFT_SPEC, RIGHT_SPEC];
  const byProject = new Map(specs.map((spec) => [spec.project, spec]));
  const fixtures = specs.map((spec) => {
    let pending;
    let selectorRelease;
    return {
      ...spec,
      waitForPinPending: async () => {
        await pending;
        return () => selectorRelease();
      },
      adapter: {
        agent: "claude-code",
        pinning: {
          supported: true,
          use: {
            async select(pin) {
              let markPending;
              let releaseSelector;
              pending = new Promise((resolve) => {
                markPending = resolve;
              });
              selectorRelease = () => releaseSelector();
              const gate = new Promise((resolve) => {
                releaseSelector = resolve;
              });
              await Promise.resolve();
              pendingProject = pin.project;
              markPending();
              await gate;
              pendingProject = null;
              return { by: "server" };
            },
            async deliver() {},
          },
        },
        contextSize: {
          supported: true,
          async use() {
            if (pendingProject !== null) {
              return { ...byProject.get(pendingProject).expectedContext };
            }
            return { ...spec.expectedContext };
          },
        },
      },
    };
  });

  const result = await checkPinContextIndependence(fixtures);
  for (const order of ["pin-first", "context-first"]) {
    assert.ok(
      result.problems.some((problem) =>
        problem.includes(
          `(${order}): contextSize returned wrong session report`,
        ),
      ),
      `expected ${order} misroute problem, got: ${result.problems.join("; ")}`,
    );
  }
});

test("preserves pinning and context capability receivers", async () => {
  class PinUse {
    constructor(tag) {
      this.tag = tag;
      this.delivered = false;
    }

    async select() {
      assert.ok(this.tag.startsWith("pin-"));
      return { by: "server" };
    }

    async deliver() {
      assert.ok(this.tag.startsWith("pin-"));
      this.delivered = true;
    }
  }

  class ContextUse {
    constructor(report) {
      this.report = report;
    }

    async use() {
      return { ...this.report };
    }
  }

  const fixtures = [LEFT_SPEC, RIGHT_SPEC].map((spec, index) => {
    const pinUse = new PinUse(`pin-${index}`);
    const contextUse = new ContextUse(spec.expectedContext);
    return {
      ...spec,
      adapter: {
        agent: "claude-code",
        pinning: {
          supported: true,
          use: pinUse,
        },
        contextSize: Object.assign(contextUse, { supported: true }),
      },
      inspectDeliveredPins: () =>
        pinUse.delivered
          ? [
              {
                belt: "adapter-pin-context-check",
                agent: "claude-code",
                project: spec.project,
              },
            ]
          : [],
    };
  });

  const result = await checkPinContextIndependence(fixtures);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.checkedOrders, ["pin-first", "context-first"]);
});

test("latched misrouting is also detected on the later follow-up call", async () => {
  const result = await checkPinContextIndependence(
    makePair({
      misrouteContextToPendingPin: true,
      latchMisroutedSession: true,
    }),
  );
  assert.ok(
    result.problems.some((problem) =>
      problem.includes("follow-up contextSize returned wrong session report"),
    ),
    `expected follow-up misroute problem, got: ${result.problems.join("; ")}`,
  );
});

test("rejects fixtures without distinct projects or capacities", async () => {
  const [left, right] = makePair();
  const sameProjectResult = await checkPinContextIndependence([
    left,
    { ...right, project: left.project },
  ]);
  assert.ok(
    sameProjectResult.problems.includes("instances need distinct projects"),
  );
  assert.deepEqual(sameProjectResult.checkedOrders, []);

  const sameContextResult = await checkPinContextIndependence([
    left,
    { ...right, expectedContext: { ...left.expectedContext } },
  ]);
  assert.ok(
    sameContextResult.problems.includes(
      "instances need distinct context capacities",
    ),
  );
  assert.deepEqual(sameContextResult.checkedOrders, []);
});
