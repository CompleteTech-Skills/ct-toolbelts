import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  describeScore,
  mayLoad,
} from "../packages/picker/src/score-warning.ts";
import { announceWarningThresholdSkip } from "../packages/picker/src/warning-threshold-skip-announcement.ts";
import { summarizeWarningUnknownIntervals } from "../packages/picker/src/warning-unknown-intervals.ts";

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";
const WARNING_MESSAGE = "Results may suffer with this much loaded.";
const PRESENT_CONFIRM = "A person must confirm before loading.";
const WAITING_CONFIRM = "Waiting for a person to confirm before loading.";
const NO_CONFIRM = "No confirmation click is required.";
const UNKNOWN_NOTE = "The context size is not known, so there is no score.";
const ESTIMATE_NOTE = "Estimate: the agent did not report its context size.";

const presentOptions = { estimate: false, personPresent: true };
const presentUnknownOptions = { estimate: true, personPresent: true };
const unattendedOptions = { estimate: false, personPresent: false };
const unattendedUnknownOptions = { estimate: true, personPresent: false };

function actualScore(multiplier) {
  return calculateLoadScore({
    items: [{ kind: "tool", tokens: 10_000, loaded: true }],
    totalContext: 100_000,
    multiplier,
  });
}

function unknownScore() {
  return calculateLoadScore({
    items: [{ kind: "tool", tokens: 10_000, loaded: true }],
  });
}

function assertNoTrailingDecimalZero(display) {
  if (display === "unknown") return;
  assert.match(
    display,
    /^\d+(\.[1-9])?$/,
    `expected no trailing decimal zero in "${display}"`,
  );
}

test("summarizes unknown spans and announces every consecutive pair across immediate jumps, a two-unknown gap, and downward returns", () => {
  const previews = [
    { score: actualScore(4.888), options: presentOptions }, // 24.94 -> 24.9 Good
    { score: actualScore(14.89), options: presentOptions }, // 74.95 -> 75 Strong warning
    { score: actualScore(4.888), options: presentOptions }, // 24.94 -> 24.9 Good
    { score: unknownScore(), options: presentUnknownOptions }, // unavailable #1
    { score: unknownScore(), options: presentUnknownOptions }, // unavailable #2
    { score: actualScore(14.89), options: presentOptions }, // 74.95 -> 75 Strong warning
    { score: actualScore(9.888), options: presentOptions }, // 49.94 -> 49.9 Warning
    { score: actualScore(4.888), options: presentOptions }, // 24.94 -> 24.9 Good
  ];
  const snapshot = structuredClone(previews);

  const summary = summarizeWarningUnknownIntervals(previews);

  assert.deepEqual(previews, snapshot);
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.previews), true);
  assert.equal(Object.isFrozen(summary.intervals), true);

  for (const warning of summary.previews) {
    assertNoTrailingDecimalZero(warning.score);
  }

  assert.equal(summary.hasUnknowns, true);
  assert.equal(summary.unknownCount, 2);
  assert.equal(summary.knownCount, 6);
  assert.equal(summary.intervals.length, 1);

  const [interval] = summary.intervals;
  assert.equal(interval.kind, "middle");
  assert.equal(interval.startIndex, 3);
  assert.equal(interval.endIndex, 4);
  assert.equal(interval.unknownCount, 2);
  assert.equal(interval.beforeIndex, 2);
  assert.equal(interval.afterIndex, 5);
  assert.equal(interval.before?.score, "24.9");
  assert.equal(interval.before?.level, "good");
  assert.equal(interval.before?.label, "Good");
  assert.equal(interval.after?.score, "75");
  assert.equal(interval.after?.level, "strong-warning");
  assert.equal(interval.after?.label, "Strong warning");
  assert.equal(interval.after?.confirm, "click");
  assert.equal(interval.sameDisplayValue, false);
  assert.equal(interval.sameDisplayChangedLevel, false);
  assert.equal(interval.levelChangedAcrossGap, true);
  assert.equal(interval.resumedTransition?.crossedMultipleLevels, true);
  assert.deepEqual(interval.resumedTransition?.skippedLevels, [
    "warning",
    "slow-down",
  ]);

  assert.equal(
    interval.summaryText,
    [
      "Last known score before gap: 24.9 Good.",
      "2 previews could not be scored.",
      `First known score after gap: 75 Strong warning ${SLOW_DOWN_MESSAGE}`,
      "It is not known when any level change happened during the gap.",
      "Intermediate warnings between the known scores were not shown or answered.",
      `At the first known score after this gap: ${PRESENT_CONFIRM}`,
    ].join(" "),
  );
  assert.doesNotMatch(interval.summaryText, /Waiting for a person/);
  assert.doesNotMatch(interval.summaryText, /confirmed during the gap/i);

  assert.equal(summary.latest?.score, "24.9");
  assert.equal(summary.latest?.level, "good");
  assert.equal(summary.announcement, summary.visibleText);
  assert.ok(summary.visibleText.startsWith(interval.summaryText));
  assert.match(summary.visibleText, /Latest preview:.*24\.9 Good/);

  const pairAnnouncements = [];
  for (let index = 0; index < summary.previews.length - 1; index += 1) {
    pairAnnouncements.push(
      announceWarningThresholdSkip(
        summary.previews[index],
        summary.previews[index + 1],
      ),
    );
  }

  assert.deepEqual(pairAnnouncements, [
    `Load score rose from 24.9 Good to 75 Strong warning. Intermediate warnings (Warning, Slow down) were not shown or answered. ${SLOW_DOWN_MESSAGE} ${PRESENT_CONFIRM}`,
    `Load score fell from 75 Strong warning to 24.9 Good. Intermediate warnings (Warning, Slow down) were not shown or answered. ${NO_CONFIRM}`,
    `Load score became unknown from 24.9 Good to unknown Unknown. ${UNKNOWN_NOTE} ${ESTIMATE_NOTE} ${NO_CONFIRM}`,
    null,
    `Load score became available from unknown Unknown to 75 Strong warning. ${SLOW_DOWN_MESSAGE} ${PRESENT_CONFIRM}`,
    `Load score fell from 75 Strong warning to 49.9 Warning. Intermediate warning (Slow down) was not shown or answered. ${WARNING_MESSAGE} ${NO_CONFIRM}`,
    `Load score fell from 49.9 Warning to 24.9 Good. ${NO_CONFIRM}`,
  ]);

  // Unavailable observations never carry a level or confirmation evidence.
  for (const unknownIndex of [3, 4]) {
    const unknownWarning = summary.previews[unknownIndex];
    assert.equal(unknownWarning.score, "unknown");
    assert.equal(unknownWarning.level, null);
    assert.equal(unknownWarning.label, "Unknown");
    assert.equal(unknownWarning.symbol, "?");
    assert.equal(unknownWarning.message, null);
    assert.equal(unknownWarning.confirm, "none");
  }

  // A present person must click before loading at Strong warning.
  assert.equal(mayLoad(summary.previews[1], false), false);
  assert.equal(mayLoad(summary.previews[1], true), true);
  assert.equal(mayLoad(summary.previews[5], false), false);
  assert.equal(mayLoad(summary.previews[5], true), true);
});

test("keeps unattended Strong warning in waiting state without authorizing a load across an unknown span", () => {
  const previews = [
    { score: actualScore(4.888), options: unattendedOptions }, // 24.9 Good
    { score: actualScore(14.89), options: unattendedOptions }, // 75 Strong warning
    { score: unknownScore(), options: unattendedUnknownOptions }, // unavailable #1
    { score: unknownScore(), options: unattendedUnknownOptions }, // unavailable #2
    { score: actualScore(14.89), options: unattendedOptions }, // 75 Strong warning
    { score: actualScore(9.888), options: unattendedOptions }, // 49.9 Warning
  ];

  const summary = summarizeWarningUnknownIntervals(previews);

  assert.equal(summary.unknownCount, 2);
  assert.equal(summary.knownCount, 4);
  assert.equal(summary.intervals.length, 1);

  const [interval] = summary.intervals;
  assert.equal(interval.startIndex, 2);
  assert.equal(interval.endIndex, 3);
  assert.equal(interval.beforeIndex, 1);
  assert.equal(interval.afterIndex, 4);
  assert.equal(interval.before?.score, "75");
  assert.equal(interval.after?.score, "75");
  assert.equal(interval.before?.confirm, "waiting");
  assert.equal(interval.after?.confirm, "waiting");
  assert.equal(interval.sameDisplayValue, true);
  assert.equal(interval.sameDisplayChangedLevel, false);
  assert.equal(interval.levelChangedAcrossGap, false);

  assert.ok(interval.summaryText.includes(SLOW_DOWN_MESSAGE));
  assert.ok(interval.summaryText.includes(WAITING_CONFIRM));
  assert.doesNotMatch(interval.summaryText, /A person must confirm/);
  assert.match(interval.summaryText, /same displayed value/i);
  assert.match(interval.summaryText, /not known when/i);

  // Neither false nor a synthetic click authorizes an unattended Strong warning.
  assert.equal(mayLoad(summary.previews[1], false), false);
  assert.equal(mayLoad(summary.previews[1], true), false);
  assert.equal(mayLoad(summary.previews[4], false), false);
  assert.equal(mayLoad(summary.previews[4], true), false);

  const pairAnnouncements = [];
  for (let index = 0; index < summary.previews.length - 1; index += 1) {
    pairAnnouncements.push(
      announceWarningThresholdSkip(
        summary.previews[index],
        summary.previews[index + 1],
      ),
    );
  }

  assert.deepEqual(pairAnnouncements, [
    `Load score rose from 24.9 Good to 75 Strong warning. Intermediate warnings (Warning, Slow down) were not shown or answered. ${SLOW_DOWN_MESSAGE} ${WAITING_CONFIRM}`,
    `Load score became unknown from 75 Strong warning to unknown Unknown. ${UNKNOWN_NOTE} ${ESTIMATE_NOTE} ${NO_CONFIRM}`,
    null,
    `Load score became available from unknown Unknown to 75 Strong warning. ${SLOW_DOWN_MESSAGE} ${WAITING_CONFIRM}`,
    `Load score fell from 75 Strong warning to 49.9 Warning. Intermediate warning (Slow down) was not shown or answered. ${WARNING_MESSAGE} ${NO_CONFIRM}`,
  ]);

  for (const text of pairAnnouncements) {
    if (text === null) continue;
    assert.doesNotMatch(text, /A person must confirm/);
  }
});

test("rounds half-up at 25, 50, and 75 without trailing decimal zeros and keeps level aligned to display", () => {
  const cases = [
    { multiplier: 4.888, display: "24.9", level: "good", label: "Good" },
    { multiplier: 4.89, display: "25", level: "warning", label: "Warning" },
    { multiplier: 4.892, display: "25", level: "warning", label: "Warning" },
    { multiplier: 9.888, display: "49.9", level: "warning", label: "Warning" },
    { multiplier: 9.89, display: "50", level: "slow-down", label: "Slow down" },
    {
      multiplier: 9.892,
      display: "50",
      level: "slow-down",
      label: "Slow down",
    },
    {
      multiplier: 14.888,
      display: "74.9",
      level: "slow-down",
      label: "Slow down",
    },
    {
      multiplier: 14.89,
      display: "75",
      level: "strong-warning",
      label: "Strong warning",
    },
    {
      multiplier: 14.892,
      display: "75",
      level: "strong-warning",
      label: "Strong warning",
    },
  ];

  const warnings = cases.map(({ multiplier, display, level, label }) => {
    const score = actualScore(multiplier);
    assert.equal(score.display, display);
    assert.equal(score.level, level);
    assertNoTrailingDecimalZero(score.display);
    const warning = describeScore(score, presentOptions);
    assert.equal(warning.score, display);
    assert.equal(warning.level, level);
    assert.equal(warning.label, label);
    return warning;
  });

  // Check exact half-up upward skips and downward returns across thresholds.
  assert.equal(
    announceWarningThresholdSkip(warnings[0], warnings[4]),
    `Load score rose from 24.9 Good to 50 Slow down. Intermediate warning (Warning) was not shown or answered. ${SLOW_DOWN_MESSAGE} ${NO_CONFIRM}`,
  );
  assert.equal(
    announceWarningThresholdSkip(warnings[3], warnings[7]),
    `Load score rose from 49.9 Warning to 75 Strong warning. Intermediate warning (Slow down) was not shown or answered. ${SLOW_DOWN_MESSAGE} ${PRESENT_CONFIRM}`,
  );
  assert.equal(
    announceWarningThresholdSkip(warnings[7], warnings[6]),
    `Load score fell from 75 Strong warning to 74.9 Slow down. ${SLOW_DOWN_MESSAGE} ${NO_CONFIRM}`,
  );
  assert.equal(
    announceWarningThresholdSkip(warnings[4], warnings[3]),
    `Load score fell from 50 Slow down to 49.9 Warning. ${WARNING_MESSAGE} ${NO_CONFIRM}`,
  );
  assert.equal(
    announceWarningThresholdSkip(warnings[1], warnings[0]),
    `Load score fell from 25 Warning to 24.9 Good. ${NO_CONFIRM}`,
  );
  assert.equal(announceWarningThresholdSkip(warnings[7], warnings[8]), null);
});
