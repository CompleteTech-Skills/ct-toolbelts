import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { scoreWithSettings } from "../packages/core/src/score-settings.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { announceWarningThresholdSkip } from "../packages/picker/src/warning-threshold-skip-announcement.ts";
import { describeWarningTransition } from "../packages/picker/src/warning-transition-causes.ts";

const options = { estimate: false, personPresent: true };
const defaultSettings = {
  warning: 25,
  slowDown: 50,
  strongWarning: 75,
  multiplier: 5,
};

function score(itemCount, tokens, capacity = 100_000, settings) {
  const input = {
    items: Array.from({ length: itemCount }, (_, index) => ({
      kind: "skill",
      tokens:
        index === itemCount - 1
          ? tokens / itemCount + (tokens % itemCount)
          : tokens / itemCount,
      loaded: true,
      inContext: true,
    })),
    totalContext: capacity,
  };
  return settings
    ? scoreWithSettings(input, settings)
    : calculateLoadScore(input);
}

function transition(prior, current, personPresent = true) {
  const currentOptions = { ...options, personPresent };
  const cause = describeWarningTransition({
    prior,
    current,
    options: currentOptions,
  });
  const previousWarning = describeScore(prior, currentOptions);
  const currentWarning = describeScore(current, currentOptions);
  const announcement = announceWarningThresholdSkip(
    previousWarning,
    currentWarning,
  );
  return { cause, currentWarning, announcement };
}

function textOf(node) {
  return typeof node === "string" ? node : node.children.map(textOf).join(" ");
}

test("large upward and downward changes announce every skipped default level from calculated scores", async (t) => {
  const cases = [
    { from: score(2, 0), to: score(20, 100_000), direction: "rose" },
    { from: score(20, 100_000), to: score(2, 0), direction: "fell" },
  ];
  for (const [index, scenario] of cases.entries()) {
    await t.test(index === 0 ? "upward" : "downward", () => {
      const result = transition(scenario.from, scenario.to);
      assert.match(textOf(result.cause.section), /items (rose|fell) from/);
      assert.match(textOf(result.cause.section), /tokens (rose|fell) from/);
      assert.match(
        result.announcement,
        new RegExp(`Load score ${scenario.direction} from`),
      );
      assert.match(
        result.announcement,
        /Intermediate warnings \(Warning, Slow down\) were not shown or answered\./,
      );
      if (scenario.direction === "rose") {
        assert.match(result.announcement, /Hey bro, slow down\./);
        assert.match(
          result.announcement,
          /A person must confirm before loading\./,
        );
        assert.equal(result.currentWarning.confirm, "click");
      } else {
        assert.match(
          result.announcement,
          /No confirmation click is required\./,
        );
        assert.equal(result.currentWarning.confirm, "none");
      }
    });
  }
});

test("separates expansion from count changes when the displayed destination is the same", () => {
  const prior = score(2, 8_000);
  const expandedSkill = score(2, 11_600);
  const moreItems = score(20, 8_000);
  assert.equal(expandedSkill.display, moreItems.display);
  assert.equal(expandedSkill.level, moreItems.level);

  const expansion = transition(prior, expandedSkill);
  const countChange = transition(prior, moreItems);
  assert.match(
    textOf(expansion.cause.section),
    /tokens rose from 8000 to 11600/,
  );
  assert.match(textOf(expansion.cause.section), /items stayed at 2/);
  assert.match(textOf(countChange.cause.section), /items rose from 2 to 20/);
  assert.match(textOf(countChange.cause.section), /tokens stayed at 8000/);
  assert.equal(expansion.announcement, countChange.announcement);
});

test("rounding into Strong warning names skipped levels and keeps click or waiting separate", () => {
  const below = score(1, 29_796); // 74.99, displayed as 75 and therefore Strong warning.
  const before = score(1, 9_000);
  assert.equal(below.display, "75");
  assert.equal(below.level, "strong-warning");

  const present = transition(before, below, true);
  assert.match(
    present.announcement,
    /Intermediate warnings \(Warning, Slow down\) were not shown or answered\./,
  );
  assert.match(present.announcement, /A person must confirm before loading\./);
  assert.doesNotMatch(present.announcement, /Waiting for a person/);

  const unattended = transition(before, below, false);
  assert.match(
    unattended.announcement,
    /Waiting for a person to confirm before loading\./,
  );
  assert.doesNotMatch(
    unattended.announcement,
    /A person must confirm before loading\./,
  );
});

test("custom limits and a same-level change agree on causes and announcement", () => {
  const custom = {
    ...defaultSettings,
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
  };
  const prior = score(2, 4_000, 100_000, custom);
  const current = score(2, 28_000, 100_000, custom);
  const result = transition(prior, current);
  assert.equal(prior.level, "good");
  assert.equal(current.level, "strong-warning");
  assert.match(
    result.announcement,
    /Intermediate warnings \(Warning, Slow down\) were not shown or answered\./,
  );
  assert.match(textOf(result.cause.section), /tokens rose from/);

  const sameLevel = transition(score(2, 8_000), score(2, 12_000));
  assert.equal(sameLevel.currentWarning.level, "warning");
  assert.doesNotMatch(sameLevel.announcement, /Intermediate warning/);
  assert.match(sameLevel.announcement, /Load score rose from/);
  assert.match(
    textOf(sameLevel.cause.section),
    /tokens rose from 8000 to 12000/,
  );
});
