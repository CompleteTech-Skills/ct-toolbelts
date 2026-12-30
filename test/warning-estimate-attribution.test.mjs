import test from "node:test";
import assert from "node:assert/strict";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

const slowDownMessage =
  "Hey bro, slow down. This may not perform as well as you think.";

const levels = [
  {
    level: "good",
    score: "25",
    label: "Good",
    message: null,
    confirm: "none",
  },
  {
    level: "warning",
    score: "25",
    label: "Warning",
    message: "Results may suffer with this much loaded.",
    confirm: "none",
  },
  {
    level: "slow-down",
    score: "50",
    label: "Slow down",
    message: slowDownMessage,
    confirm: "none",
  },
  {
    level: "strong-warning",
    score: "75",
    label: "Strong warning",
    message: slowDownMessage,
    confirm: "click",
  },
];

test("plain text and structured warnings retain each level's display and behavior", async (t) => {
  for (const expected of levels) {
    await t.test(expected.level, () => {
      const warning = describeScore(
        { display: expected.score, level: expected.level },
        { estimate: false, personPresent: true },
      );
      assert.deepEqual(
        {
          score: warning.score,
          level: warning.level,
          label: warning.label,
          message: warning.message,
          note: warning.note,
          confirm: warning.confirm,
        },
        { ...expected, note: null },
      );
      assert.equal(
        scoreWarningText(warning),
        [expected.score, expected.label, expected.message]
          .filter((part) => part !== null)
          .join(" "),
      );
      assert.equal(
        mayLoad(warning, false),
        expected.level !== "strong-warning",
      );
    });
  }
});

test("attribution differentiates item, manual, missing, and reported-window estimates", async (t) => {
  const cases = [
    {
      name: "estimated item sizes",
      options: {
        estimate: true,
        usageBasis: "estimated",
        contextBasis: "free-space",
        contextEstimate: false,
      },
      note: "Estimate: item sizes are estimated.",
    },
    {
      name: "manual capacity",
      options: {
        estimate: true,
        usageBasis: "reported",
        contextBasis: "user-setting",
        contextEstimate: true,
      },
      note: "Estimate: context size uses your setting.",
    },
    {
      name: "missing capacity",
      options: {
        estimate: true,
        usageBasis: "reported",
        contextBasis: "unknown",
        contextEstimate: true,
      },
      note: "Estimate: context capacity is unknown.",
    },
    {
      name: "reported window used for a mid-session estimate",
      options: {
        estimate: true,
        usageBasis: "reported",
        contextBasis: "total-window",
        contextEstimate: true,
      },
      note: "Estimate: free space is estimated from the reported window.",
    },
    {
      name: "reported window and estimated item sizes",
      options: {
        estimate: true,
        usageBasis: "estimated",
        contextBasis: "total-window",
        contextEstimate: true,
      },
      note: "Estimate: item sizes are estimated and free space is estimated from the reported window.",
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, () => {
      const warning = describeScore(
        { display: "50", level: "slow-down" },
        { ...scenario.options, personPresent: true },
      );
      assert.equal(warning.note, scenario.note);
      assert.equal(
        scoreWarningText(warning),
        `50 Slow down ${slowDownMessage} ${scenario.note}`,
      );
    });
  }
});

test("unknown capacity has no score and keeps its warning structure", () => {
  const warning = describeScore(
    { display: "unknown", level: null },
    {
      estimate: true,
      usageBasis: "estimated",
      contextBasis: "unknown",
      usageEstimate: true,
      contextEstimate: true,
      personPresent: true,
    },
  );
  assert.deepEqual(warning, {
    score: "unknown",
    level: null,
    label: "Unknown",
    symbol: "?",
    message: null,
    note: "The context size is not known, so there is no score. Estimate: item sizes are estimated and context capacity is unknown.",
    confirm: "none",
  });
  assert.equal(
    scoreWarningText(warning),
    "unknown Unknown The context size is not known, so there is no score. Estimate: item sizes are estimated and context capacity is unknown.",
  );
});

test("legacy estimate-only wording remains unchanged", () => {
  const warning = describeScore(
    { display: "25", level: "warning" },
    { estimate: true, personPresent: true },
  );
  assert.equal(
    warning.note,
    "Estimate: the agent did not report its context size.",
  );
});
