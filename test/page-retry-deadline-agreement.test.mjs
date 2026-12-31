import assert from "node:assert/strict";
import test from "node:test";
import { planParallelRetryAt } from "../packages/core/src/parallel-retry-at-plan.ts";
import { selectParallelPageRetries } from "../packages/core/src/parallel-page-retry-selection.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function createFakeClock(initialMs) {
  let nowMs = initialMs;
  return {
    now: () => nowMs,
    set(nextMs) {
      nowMs = nextMs;
    },
  };
}

test("retry deadline previews agree with page selections as sources disappear and return", async () => {
  const retryAt = 500;
  const clock = createFakeClock(retryAt - 1);
  const calls = [];
  const makeSource = (name, answer) => ({
    source: name,
    async search(input) {
      calls.push({ source: name, input });
      return answer;
    },
  });
  const alpha = makeSource("alpha", {
    ok: false,
    kind: "limit-reached",
    message: "alpha is limited",
    retryAt,
  });
  const beta = makeSource("beta", {
    ok: false,
    kind: "offline",
    message: "beta is offline",
    retryAt,
  });
  const success = makeSource("success", {
    ok: true,
    results: [{ id: "kept" }],
  });
  const noDeadline = makeSource("no-deadline", {
    ok: false,
    kind: "sign-in-needed",
    message: "sign in first",
  });
  const originalRequests = [
    { source: "alpha", input: { text: "alpha query", page: 3 } },
    { source: "beta", input: { text: "beta query", page: 8 } },
    { source: "success", input: { text: "successful query", page: 1 } },
    { source: "no-deadline", input: { text: "manual query", page: 6 } },
    {
      source: "missing-request",
      input: { text: "unavailable query", page: 9 },
    },
  ];

  const completed = await searchAllSources(
    [alpha, beta, success, noDeadline],
    "initial partial query",
    { timeLimitMs: 1000 },
  );
  assert.deepEqual(
    calls.map(({ source }) => source),
    ["alpha", "beta", "success", "no-deadline"],
  );
  calls.length = 0;

  const at = (sources, requests) => {
    const plan = planParallelRetryAt(completed, clock.now());
    const selection = selectParallelPageRetries(
      sources,
      requests,
      completed,
      clock.now(),
    );
    return { plan, selection };
  };

  const before = at([alpha, beta, success, noDeadline], originalRequests);
  assert.deepEqual(
    before.plan.waiting.map(({ source, retryAt: deadline }) => [
      source,
      deadline,
    ]),
    [
      ["alpha", retryAt],
      ["beta", retryAt],
    ],
  );
  assert.deepEqual(before.plan.elapsed, []);
  assert.deepEqual(
    before.plan.noRetryTime.map(({ source, reason }) => [source, reason]),
    [["no-deadline", "sign-in-needed"]],
  );
  assert.deepEqual(
    before.selection.requests.map(({ source, input }) => [
      source.source,
      input,
    ]),
    [["no-deadline", { text: "manual query", page: 6 }]],
  );

  // Alpha is temporarily absent before its deadline; neither estimate sends anything.
  clock.set(retryAt - 1);
  const whileAlphaMissing = at([beta, success, noDeadline], originalRequests);
  assert.deepEqual(
    whileAlphaMissing.selection.unavailable.filter(({ source }) =>
      ["alpha", "beta"].includes(source),
    ),
    [
      { source: "alpha", reason: "retry-not-due", retryAt },
      { source: "beta", reason: "retry-not-due", retryAt },
    ],
  );

  clock.set(retryAt);
  const atDeadline = at(
    [beta, success, noDeadline],
    originalRequests.filter(({ source }) => source !== "no-deadline"),
  );
  assert.deepEqual(atDeadline.plan.waiting, []);
  assert.deepEqual(
    atDeadline.plan.elapsed.map(({ source, overdueMs }) => [source, overdueMs]),
    [
      ["alpha", 0],
      ["beta", 0],
    ],
  );
  assert.deepEqual(
    atDeadline.selection.requests.map(({ source, input }) => [
      source.source,
      input,
    ]),
    [["beta", { text: "beta query", page: 8 }]],
  );
  assert.deepEqual(atDeadline.selection.unavailable, [
    { source: "alpha", reason: "source-unavailable" },
    { source: "no-deadline", reason: "request-unavailable" },
  ]);

  clock.set(retryAt + 25);
  const restored = at([alpha, beta, success, noDeadline], originalRequests);
  assert.deepEqual(
    restored.plan.elapsed.map(({ source }) => source),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    restored.selection.requests.map(({ source, input }) => [
      source.source,
      input,
    ]),
    [
      ["alpha", { text: "alpha query", page: 3 }],
      ["beta", { text: "beta query", page: 8 }],
      ["no-deadline", { text: "manual query", page: 6 }],
    ],
  );
  assert.deepEqual(restored.selection.unavailable, []);
  assert.deepEqual(restored.plan.waiting, []);
  assert.deepEqual(
    restored.plan.noRetryTime.map(({ source }) => source),
    ["no-deadline"],
  );
  assert.deepEqual(
    calls,
    [],
    "planning and selection must not call connectors",
  );
});
