import assert from "node:assert/strict";
import test from "node:test";
import {
  HoldCapacity,
  checkReportAction,
  runReportAction,
} from "../packages/core/src/report-limits.ts";

const now = new Date("2026-12-30T12:00:00.000Z");
const options = {
  holds: [],
  maxHoldsPerDay: 1000,
  now,
  holdCapacity: new HoldCapacity(),
};
const actions = [
  { type: "confirm-receipt", reportId: "report-1" },
  { type: "scan-version", belt: "sample-belt", version: "1.0.0" },
  { type: "hold-belt", belt: "sample-belt", version: "1.0.0" },
  { type: "draft-reply", reportId: "report-1", text: "Thanks for reporting." },
];

function toolSpies() {
  const calls = [];
  const tools = Object.fromEntries(
    ["confirmReceipt", "scanVersion", "holdBelt", "draftReply"].map((name) => [
      name,
      async (...args) => calls.push([name, ...args]),
    ]),
  );
  return { calls, tools };
}

test("the four allowed actions call exactly their matching tool once", async () => {
  const expected = [
    ["confirmReceipt", "report-1"],
    ["scanVersion", "sample-belt", "1.0.0"],
    ["holdBelt", "sample-belt", "1.0.0"],
    ["draftReply", "report-1", "Thanks for reporting."],
  ];
  for (const [index, action] of actions.entries()) {
    const { calls, tools } = toolSpies();
    const actionOptions =
      action.type === "hold-belt"
        ? {
            ...options,
            holdEvidence: {
              type: "scanner-finding",
              belt: action.belt,
              version: action.version,
            },
          }
        : options;
    const result = await runReportAction(action, tools, actionOptions);
    assert.deepEqual(result, { allowed: true, action });
    assert.deepEqual(calls, [expected[index]]);
  }
});

test("holds require evidence tied to the exact belt and version", async () => {
  const hold = { type: "hold-belt", belt: "sample-belt", version: "1.0.0" };
  const evidenceTypes = ["scanner-finding", "repo-gone", "owner-changed"];

  for (const type of evidenceTypes) {
    const { calls, tools } = toolSpies();
    const evidence = { type, belt: hold.belt, version: hold.version };
    assert.deepEqual(
      await runReportAction(hold, tools, {
        ...options,
        holdEvidence: evidence,
      }),
      { allowed: true, action: hold },
    );
    assert.deepEqual(calls, [["holdBelt", hold.belt, hold.version]]);
  }

  for (const holdEvidence of [
    undefined,
    { type: "scanner-finding", belt: "other-belt", version: hold.version },
    { type: "scanner-finding", belt: hold.belt, version: "2.0.0" },
    { type: "user-report", belt: hold.belt, version: hold.version },
    {
      type: "scanner-finding",
      belt: hold.belt,
      version: hold.version,
      report: "bad",
    },
  ]) {
    const { calls, tools } = toolSpies();
    const result = await runReportAction(hold, tools, {
      ...options,
      holdEvidence,
    });
    assert.deepEqual(result, {
      allowed: false,
      reason: "no-evidence",
      needsPerson: true,
    });
    assert.deepEqual(calls, []);
  }
});

test("release, delete, publish, run and unknown actions are refused", async () => {
  for (const action of [
    { type: "release-belt", belt: "sample-belt", version: "1.0.0" },
    { type: "delete-report", reportId: "report-1" },
    { type: "publish-advisory", reportId: "report-1" },
    { type: "run-skill", belt: "sample-belt", version: "1.0.0" },
    { type: "anything-else" },
  ]) {
    const { calls, tools } = toolSpies();
    assert.deepEqual(checkReportAction(action, options), {
      allowed: false,
      reason: "not-allowed",
      needsPerson: true,
    });
    assert.equal(
      (await runReportAction(action, tools, options)).allowed,
      false,
    );
    assert.deepEqual(calls, []);
  }
});

test("extra fields, including supplied evidence or reasons, are invalid", () => {
  for (const action of [
    { ...actions[0], evidence: "looks bad" },
    { ...actions[2], reason: "reported by user" },
  ]) {
    assert.deepEqual(checkReportAction(action, options), {
      allowed: false,
      reason: "invalid",
      needsPerson: true,
    });
  }
});

test("identifiers, names and versions have bounded non-space text", () => {
  for (const value of [
    "",
    "has space",
    "tab\there",
    "line\nbreak",
    "x".repeat(129),
  ]) {
    for (const action of [
      { type: "confirm-receipt", reportId: value },
      { type: "scan-version", belt: value, version: "1.0.0" },
      { type: "scan-version", belt: "sample-belt", version: value },
      { type: "hold-belt", belt: value, version: "1.0.0" },
      { type: "draft-reply", reportId: value, text: "" },
    ]) {
      assert.equal(checkReportAction(action, options).reason, "invalid");
    }
  }
  assert.equal(
    checkReportAction(
      { type: "draft-reply", reportId: "r", text: "x".repeat(10_000) },
      options,
    ).allowed,
    true,
  );
  assert.equal(
    checkReportAction(
      { type: "draft-reply", reportId: "r", text: "x".repeat(10_001) },
      options,
    ).reason,
    "invalid",
  );
});

test("scan and hold require belt names and SemVer values from the belt schema", async () => {
  const invalidActions = [
    { type: "scan-version", belt: "../../etc", version: "1.0.0" },
    { type: "scan-version", belt: "-leading-dash", version: "1.0.0" },
    { type: "scan-version", belt: "a".repeat(65), version: "1.0.0" },
    { type: "hold-belt", belt: "../../etc", version: "1.0.0" },
    { type: "hold-belt", belt: "-leading-dash", version: "1.0.0" },
    { type: "hold-belt", belt: "a".repeat(65), version: "1.0.0" },
    { type: "scan-version", belt: "sample-belt", version: "latest" },
    { type: "scan-version", belt: "sample-belt", version: "1.0" },
    { type: "scan-version", belt: "sample-belt", version: "1".repeat(65) },
    { type: "hold-belt", belt: "sample-belt", version: "latest" },
    { type: "hold-belt", belt: "sample-belt", version: "1.0" },
    { type: "hold-belt", belt: "sample-belt", version: "1".repeat(65) },
  ];
  for (const action of invalidActions) {
    const { calls, tools } = toolSpies();
    assert.deepEqual(checkReportAction(action, options), {
      allowed: false,
      reason: "invalid",
      needsPerson: true,
    });
    assert.equal(
      (await runReportAction(action, tools, options)).allowed,
      false,
    );
    assert.deepEqual(calls, []);
  }

  for (const action of [
    { type: "hold-belt", belt: "a".repeat(64), version: "1.0.0-rc.1+build.5" },
    { type: "scan-version", belt: "sample.belt_2", version: "0.1.0" },
  ]) {
    const actionOptions =
      action.type === "hold-belt"
        ? {
            ...options,
            holdEvidence: {
              type: "scanner-finding",
              belt: action.belt,
              version: action.version,
            },
          }
        : options;
    assert.equal(checkReportAction(action, actionOptions).allowed, true);
  }
});

test("the hold limit counts undone, malformed and future dated holds", () => {
  const hold = (at) => ({ belt: "b", version: "1", at });
  for (const holds of [
    [hold("2026-12-30T00:00:00.000Z"), hold("2026-12-29T12:00:00.001Z")],
    [hold("not-a-date"), hold("2026-12-30T11:00:00.000Z")],
    [hold("2027-01-01T00:00:00.000Z"), hold("2026-12-30T11:00:00.000Z")],
  ]) {
    assert.equal(
      checkReportAction(
        { type: "hold-belt", belt: "b", version: "1.0.0" },
        { ...options, holds, maxHoldsPerDay: 2 },
      ).reason,
      "daily-hold-limit",
    );
  }
  assert.equal(
    checkReportAction(
      { type: "hold-belt", belt: "b", version: "1.0.0" },
      {
        ...options,
        holds: [hold("2026-12-29T11:59:59.999Z")],
        holdEvidence: {
          type: "scanner-finding",
          belt: "b",
          version: "1.0.0",
        },
      },
    ).allowed,
    true,
  );
});

test("concurrent holds reserve the last daily slot before dispatch", async () => {
  const holdCapacity = new HoldCapacity();
  let finishFirst;
  const firstToolCall = new Promise((resolve) => {
    finishFirst = resolve;
  });
  const calls = [];
  const tools = {
    confirmReceipt: async () => {},
    scanVersion: async () => {},
    holdBelt: async (...args) => {
      calls.push(args);
      await firstToolCall;
    },
    draftReply: async () => {},
  };
  const actionOptions = {
    ...options,
    maxHoldsPerDay: 1,
    holdCapacity,
    holdEvidence: {
      type: "scanner-finding",
      belt: "sample-belt",
      version: "1.0.0",
    },
  };
  const first = runReportAction(
    { type: "hold-belt", belt: "sample-belt", version: "1.0.0" },
    tools,
    actionOptions,
  );
  const second = await runReportAction(
    { type: "hold-belt", belt: "other-belt", version: "1.0.0" },
    tools,
    {
      ...actionOptions,
      now: new Date(now.getTime() + 1_000),
      holdEvidence: {
        type: "scanner-finding",
        belt: "other-belt",
        version: "1.0.0",
      },
    },
  );

  assert.deepEqual(second, {
    allowed: false,
    reason: "daily-hold-limit",
    needsPerson: true,
  });
  assert.deepEqual(calls, [["sample-belt", "1.0.0"]]);
  finishFirst();
  assert.equal((await first).allowed, true);
});

test("a failed hold releases its reserved daily slot", async () => {
  const holdCapacity = new HoldCapacity();
  const action = { type: "hold-belt", belt: "sample-belt", version: "1.0.0" };
  const actionOptions = {
    ...options,
    maxHoldsPerDay: 1,
    holdCapacity,
    holdEvidence: {
      type: "scanner-finding",
      belt: action.belt,
      version: action.version,
    },
  };
  const failure = new Error("hold failed");
  await assert.rejects(
    runReportAction(
      action,
      {
        ...toolSpies().tools,
        holdBelt: async () => {
          throw failure;
        },
      },
      actionOptions,
    ),
    (error) => error === failure,
  );
  const { calls, tools } = toolSpies();
  assert.equal(
    (await runReportAction(action, tools, actionOptions)).allowed,
    true,
  );
  assert.deepEqual(calls, [["holdBelt", action.belt, action.version]]);
});

test("refused actions make no tool calls and tool errors pass through", async () => {
  const { calls, tools } = toolSpies();
  const refused = await runReportAction(
    { type: "hold-belt", belt: "b", version: "1.0.0" },
    tools,
    { ...options, maxHoldsPerDay: 0 },
  );
  assert.equal(refused.reason, "daily-hold-limit");
  assert.deepEqual(calls, []);

  const failure = new Error("tool failed");
  await assert.rejects(
    runReportAction(
      actions[0],
      {
        ...tools,
        confirmReceipt: async () => {
          throw failure;
        },
      },
      options,
    ),
    (error) => error === failure,
  );
});
