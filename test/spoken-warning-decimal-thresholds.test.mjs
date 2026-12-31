import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { spokenScoreWarning } from "../packages/picker/src/warning-spoken-number-clarity.ts";

const ordinarySettings = {
  warning: 25,
  slowDown: 50,
  strongWarning: 75,
  multiplier: 200,
};

function scoreAt(displayedScore) {
  return calculateLoadScore(
    {
      items: [{ kind: "tool", tokens: displayedScore / 100, loaded: true }],
      totalContext: 100,
      multiplier: ordinarySettings.multiplier,
    },
    -1,
  );
}

function spoken(score, settings, personPresent = true) {
  return spokenScoreWarning(score, settings, {
    estimate: false,
    personPresent,
  });
}

test("calculator scores just below, at, and above every configured boundary", () => {
  const boundaries = [
    {
      cutoff: 25,
      level: "Warning",
      below: "Good",
      threshold: "Warning starts at 25.",
    },
    {
      cutoff: 50,
      level: "Slow down",
      below: "Warning",
      threshold: "Slow down starts at 50.",
    },
    {
      cutoff: 75,
      level: "Strong warning",
      below: "Slow down",
      threshold: "Strong warning starts at 75.",
    },
  ];

  for (const boundary of boundaries) {
    for (const [delta, expectedLevel] of [
      [-0.1, boundary.below],
      [0, boundary.level],
      [0.1, boundary.level],
    ]) {
      const shownScore = boundary.cutoff + delta;
      const score = scoreAt(shownScore);
      const text = spoken(score, ordinarySettings);
      assert.equal(score.display, String(shownScore));
      assert.match(
        text,
        new RegExp(`Load score ${shownScore}\\. Level: ${expectedLevel}\\.`),
      );
      const expectedThreshold =
        expectedLevel === "Strong warning"
          ? "Strong warning starts at 75."
          : expectedLevel === "Slow down"
            ? "Slow down starts at 50."
            : "Warning starts at 25.";
      assert.ok(text.includes(expectedThreshold), text);
      if (expectedLevel === "Warning") {
        assert.match(text, /Results may suffer with this much loaded\./);
      } else if (
        expectedLevel === "Slow down" ||
        expectedLevel === "Strong warning"
      ) {
        assert.match(text, /Hey bro, slow down\./);
      }
      if (expectedLevel === "Strong warning") {
        assert.match(text, /A person's confirmation is required to continue\./);
        assert.match(
          spoken(score, ordinarySettings, false),
          /This load is waiting for a person; it does not have confirmation\./,
        );
      } else {
        assert.doesNotMatch(
          text,
          /confirmation is required|waiting for a person/,
        );
      }
    }
  }
});

test("a large multiplier keeps the final displayed tenth below large cutoffs", () => {
  const settings = {
    warning: 1_000_000_000_000_000,
    slowDown: 2_000_000_000_000_000,
    strongWarning: 3_000_000_000_000_000,
    multiplier: 2_000_000_000_000_000,
  };
  const below = calculateLoadScore(
    {
      items: [{ kind: "tool", tokens: 0.9999999999999999, loaded: true }],
      totalContext: 100,
      multiplier: settings.multiplier,
    },
    -1,
  );

  assert.equal(below.display, "999999999999999.9");
  assert.equal(below.level, "strong-warning");
  const waiting = spoken(below, settings, false);
  assert.match(waiting, /Load score 999999999999999\.9\. Level: Good\./);
  assert.match(waiting, /Warning starts at 1000000000000000\./);
  assert.doesNotMatch(waiting, /confirmation is required|waiting for a person/);
});

test("ordinary half-up calculator rounding keeps spoken level on the shown score", () => {
  const below = calculateLoadScore(
    {
      items: [{ kind: "tool", tokens: 0.2494, loaded: true }],
      totalContext: 100,
      multiplier: ordinarySettings.multiplier,
    },
    -1,
  );
  const roundsUp = calculateLoadScore(
    {
      items: [{ kind: "tool", tokens: 0.2496, loaded: true }],
      totalContext: 100,
      multiplier: ordinarySettings.multiplier,
    },
    -1,
  );

  assert.equal(below.display, "24.9");
  assert.equal(roundsUp.display, "25");
  assert.match(spoken(below, ordinarySettings), /Level: Good\./);
  assert.match(spoken(roundsUp, ordinarySettings), /Level: Warning\./);
});

test("unknown capacity and invalid settings keep their unavailable threshold messages", () => {
  const unknown = calculateLoadScore({
    items: [{ kind: "tool", tokens: 300, loaded: true }],
  });
  const unknownText = spoken(unknown, ordinarySettings, false);
  assert.match(unknownText, /Load score unknown\. Level: Unknown\./);
  assert.match(unknownText, /context size is not known/);
  assert.doesNotMatch(unknownText, /starts at 0/);

  const invalidText = spoken(scoreAt(56.9), {
    ...ordinarySettings,
    slowDown: 20,
  });
  assert.match(
    invalidText,
    /threshold is unavailable because score settings are invalid\./,
  );
  assert.doesNotMatch(invalidText, /starts at 20/);
});
