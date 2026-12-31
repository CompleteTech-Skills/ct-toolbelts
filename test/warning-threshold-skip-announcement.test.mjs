import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { announceWarningThresholdSkip } from "../packages/picker/src/warning-threshold-skip-announcement.ts";

const options = { estimate: false, personPresent: true };
const levels = ["good", "warning", "slow-down", "strong-warning"];
const scoreValues = ["12.4", "25", "50", "75"];

function warningAt(index, personPresent = true) {
  const score = {
    itemCount: 1,
    tokensUsed: 1,
    contextCapacity: 100,
    percentUsed: 1,
    rawScore: Number(scoreValues[index]),
    display: scoreValues[index],
    level: levels[index],
  };
  return describeScore(score, { ...options, personPresent });
}

test("announces one accurate transition across every nonadjacent level pair in both directions", async (t) => {
  for (let from = 0; from < levels.length; from += 1) {
    for (let to = 0; to < levels.length; to += 1) {
      if (Math.abs(from - to) < 2) continue;
      await t.test(`${levels[from]} to ${levels[to]}`, () => {
        const previous = warningAt(from);
        const current = warningAt(to);
        const announcement = announceWarningThresholdSkip(previous, current);
        const direction = to > from ? "rose" : "fell";

        assert.equal(typeof announcement, "string");
        assert.match(
          announcement,
          new RegExp(
            `Load score ${direction} from ${scoreValues[from]} ${previous.label} to ${scoreValues[to]} ${current.label}\\.`,
          ),
        );
        const skipped = levels
          .slice(Math.min(from, to) + 1, Math.max(from, to))
          .map(
            (level) =>
              ({
                good: "Good",
                warning: "Warning",
                "slow-down": "Slow down",
                "strong-warning": "Strong warning",
              })[level],
          );
        const plural = skipped.length > 1;
        assert.ok(
          announcement.includes(
            `Intermediate ${plural ? "warnings" : "warning"} (${skipped.join(", ")}) ${plural ? "were" : "was"} not shown or answered.`,
          ),
        );
        if (current.message !== null)
          assert.ok(announcement.includes(current.message));
        if (current.confirm === "click") {
          assert.match(announcement, /A person must confirm before loading\./);
        } else {
          assert.match(announcement, /No confirmation click is required\./);
        }
      });
    }
  }
});

test("keeps the slow-down wording and distinguishes present confirmation from unattended waiting", () => {
  const present = announceWarningThresholdSkip(
    warningAt(0),
    warningAt(3, true),
  );
  assert.match(
    present,
    /Hey bro, slow down\. This may not perform as well as you think\./,
  );
  assert.match(present, /A person must confirm before loading\./);
  assert.doesNotMatch(present, /Waiting for a person/);

  const unattended = announceWarningThresholdSkip(
    warningAt(0),
    warningAt(3, false),
  );
  assert.match(unattended, /Waiting for a person to confirm before loading\./);
  assert.doesNotMatch(unattended, /A person must confirm before loading\./);
});

test("reports a return to Good with its current action", () => {
  const announcement = announceWarningThresholdSkip(warningAt(3), warningAt(0));
  assert.match(
    announcement,
    /Load score fell from 75 Strong warning to 12\.4 Good\./,
  );
  assert.match(announcement, /No confirmation click is required\./);
  assert.doesNotMatch(
    announcement,
    /A person must confirm|Waiting for a person/,
  );
});

test("handles temporarily unknown scores without inventing direction or confirmation", () => {
  const known = warningAt(3);
  const unknown = describeScore(
    {
      itemCount: 1,
      tokensUsed: 1,
      contextCapacity: null,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    },
    options,
  );

  assert.match(
    announceWarningThresholdSkip(known, unknown),
    /Load score became unknown from 75 Strong warning to unknown Unknown\./,
  );
  const restored = announceWarningThresholdSkip(unknown, known);
  assert.match(
    restored,
    /Load score became available from unknown Unknown to 75 Strong warning\./,
  );
  assert.match(restored, /A person must confirm before loading\./);
});

test("uses rounded boundary displays and does not replay an identical update", () => {
  const scoreAt = (multiplier) =>
    calculateLoadScore({
      items: [{ kind: "tool", tokens: 10_000, loaded: true }],
      totalContext: 100_000,
      multiplier,
    });
  const below25 = describeScore(scoreAt(4.888), options); // 24.94 -> 24.9 Good
  const at25 = describeScore(scoreAt(4.89), options); // 24.95 -> 25 Warning
  const below50 = describeScore(scoreAt(9.888), options); // 49.94 -> 49.9 Warning
  const at50 = describeScore(scoreAt(9.89), options); // 49.95 -> 50 Slow down
  const below75 = describeScore(scoreAt(14.888), options); // 74.94 -> 74.9 Slow down
  const at75 = describeScore(scoreAt(14.89), options); // 74.95 -> 75 Strong warning

  assert.equal(below25.score, "24.9");
  assert.equal(at25.score, "25");
  assert.equal(below50.score, "49.9");
  assert.equal(at50.score, "50");
  assert.equal(below75.score, "74.9");
  assert.equal(at75.score, "75");
  assert.match(
    announceWarningThresholdSkip(below25, at50),
    /rose from 24\.9 Good to 50 Slow down/,
  );
  assert.match(
    announceWarningThresholdSkip(at50, at75),
    /rose from 50 Slow down to 75 Strong warning/,
  );
  assert.equal(announceWarningThresholdSkip(at75, at75), null);
});
