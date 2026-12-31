import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { summarizeWarningUnknownIntervals } from "../packages/picker/src/warning-unknown-intervals.ts";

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

function scoreForHalfUpTie(target) {
  // With 1 item, 10% tokens, raw = (1 + multiplier * 10) / 2.
  // To hit target - 0.05 exactly: multiplier = ((target - 0.05) * 2 - 1) / 10.
  const tenths = Math.round(target * 10);
  const numeratorTenths = tenths * 2 - 1;
  const multiplier = (numeratorTenths - 10) / 100;
  return calculateLoadScore({
    items: [{ kind: "tool", tokens: 10_000, loaded: true }],
    totalContext: 100_000,
    multiplier,
  });
}

test("empty sequence returns a read-only empty summary", () => {
  const summary = summarizeWarningUnknownIntervals([]);
  assert.equal(summary.previews.length, 0);
  assert.equal(summary.intervals.length, 0);
  assert.equal(summary.unknownCount, 0);
  assert.equal(summary.knownCount, 0);
  assert.equal(summary.hasUnknowns, false);
  assert.equal(summary.latest, null);
  assert.equal(summary.latestText, null);
  assert.equal(summary.latestChange, null);
  assert.match(summary.visibleText, /no previews/i);
  assert.equal(summary.announcement, summary.visibleText);
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.previews), true);
  assert.equal(Object.isFrozen(summary.intervals), true);
});

test("sequence with no unknowns reports zero gaps and preserves warning wording", () => {
  const previews = [
    { score: scoreAt("12.4"), options: presentOptions },
    { score: scoreAt("52.3"), options: presentOptions },
  ];
  const summary = summarizeWarningUnknownIntervals(previews);

  assert.equal(summary.hasUnknowns, false);
  assert.equal(summary.unknownCount, 0);
  assert.equal(summary.knownCount, 2);
  assert.equal(summary.intervals.length, 0);
  assert.equal(summary.latest?.score, "52.3");
  assert.equal(summary.latest?.level, "slow-down");
  assert.equal(
    summary.latestText,
    scoreWarningText(describeScore(previews[1].score, previews[1].options)),
  );
  assert.notEqual(summary.latestChange, null);
  for (const text of [summary.visibleText, summary.announcement]) {
    assert.match(
      text,
      /Hey bro, slow down\. This may not perform as well as you think\./,
    );
    assert.doesNotMatch(text, /could not be scored/i);
  }
});

test("single unknown preview is never classified as Good", () => {
  const summary = summarizeWarningUnknownIntervals([unknownPreview()]);

  assert.equal(summary.hasUnknowns, true);
  assert.equal(summary.unknownCount, 1);
  assert.equal(summary.knownCount, 0);
  assert.equal(summary.intervals.length, 1);
  assert.equal(summary.latest?.level, null);
  assert.equal(summary.latest?.label, "Unknown");
  assert.equal(summary.latest?.score, "unknown");

  const [interval] = summary.intervals;
  assert.equal(interval.kind, "all-unknown");
  assert.equal(interval.startIndex, 0);
  assert.equal(interval.endIndex, 0);
  assert.equal(interval.unknownCount, 1);
  assert.equal(interval.before, null);
  assert.equal(interval.beforeIndex, null);
  assert.equal(interval.after, null);
  assert.equal(interval.afterIndex, null);
  assert.equal(interval.resumedTransition, null);

  for (const text of [
    interval.summaryText,
    summary.visibleText,
    summary.announcement,
  ]) {
    assert.match(text, /1 preview could not be scored/i);
    assert.match(text, /unknown/i);
    assert.doesNotMatch(text, /\bGood\b/);
  }
});

test("handles leading gap before first known warning", () => {
  const previews = [
    unknownPreview(),
    unknownPreview(),
    { score: scoreAt("30.5"), options: presentOptions },
  ];
  const summary = summarizeWarningUnknownIntervals(previews);

  assert.equal(summary.hasUnknowns, true);
  assert.equal(summary.unknownCount, 2);
  assert.equal(summary.knownCount, 1);
  assert.equal(summary.intervals.length, 1);

  const [interval] = summary.intervals;
  assert.equal(interval.kind, "leading");
  assert.equal(interval.startIndex, 0);
  assert.equal(interval.endIndex, 1);
  assert.equal(interval.unknownCount, 2);
  assert.equal(interval.before, null);
  assert.equal(interval.beforeText, null);
  assert.equal(interval.after?.score, "30.5");
  assert.equal(interval.after?.level, "warning");
  assert.equal(interval.afterIndex, 2);
  assert.equal(interval.resumedTransition, null);

  for (const text of [
    interval.summaryText,
    summary.visibleText,
    summary.announcement,
  ]) {
    assert.match(text, /2 previews could not be scored/i);
    assert.match(text, /no known score before/i);
    assert.match(text, /First known score after gap: 30\.5 Warning/);
    assert.match(text, /Results may suffer with this much loaded\./);
    assert.doesNotMatch(text, /\bGood\b/);
    assert.doesNotMatch(text, /crossed at preview/i);
  }
});

test("handles trailing gap after last known warning without classifying unknown as Good", () => {
  const previews = [
    { score: scoreAt("60"), options: presentOptions },
    unknownPreview(),
    unknownPreview(),
    unknownPreview(),
  ];
  const summary = summarizeWarningUnknownIntervals(previews);

  assert.equal(summary.hasUnknowns, true);
  assert.equal(summary.unknownCount, 3);
  assert.equal(summary.knownCount, 1);
  assert.equal(summary.intervals.length, 1);

  const [interval] = summary.intervals;
  assert.equal(interval.kind, "trailing");
  assert.equal(interval.startIndex, 1);
  assert.equal(interval.endIndex, 3);
  assert.equal(interval.unknownCount, 3);
  assert.equal(interval.before?.score, "60");
  assert.equal(interval.before?.level, "slow-down");
  assert.equal(interval.beforeIndex, 0);
  assert.equal(interval.after, null);
  assert.equal(interval.afterText, null);
  assert.equal(interval.afterIndex, null);
  assert.equal(interval.resumedTransition, null);

  for (const text of [
    interval.summaryText,
    summary.visibleText,
    summary.announcement,
  ]) {
    assert.match(text, /Last known score before gap: 60 Slow down/);
    assert.match(
      text,
      /Hey bro, slow down\. This may not perform as well as you think\./,
    );
    assert.match(text, /3 previews could not be scored/i);
    assert.match(text, /no known score after/i);
    assert.doesNotMatch(text, /\bGood\b/);
  }
});

test("summarizes consecutive unknowns between known previews without claiming when a level was crossed", () => {
  const previews = [
    { score: scoreAt("15"), options: presentOptions },
    unknownPreview(),
    unknownPreview(),
    unknownPreview(),
    { score: scoreAt("82"), options: presentOptions },
  ];
  const summary = summarizeWarningUnknownIntervals(previews);

  assert.equal(summary.unknownCount, 3);
  assert.equal(summary.knownCount, 2);
  assert.equal(summary.intervals.length, 1);

  const [interval] = summary.intervals;
  assert.equal(interval.kind, "middle");
  assert.equal(interval.startIndex, 1);
  assert.equal(interval.endIndex, 3);
  assert.equal(interval.unknownCount, 3);
  assert.equal(interval.beforeIndex, 0);
  assert.equal(interval.afterIndex, 4);
  assert.equal(interval.before?.score, "15");
  assert.equal(interval.after?.score, "82");
  assert.equal(interval.sameDisplayValue, false);
  assert.equal(interval.sameDisplayChangedLevel, false);
  assert.equal(interval.levelChangedAcrossGap, true);
  assert.notEqual(interval.resumedTransition, null);
  assert.deepEqual(interval.resumedTransition?.skippedLevels, [
    "warning",
    "slow-down",
  ]);

  for (const text of [
    interval.summaryText,
    summary.visibleText,
    summary.announcement,
  ]) {
    assert.match(text, /Last known score before gap: 15 Good/);
    assert.match(text, /3 previews could not be scored/i);
    assert.match(text, /First known score after gap: 82 Strong warning/);
    assert.match(
      text,
      /Hey bro, slow down\. This may not perform as well as you think\./,
    );
    assert.match(text, /A person must confirm before loading\./);
    assert.match(text, /not known when/i);
    assert.match(text, /during the gap/i);
  }
});

test("handles recovery at the same displayed value and same level", () => {
  const previews = [
    { score: scoreAt("55"), options: presentOptions },
    unknownPreview(),
    { score: scoreAt("55"), options: presentOptions },
  ];
  const summary = summarizeWarningUnknownIntervals(previews);

  assert.equal(summary.intervals.length, 1);
  const [interval] = summary.intervals;
  assert.equal(interval.kind, "middle");
  assert.equal(interval.unknownCount, 1);
  assert.equal(interval.sameDisplayValue, true);
  assert.equal(interval.sameDisplayChangedLevel, false);
  assert.equal(interval.levelChangedAcrossGap, false);

  for (const text of [
    interval.summaryText,
    summary.visibleText,
    summary.announcement,
  ]) {
    assert.match(text, /Last known score before gap: 55 Slow down/);
    assert.match(text, /1 preview could not be scored/i);
    assert.match(text, /First known score after gap: 55 Slow down/);
    assert.match(text, /same displayed value/i);
    assert.match(
      text,
      /Hey bro, slow down\. This may not perform as well as you think\./,
    );
    assert.match(text, /not known when/i);
  }
});

test("handles recovery at the same displayed value under changed limits", () => {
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
  const beforeScore = scoreWithSettings(input, DEFAULT_SCORE_SETTINGS);
  const afterScore = scoreWithSettings(input, strictSettings);
  assert.equal(beforeScore.display, "45");
  assert.equal(beforeScore.level, "warning");
  assert.equal(afterScore.display, "45");
  assert.equal(afterScore.level, "strong-warning");

  const summary = summarizeWarningUnknownIntervals([
    { score: beforeScore, options: presentOptions },
    unknownPreview(),
    { score: afterScore, options: presentOptions },
  ]);

  assert.equal(summary.intervals.length, 1);
  const [interval] = summary.intervals;
  assert.equal(interval.sameDisplayValue, true);
  assert.equal(interval.sameDisplayChangedLevel, true);
  assert.equal(interval.levelChangedAcrossGap, true);
  assert.equal(interval.resumedTransition?.limitsChanged, true);
  assert.deepEqual(interval.resumedTransition?.skippedLevels, ["slow-down"]);

  for (const text of [
    interval.summaryText,
    summary.visibleText,
    summary.announcement,
  ]) {
    assert.match(text, /Last known score before gap: 45 Warning/);
    assert.match(text, /1 preview could not be scored/i);
    assert.match(text, /First known score after gap: 45 Strong warning/);
    assert.match(text, /same displayed score under changed limits/i);
    assert.match(
      text,
      /Hey bro, slow down\. This may not perform as well as you think\./,
    );
    assert.match(text, /A person must confirm before loading\./);
  }
});

test("handles recovery at rounded 75 with a person present", () => {
  const tie75 = scoreForHalfUpTie(75);
  assert.equal(tie75.display, "75");
  assert.equal(tie75.level, "strong-warning");

  const summary = summarizeWarningUnknownIntervals([
    { score: scoreAt("49.9"), options: presentOptions },
    unknownPreview(),
    unknownPreview(),
    { score: tie75, options: presentOptions },
  ]);

  const [interval] = summary.intervals;
  assert.equal(interval.after?.score, "75");
  assert.equal(interval.after?.level, "strong-warning");
  assert.equal(interval.after?.confirm, "click");
  assert.deepEqual(interval.resumedTransition?.skippedLevels, ["slow-down"]);

  for (const text of [
    interval.summaryText,
    summary.visibleText,
    summary.announcement,
  ]) {
    assert.match(text, /Last known score before gap: 49\.9 Warning/);
    assert.match(text, /2 previews could not be scored/i);
    assert.match(text, /First known score after gap: 75 Strong warning/);
    assert.match(
      text,
      /Hey bro, slow down\. This may not perform as well as you think\./,
    );
    assert.match(text, /A person must confirm before loading\./);
    assert.match(text, /not known when/i);
  }
});

test("handles recovery at rounded 75 without a person present", () => {
  const tie75 = scoreForHalfUpTie(75);
  assert.equal(tie75.display, "75");
  assert.equal(tie75.level, "strong-warning");

  const summary = summarizeWarningUnknownIntervals([
    { score: scoreAt("49.9"), options: absentOptions },
    unknownPreview({ estimate: true, personPresent: false }),
    { score: tie75, options: absentOptions },
  ]);

  const [interval] = summary.intervals;
  assert.equal(interval.after?.score, "75");
  assert.equal(interval.after?.level, "strong-warning");
  assert.equal(interval.after?.confirm, "waiting");

  for (const text of [
    interval.summaryText,
    summary.visibleText,
    summary.announcement,
  ]) {
    assert.match(text, /Last known score before gap: 49\.9 Warning/);
    assert.match(text, /1 preview could not be scored/i);
    assert.match(text, /First known score after gap: 75 Strong warning/);
    assert.match(
      text,
      /Hey bro, slow down\. This may not perform as well as you think\./,
    );
    assert.match(text, /Waiting for a person to confirm before loading\./);
    assert.match(text, /not known when/i);
  }
});

test("tracks multiple separate gaps including leading, middle, and trailing in one sequence", () => {
  const previews = [
    unknownPreview(),
    { score: scoreAt("20"), options: presentOptions },
    unknownPreview(),
    unknownPreview(),
    { score: scoreAt("50"), options: presentOptions },
    unknownPreview(),
  ];
  const summary = summarizeWarningUnknownIntervals(previews);

  assert.equal(summary.unknownCount, 4);
  assert.equal(summary.knownCount, 2);
  assert.equal(summary.intervals.length, 3);
  assert.deepEqual(
    summary.intervals.map((item) => ({
      kind: item.kind,
      startIndex: item.startIndex,
      endIndex: item.endIndex,
      unknownCount: item.unknownCount,
      before: item.before?.score ?? null,
      after: item.after?.score ?? null,
    })),
    [
      {
        kind: "leading",
        startIndex: 0,
        endIndex: 0,
        unknownCount: 1,
        before: null,
        after: "20",
      },
      {
        kind: "middle",
        startIndex: 2,
        endIndex: 3,
        unknownCount: 2,
        before: "20",
        after: "50",
      },
      {
        kind: "trailing",
        startIndex: 5,
        endIndex: 5,
        unknownCount: 1,
        before: "50",
        after: null,
      },
    ],
  );
  assert.equal(summary.latest?.level, null);
  assert.equal(summary.latest?.label, "Unknown");
});

test("includes the latest warning after the final gap and scopes gap confirmation wording", () => {
  const cases = [
    {
      previews: [
        unknownPreview(),
        { score: scoreAt("10"), options: presentOptions },
        { score: scoreAt("80"), options: presentOptions },
      ],
      confirm: "click",
      confirmation: "A person must confirm before loading.",
    },
    {
      previews: [
        { score: scoreAt("10"), options: absentOptions },
        unknownPreview({ estimate: true, personPresent: false }),
        { score: scoreAt("30"), options: absentOptions },
        { score: scoreAt("80"), options: absentOptions },
      ],
      confirm: "waiting",
      confirmation: "Waiting for a person to confirm before loading.",
    },
  ];

  for (const { previews, confirm, confirmation } of cases) {
    const summary = summarizeWarningUnknownIntervals(previews);

    assert.equal(summary.latest?.score, "80");
    assert.equal(summary.latest?.level, "strong-warning");
    assert.equal(summary.latest?.confirm, confirm);
    for (const text of [summary.visibleText, summary.announcement]) {
      assert.match(text, /Latest preview:.*80 Strong warning/);
      assert.match(
        text,
        /Hey bro, slow down\. This may not perform as well as you think\./,
      );
      assert.match(text, new RegExp(confirmation));
      assert.match(text, /At the first known score after this gap:/);
      assert.doesNotMatch(text, /No confirmation click is required\.$/);
    }
  }
});

test("does not mutate input array or entries and freezes returned structure", () => {
  const previews = [
    { score: scoreAt("10"), options: { ...presentOptions } },
    unknownPreview({ ...unknownOptions }),
    { score: scoreAt("80"), options: { ...presentOptions } },
  ];
  const snapshot = structuredClone(previews);

  const summary = summarizeWarningUnknownIntervals(previews);

  assert.deepEqual(previews, snapshot);
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.previews), true);
  assert.equal(Object.isFrozen(summary.intervals), true);
  for (const warning of summary.previews) {
    assert.equal(Object.isFrozen(warning), true);
  }
  for (const interval of summary.intervals) {
    assert.equal(Object.isFrozen(interval), true);
    if (interval.before !== null)
      assert.equal(Object.isFrozen(interval.before), true);
    if (interval.after !== null)
      assert.equal(Object.isFrozen(interval.after), true);
  }
});
