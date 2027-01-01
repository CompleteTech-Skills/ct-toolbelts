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
import {
  buildWarningGapTransitionCopy,
  createWarningGapTransitionAnnouncementQueue,
} from "../packages/picker/src/warning-gap-transition-copy.ts";

const presentOptions = { estimate: false, personPresent: true };
const absentOptions = { estimate: false, personPresent: false };
const unknownOptions = { estimate: true, personPresent: true };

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

function unknownPreview(options = unknownOptions) {
  return { score: scoreAt("unknown", null), options };
}

function scoreWithMultiplierForRaw(rawTarget) {
  // With 1 loaded tool of 10_000 tokens in 100_000 totalContext (10%):
  // raw = (1 + multiplier * 10) / 2 => multiplier = (raw * 2 - 1) / 10
  const multiplier = (rawTarget * 2 - 1) / 10;
  return calculateLoadScore({
    items: [{ kind: "tool", tokens: 10_000, loaded: true }],
    totalContext: 100_000,
    multiplier,
  });
}

function assertDoesNotClaimPersistenceOrClearing(text) {
  assert.doesNotMatch(
    text,
    /\b(persisted|remained|stayed|cleared|resolved)\b.{0,40}\b(during|across|throughout)\b/i,
  );
}

test("empty sequence returns read-only copy with no load approval", () => {
  const copy = buildWarningGapTransitionCopy([]);
  assert.equal(copy.hasUnknowns, false);
  assert.equal(copy.gapOpen, false);
  assert.equal(copy.transitionObserved, true);
  assert.equal(copy.lastKnownLevel, null);
  assert.equal(copy.currentLevel, null);
  assert.equal(copy.sameLevelAcrossGap, false);
  assert.equal(copy.requiresConfirmation, false);
  assert.equal(copy.announcement, copy.visibleText);
  assert.match(copy.visibleText, /no previews/i);
  assert.equal(Object.isFrozen(copy), true);
  assert.equal("approved" in copy, false);
});

test("gap between two identical levels distinguishes readings without claiming persistence or clearing", () => {
  const cases = [
    {
      name: "same score and level",
      before: scoreAt("55"),
      after: scoreAt("55"),
      expectedMatch: /same displayed value/i,
    },
    {
      name: "different score, same level",
      before: scoreAt("55"),
      after: scoreAt("58"),
      expectedMatch: /First known score after gap: 58 Slow down/,
    },
  ];

  for (const { name, before, after, expectedMatch } of cases) {
    const copy = buildWarningGapTransitionCopy([
      { score: before, options: presentOptions },
      unknownPreview(),
      unknownPreview(),
      { score: after, options: presentOptions },
    ]);

    assert.equal(copy.hasUnknowns, true, name);
    assert.equal(copy.gapOpen, false, name);
    assert.equal(copy.transitionObserved, false, name);
    assert.equal(copy.lastKnownLevel, "slow-down", name);
    assert.equal(copy.currentLevel, "slow-down", name);
    assert.equal(copy.sameLevelAcrossGap, true, name);
    assert.equal(copy.requiresConfirmation, false, name);
    assert.match(
      copy.announcement,
      new RegExp(`Last known score before gap: ${before.display} Slow down`),
    );
    assert.match(copy.announcement, /2 previews could not be scored/i);
    assert.match(copy.announcement, expectedMatch);
    assert.match(copy.announcement, /not known when/i);
    assert.match(
      copy.announcement,
      /Hey bro, slow down\. This may not perform as well as you think\./,
    );
    assert.match(copy.announcement, /No confirmation click is required\./);
    assertDoesNotClaimPersistenceOrClearing(copy.announcement);
  }
});

test("jump from Good to Strong warning across a gap flags unobserved transition and requires confirmation", () => {
  const before = scoreAt("15");
  const after = scoreAt("82");
  const copy = buildWarningGapTransitionCopy([
    { score: before, options: presentOptions },
    unknownPreview(),
    unknownPreview(),
    { score: after, options: presentOptions },
  ]);

  assert.equal(copy.hasUnknowns, true);
  assert.equal(copy.gapOpen, false);
  assert.equal(copy.transitionObserved, false);
  assert.equal(copy.lastKnownLevel, "good");
  assert.equal(copy.currentLevel, "strong-warning");
  assert.equal(copy.sameLevelAcrossGap, false);
  assert.equal(copy.requiresConfirmation, true);
  assert.equal(mayLoad(copy.summary.latest, false), false);
  assert.match(copy.announcement, /Last known score before gap: 15 Good/);
  assert.match(
    copy.announcement,
    /First known score after gap: 82 Strong warning/,
  );
  assert.match(copy.announcement, /not known when/i);
  assert.match(copy.announcement, /Intermediate warnings.*not shown/i);
  assert.match(
    copy.announcement,
    /Hey bro, slow down\. This may not perform as well as you think\./,
  );
  assert.match(copy.announcement, /A person must confirm before loading\./);
  assertDoesNotClaimPersistenceOrClearing(copy.announcement);
});

test("half-up boundary near 75 rounds displayed score and governs confirmation", () => {
  const below75 = scoreWithMultiplierForRaw(74.94);
  const tie75 = scoreWithMultiplierForRaw(74.95);
  const above75 = scoreWithMultiplierForRaw(74.96);

  assert.equal(below75.display, "74.9");
  assert.equal(below75.level, "slow-down");
  assert.equal(tie75.display, "75");
  assert.equal(tie75.level, "strong-warning");
  assert.equal(above75.display, "75");
  assert.equal(above75.level, "strong-warning");

  const copyBelow = buildWarningGapTransitionCopy([
    { score: scoreAt("49.9"), options: presentOptions },
    unknownPreview(),
    { score: below75, options: presentOptions },
  ]);
  assert.equal(copyBelow.currentLevel, "slow-down");
  assert.equal(copyBelow.requiresConfirmation, false);
  assert.match(copyBelow.announcement, /74\.9 Slow down/);
  assert.match(copyBelow.announcement, /No confirmation click is required\./);

  const copyTiePresent = buildWarningGapTransitionCopy([
    { score: scoreAt("49.9"), options: presentOptions },
    unknownPreview(),
    { score: tie75, options: presentOptions },
  ]);
  assert.equal(copyTiePresent.currentLevel, "strong-warning");
  assert.equal(copyTiePresent.requiresConfirmation, true);
  assert.equal(copyTiePresent.summary.latest?.confirm, "click");
  assert.equal(mayLoad(copyTiePresent.summary.latest, false), false);
  assert.match(copyTiePresent.announcement, /75 Strong warning/);
  assert.match(
    copyTiePresent.announcement,
    /A person must confirm before loading\./,
  );

  const copyAboveAbsent = buildWarningGapTransitionCopy([
    { score: scoreAt("49.9"), options: absentOptions },
    unknownPreview({ estimate: true, personPresent: false }),
    { score: above75, options: absentOptions },
  ]);
  assert.equal(copyAboveAbsent.currentLevel, "strong-warning");
  assert.equal(copyAboveAbsent.requiresConfirmation, true);
  assert.equal(copyAboveAbsent.summary.latest?.confirm, "waiting");
  assert.equal(mayLoad(copyAboveAbsent.summary.latest, true), false);
  assert.match(copyAboveAbsent.announcement, /75 Strong warning/);
  assert.match(
    copyAboveAbsent.announcement,
    /Waiting for a person to confirm before loading\./,
  );
});

test("initial missing data reports unobserved start without classifying unknowns as Good", () => {
  const copy = buildWarningGapTransitionCopy([
    unknownPreview(),
    unknownPreview(),
    { score: scoreAt("30.5"), options: presentOptions },
  ]);

  assert.equal(copy.hasUnknowns, true);
  assert.equal(copy.gapOpen, false);
  assert.equal(copy.transitionObserved, false);
  assert.equal(copy.lastKnownLevel, null);
  assert.equal(copy.currentLevel, "warning");
  assert.equal(copy.sameLevelAcrossGap, false);
  assert.equal(copy.requiresConfirmation, false);
  assert.match(copy.announcement, /No known score before gap\./);
  assert.match(copy.announcement, /2 previews could not be scored\./);
  assert.match(copy.announcement, /First known score after gap: 30\.5 Warning/);
  assert.match(copy.announcement, /Results may suffer with this much loaded\./);
  assert.match(copy.announcement, /not known when this level began/i);
  assert.doesNotMatch(copy.announcement, /\bGood\b/);
  assertDoesNotClaimPersistenceOrClearing(copy.announcement);
});

test("still-open trailing gap and all-unknown sequences keep status unknown without assuming Good", () => {
  const trailing = buildWarningGapTransitionCopy([
    { score: scoreAt("60"), options: presentOptions },
    unknownPreview(),
    unknownPreview(),
  ]);

  assert.equal(trailing.hasUnknowns, true);
  assert.equal(trailing.gapOpen, true);
  assert.equal(trailing.transitionObserved, false);
  assert.equal(trailing.lastKnownLevel, "slow-down");
  assert.equal(trailing.currentLevel, null);
  assert.equal(trailing.sameLevelAcrossGap, false);
  assert.equal(trailing.requiresConfirmation, false);
  assert.match(
    trailing.announcement,
    /Last known score before gap: 60 Slow down/,
  );
  assert.match(trailing.announcement, /2 previews could not be scored\./);
  assert.match(trailing.announcement, /No known score after gap yet\./);
  assert.match(trailing.announcement, /status remains unknown/i);
  assert.doesNotMatch(trailing.announcement, /\bGood\b/);
  assertDoesNotClaimPersistenceOrClearing(trailing.announcement);

  const allUnknown = buildWarningGapTransitionCopy([
    unknownPreview(),
    unknownPreview(),
  ]);
  assert.equal(allUnknown.hasUnknowns, true);
  assert.equal(allUnknown.gapOpen, true);
  assert.equal(allUnknown.transitionObserved, false);
  assert.equal(allUnknown.lastKnownLevel, null);
  assert.equal(allUnknown.currentLevel, null);
  assert.match(allUnknown.announcement, /status remains unknown/i);
  assert.doesNotMatch(allUnknown.announcement, /\bGood\b/);
});

test("custom thresholds are preserved both for pre-scored previews and raw scores with settings", () => {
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

  const beforeDefault = scoreWithSettings(input, DEFAULT_SCORE_SETTINGS);
  const afterStrict = scoreWithSettings(input, strictSettings);
  assert.equal(beforeDefault.display, "45");
  assert.equal(beforeDefault.level, "warning");
  assert.equal(afterStrict.display, "45");
  assert.equal(afterStrict.level, "strong-warning");

  const copyFromPreScored = buildWarningGapTransitionCopy([
    {
      score: beforeDefault,
      options: presentOptions,
      settings: DEFAULT_SCORE_SETTINGS,
    },
    unknownPreview(),
    { score: afterStrict, options: presentOptions, settings: strictSettings },
  ]);
  assert.equal(copyFromPreScored.lastKnownLevel, "warning");
  assert.equal(copyFromPreScored.currentLevel, "strong-warning");
  assert.equal(copyFromPreScored.requiresConfirmation, true);
  assert.match(
    copyFromPreScored.announcement,
    /Same displayed score under changed limits\./,
  );
  assert.match(
    copyFromPreScored.announcement,
    /A person must confirm before loading\./,
  );
  assert.match(copyFromPreScored.announcement, /Strong warning starts at 45\./);

  // Raw score computed under default multiplier/levels, re-classified by preview.settings
  const rawAt45 = calculateLoadScore({ ...input, multiplier: 5 });
  assert.equal(rawAt45.level, "warning");
  const copyFromRaw = buildWarningGapTransitionCopy([
    {
      score: rawAt45,
      options: presentOptions,
      settings: DEFAULT_SCORE_SETTINGS,
    },
    unknownPreview(),
    { score: rawAt45, options: presentOptions, settings: strictSettings },
  ]);
  assert.equal(copyFromRaw.lastKnownLevel, "warning");
  assert.equal(copyFromRaw.currentLevel, "strong-warning");
  assert.equal(copyFromRaw.requiresConfirmation, true);
  assert.match(copyFromRaw.announcement, /45 Strong warning/);
  assert.match(copyFromRaw.announcement, /Strong warning starts at 45\./);
});

test("no-gap sequences reuse standard warning wording and do not report unobserved transitions", () => {
  const previews = [
    { score: scoreAt("12.4"), options: presentOptions },
    { score: scoreAt("52.3"), options: presentOptions },
  ];
  const copy = buildWarningGapTransitionCopy(previews);
  assert.equal(copy.hasUnknowns, false);
  assert.equal(copy.gapOpen, false);
  assert.equal(copy.transitionObserved, true);
  assert.equal(copy.lastKnownLevel, "good");
  assert.equal(copy.currentLevel, "slow-down");
  assert.equal(
    copy.summary.latestText,
    scoreWarningText(describeScore(previews[1].score, previews[1].options)),
  );
  assert.match(
    copy.announcement,
    /Hey bro, slow down\. This may not perform as well as you think\./,
  );
  assert.doesNotMatch(copy.announcement, /could not be scored/i);
});

test("announcement queue delivers only the latest rendered view and skips duplicates", () => {
  const delivered = [];
  const queue = createWarningGapTransitionAnnouncementQueue((viewId, text) => {
    delivered.push({ viewId, text });
  });

  const gapTo55 = [
    { score: scoreAt("15"), options: presentOptions },
    unknownPreview(),
    { score: scoreAt("55"), options: presentOptions },
  ];
  const gapTo80 = [
    { score: scoreAt("15"), options: presentOptions },
    unknownPreview(),
    { score: scoreAt("80"), options: presentOptions },
  ];

  queue.update("picker", gapTo55);
  queue.update("picker", gapTo80);
  queue.update("picker", gapTo80);
  assert.deepEqual(delivered, []);

  queue.markRendered("picker");
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].viewId, "picker");
  assert.match(
    delivered[0].text,
    /First known score after gap: 80 Strong warning/,
  );
  assert.match(delivered[0].text, /A person must confirm before loading\./);

  // Identical update after delivery is suppressed.
  queue.update("picker", gapTo80);
  assert.equal(delivered.length, 1);
});

test("announcement queue delivers immediately when view is already rendered and re-delivers on presence change", () => {
  const delivered = [];
  const queue = createWarningGapTransitionAnnouncementQueue((viewId, text) => {
    delivered.push({ viewId, text });
  });

  queue.markRendered("picker");
  queue.update("picker", [
    { score: scoreAt("15"), options: absentOptions },
    unknownPreview({ estimate: true, personPresent: false }),
    { score: scoreAt("75"), options: absentOptions },
  ]);
  queue.update("picker", [
    { score: scoreAt("15"), options: presentOptions },
    unknownPreview({ estimate: true, personPresent: true }),
    { score: scoreAt("75"), options: presentOptions },
  ]);

  assert.equal(delivered.length, 2);
  assert.match(
    delivered[0].text,
    /Waiting for a person to confirm before loading\./,
  );
  assert.match(delivered[1].text, /A person must confirm before loading\./);
});

test("abandoning a view cancels pending gap text while leaving another view unaffected", () => {
  const delivered = [];
  const queue = createWarningGapTransitionAnnouncementQueue((viewId, text) => {
    delivered.push({ viewId, text });
  });

  queue.update("old", [
    { score: scoreAt("15"), options: presentOptions },
    unknownPreview(),
    { score: scoreAt("82"), options: presentOptions },
  ]);
  queue.update("new", [
    unknownPreview(),
    { score: scoreAt("30"), options: presentOptions },
  ]);

  queue.abandon("old");
  queue.markRendered("old");
  queue.markRendered("new");

  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].viewId, "new");
  assert.match(delivered[0].text, /First known score after gap: 30 Warning/);

  // A new sequence under the old ID delivers only the new text (old pending gap text stays canceled).
  queue.update("old", [
    { score: scoreAt("10"), options: presentOptions },
    unknownPreview(),
    { score: scoreAt("50"), options: presentOptions },
  ]);
  queue.markRendered("old");
  assert.equal(delivered.length, 2);
  assert.equal(delivered[1].viewId, "old");
  assert.match(delivered[1].text, /First known score after gap: 50 Slow down/);
});

test("inputs are not mutated", () => {
  const previews = [
    {
      score: scoreAt("45"),
      options: { ...presentOptions },
      settings: { ...DEFAULT_SCORE_SETTINGS },
    },
    unknownPreview({ ...unknownOptions }),
    {
      score: scoreAt("45"),
      options: { ...presentOptions },
      settings: { warning: 15, slowDown: 30, strongWarning: 45, multiplier: 5 },
    },
  ];
  const snapshot = structuredClone(previews);

  buildWarningGapTransitionCopy(previews);

  assert.deepEqual(previews, snapshot);
});
