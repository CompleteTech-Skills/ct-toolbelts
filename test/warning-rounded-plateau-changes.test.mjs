import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeWarningRoundedPlateauChange } from "../packages/picker/src/warning-rounded-plateau-changes.ts";

const baseOptions = {
  estimate: false,
  personPresent: true,
  usageBasis: "reported",
  contextBasis: "total-window",
  usageEstimate: false,
  contextEstimate: false,
};

function score(tokens, { count = 1, capacity = 100_000 } = {}) {
  return calculateLoadScore({
    items: Array.from({ length: count }, () => ({
      kind: "skill",
      tokens: tokens / count,
      loaded: true,
      inContext: true,
    })),
    totalContext: capacity,
  });
}

function scoreAt(rawScore, count = 1) {
  return score(((rawScore * 2 - count) * 100_000) / 500, { count });
}

function compare(previous, current, options = {}) {
  return describeWarningRoundedPlateauChange({
    previous,
    current,
    previousOptions: options.previous ?? baseOptions,
    currentOptions: options.current ?? baseOptions,
  });
}

const rendered = (change) => renderNodes([change.view]);

test("explains consecutive item and estimate changes across an unchanged rounded display", () => {
  const oneItem = scoreAt(24.91);
  const twoItems = scoreAt(24.92, 2);
  const estimatedOptions = {
    ...baseOptions,
    estimate: true,
    contextBasis: "user-setting",
    contextEstimate: true,
  };

  const first = compare(oneItem, twoItems);
  assert.equal(first.previousWarning.score, "24.9");
  assert.equal(first.currentWarning.score, "24.9");
  assert.match(rendered(first), /Displayed score stayed at 24\.9 \(Good\)/);
  assert.match(rendered(first), /Loaded item count changed from 1 to 2/);
  assert.match(first.announcement, /while the load details changed/);
  assert.doesNotMatch(first.announcement, /Warning level changed/);

  const second = compare(twoItems, scoreAt(24.93, 3), {
    previous: baseOptions,
    current: estimatedOptions,
  });
  assert.equal(second.currentWarning.score, "24.9");
  assert.match(second.announcement, /Estimate: context size uses your setting/);
  assert.match(rendered(second), /Loaded item count changed from 2 to 3/);
});

test("announces a real level crossing at each half-up boundary only", async (t) => {
  for (const [boundary, priorLevel, nextLevel] of [
    [25, "good", "warning"],
    [50, "warning", "slow-down"],
    [75, "slow-down", "strong-warning"],
  ]) {
    await t.test(`${boundary} percent`, () => {
      const prior = scoreAt(boundary - 0.06);
      const current = scoreAt(boundary - 0.04);
      const change = compare(prior, current);
      assert.equal(change.previousWarning.level, priorLevel);
      assert.equal(change.currentWarning.level, nextLevel);
      assert.match(change.announcement, /Warning level changed/);
      assert.match(rendered(change), /Warning level changed/);
      if (nextLevel === "strong-warning") {
        assert.match(
          change.announcement,
          /Hey bro, slow down\. This may not perform as well as you think\./,
        );
        assert.match(
          change.announcement,
          /A confirmation click is required before loading\./,
        );
      }
    });
  }
});

test("same rounded score from different item sets reports changed details, not a crossing", () => {
  const before = scoreAt(31.11, 2);
  const after = scoreAt(31.12, 5);
  const change = compare(before, after);
  assert.equal(change.previousWarning.score, "31.1");
  assert.equal(change.currentWarning.score, "31.1");
  assert.equal(change.previousWarning.level, change.currentWarning.level);
  assert.match(change.announcement, /Loaded item count changed from 2 to 5/);
  assert.doesNotMatch(change.announcement, /level changed/);
});

test("explains a transition through unknown capacity", () => {
  const known = score(9_780);
  const unknown = calculateLoadScore({
    items: [{ kind: "skill", tokens: 9_780, loaded: true, inContext: true }],
  });
  const change = compare(known, unknown, {
    current: {
      ...baseOptions,
      estimate: true,
      contextBasis: "unknown",
      contextEstimate: true,
    },
  });
  assert.equal(change.currentWarning.level, null);
  assert.match(
    rendered(change),
    /Context capacity changed from 100000 to unknown/,
  );
  assert.match(change.announcement, /context capacity is unknown/);
  assert.doesNotMatch(change.announcement, /Warning level changed/);
});

test("says the score is still unknown when loaded details change without capacity", () => {
  const before = calculateLoadScore({
    items: [{ kind: "skill", tokens: 1_000, loaded: true, inContext: true }],
  });
  const after = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 1_000, loaded: true, inContext: true },
      { kind: "skill", tokens: 1_000, loaded: true, inContext: true },
    ],
  });
  const change = compare(before, after);
  const view = rendered(change);

  assert.equal(change.previousWarning.level, null);
  assert.equal(change.currentWarning.level, null);
  assert.match(change.announcement, /Load score is still unknown\./);
  assert.match(change.announcement, /Loaded item count changed from 1 to 2/);
  assert.doesNotMatch(change.announcement, /changed from unknown to unknown/);
  assert.match(view, /Load score is still unknown\./);
  assert.match(view, /Loaded item count changed from 1 to 2/);
  assert.doesNotMatch(view, /changed from unknown to unknown/);
});

test("shows warning and confirmation details when unknown capacity becomes a strong warning", () => {
  const unknown = calculateLoadScore({
    items: [{ kind: "skill", tokens: 30_000, loaded: true, inContext: true }],
  });
  const known = score(30_000);
  const change = compare(unknown, known, {
    previous: {
      ...baseOptions,
      estimate: true,
      contextBasis: "unknown",
      contextEstimate: true,
    },
  });

  assert.equal(change.currentWarning.level, "strong-warning");
  assert.match(
    change.announcement,
    /Hey bro, slow down\. This may not perform as well as you think\./,
  );
  assert.match(
    change.announcement,
    /A confirmation click is required before loading\./,
  );
  assert.match(
    rendered(change),
    /Hey bro, slow down\. This may not perform as well as you think\./,
  );
  assert.match(
    rendered(change),
    /A confirmation click is required before loading\./,
  );
});

test("says estimate details no longer apply when an estimate note is removed", () => {
  const estimatedOptions = {
    ...baseOptions,
    estimate: true,
    contextBasis: "user-setting",
    contextEstimate: true,
  };
  const change = compare(score(30_000), score(30_000), {
    previous: estimatedOptions,
    current: baseOptions,
  });

  assert.match(change.announcement, /Estimate details no longer apply\./);
  assert.doesNotMatch(
    change.announcement,
    /Estimate details are now reported\./,
  );
  assert.match(rendered(change), /Estimate details no longer apply\./);
});
