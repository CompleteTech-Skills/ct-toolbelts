import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  openScoreSettings,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { mayLoad } from "../packages/picker/src/score-warning.ts";
import { spokenScoreWarning } from "../packages/picker/src/warning-spoken-number-clarity.ts";
import { explainWarningLevelChange } from "../packages/picker/src/warning-level-change-history.ts";

function scoreAt75(settings) {
  // Both ordinary loaded items contribute once; one is resident and one is new.
  // With two items and 29.58% of the window used, the raw score is 74.95.
  return scoreWithSettings(
    {
      items: [
        { kind: "skill", tokens: 10_000, loaded: true },
        { kind: "tool", tokens: 19_580, loaded: true, resident: true },
      ],
      totalContext: 100_000,
    },
    settings,
  );
}

function assertPreviewPair(previousSettings, currentSettings, options) {
  const previousScore = scoreAt75(previousSettings);
  const currentScore = scoreAt75(currentSettings);
  assert.equal(previousScore.display, "75");
  assert.equal(currentScore.display, "75");
  assert.equal(currentScore.rawScore, 74.95);
  assert.equal(currentScore.itemCount, 2);
  assert.equal(currentScore.tokensUsed, 29_580);

  const previous = {
    score: previousScore,
    options,
    settings: previousSettings,
  };
  const current = { score: currentScore, options, settings: currentSettings };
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
  assert.match(history.visibleText, /Strong warning starts at 40\./);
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

test("spoken and visible warning details track each constant-score threshold preview", async () => {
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

  let storedSettings;
  const settingsStore = openScoreSettings({
    async read() {
      return storedSettings;
    },
    async replace(text) {
      storedSettings = text;
    },
  });
  const customSettings = {
    warning: 80,
    slowDown: 85,
    strongWarning: 90,
    multiplier: DEFAULT_SCORE_SETTINGS.multiplier,
  };
  assert.equal((await settingsStore.save(customSettings)).ok, true);
  const beforeRestore = await settingsStore.read();
  const restoredSettings = await settingsStore.restoreDefaults();
  const afterRestore = await settingsStore.read();
  assert.deepEqual(beforeRestore.settings, customSettings);
  assert.deepEqual(restoredSettings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(afterRestore.settings, DEFAULT_SCORE_SETTINGS);

  const restoredScore = scoreAt75(restoredSettings);
  const restoredOptions = { estimate: false, personPresent: true };
  const restoredHistory = explainWarningLevelChange(
    {
      score: scoreAt75(customSettings),
      options: restoredOptions,
      settings: beforeRestore.settings,
    },
    {
      score: restoredScore,
      options: restoredOptions,
      settings: afterRestore.settings,
    },
  );
  const restoredSpeech = spokenScoreWarning(
    restoredScore,
    DEFAULT_SCORE_SETTINGS,
    restoredOptions,
  );
  assert.equal(restoredScore.display, "75");
  assert.equal(restoredScore.level, "strong-warning");
  assert.match(restoredHistory.visibleText, /Strong warning starts at 75\./);
  assert.match(restoredSpeech, /Strong warning starts at 75\./);
  assert.match(
    restoredSpeech,
    /A person's confirmation is required to continue\./,
  );
});

test("history derives level, threshold, and confirmation from supplied settings", () => {
  const settings = {
    warning: 80,
    slowDown: 85,
    strongWarning: 90,
    multiplier: DEFAULT_SCORE_SETTINGS.multiplier,
  };
  const score = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 10_000, loaded: true },
      { kind: "tool", tokens: 19_580, loaded: true, resident: true },
    ],
    totalContext: 100_000,
  });
  const options = { estimate: false, personPresent: true };
  const history = explainWarningLevelChange(
    { score, options },
    { score, options, settings },
  );
  const spoken = spokenScoreWarning(score, settings, options);

  assert.equal(score.level, "strong-warning");
  assert.equal(history.current.level, "good");
  assert.equal(history.current.confirm, "none");
  assert.equal(history.requiresConfirmation, false);
  assert.match(history.visibleText, /Current: 75 Good/);
  assert.match(history.visibleText, /Warning starts at 80\./);
  assert.doesNotMatch(history.visibleText, /Strong warning starts at 90/);
  assert.match(spoken, /Level: Good\./);
  assert.match(spoken, /Warning starts at 80\./);
  assert.doesNotMatch(spoken, /confirmation is required/);
});
