import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

const warningMessage = "Results may suffer with this much loaded.";
const slowMessage =
  "Hey bro, slow down. This may not perform as well as you think.";
const estimateNote = "Estimate: item sizes are estimated.";

const levels = {
  good: { label: "Good", symbol: "+", message: null },
  warning: { label: "Warning", symbol: "!", message: warningMessage },
  "slow-down": { label: "Slow down", symbol: ">", message: slowMessage },
  "strong-warning": {
    label: "Strong warning",
    symbol: "!!",
    message: slowMessage,
  },
};

const tool = (tokens) => ({ kind: "tool", loaded: true, tokens });

function checkPreview({ items, groups, expected, firstReached }) {
  // At 25,000 tokens each item contributes 0.5 plus 0.01 per token.
  const sequence = calculateLoadScoreSequence({
    initial: { items, totalContext: 25_000 },
    groups,
  });
  const rows = [{ step: 0, score: sequence.initial }, ...sequence.steps];
  assert.equal(rows.length, groups.length + 1);
  assert.equal(rows.length, expected.length);
  assert.deepEqual(sequence.firstReached, firstReached);

  for (const estimate of [false, true]) {
    const note = estimate ? estimateNote : null;
    for (const personPresent of [false, true]) {
      const action = personPresent ? "click" : "waiting";
      const previews = rows.map(({ step, score }, index) => {
        const [display, level] = expected[index];
        const { label, symbol, message } = levels[level];
        const context = `step ${index}, personPresent=${personPresent}, estimate=${estimate}`;
        assert.equal(step, index, context);
        assert.equal(score.display, display, context);
        assert.equal(score.level, level, context);

        const warning = describeScore(score, {
          personPresent,
          estimate,
          usageEstimate: estimate,
          contextBasis: "total-window",
        });
        assert.deepEqual(
          warning,
          {
            score: display,
            level,
            label,
            symbol,
            message,
            note,
            confirm: level === "strong-warning" ? action : "none",
          },
          context,
        );
        const text = scoreWarningText(warning);
        assert.equal(
          text,
          [display, label, message, note].filter(Boolean).join(" "),
          context,
        );
        return { step, text, confirm: warning.confirm };
      });

      // A stronger message also counts for any level skipped by a group.
      const first = (matches) => previews.find(matches)?.step ?? null;
      assert.deepEqual(
        {
          warning: first(
            ({ text }) =>
              text.includes(warningMessage) || text.includes(slowMessage),
          ),
          slowDown: first(({ text }) => text.includes(slowMessage)),
          strongWarning: first(({ text }) => text.includes(" Strong warning ")),
        },
        sequence.firstReached,
      );
      assert.equal(
        first(({ confirm }) => confirm === action),
        sequence.firstReached.strongWarning,
      );
    }
  }
}

for (const [start, tokens] of [
  [24.95, 2445],
  [24.96, 2446],
]) {
  test(`groups starting at ${start} round up to 25, 50 and 75`, () => {
    checkPreview({
      items: [],
      groups: [[tool(tokens)], [], [tool(2450)], [tool(2450)], [tool(450)]],
      expected: [
        ["0", "good"],
        ["25", "warning"],
        ["25", "warning"],
        ["50", "slow-down"],
        ["75", "strong-warning"],
        ["80", "strong-warning"],
      ],
      firstReached: { warning: 1, slowDown: 3, strongWarning: 4 },
    });
  });
}

test("24.94, 49.94 and 74.94 stay below their next levels without a confirmation", () => {
  checkPreview({
    items: [],
    groups: [[tool(2444)], [tool(2450)], [tool(2450)]],
    expected: [
      ["0", "good"],
      ["24.9", "good"],
      ["49.9", "warning"],
      ["74.9", "slow-down"],
    ],
    firstReached: { warning: 2, slowDown: 3, strongWarning: null },
  });
});

test("an initial warning jumps straight to strong warning in one group", () => {
  checkPreview({
    items: [tool(2445)],
    groups: [[], [tool(2450), tool(2450)], []],
    expected: [
      ["25", "warning"],
      ["25", "warning"],
      ["75", "strong-warning"],
      ["75", "strong-warning"],
    ],
    firstReached: { warning: 0, slowDown: 2, strongWarning: 2 },
  });
});

test("an initial strong warning needs confirmation even with no additions", () => {
  checkPreview({
    items: [tool(7445)],
    groups: [],
    expected: [["75", "strong-warning"]],
    firstReached: { warning: 0, slowDown: 0, strongWarning: 0 },
  });
});

test("a grouped preview can finish without any warning", () => {
  checkPreview({
    items: [],
    groups: [[], [tool(1000), tool(1394)]],
    expected: [
      ["0", "good"],
      ["0", "good"],
      ["24.9", "good"],
    ],
    firstReached: { warning: null, slowDown: null, strongWarning: null },
  });
});

test("a first group showing Slow down also marks the first warning", () => {
  checkPreview({
    items: [],
    groups: [[tool(2445), tool(2450)], [tool(2450)]],
    expected: [
      ["0", "good"],
      ["50", "slow-down"],
      ["75", "strong-warning"],
    ],
    firstReached: { warning: 1, slowDown: 1, strongWarning: 2 },
  });
});
