import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";

const STRONG_WARNING_BASE = {
  score: "75",
  level: "strong-warning",
  label: "Strong warning",
  symbol: "!!",
  message: SLOW_DOWN_MESSAGE,
};

const CONTROL_BASE = {
  score: "74.9",
  level: "slow-down",
  label: "Slow down",
  symbol: ">",
  message: SLOW_DOWN_MESSAGE,
};

function syntheticScore({ tokens, capacity = 100_000, freeContext }) {
  const input = {
    items: [
      {
        kind: "skill",
        tokens,
        loaded: true,
        inContext: true,
        resident: freeContext !== undefined,
      },
    ],
  };
  if (freeContext !== undefined) {
    input.freeContext = freeContext;
  } else {
    input.totalContext = capacity;
  }
  return calculateLoadScore(input);
}

function assertRawScoreClose(actual, expected) {
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `expected rawScore near ${expected}, got ${actual}`,
  );
}

function buildStrongWarningScenarios({
  estimatedContextBasis,
  estimatedContextReason,
  reportedContextBasis,
}) {
  const useFreeSpace = reportedContextBasis === "free-space";

  // All four inputs round half-up to 75 (74.95, 75.04, 74.99, 75.00).
  const bothEstimatedScore = syntheticScore({ tokens: 29_780 });
  const reportedSizesScore = syntheticScore({ tokens: 29_816 });
  const reportedWindowScore = useFreeSpace
    ? syntheticScore({ tokens: 29_796, freeContext: 70_204 })
    : syntheticScore({ tokens: 29_796 });
  const bothReportedScore = useFreeSpace
    ? syntheticScore({ tokens: 29_800, freeContext: 70_200 })
    : syntheticScore({ tokens: 29_800 });

  assertRawScoreClose(bothEstimatedScore.rawScore, 74.95);
  assertRawScoreClose(reportedSizesScore.rawScore, 75.04);
  assertRawScoreClose(reportedWindowScore.rawScore, 74.99);
  assertRawScoreClose(bothReportedScore.rawScore, 75);

  return [
    {
      name: "estimated item sizes and estimated window",
      score: bothEstimatedScore,
      report: {
        estimate: true,
        usageBasis: "estimated",
        contextBasis: estimatedContextBasis,
        usageEstimate: true,
        contextEstimate: true,
      },
      expectedNote: `Estimate: item sizes are estimated and ${estimatedContextReason}.`,
      obsolete: [],
    },
    {
      name: "reported item sizes with estimated window",
      score: reportedSizesScore,
      report: {
        estimate: true,
        usageBasis: "reported",
        contextBasis: estimatedContextBasis,
        usageEstimate: false,
        contextEstimate: true,
      },
      expectedNote: `Estimate: ${estimatedContextReason}.`,
      obsolete: [/item sizes are estimated/],
    },
    {
      name: "estimated item sizes with reported window",
      score: reportedWindowScore,
      report: {
        estimate: true,
        usageBasis: "estimated",
        contextBasis: reportedContextBasis,
        usageEstimate: true,
        contextEstimate: false,
      },
      expectedNote: "Estimate: item sizes are estimated.",
      obsolete: [new RegExp(estimatedContextReason)],
    },
    {
      name: "reported item sizes and reported window",
      score: bothReportedScore,
      report: {
        estimate: false,
        usageBasis: "reported",
        contextBasis: reportedContextBasis,
        usageEstimate: false,
        contextEstimate: false,
      },
      expectedNote: null,
      obsolete: [
        /Estimate:/,
        /item sizes are estimated/,
        new RegExp(estimatedContextReason),
      ],
    },
  ];
}

function assertStrongWarning(warning, scenario, personPresent) {
  assert.equal(warning.score, STRONG_WARNING_BASE.score);
  assert.equal(warning.level, STRONG_WARNING_BASE.level);
  assert.equal(warning.label, STRONG_WARNING_BASE.label);
  assert.equal(warning.symbol, STRONG_WARNING_BASE.symbol);
  assert.equal(warning.message, STRONG_WARNING_BASE.message);
  assert.equal(warning.note, scenario.expectedNote);
  assert.equal(warning.confirm, personPresent ? "click" : "waiting");

  const expectedText = [
    STRONG_WARNING_BASE.score,
    STRONG_WARNING_BASE.label,
    STRONG_WARNING_BASE.message,
    scenario.expectedNote,
  ]
    .filter((part) => part !== null)
    .join(" ");
  const text = scoreWarningText(warning);
  assert.equal(text, expectedText);

  for (const pattern of scenario.obsolete) {
    assert.doesNotMatch(text, pattern);
  }

  assert.equal(mayLoad(warning, false), false);
  assert.equal(mayLoad(warning, true), personPresent);
}

test("same displayed strong warning drops obsolete explanations as each source becomes reported (person present)", async (t) => {
  const groups = [
    {
      label: "user-setting window replaced by reported total window",
      estimatedContextBasis: "user-setting",
      estimatedContextReason: "context size uses your setting",
      reportedContextBasis: "total-window",
    },
    {
      label:
        "mid-session total-window estimate replaced by reported free space",
      estimatedContextBasis: "total-window",
      estimatedContextReason:
        "free space is estimated from the reported window",
      reportedContextBasis: "free-space",
    },
  ];

  for (const group of groups) {
    await t.test(group.label, async (st) => {
      const scenarios = buildStrongWarningScenarios(group);
      const displayedScores = new Set();

      for (const scenario of scenarios) {
        await st.test(scenario.name, () => {
          const warning = describeScore(scenario.score, {
            ...scenario.report,
            personPresent: true,
          });
          displayedScores.add(warning.score);
          assertStrongWarning(warning, scenario, true);
        });
      }

      assert.deepEqual([...displayedScores], ["75"]);
    });
  }
});

test("same displayed strong warning stays waiting without a person as each source becomes reported", async (t) => {
  const groups = [
    {
      label: "user-setting window replaced by reported total window",
      estimatedContextBasis: "user-setting",
      estimatedContextReason: "context size uses your setting",
      reportedContextBasis: "total-window",
    },
    {
      label:
        "mid-session total-window estimate replaced by reported free space",
      estimatedContextBasis: "total-window",
      estimatedContextReason:
        "free space is estimated from the reported window",
      reportedContextBasis: "free-space",
    },
  ];

  for (const group of groups) {
    await t.test(group.label, async (st) => {
      const scenarios = buildStrongWarningScenarios(group);
      const displayedScores = new Set();

      for (const scenario of scenarios) {
        await st.test(scenario.name, () => {
          const warning = describeScore(scenario.score, {
            ...scenario.report,
            personPresent: false,
          });
          displayedScores.add(warning.score);
          assertStrongWarning(warning, scenario, false);
        });
      }

      assert.deepEqual([...displayedScores], ["75"]);
    });
  }
});

test("adjacent lower score rounds to 74.9 Slow down without confirmation requirement", async (t) => {
  const controlScore = syntheticScore({ tokens: 29_776 });
  assertRawScoreClose(controlScore.rawScore, 74.94);

  const states = [
    {
      name: "both estimated",
      report: {
        estimate: true,
        usageBasis: "estimated",
        contextBasis: "user-setting",
        usageEstimate: true,
        contextEstimate: true,
      },
      expectedNote:
        "Estimate: item sizes are estimated and context size uses your setting.",
      obsolete: [],
    },
    {
      name: "both reported",
      report: {
        estimate: false,
        usageBasis: "reported",
        contextBasis: "total-window",
        usageEstimate: false,
        contextEstimate: false,
      },
      expectedNote: null,
      obsolete: [
        /Estimate:/,
        /item sizes are estimated/,
        /context size uses your setting/,
      ],
    },
  ];

  for (const personPresent of [true, false]) {
    for (const state of states) {
      await t.test(`${state.name} (personPresent=${personPresent})`, () => {
        const warning = describeScore(controlScore, {
          ...state.report,
          personPresent,
        });
        assert.equal(warning.score, CONTROL_BASE.score);
        assert.equal(warning.level, CONTROL_BASE.level);
        assert.equal(warning.label, CONTROL_BASE.label);
        assert.equal(warning.symbol, CONTROL_BASE.symbol);
        assert.equal(warning.message, CONTROL_BASE.message);
        assert.equal(warning.note, state.expectedNote);
        assert.equal(warning.confirm, "none");
        assert.equal(mayLoad(warning, false), true);

        const expectedText = [
          CONTROL_BASE.score,
          CONTROL_BASE.label,
          CONTROL_BASE.message,
          state.expectedNote,
        ]
          .filter((part) => part !== null)
          .join(" ");
        const text = scoreWarningText(warning);
        assert.equal(text, expectedText);

        for (const pattern of state.obsolete) {
          assert.doesNotMatch(text, pattern);
        }
      });
    }
  }
});
