import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { createWarningChangeAnnouncementQueue } from "../packages/picker/src/warning-change-announcement-queue.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { announceWarningThresholdSkip } from "../packages/picker/src/warning-threshold-skip-announcement.ts";

const LEVEL_ORDER = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

const LEVEL_LABELS = {
  good: "Good",
  warning: "Warning",
  "slow-down": "Slow down",
  "strong-warning": "Strong warning",
};

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";

const PRESENT = { estimate: false, personPresent: true };
const UNATTENDED = { estimate: false, personPresent: false };

function scoreAt(raw) {
  // With one item and a 100,000 token window at default multiplier 5:
  // rawScore = (1 + 5 * tokens / 100_000 * 100) / 2 = 0.5 + tokens / 400
  const tokens = Math.round(400 * (raw - 0.5));
  const score = calculateLoadScore({
    items: [{ kind: "skill", tokens, loaded: true, inContext: true }],
    totalContext: 100_000,
  });
  assert.ok(
    Math.abs(score.rawScore - raw) < 1e-12,
    `Expected rawScore close to ${raw}, got ${score.rawScore}`,
  );
  return score;
}

function confirmationSentence(confirm) {
  if (confirm === "click") return "A person must confirm before loading.";
  if (confirm === "waiting") {
    return "Waiting for a person to confirm before loading.";
  }
  return "No confirmation click is required.";
}

function skippedLevelLabels(previous, current) {
  if (previous.level === null || current.level === null) return [];
  const low = Math.min(LEVEL_ORDER[previous.level], LEVEL_ORDER[current.level]);
  const high = Math.max(
    LEVEL_ORDER[previous.level],
    LEVEL_ORDER[current.level],
  );
  return Object.entries(LEVEL_ORDER)
    .filter(([, order]) => order > low && order < high)
    .sort(([, left], [, right]) => left - right)
    .map(([level]) => LEVEL_LABELS[level]);
}

function assertWarningMeaningMatches({
  deliveredText,
  skipAnnouncement,
  previous,
  current,
  expectedConfirm,
  expectQueueConfirmationCopy = false,
}) {
  assert.equal(typeof deliveredText, "string");
  assert.equal(typeof skipAnnouncement, "string");

  // Destination score and level label match across both messages.
  assert.equal(deliveredText, scoreWarningText(current));
  assert.ok(
    deliveredText.startsWith(`${current.score} ${current.label}`),
    `Expected delivered text to start with "${current.score} ${current.label}", got "${deliveredText}"`,
  );
  assert.ok(
    skipAnnouncement.includes(
      `from ${previous.score} ${previous.label} to ${current.score} ${current.label}.`,
    ),
    `Expected skip announcement to report transition to "${current.score} ${current.label}", got "${skipAnnouncement}"`,
  );

  // Level-specific warning text and any estimate note match across both.
  if (current.message !== null) {
    assert.ok(deliveredText.includes(current.message));
    assert.ok(skipAnnouncement.includes(current.message));
  }
  if (current.note !== null) {
    assert.ok(deliveredText.includes(current.note));
    assert.ok(skipAnnouncement.includes(current.note));
  }

  // Confirmation semantics agree with the warning state.
  assert.equal(current.confirm, expectedConfirm);
  const expectedPhrase = confirmationSentence(expectedConfirm);
  assert.ok(skipAnnouncement.includes(expectedPhrase));
  assert.equal(mayLoad(current, false), expectedConfirm === "none");
  assert.equal(mayLoad(current, true), expectedConfirm !== "waiting");

  if (expectQueueConfirmationCopy) {
    assert.ok(deliveredText.includes(expectedPhrase));
  } else {
    // Queue delivers established scoreWarningText, which omits the explicit
    // confirmation sentence carried by announceWarningThresholdSkip.
    assert.doesNotMatch(
      deliveredText,
      /A person must confirm|Waiting for a person|No confirmation click/,
    );
  }

  // Unseen intermediate warnings never imply a response.
  const skipped = skippedLevelLabels(previous, current);
  if (skipped.length > 0) {
    const singular = skipped.length === 1;
    assert.ok(
      skipAnnouncement.includes(
        `Intermediate ${singular ? "warning" : "warnings"} (${skipped.join(", ")}) ${singular ? "was" : "were"} not shown or answered.`,
      ),
    );
    for (const label of skipped) {
      assert.doesNotMatch(deliveredText, new RegExp(`\\b${label}\\b`));
    }
  }
}

test("upward jump before render delivers only the final strong warning and agrees on destination and skipped intermediates", () => {
  const initialScore = scoreAt(12.4); // 12.4 Good
  const warningScore = scoreAt(25); // 25 Warning (unseen intermediate)
  const slowDownScore = scoreAt(50); // 50 Slow down (unseen intermediate)
  const strongScore = scoreAt(75); // 75 Strong warning (current)

  const deferred = [];
  const deferredQueue = createWarningChangeAnnouncementQueue((viewId, text) => {
    deferred.push({ viewId, text });
  });
  deferredQueue.update("view", warningScore, PRESENT);
  deferredQueue.update("view", slowDownScore, PRESENT);
  deferredQueue.update("view", strongScore, PRESENT);
  assert.deepEqual(deferred, []);

  deferredQueue.markRendered("view");
  assert.equal(deferred.length, 1);

  const previous = describeScore(initialScore, PRESENT);
  const current = describeScore(strongScore, PRESENT);
  const skipAnnouncement = announceWarningThresholdSkip(previous, current);

  assert.equal(current.score, "75");
  assert.equal(current.level, "strong-warning");
  assert.equal(current.message, SLOW_DOWN_MESSAGE);
  assert.match(skipAnnouncement, /^Load score rose from 12\.4 Good to 75 /);

  assertWarningMeaningMatches({
    deliveredText: deferred[0].text,
    skipAnnouncement,
    previous,
    current,
    expectedConfirm: "click",
  });

  // Confirm intermediate warning messages were never delivered or implied as answered.
  assert.doesNotMatch(deferred[0].text, /Results may suffer/);
  assert.doesNotMatch(deferred[0].text, /answered|acknowledged|confirmed/i);
});

test("downward jump before render delivers only Good and clears confirmation requirement", () => {
  const startScore = scoreAt(75); // 75 Strong warning
  const slowDownScore = scoreAt(50); // 50 Slow down (unseen)
  const warningScore = scoreAt(25); // 25 Warning (unseen)
  const endScore = scoreAt(12.4); // 12.4 Good

  const collapsed = [];
  const collapsedQueue = createWarningChangeAnnouncementQueue(
    (viewId, text) => {
      collapsed.push({ viewId, text });
    },
  );
  collapsedQueue.update("view", slowDownScore, PRESENT);
  collapsedQueue.update("view", warningScore, PRESENT);
  collapsedQueue.update("view", endScore, PRESENT);
  assert.deepEqual(collapsed, []);

  collapsedQueue.markRendered("view");
  assert.equal(collapsed.length, 1);

  const previous = describeScore(startScore, PRESENT);
  const current = describeScore(endScore, PRESENT);
  const skipAnnouncement = announceWarningThresholdSkip(previous, current);

  assert.equal(current.score, "12.4");
  assert.equal(current.level, "good");
  assert.equal(current.message, null);
  assert.match(
    skipAnnouncement,
    /^Load score fell from 75 Strong warning to 12\.4 Good\./,
  );

  assertWarningMeaningMatches({
    deliveredText: collapsed[0].text,
    skipAnnouncement,
    previous,
    current,
    expectedConfirm: "none",
  });
});

test("rounded boundaries follow half-up display across delayed updates", () => {
  const boundaries = [
    {
      name: "24.94 to 24.95",
      from: scoreAt(24.94),
      to: scoreAt(24.95),
      fromDisplay: "24.9",
      fromLevel: "good",
      toDisplay: "25",
      toLevel: "warning",
      confirm: "none",
    },
    {
      name: "49.94 to 49.95",
      from: scoreAt(49.94),
      to: scoreAt(49.95),
      fromDisplay: "49.9",
      fromLevel: "warning",
      toDisplay: "50",
      toLevel: "slow-down",
      confirm: "none",
    },
    {
      name: "74.94 to 74.95",
      from: scoreAt(74.94),
      to: scoreAt(74.95),
      fromDisplay: "74.9",
      fromLevel: "slow-down",
      toDisplay: "75",
      toLevel: "strong-warning",
      confirm: "click",
    },
  ];

  for (const boundary of boundaries) {
    const previous = describeScore(boundary.from, PRESENT);
    const current = describeScore(boundary.to, PRESENT);
    assert.equal(previous.score, boundary.fromDisplay, boundary.name);
    assert.equal(previous.level, boundary.fromLevel, boundary.name);
    assert.equal(current.score, boundary.toDisplay, boundary.name);
    assert.equal(current.level, boundary.toLevel, boundary.name);

    const delivered = [];
    const queue = createWarningChangeAnnouncementQueue((_viewId, text) => {
      delivered.push(text);
    });
    queue.update("view", boundary.from, PRESENT);
    queue.update("view", boundary.to, PRESENT);
    assert.deepEqual(delivered, [], `${boundary.name} stays queued`);
    queue.markRendered("view");
    assert.equal(delivered.length, 1, boundary.name);

    const skipAnnouncement = announceWarningThresholdSkip(previous, current);
    assertWarningMeaningMatches({
      deliveredText: delivered[0],
      skipAnnouncement,
      previous,
      current,
      expectedConfirm: boundary.confirm,
    });
  }
});

test("delayed update crossing 24.94 through 49.94 to 74.95 skips unseen rounded warnings", () => {
  const start = scoreAt(24.94); // 24.9 Good
  const unseenWarning = scoreAt(24.95); // 25 Warning
  const unseenBoundary = scoreAt(49.94); // 49.9 Warning
  const unseenSlowDown = scoreAt(49.95); // 50 Slow down
  const end = scoreAt(74.95); // 75 Strong warning

  const delivered = [];
  const queue = createWarningChangeAnnouncementQueue((_viewId, text) => {
    delivered.push(text);
  });
  queue.update("view", unseenWarning, PRESENT);
  queue.update("view", unseenBoundary, PRESENT);
  queue.update("view", unseenSlowDown, PRESENT);
  queue.update("view", end, PRESENT);
  assert.deepEqual(delivered, []);

  queue.markRendered("view");
  assert.equal(delivered.length, 1);

  const previous = describeScore(start, PRESENT);
  const current = describeScore(end, PRESENT);
  const skipAnnouncement = announceWarningThresholdSkip(previous, current);

  assertWarningMeaningMatches({
    deliveredText: delivered[0],
    skipAnnouncement,
    previous,
    current,
    expectedConfirm: "click",
  });
  assert.match(
    skipAnnouncement,
    /Intermediate warnings \(Warning, Slow down\) were not shown or answered\./,
  );
});

test("presence change while score stays strong re-delivers and exposes the confirmation-copy gap", () => {
  const strong = scoreAt(75);
  const unattendedWarning = describeScore(strong, UNATTENDED);
  const presentWarning = describeScore(strong, PRESENT);

  const delivered = [];
  const queue = createWarningChangeAnnouncementQueue((_viewId, text) => {
    delivered.push(text);
  });

  queue.update("view", strong, UNATTENDED);
  queue.markRendered("view");
  assert.equal(delivered.length, 1);

  // Person arrives while the score stays 75 Strong warning.
  queue.update("view", strong, PRESENT);
  assert.equal(delivered.length, 2);

  // Duplicate update with identical score and presence is suppressed.
  queue.update("view", strong, PRESENT);
  assert.equal(delivered.length, 2);

  // Person leaves again while score stays 75 Strong warning.
  queue.update("view", strong, UNATTENDED);
  assert.equal(delivered.length, 3);

  const skipToPresent = announceWarningThresholdSkip(
    unattendedWarning,
    presentWarning,
  );
  const skipToUnattended = announceWarningThresholdSkip(
    presentWarning,
    unattendedWarning,
  );

  assert.match(
    skipToPresent,
    /Load score stayed from 75 Strong warning to 75 Strong warning\./,
  );
  assert.match(skipToPresent, /A person must confirm before loading\./);
  assert.doesNotMatch(skipToPresent, /Waiting for a person/);

  assert.match(
    skipToUnattended,
    /Load score stayed from 75 Strong warning to 75 Strong warning\./,
  );
  assert.match(
    skipToUnattended,
    /Waiting for a person to confirm before loading\./,
  );
  assert.doesNotMatch(skipToUnattended, /A person must confirm/);

  assertWarningMeaningMatches({
    deliveredText: delivered[1],
    skipAnnouncement: skipToPresent,
    previous: unattendedWarning,
    current: presentWarning,
    expectedConfirm: "click",
  });
  assertWarningMeaningMatches({
    deliveredText: delivered[2],
    skipAnnouncement: skipToUnattended,
    previous: presentWarning,
    current: unattendedWarning,
    expectedConfirm: "waiting",
  });

  // Confirm the queue keeps the established warning copy identical even though
  // it re-delivers for the confirmation-state transition.
  assert.equal(delivered[0], delivered[1]);
  assert.equal(delivered[1], delivered[2]);
});

test("abandoned views stay silent and never leak pending warnings to active views", () => {
  const delivered = [];
  const queue = createWarningChangeAnnouncementQueue((viewId, text) => {
    delivered.push({ viewId, text });
  });

  const start = scoreAt(12.4);
  const strong = scoreAt(75);
  const warning = scoreAt(25);

  queue.update("abandoned", start, PRESENT);
  queue.update("abandoned", strong, PRESENT);
  queue.update("active", warning, PRESENT);

  queue.abandon("abandoned");
  queue.markRendered("abandoned");
  assert.deepEqual(delivered, []);

  queue.markRendered("active");
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].viewId, "active");
  assertWarningMeaningMatches({
    deliveredText: delivered[0].text,
    skipAnnouncement: announceWarningThresholdSkip(
      describeScore(start, PRESENT),
      describeScore(warning, PRESENT),
    ),
    previous: describeScore(start, PRESENT),
    current: describeScore(warning, PRESENT),
    expectedConfirm: "none",
  });
});

test("unknown score after render delay preserves destination without inventing skipped levels", () => {
  const start = scoreAt(75);
  const unknown = calculateLoadScore({
    items: [{ kind: "skill", tokens: 10_000, loaded: true, inContext: true }],
  });
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);

  const delivered = [];
  const queue = createWarningChangeAnnouncementQueue((_viewId, text) => {
    delivered.push(text);
  });

  queue.update("view", scoreAt(50), PRESENT);
  queue.update("view", unknown, PRESENT);
  assert.deepEqual(delivered, []);

  queue.markRendered("view");
  assert.equal(delivered.length, 1);

  const previous = describeScore(start, PRESENT);
  const current = describeScore(unknown, PRESENT);
  const skipAnnouncement = announceWarningThresholdSkip(previous, current);

  assert.match(
    skipAnnouncement,
    /Load score became unknown from 75 Strong warning to unknown Unknown\./,
  );
  assert.doesNotMatch(skipAnnouncement, /Intermediate warning/);

  assertWarningMeaningMatches({
    deliveredText: delivered[0],
    skipAnnouncement,
    previous,
    current,
    expectedConfirm: "none",
  });
});
