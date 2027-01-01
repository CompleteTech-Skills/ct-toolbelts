import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  createWarningCapacityExplanation,
  toggleWarningCapacityExplanation,
} from "../packages/picker/src/warning-capacity-explanation.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const examples = [
  { count: 20, tokens: 900, totalContext: 1_000_000, display: "14.5" },
  { count: 20, tokens: 300, totalContext: 200_000, display: "17.5" },
  { count: 20, tokens: 900, totalContext: 200_000, display: "32.5" },
  { count: 20, tokens: 300, totalContext: 32_000, display: "56.9" },
  { count: 20, tokens: 900, freeContext: 60_000, display: "85" },
];

function makeExample(example, expanded = false) {
  const input = {
    items: Array.from({ length: example.count }, () => ({
      kind: "tool",
      tokens: example.tokens,
      loaded: true,
    })),
    ...(example.totalContext === undefined
      ? { freeContext: example.freeContext }
      : { totalContext: example.totalContext }),
  };
  const score = calculateLoadScore(input);
  assert.equal(score.display, example.display);
  const warning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  return createWarningCapacityExplanation({ warning, score, input, expanded });
}

test("expands and returns the five documented score explanations", async (t) => {
  for (const [index, example] of examples.entries()) {
    await t.test(`example ${index + 1}`, () => {
      const compact = makeExample(example);
      assert.equal(compact.expanded, false);
      assert.equal(compact.warning.score, example.display);
      const shown = toggleWarningCapacityExplanation(compact, "expand");
      assert.equal(shown.expanded, true);
      assert.match(shown.explanation, /Counted items: 20/);
      assert.match(shown.explanation, /Counted tokens:/);
      assert.equal(shown.warning.confirm, compact.warning.confirm);
      assert.equal(shown.warning.level, compact.warning.level);
      assert.match(renderUpdate(shown.view).main, /Hide context explanation/);
      const returned = toggleWarningCapacityExplanation(shown, "return");
      assert.equal(returned.expanded, false);
      assert.equal(returned.warning.score, compact.warning.score);
      assert.equal(returned.warning.message, compact.warning.message);
      assert.equal(returned.warning.confirm, compact.warning.confirm);
    });
  }
});

test("distinguishes start window from free space plus resident tokens", () => {
  const start = makeExample(examples[0], true);
  assert.match(start.explanation, /Starting context window: 1,000,000 tokens/);

  const later = createWarningCapacityExplanation({
    warning: describeScore(
      calculateLoadScore({
        items: [
          {
            kind: "skill",
            tokens: 500,
            loaded: true,
            resident: true,
            residentTokens: 700,
          },
        ],
        freeContext: 60_000,
      }),
      { estimate: false, personPresent: true },
    ),
    score: calculateLoadScore({
      items: [
        {
          kind: "skill",
          tokens: 500,
          loaded: true,
          resident: true,
          residentTokens: 700,
        },
      ],
      freeContext: 60_000,
    }),
    input: {
      items: [
        {
          kind: "skill",
          tokens: 500,
          loaded: true,
          resident: true,
          residentTokens: 700,
        },
      ],
      freeContext: 60_000,
    },
    expanded: true,
  });
  assert.match(
    later.explanation,
    /60,000 free tokens \+ 700 measured resident tokens = 60,700 tokens/,
  );
});

test("uses only resident tokens included in score capacity", () => {
  const cases = [
    {
      kind: "skill",
      tokens: 500,
      loaded: false,
      resident: true,
      inContext: false,
    },
    {
      kind: "tool",
      tokens: 500,
      loaded: true,
      resident: true,
      definitionInContext: false,
    },
  ];

  for (const item of cases) {
    const input = { items: [item], freeContext: 60_000 };
    const score = calculateLoadScore(input);
    const explanation = createWarningCapacityExplanation({
      warning: describeScore(score, { estimate: false, personPresent: true }),
      score,
      input,
      expanded: true,
    });

    assert.equal(score.contextCapacity, 60_000);
    assert.match(
      explanation.explanation,
      /60,000 free tokens \+ 0 measured resident tokens = 60,000 tokens/,
    );
  }
});

test("applies the score count adjustment to resident capacity validation", () => {
  const input = {
    items: [{ kind: "skill", tokens: 7, loaded: true, resident: true }],
    residentTokens: 0,
    residentCount: Number.MAX_SAFE_INTEGER,
    freeContext: 1000,
  };
  const score = calculateLoadScore(input, -1);
  const warning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  const explanation = createWarningCapacityExplanation({
    warning,
    score,
    input,
    itemCountAdjustment: -1,
    expanded: true,
  });

  assert.equal(score.itemCount, Number.MAX_SAFE_INTEGER);
  assert.match(
    explanation.explanation,
    /1,000 free tokens \+ 7 measured resident tokens = 1,007 tokens/,
  );
});

test("keeps explanation text after unload and replaces it when measurements change", () => {
  const beforeUnload = makeExample(examples[4], true);
  const returned = toggleWarningCapacityExplanation(beforeUnload, "return");
  const reopened = toggleWarningCapacityExplanation(returned, "expand");
  assert.equal(reopened.explanation, beforeUnload.explanation);

  const changed = makeExample(
    { count: 20, tokens: 900, totalContext: 100_000, display: "55" },
    true,
  );
  assert.notEqual(changed.explanation, beforeUnload.explanation);
  assert.match(changed.explanation, /Starting context window: 100,000 tokens/);
});

test("states when capacity is unavailable without inventing a percentage", () => {
  const score = calculateLoadScore({
    items: [{ kind: "tool", tokens: 900, loaded: true }],
  });
  const explanation = createWarningCapacityExplanation({
    warning: describeScore(score, { estimate: true, personPresent: false }),
    score,
    input: { items: [{ kind: "tool", tokens: 900, loaded: true }] },
    expanded: true,
  });
  assert.match(explanation.explanation, /Context capacity: unavailable/);
  assert.match(
    explanation.explanation,
    /percentage used and capacity-based score are unavailable/,
  );
  assert.doesNotMatch(explanation.explanation, /\d+(?:\.\d+)?%/);
  assert.equal(explanation.warning.confirm, "none");
});

test("labels the keyboard action and announces expansion and return", () => {
  const compact = makeExample(examples[2]);
  const collapsedHtml = renderUpdate(compact.view).main;
  assert.match(collapsedHtml, /aria-expanded="false"/);
  assert.match(collapsedHtml, /Show how available context was calculated/);
  const expanded = toggleWarningCapacityExplanation(compact, "expand");
  assert.match(renderUpdate(expanded.view).main, /aria-expanded="true"/);
  assert.match(expanded.view.announcement, /Context explanation shown/);
  const returned = toggleWarningCapacityExplanation(expanded, "return");
  assert.match(returned.view.announcement, /Context explanation hidden/);
});
