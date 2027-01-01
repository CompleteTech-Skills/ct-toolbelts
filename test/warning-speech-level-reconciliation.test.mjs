import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { mayLoad } from "../packages/picker/src/score-warning.ts";
import { spokenScoreWarning } from "../packages/picker/src/warning-spoken-number-clarity.ts";
import { explainWarningLevelChange } from "../packages/picker/src/warning-level-change-history.ts";

function halfUpScoreAt75(settings) {
  // One loaded item using 10% of the window gives (1 + multiplier * 10) / 2.
  // 74.95 therefore rounds half up to the displayed score 75.
  const multiplier = 14.89;
  return scoreWithSettings(
    {
      items: [{ kind: "tool", tokens: 10_000, loaded: true }],
      totalContext: 100_000,
    },
    { ...settings, multiplier },
  );
}

function assertPreviewPair(previousSettings, currentSettings, options) {
  const previousScore = halfUpScoreAt75(previousSettings);
  const currentScore = halfUpScoreAt75(currentSettings);
  assert.equal(previousScore.display, "75");
  assert.equal(currentScore.display, "75");

  const previous = { score: previousScore, options };
  const current = { score: currentScore, options };
  const history = explainWarningLevelChange(previous, current);
  const spoken = spokenScoreWarning(currentScore, currentSettings, options);

  assert.equal(history.previous.score, "75");
  assert.equal(history.current.score, "75");
  assert.equal(history.sameDisplayChangedLevel, true);
  assert.equal(history.limitsChanged, true);
  assert.deepEqual(history.skippedLevels, ["warning", "slow-down"]);
  assert.match(history.visibleText, /Current: 75 Strong warning/);
  assert.match(history.visibleText, /not shown or answered/i);
  assert.equal(history.requiresConfirmation, true);
  assert.equal(
    history.current.confirm,
    options.personPresent ? "click" : "waiting",
  );

  assert.match(spoken, /Load score 75\. Level: Strong warning\./);
  assert.match(spoken, /Strong warning starts at 40\./);
  assert.match(history.currentText, /Hey bro, slow down\./);
  assert.match(spoken, /Hey bro, slow down\./);
  if (options.personPresent) {
    assert.match(spoken, /A person's confirmation is required to continue\./);
    assert.doesNotMatch(spoken, /waiting for a person/i);
  } else {
    assert.match(
      spoken,
      /This load is waiting for a person; it does not have confirmation\./,
    );
    assert.match(
      history.visibleText,
      /Waiting for a person to confirm before loading\./,
    );
    assert.equal(mayLoad(history.current, false), false);
    assert.equal(mayLoad(history.current, true), false);
  }
  if (options.contextEstimate) {
    assert.match(spoken, /free space is estimated from the reported window/);
    assert.match(
      history.currentText,
      /free space is estimated from the reported window/,
    );
  }
}

test("spoken and visible warning details track each constant-score threshold preview", () => {
  const initiallyGood = {
    warning: 80,
    slowDown: 85,
    strongWarning: 90,
    multiplier: DEFAULT_SCORE_SETTINGS.multiplier,
  };
  const twoLevelJump = {
    warning: 20,
    slowDown: 30,
    strongWarning: 40,
    multiplier: DEFAULT_SCORE_SETTINGS.multiplier,
  };

  assertPreviewPair(initiallyGood, twoLevelJump, {
    estimate: false,
    personPresent: true,
  });
  assertPreviewPair(initiallyGood, twoLevelJump, {
    estimate: false,
    personPresent: false,
  });
  assertPreviewPair(initiallyGood, twoLevelJump, {
    estimate: true,
    personPresent: false,
    usageBasis: "measured",
    contextBasis: "total-window",
    usageEstimate: false,
    contextEstimate: true,
  });

  const restoredScore = halfUpScoreAt75(DEFAULT_SCORE_SETTINGS);
  const restoredOptions = { estimate: false, personPresent: true };
  const restoredSpeech = spokenScoreWarning(
    restoredScore,
    DEFAULT_SCORE_SETTINGS,
    restoredOptions,
  );
  assert.equal(restoredScore.display, "75");
  assert.equal(restoredScore.level, "strong-warning");
  assert.match(restoredSpeech, /Strong warning starts at 75\./);
  assert.match(
    restoredSpeech,
    /A person's confirmation is required to continue\./,
  );
});
