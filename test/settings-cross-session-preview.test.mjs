import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  checkScoreSettings,
} from "../packages/core/src/score-settings.ts";
import {
  compareCrossSessionWithRestoredDefaults,
  previewCrossSessionSettingsEdit,
} from "../packages/picker/src/settings-cross-session-preview.ts";

function makeTools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

test("multiplier change crosses a boundary in just one session", () => {
  // 20 tools * 900 tokens = 18,000 tokens
  // Start-of-session (200,000 total): percent = 9%
  //   multiplier 5 -> (20 + 45) / 2 = 32.5 (warning)
  //   multiplier 6 -> (20 + 54) / 2 = 37   (warning)  -> same level
  // Mid-session (60,000 free): percent = 30%
  //   multiplier 5 -> (20 + 150) / 2 = 85  (strong-warning)
  // Let's pick freeContext = 100,000 so percent = 18%:
  //   multiplier 5 -> (20 + 90) / 2 = 55   (slow-down)
  //   multiplier 6 -> (20 + 108) / 2 = 64  (slow-down)
  // Better: freeContext = 75,000 so percent = 24%:
  //   multiplier 5 -> (20 + 120) / 2 = 70   (slow-down)
  //   multiplier 6 -> (20 + 144) / 2 = 82   (strong-warning) -> crosses 75!
  const items = makeTools(20, 900);
  const start = { label: "Start (200K total)", totalContext: 200_000 };
  const mid = { label: "Mid (75K free)", freeContext: 75_000 };
  const current = { ...DEFAULT_SCORE_SETTINGS, multiplier: 5 };
  const proposed = { ...DEFAULT_SCORE_SETTINGS, multiplier: 6 };

  const result = previewCrossSessionSettingsEdit(
    items,
    start,
    mid,
    current,
    proposed,
  );

  assert.equal(result.valid, true);
  assert.equal(result.readOnly, true);
  assert.equal(result.editKind, "multiplier");
  assert.deepEqual(result.changedKeys, ["multiplier"]);

  assert.equal(result.startOfSession.before.display, "32.5");
  assert.equal(result.startOfSession.before.level, "warning");
  assert.equal(result.startOfSession.after.display, "37");
  assert.equal(result.startOfSession.after.level, "warning");
  assert.equal(result.startOfSession.displayChanged, true);
  assert.equal(result.startOfSession.levelChanged, false);
  assert.equal(result.startOfSession.onlyLevelChanged, false);
  assert.equal(result.startOfSession.capacityBasis, "exact");

  assert.equal(result.midSession.before.display, "70");
  assert.equal(result.midSession.before.level, "slow-down");
  assert.equal(result.midSession.after.display, "82");
  assert.equal(result.midSession.after.level, "strong-warning");
  assert.equal(result.midSession.displayChanged, true);
  assert.equal(result.midSession.levelChanged, true);
  assert.equal(result.midSession.onlyLevelChanged, false);
  assert.equal(result.midSession.capacityBasis, "exact");

  assert.deepEqual(result.changedLevels, ["mid-session"]);
  assert.equal(result.differsAcrossSessions, true);
  assert.match(result.whyDifferent, /mid-session/i);
  assert.match(result.whyDifferent, /capacity|multiplier/i);
});

test("threshold edit changes the level without changing the displayed number", () => {
  // 20 tools * 900 tokens = 18,000 tokens
  // Start (200K total): score 32.5 (warning under default 25/50/75)
  // Mid (75K free): score 70 (slow-down under default 25/50/75)
  // Proposed threshold: slowDown 32 -> 32.5 becomes slow-down, 70 stays slow-down
  const items = makeTools(20, 900);
  const start = { label: "Start (200K total)", totalContext: 200_000 };
  const mid = { label: "Mid (75K free)", freeContext: 75_000 };
  const current = { ...DEFAULT_SCORE_SETTINGS };
  const proposed = { ...DEFAULT_SCORE_SETTINGS, slowDown: 32 };

  const result = previewCrossSessionSettingsEdit(
    items,
    start,
    mid,
    current,
    proposed,
  );

  assert.equal(result.valid, true);
  assert.equal(result.editKind, "threshold");
  assert.deepEqual(result.changedKeys, ["slowDown"]);

  assert.equal(result.startOfSession.before.display, "32.5");
  assert.equal(result.startOfSession.after.display, "32.5");
  assert.equal(result.startOfSession.before.level, "warning");
  assert.equal(result.startOfSession.after.level, "slow-down");
  assert.equal(result.startOfSession.displayChanged, false);
  assert.equal(result.startOfSession.levelChanged, true);
  assert.equal(result.startOfSession.onlyLevelChanged, true);

  assert.equal(result.midSession.before.display, "70");
  assert.equal(result.midSession.after.display, "70");
  assert.equal(result.midSession.before.level, "slow-down");
  assert.equal(result.midSession.after.level, "slow-down");
  assert.equal(result.midSession.displayChanged, false);
  assert.equal(result.midSession.levelChanged, false);
  assert.equal(result.midSession.onlyLevelChanged, false);

  assert.deepEqual(result.changedLevels, ["start-of-session"]);
  assert.equal(result.differsAcrossSessions, true);
  assert.match(
    result.startOfSession.explanation,
    /without changing the number/i,
  );
});

test("rejects nonascending thresholds through the existing validator", () => {
  const items = makeTools(5, 500);
  const start = { label: "Start", totalContext: 200_000 };
  const mid = { label: "Mid", freeContext: 60_000 };

  const cases = [
    {
      name: "equal warning and slowDown",
      proposed: { warning: 50, slowDown: 50, strongWarning: 75, multiplier: 5 },
    },
    {
      name: "warning above slowDown",
      proposed: { warning: 60, slowDown: 40, strongWarning: 75, multiplier: 5 },
    },
    {
      name: "slowDown equal to strongWarning",
      proposed: { warning: 25, slowDown: 75, strongWarning: 75, multiplier: 5 },
    },
    {
      name: "slowDown above strongWarning",
      proposed: { warning: 25, slowDown: 80, strongWarning: 70, multiplier: 5 },
    },
  ];

  for (const { name, proposed } of cases) {
    const check = checkScoreSettings(proposed);
    assert.equal(check.ok, false, name);

    const result = previewCrossSessionSettingsEdit(
      items,
      start,
      mid,
      DEFAULT_SCORE_SETTINGS,
      proposed,
    );
    assert.equal(result.valid, false, name);
    assert.equal(result.readOnly, true, name);
    assert.deepEqual(result.changedKeys, [], name);
    assert.deepEqual(result.changedLevels, [], name);
    assert.deepEqual(result.defaultChangedLevels, [], name);
    assert.ok(result.problems.length > 0, name);
    assert.ok(
      result.problems.some((p) => p.startsWith("Proposed settings:")),
      name,
    );
  }
});

test("labels estimated and unavailable capacities clearly", () => {
  const items = makeTools(10, 1_000);
  const estimatedStart = {
    label: "Start (estimated 200K)",
    totalContext: 200_000,
    estimated: true,
  };
  const unavailableMid = {
    label: "Mid (capacity missing)",
  };
  const current = { ...DEFAULT_SCORE_SETTINGS, multiplier: 5 };
  const proposed = { ...DEFAULT_SCORE_SETTINGS, multiplier: 8 };

  const result = previewCrossSessionSettingsEdit(
    items,
    estimatedStart,
    unavailableMid,
    current,
    proposed,
  );

  assert.equal(result.valid, true);
  assert.equal(result.startOfSession.capacityBasis, "estimated");
  assert.equal(result.startOfSession.capacityLabel, "Estimated capacity");
  assert.match(result.startOfSession.explanation, /estimated/i);

  assert.equal(result.midSession.capacityBasis, "unavailable");
  assert.equal(result.midSession.capacityLabel, "Capacity unavailable");
  assert.equal(result.midSession.before.display, "unknown");
  assert.equal(result.midSession.after.display, "unknown");
  assert.equal(result.midSession.before.level, null);
  assert.equal(result.midSession.after.level, null);
  assert.equal(result.midSession.levelChanged, false);
  assert.match(result.midSession.explanation, /unavailable/i);
  assert.match(result.whyDifferent, /unavailable/i);
  assert.match(result.whyDifferent, /estimated/i);
});

test("treats zero capacity as unavailable even when marked estimated", () => {
  const items = makeTools(5, 500);
  const start = { label: "Start", totalContext: 0, estimated: true };
  const mid = { label: "Mid", freeContext: 0 };

  const result = previewCrossSessionSettingsEdit(
    items,
    start,
    mid,
    DEFAULT_SCORE_SETTINGS,
    { ...DEFAULT_SCORE_SETTINGS, multiplier: 10 },
  );

  assert.equal(result.valid, true);
  assert.equal(result.startOfSession.capacityBasis, "unavailable");
  assert.equal(result.midSession.capacityBasis, "unavailable");
  assert.deepEqual(result.changedLevels, []);
});

test("offers a comparison with restored defaults using the existing validator", () => {
  const items = makeTools(20, 900);
  const start = { label: "Start (200K total)", totalContext: 200_000 };
  const mid = { label: "Mid (75K free)", freeContext: 75_000 };
  const custom = {
    warning: 20,
    slowDown: 40,
    strongWarning: 65,
    multiplier: 6,
  };

  const result = compareCrossSessionWithRestoredDefaults(
    items,
    start,
    mid,
    custom,
  );

  assert.equal(result.valid, true);
  assert.equal(result.readOnly, true);
  assert.deepEqual(result.proposedSettings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(result.defaultSettings, DEFAULT_SCORE_SETTINGS);
  assert.equal(result.editKind, "mixed");

  assert.equal(result.startOfSession.before.display, "37");
  assert.equal(result.startOfSession.before.level, "warning");
  assert.equal(result.startOfSession.after.display, "32.5");
  assert.equal(result.startOfSession.after.level, "warning");
  assert.deepEqual(
    result.startOfSession.after,
    result.startOfSession.restoredDefault,
  );

  assert.equal(result.midSession.before.display, "82");
  assert.equal(result.midSession.before.level, "strong-warning");
  assert.equal(result.midSession.after.display, "70");
  assert.equal(result.midSession.after.level, "slow-down");
  assert.deepEqual(result.midSession.after, result.midSession.restoredDefault);

  assert.deepEqual(result.changedLevels, ["mid-session"]);
  assert.deepEqual(result.defaultChangedLevels, ["mid-session"]);
});

test("rejects invalid current settings without side effects", () => {
  const items = makeTools(5, 500);
  const start = { label: "Start", totalContext: 200_000 };
  const mid = { label: "Mid", freeContext: 60_000 };
  const invalidCurrent = {
    warning: 50,
    slowDown: 30,
    strongWarning: 75,
    multiplier: 5,
  };

  const result = compareCrossSessionWithRestoredDefaults(
    items,
    start,
    mid,
    invalidCurrent,
  );
  assert.equal(result.valid, false);
  assert.equal(result.readOnly, true);
  assert.ok(result.problems.some((p) => p.startsWith("Current settings:")));
});

test("keeps preview read-only and does not mutate inputs", () => {
  const items = Object.freeze(
    makeTools(20, 900).map((item) => Object.freeze(item)),
  );
  const start = Object.freeze({
    label: "Start (200K total)",
    totalContext: 200_000,
  });
  const mid = Object.freeze({
    label: "Mid (75K free)",
    freeContext: 75_000,
  });
  const current = Object.freeze({ ...DEFAULT_SCORE_SETTINGS });
  const proposed = Object.freeze({ ...DEFAULT_SCORE_SETTINGS, multiplier: 6 });

  const result = previewCrossSessionSettingsEdit(
    items,
    start,
    mid,
    current,
    proposed,
  );

  assert.equal(result.valid, true);
  assert.equal(result.readOnly, true);
  assert.notEqual(result.currentSettings, current);
  assert.notEqual(result.proposedSettings, proposed);
  assert.notEqual(result.defaultSettings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(current, DEFAULT_SCORE_SETTINGS);
  assert.equal(proposed.multiplier, 6);
});
