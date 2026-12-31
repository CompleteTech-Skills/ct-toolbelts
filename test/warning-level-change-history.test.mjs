import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { explainWarningLevelChange } from "../packages/picker/src/warning-level-change-history.ts";

const defaultOptions = { estimate: false, personPresent: true };

function scoreAt(display, level = undefined) {
  const numeric = Number(display);
  const resolvedLevel =
    level !== undefined
      ? level
      : display === "unknown"
        ? null
        : numeric >= 75
          ? "strong-warning"
          : numeric >= 50
            ? "slow-down"
            : numeric >= 25
              ? "warning"
              : "good";
  return {
    itemCount: resolvedLevel === null ? 0 : 1,
    tokensUsed: resolvedLevel === null ? 0 : 1,
    contextCapacity: resolvedLevel === null ? null : 100,
    percentUsed: resolvedLevel === null ? null : 1,
    rawScore: resolvedLevel === null ? null : numeric,
    display,
    level: resolvedLevel,
  };
}

function scoreForHalfUpTie(target) {
  // With 1 item, 10% tokens, raw = (1 + multiplier * 10) / 2.
  // To hit target - 0.05 exactly: multiplier = ((target - 0.05) * 2 - 1) / 10.
  const tenths = Math.round(target * 10);
  const numeratorTenths = tenths * 2 - 1; // 2 * (target - 0.05) * 10
  const multiplier = (numeratorTenths - 10) / 100;
  return calculateLoadScore({
    items: [{ kind: "tool", tokens: 10_000, loaded: true }],
    totalContext: 100_000,
    multiplier,
  });
}

test("explains Good straight to Strong warning without implying intermediate warnings were shown or answered", () => {
  const previous = { score: scoreAt("12.4"), options: defaultOptions };
  const current = { score: scoreAt("80.2"), options: defaultOptions };

  const result = explainWarningLevelChange(previous, current);

  assert.equal(result.previous.score, "12.4");
  assert.equal(result.previous.level, "good");
  assert.equal(result.current.score, "80.2");
  assert.equal(result.current.level, "strong-warning");
  assert.deepEqual(result.skippedLevels, ["warning", "slow-down"]);
  assert.equal(result.crossedMultipleLevels, true);
  assert.equal(result.requiresConfirmation, true);

  for (const text of [result.visibleText, result.announcement]) {
    assert.match(text, /Previous: 12\.4 Good/);
    assert.match(text, /Current: 80\.2 Strong warning/);
    assert.match(
      text,
      /Hey bro, slow down\. This may not perform as well as you think\./,
    );
    assert.match(text, /A person must confirm before loading\./);
    assert.match(text, /Warning, Slow down/);
    assert.match(text, /were not shown or answered/i);
  }

  // Informational only: describeScore/scoreWarningText/mayLoad keep exact behavior.
  const expectedCurrent = describeScore(current.score, current.options);
  assert.equal(result.currentText, scoreWarningText(expectedCurrent));
  assert.equal(mayLoad(expectedCurrent, false), false);
  assert.equal(mayLoad(expectedCurrent, true), true);
});

test("explains Strong warning with no person present as waiting for confirmation", () => {
  const previous = { score: scoreAt("10"), options: defaultOptions };
  const current = {
    score: scoreAt("76"),
    options: { estimate: true, personPresent: false },
  };

  const result = explainWarningLevelChange(previous, current);

  assert.equal(result.requiresConfirmation, true);
  assert.equal(result.current.confirm, "waiting");
  for (const text of [result.visibleText, result.announcement]) {
    assert.match(text, /Waiting for a person to confirm before loading\./);
    assert.match(text, /Estimate: the agent did not report its context size\./);
  }
  assert.equal(mayLoad(result.current, true), false);
});

test("explains a drop below 50 from Strong warning to Warning and from Slow down to Warning", () => {
  const fromStrong = explainWarningLevelChange(
    { score: scoreAt("78.5"), options: defaultOptions },
    { score: scoreAt("49.9"), options: defaultOptions },
  );
  assert.deepEqual(fromStrong.skippedLevels, ["slow-down"]);
  assert.equal(fromStrong.crossedMultipleLevels, true);
  assert.equal(fromStrong.requiresConfirmation, false);
  for (const text of [fromStrong.visibleText, fromStrong.announcement]) {
    assert.match(text, /Previous: 78\.5 Strong warning/);
    assert.match(text, /Current: 49\.9 Warning/);
    assert.match(text, /Results may suffer with this much loaded\./);
    assert.match(text, /No confirmation click is required\./);
    assert.match(text, /Slow down/);
    assert.match(text, /was not shown or answered/i);
  }

  const fromSlowDown = explainWarningLevelChange(
    { score: scoreAt("50"), options: defaultOptions },
    { score: scoreAt("49.9"), options: defaultOptions },
  );
  assert.deepEqual(fromSlowDown.skippedLevels, []);
  assert.equal(fromSlowDown.crossedMultipleLevels, false);
  assert.equal(fromSlowDown.requiresConfirmation, false);
  for (const text of [fromSlowDown.visibleText, fromSlowDown.announcement]) {
    assert.match(text, /Previous: 50 Slow down/);
    assert.match(text, /Current: 49\.9 Warning/);
    assert.match(text, /Results may suffer with this much loaded\./);
    assert.match(text, /No confirmation click is required\./);
    assert.doesNotMatch(text, /not shown or answered/i);
  }
});

test("uses half-up rounded displayed scores at the 25, 50, and 75 ties", () => {
  const tie25 = scoreForHalfUpTie(25);
  const tie50 = scoreForHalfUpTie(50);
  const tie75 = scoreForHalfUpTie(75);
  assert.equal(tie25.display, "25");
  assert.equal(tie50.display, "50");
  assert.equal(tie75.display, "75");

  const upTo75 = explainWarningLevelChange(
    { score: tie25, options: defaultOptions },
    { score: tie75, options: defaultOptions },
  );
  assert.deepEqual(upTo75.skippedLevels, ["slow-down"]);
  for (const text of [upTo75.visibleText, upTo75.announcement]) {
    assert.match(text, /Previous: 25 Warning/);
    assert.match(text, /Current: 75 Strong warning/);
    assert.match(text, /Slow down/);
    assert.match(text, /was not shown or answered/i);
    assert.match(text, /A person must confirm before loading\./);
  }

  const downFrom50 = explainWarningLevelChange(
    { score: tie50, options: defaultOptions },
    {
      score: calculateLoadScore({
        items: [{ kind: "tool", tokens: 10_000, loaded: true }],
        totalContext: 100_000,
        multiplier: 4.888, // raw = (1 + 48.88) / 2 = 24.94 -> 24.9
      }),
      options: defaultOptions,
    },
  );
  assert.equal(downFrom50.current.score, "24.9");
  assert.equal(downFrom50.current.level, "good");
  assert.deepEqual(downFrom50.skippedLevels, ["warning"]);
  for (const text of [downFrom50.visibleText, downFrom50.announcement]) {
    assert.match(text, /Previous: 50 Slow down/);
    assert.match(text, /Current: 24\.9 Good/);
    assert.match(text, /Warning/);
    assert.match(text, /was not shown or answered/i);
    assert.match(text, /No confirmation click is required\./);
  }
});

test("handles an unknown previous context size without claiming intermediate warnings were skipped", () => {
  const previous = {
    score: scoreAt("unknown", null),
    options: { estimate: true, personPresent: true },
  };
  const current = { score: scoreAt("81"), options: defaultOptions };

  const result = explainWarningLevelChange(previous, current);

  assert.equal(result.previous.level, null);
  assert.equal(result.previous.score, "unknown");
  assert.deepEqual(result.skippedLevels, []);
  assert.equal(result.crossedMultipleLevels, false);
  assert.equal(result.requiresConfirmation, true);

  for (const text of [result.visibleText, result.announcement]) {
    assert.match(text, /Previous: unknown Unknown/);
    assert.match(text, /Current: 81 Strong warning/);
    assert.match(
      text,
      /Hey bro, slow down\. This may not perform as well as you think\./,
    );
    assert.match(text, /A person must confirm before loading\./);
    assert.doesNotMatch(text, /were not shown or answered/i);
    assert.doesNotMatch(text, /was not shown or answered/i);
  }
});

test("explains the same displayed score under changed limits and leaves settings untouched", () => {
  const baseSettings = { ...DEFAULT_SCORE_SETTINGS };
  const strictSettings = {
    warning: 15,
    slowDown: 30,
    strongWarning: 45,
    multiplier: 5,
  };
  const input = {
    items: [{ kind: "tool", tokens: 17_800, loaded: true }],
    totalContext: 100_000,
  };
  const previousScore = scoreWithSettings(input, baseSettings);
  const currentScore = scoreWithSettings(input, strictSettings);
  assert.equal(previousScore.display, "45");
  assert.equal(previousScore.level, "warning");
  assert.equal(currentScore.display, "45");
  assert.equal(currentScore.level, "strong-warning");

  const result = explainWarningLevelChange(
    { score: previousScore, options: defaultOptions },
    { score: currentScore, options: defaultOptions },
    { limitsChanged: true },
  );

  assert.equal(result.sameDisplayChangedLevel, true);
  assert.equal(result.limitsChanged, true);
  assert.deepEqual(result.skippedLevels, ["slow-down"]);
  assert.equal(result.requiresConfirmation, true);
  for (const text of [result.visibleText, result.announcement]) {
    assert.match(text, /Previous: 45 Warning/);
    assert.match(text, /Current: 45 Strong warning/);
    assert.match(text, /same displayed score/i);
    assert.match(text, /changed limits/i);
    assert.match(text, /Slow down/);
    assert.match(text, /was not shown or answered/i);
    assert.match(text, /A person must confirm before loading\./);
  }

  // Settings objects remain unchanged.
  assert.deepEqual(baseSettings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(strictSettings, {
    warning: 15,
    slowDown: 30,
    strongWarning: 45,
    multiplier: 5,
  });
});

test("detects same display with changed level even when limitsChanged option is omitted", () => {
  const result = explainWarningLevelChange(
    { score: scoreAt("45", "warning"), options: defaultOptions },
    { score: scoreAt("45", "slow-down"), options: defaultOptions },
  );
  assert.equal(result.sameDisplayChangedLevel, true);
  assert.equal(result.limitsChanged, true);
  assert.match(result.visibleText, /changed limits/i);
  assert.match(result.announcement, /changed limits/i);
});

test("does not mutate input objects and keeps returned summary frozen", () => {
  const previous = { score: scoreAt("10"), options: { ...defaultOptions } };
  const current = { score: scoreAt("80"), options: { ...defaultOptions } };
  const previousCopy = structuredClone(previous);
  const currentCopy = structuredClone(current);

  const result = explainWarningLevelChange(previous, current);

  assert.deepEqual(previous, previousCopy);
  assert.deepEqual(current, currentCopy);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.skippedLevels), true);
  assert.equal(Object.isFrozen(result.previous), true);
  assert.equal(Object.isFrozen(result.current), true);
});
