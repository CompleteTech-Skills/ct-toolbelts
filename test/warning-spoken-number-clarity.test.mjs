import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { spokenScoreWarning } from "../packages/picker/src/warning-spoken-number-clarity.ts";

const examples = [
  {
    count: 20,
    tokens: 900,
    context: { totalContext: 1_000_000 },
    score: "14.5",
    level: "Good",
    threshold: "Warning starts at 25.",
  },
  {
    count: 20,
    tokens: 300,
    context: { totalContext: 200_000 },
    score: "17.5",
    level: "Good",
    threshold: "Warning starts at 25.",
  },
  {
    count: 20,
    tokens: 900,
    context: { totalContext: 200_000 },
    score: "32.5",
    level: "Warning",
    threshold: "Warning starts at 25.",
  },
  {
    count: 20,
    tokens: 300,
    context: { totalContext: 32_000 },
    score: "56.9",
    level: "Slow down",
    threshold: "Slow down starts at 50.",
  },
  {
    count: 20,
    tokens: 900,
    context: { freeContext: 60_000 },
    score: "85",
    level: "Strong warning",
    threshold: "Strong warning starts at 75.",
  },
];

function scoreFor({ count, tokens, context }) {
  return calculateLoadScore({
    items: Array.from({ length: count }, () => ({
      kind: "tool",
      tokens,
      loaded: true,
    })),
    ...context,
  });
}

test("speaks each documented score beside its level and threshold", () => {
  for (const example of examples) {
    const text = spokenScoreWarning(scoreFor(example), DEFAULT_SCORE_SETTINGS, {
      estimate: false,
      personPresent: true,
    });
    assert.ok(
      text.includes(`Load score ${example.score}. Level: ${example.level}.`),
      text,
    );
    assert.ok(text.includes(example.threshold), text);
    if (example.score === "56.9") {
      assert.ok(
        text.includes(
          "Hey bro, slow down. This may not perform as well as you think.",
        ),
        text,
      );
    }
    assert.doesNotMatch(text, /percent/i);
  }
});

test("decimal scores around a rounded threshold use the displayed level", () => {
  const justBelow = calculateLoadScore({
    items: [{ kind: "tool", tokens: 9_776, loaded: true }],
    totalContext: 100_000,
  });
  const roundsUp = calculateLoadScore({
    items: [{ kind: "tool", tokens: 9_784, loaded: true }],
    totalContext: 100_000,
  });
  assert.equal(justBelow.display, "24.9");
  assert.equal(justBelow.level, "good");
  assert.equal(roundsUp.display, "25");
  assert.equal(roundsUp.level, "warning");

  const options = { estimate: false, personPresent: true };
  const belowText = spokenScoreWarning(
    justBelow,
    DEFAULT_SCORE_SETTINGS,
    options,
  );
  const roundedText = spokenScoreWarning(
    roundsUp,
    DEFAULT_SCORE_SETTINGS,
    options,
  );
  assert.match(belowText, /Load score 24\.9\. Level: Good\./);
  assert.match(belowText, /Warning starts at 25\./);
  assert.match(roundedText, /Load score 25\. Level: Warning\./);
  assert.match(roundedText, /Warning starts at 25\./);
});

test("custom cutoffs are validated and estimate notes distinguish item sizes from space", () => {
  const score = scoreFor(examples[3]);
  const settings = {
    warning: 30,
    slowDown: 55,
    strongWarning: 80,
    multiplier: 5,
  };
  const estimatedItems = spokenScoreWarning(score, settings, {
    estimate: true,
    personPresent: true,
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
  });
  const estimatedSpace = spokenScoreWarning(score, settings, {
    estimate: true,
    personPresent: true,
    usageBasis: "measured",
    contextBasis: "total-window",
    usageEstimate: false,
    contextEstimate: true,
  });
  assert.match(estimatedItems, /Slow down starts at 55\./);
  assert.match(estimatedItems, /Estimate: item sizes are estimated\./);
  assert.doesNotMatch(estimatedItems, /free space is estimated/);
  assert.match(
    estimatedSpace,
    /Estimate: free space is estimated from the reported window\./,
  );
  assert.doesNotMatch(estimatedSpace, /item sizes are estimated/);
});

test("custom cutoffs determine the spoken level and warning message", () => {
  const score = scoreFor({
    count: 20,
    tokens: 340,
    context: { totalContext: 100_000 },
  });
  assert.equal(score.display, "27");
  assert.equal(score.level, "warning");

  const text = spokenScoreWarning(
    score,
    {
      warning: 30,
      slowDown: 55,
      strongWarning: 80,
      multiplier: 5,
    },
    { estimate: false, personPresent: true },
  );
  assert.match(text, /Load score 27\. Level: Good\./);
  assert.match(text, /Warning starts at 30\./);
  assert.doesNotMatch(text, /Results may suffer/);
});

test("unknown capacity stays unknown and is never spoken as zero", () => {
  const unknown = calculateLoadScore({
    items: [{ kind: "tool", tokens: 300, loaded: true }],
  });
  const text = spokenScoreWarning(unknown, DEFAULT_SCORE_SETTINGS, {
    estimate: false,
    personPresent: false,
  });
  assert.match(text, /Load score unknown\. Level: Unknown\./);
  assert.match(text, /context size is not known/);
  assert.doesNotMatch(text, /score 0|starts at 0/i);
});

test("strong warning distinguishes confirmation from waiting for a person", () => {
  const score = scoreFor(examples[4]);
  const click = spokenScoreWarning(score, DEFAULT_SCORE_SETTINGS, {
    estimate: false,
    personPresent: true,
  });
  const waiting = spokenScoreWarning(score, DEFAULT_SCORE_SETTINGS, {
    estimate: false,
    personPresent: false,
  });
  assert.match(click, /A person's confirmation is required to continue\./);
  assert.match(
    waiting,
    /This load is waiting for a person; it does not have confirmation\./,
  );
});

test("invalid custom settings do not produce a guessed threshold", () => {
  const text = spokenScoreWarning(
    scoreFor(examples[3]),
    {
      warning: 60,
      slowDown: 50,
      strongWarning: 75,
      multiplier: 5,
    },
    {
      estimate: false,
      personPresent: true,
    },
  );
  assert.match(
    text,
    /threshold is unavailable because score settings are invalid/i,
  );
  assert.doesNotMatch(text, /starts at 50/);
});
