import assert from "node:assert/strict";
import test from "node:test";
import {
  checkReportAction,
  runReportAction,
} from "../packages/core/src/report-limits.ts";

const now = new Date("2026-12-30T12:00:00.000Z");
const options = { holds: [], maxHoldsPerDay: 2, now };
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
    const result = await runReportAction(action, tools, options);
    assert.deepEqual(result, { allowed: true, action });
    assert.deepEqual(calls, [expected[index]]);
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
      { type: "scan-version", belt: value, version: "1" },
      { type: "scan-version", belt: "belt", version: value },
      { type: "hold-belt", belt: value, version: "1" },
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

test("the hold limit counts undone, malformed and future dated holds", () => {
  const hold = (at) => ({ belt: "b", version: "1", at });
  for (const holds of [
    [hold("2026-12-30T00:00:00.000Z"), hold("2026-12-29T12:00:00.001Z")],
    [hold("not-a-date"), hold("2026-12-30T11:00:00.000Z")],
    [hold("2027-01-01T00:00:00.000Z"), hold("2026-12-30T11:00:00.000Z")],
  ]) {
    assert.equal(
      checkReportAction(
        { type: "hold-belt", belt: "b", version: "1" },
        { ...options, holds },
      ).reason,
      "daily-hold-limit",
    );
  }
  assert.equal(
    checkReportAction(
      { type: "hold-belt", belt: "b", version: "1" },
      { ...options, holds: [hold("2026-12-29T11:59:59.999Z")] },
    ).allowed,
    true,
  );
});

test("refused actions make no tool calls and tool errors pass through", async () => {
  const { calls, tools } = toolSpies();
  const refused = await runReportAction(
    { type: "hold-belt", belt: "b", version: "1" },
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
