import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeWarningLevelDistance } from "../packages/picker/src/warning-level-distance.ts";

function checkDistance(
  score,
  settings,
  { shown, level, limit, lower, target, drop, personPresent = true },
) {
  assert.equal(score.display, shown);
  const { warning, section, spokenText } = describeWarningLevelDistance(
    score,
    { estimate: true, personPresent },
    settings,
  );
  assert.equal(warning.label, level);
  const confirm =
    level === "Strong warning" ? (personPresent ? "click" : "waiting") : "none";
  assert.equal(warning.confirm, confirm);

  for (const text of [renderNodes([section]), spokenText]) {
    const expectedNumbers = [shown];
    if (shown === limit) {
      expectedNumbers.push(limit);
      assert.ok(text.includes(`${level} limit just reached: ${limit}.`), text);
    } else {
      expectedNumbers.push(shown, limit);
      assert.doesNotMatch(text, /just reached/i);
      assert.ok(
        text.includes(`${level} level at ${shown}; limit ${limit}.`),
        text,
      );
    }
    expectedNumbers.push(drop, target, limit);
    assert.deepEqual(text.match(/\d+(?:\.\d+)?/g), expectedNumbers);
    assert.ok(
      text.includes(`fall by ${drop} to ${target} to enter ${lower}.`),
      text,
    );
    assert.ok(
      text.includes(`At exactly ${limit}, the score stays at ${level}.`),
      text,
    );
    assert.ok(
      text.includes("Estimate: the agent did not report its context size."),
      text,
    );
    if (level !== "Warning") {
      assert.ok(
        text.includes(
          "Hey bro, slow down. This may not perform as well as you think.",
        ),
        text,
      );
    }
    assert.equal(
      text.includes("A confirmation click is required."),
      confirm === "click",
    );
    assert.equal(
      text.includes("Waiting for a person to confirm."),
      confirm === "waiting",
    );
  }
}

for (const [level, lower, limit, target, cases] of [
  [
    "Warning",
    "Good",
    "25",
    "24.9",
    [
      [245, "25", "0.1"],
      [246, "25.1", "0.2"],
      [494, "49.9", "25"],
    ],
  ],
  [
    "Slow down",
    "Warning",
    "50",
    "49.9",
    [
      [495, "50", "0.1"],
      [496, "50.1", "0.2"],
      [743, "74.8", "24.9"],
    ],
  ],
  [
    "Strong warning",
    "Slow down",
    "75",
    "74.9",
    [
      [745, "75", "0.1"],
      [746, "75.1", "0.2"],
      [1995, "200", "125.1"],
    ],
  ],
]) {
  for (const [tokens, shown, drop] of cases) {
    test(`${level} at ${shown} shows and speaks the drop to ${lower}`, () => {
      const score = scoreWithSettings(
        {
          items: [{ kind: "tool", tokens, loaded: true }],
          totalContext: 2500,
        },
        DEFAULT_SCORE_SETTINGS,
      );
      checkDistance(score, DEFAULT_SCORE_SETTINGS, {
        shown,
        level,
        limit,
        lower,
        target,
        drop,
      });
    });
  }
}

for (const [tokens, shown, drop] of [
  [2, "1000000000000000000000.5", "0.6"],
  [4, "2000000000000000000000.5", "1000000000000000000000.6"],
]) {
  test(`keeps the tenth below a large configured limit at ${shown}`, () => {
    const settings = {
      ...DEFAULT_SCORE_SETTINGS,
      strongWarning: 1e21,
      multiplier: 1e21,
    };
    assert.equal(settings.strongWarning - 0.1, settings.strongWarning);
    const score = scoreWithSettings(
      {
        items: [{ kind: "tool", tokens, loaded: true }],
        totalContext: 100,
      },
      settings,
    );
    checkDistance(score, settings, {
      shown,
      level: "Strong warning",
      limit: "1000000000000000000000",
      lower: "Slow down",
      target: "999999999999999999999.9",
      drop,
      personPresent: false,
    });
  });
}
