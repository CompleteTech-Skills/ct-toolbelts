import test from "node:test";
import assert from "node:assert/strict";
import { scoreWithSettings } from "../packages/core/src/score-settings.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { explainWarningLevelChange } from "../packages/picker/src/warning-level-change-history.ts";

const input = {
  items: [{ kind: "tool", tokens: 10_000, loaded: true }],
  totalContext: 100_000,
};
const normalLimits = {
  warning: 25,
  slowDown: 50,
  strongWarning: 75,
  multiplier: 14.89,
};
const movedStrongLimit = {
  ...normalLimits,
  slowDown: 80,
  strongWarning: 85,
};

function preview(settings, options) {
  return { score: scoreWithSettings(input, settings), options };
}

function assertDescribesEachPreview(result, previous, current) {
  assert.deepEqual(
    result.previous,
    describeScore(previous.score, previous.options),
  );
  assert.deepEqual(
    result.current,
    describeScore(current.score, current.options),
  );
  assert.equal(result.previousText, scoreWarningText(result.previous));
  assert.equal(result.currentText, scoreWarningText(result.current));
}

test("replays an unchanged half-up score across limit and presence changes and unknown capacity", () => {
  const present = preview(normalLimits, {
    estimate: false,
    personPresent: true,
  });
  const movedAndAbsent = preview(movedStrongLimit, {
    estimate: true,
    personPresent: false,
    usageBasis: "measured",
    contextBasis: "user-setting",
    usageEstimate: false,
    contextEstimate: true,
  });
  const restoredAndAbsent = preview(normalLimits, {
    estimate: true,
    personPresent: false,
    usageBasis: "measured",
    contextBasis: "user-setting",
    usageEstimate: false,
    contextEstimate: true,
  });

  assert.equal(present.score.rawScore, 74.95);
  assert.equal(present.score.display, "75");
  assert.equal(movedAndAbsent.score.rawScore, present.score.rawScore);
  assert.equal(movedAndAbsent.score.display, present.score.display);
  assert.equal(movedAndAbsent.score.level, "warning");
  assert.equal(restoredAndAbsent.score.display, "75");
  assert.equal(restoredAndAbsent.score.level, "strong-warning");

  const moved = explainWarningLevelChange(present, movedAndAbsent, {
    limitsChanged: true,
  });
  assertDescribesEachPreview(moved, present, movedAndAbsent);
  assert.equal(moved.sameDisplayChangedLevel, true);
  assert.deepEqual(moved.skippedLevels, ["slow-down"]);
  assert.equal(moved.requiresConfirmation, false);
  for (const text of [moved.visibleText, moved.announcement]) {
    assert.match(text, /Previous: 75 Strong warning/);
    assert.match(text, /Current: 75 Warning/);
    assert.match(text, /same displayed score under changed limits/i);
    assert.match(
      text,
      /Intermediate warning \(Slow down\) was not shown or answered\./,
    );
    assert.match(text, /Estimate: context size uses your setting\./);
    assert.match(text, /No confirmation click is required\./);
    assert.doesNotMatch(text, /Waiting for a person/);
  }

  const restored = explainWarningLevelChange(
    movedAndAbsent,
    restoredAndAbsent,
    {
      limitsChanged: true,
    },
  );
  assertDescribesEachPreview(restored, movedAndAbsent, restoredAndAbsent);
  assert.equal(restored.sameDisplayChangedLevel, true);
  assert.equal(restored.requiresConfirmation, true);
  assert.equal(restored.current.confirm, "waiting");
  assert.equal(mayLoad(restored.current, true), false);
  for (const text of [restored.visibleText, restored.announcement]) {
    assert.match(text, /Previous: 75 Warning/);
    assert.match(text, /Current: 75 Strong warning/);
    assert.match(text, /same displayed score under changed limits/i);
    assert.match(
      text,
      /Intermediate warning \(Slow down\) was not shown or answered\./,
    );
    assert.match(text, /Estimate: context size uses your setting\./);
    assert.match(text, /Waiting for a person to confirm before loading\./);
    assert.doesNotMatch(text, /A person must confirm before loading\./);
  }

  const unknown = {
    score: scoreWithSettings({ items: input.items }, normalLimits),
    options: { estimate: true, personPresent: true },
  };
  const acrossGap = explainWarningLevelChange(restoredAndAbsent, unknown);
  assertDescribesEachPreview(acrossGap, restoredAndAbsent, unknown);
  assert.equal(unknown.score.level, null);
  assert.equal(acrossGap.requiresConfirmation, false);
  assert.deepEqual(acrossGap.skippedLevels, []);
  for (const text of [acrossGap.visibleText, acrossGap.announcement]) {
    assert.match(text, /Previous: 75 Strong warning/);
    assert.match(text, /Current: unknown Unknown/);
    assert.match(text, /context size is not known/);
    assert.match(text, /No confirmation click is required\./);
    assert.doesNotMatch(text, /not shown or answered/i);
    assert.doesNotMatch(text, /Waiting for a person/);
  }

  const knownAgain = preview(normalLimits, {
    estimate: true,
    personPresent: false,
    usageBasis: "measured",
    contextBasis: "user-setting",
    usageEstimate: false,
    contextEstimate: true,
  });
  const resumed = explainWarningLevelChange(unknown, knownAgain);
  assertDescribesEachPreview(resumed, unknown, knownAgain);
  assert.equal(resumed.requiresConfirmation, true);
  assert.equal(resumed.current.confirm, "waiting");
  assert.equal(mayLoad(resumed.current, true), false);
  for (const text of [resumed.visibleText, resumed.announcement]) {
    assert.match(text, /Previous: unknown Unknown/);
    assert.match(text, /Current: 75 Strong warning/);
    assert.match(text, /Estimate: context size uses your setting\./);
    assert.match(text, /Waiting for a person to confirm before loading\./);
    assert.doesNotMatch(text, /A person must confirm before loading\./);
    assert.doesNotMatch(text, /not shown or answered/i);
  }
});
