import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  openScoreSettings,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const LEVEL_LABELS = {
  good: "Good",
  warning: "Warning",
  "slow-down": "Slow down",
  "strong-warning": "Strong warning",
};

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    async read() {
      return content;
    },
    async replace(text) {
      writes.push(text);
      content = text;
    },
  };
}

/**
 * Derive expected level and warning label solely from the displayed score
 * value and the active limits.
 */
function expectedFromDisplayed(display, settings) {
  const shown = Number(display);
  const level =
    shown >= settings.strongWarning
      ? "strong-warning"
      : shown >= settings.slowDown
        ? "slow-down"
        : shown >= settings.warning
          ? "warning"
          : "good";
  return {
    level,
    label: LEVEL_LABELS[level],
    confirm: level === "strong-warning" ? "click" : "none",
  };
}

/**
 * With 1 loaded tool, multiplier = 5, and totalContext = 250_000:
 *   rawScore = (1 + 5 * (tokens / 250_000) * 100) / 2 = 0.5 + tokens / 1000
 * So tokens = milli - 500 yields an exact raw score of milli / 1000.
 */
function loadInputForMilli(milli) {
  return {
    items: [{ kind: "tool", tokens: milli - 500, loaded: true }],
    totalContext: 250_000,
  };
}

function buildTransitionProbes(limits) {
  const seen = new Set();
  const probes = [];
  for (const [name, limit] of [
    ["warning", limits.warning],
    ["slowDown", limits.slowDown],
    ["strongWarning", limits.strongWarning],
  ]) {
    const atMilli = Math.round(limit * 1000);
    const candidates = [
      { kind: `${name} below (rounds down)`, milli: atMilli - 51 },
      { kind: `${name} below (half-up tie)`, milli: atMilli - 50 },
      { kind: `${name} just below raw`, milli: atMilli - 1 },
      { kind: `${name} exact`, milli: atMilli },
      { kind: `${name} just above raw`, milli: atMilli + 49 },
      { kind: `${name} above (rounds up)`, milli: atMilli + 50 },
    ];
    for (const candidate of candidates) {
      if (seen.has(candidate.milli)) continue;
      seen.add(candidate.milli);
      probes.push(candidate);
    }
  }
  return probes.sort((a, b) => a.milli - b.milli);
}

test("limits spaced one displayed tenth apart keep all four levels reachable through save, reopen, rejected edits, and reset", async () => {
  const customLimits = {
    warning: 30.1,
    slowDown: 30.2,
    strongWarning: 30.3,
    multiplier: 5,
  };
  const probes = buildTransitionProbes(customLimits);
  const representativeLoad = loadInputForMilli(30_200);
  const file = memoryFile(undefined);

  const flow = createScorePreferencesFlow({
    file,
    loadInput: representativeLoad,
    estimate: false,
    personPresent: true,
  });

  // Start at defaults via the preferences flow.
  const initial = await flow.open();
  assert.deepEqual(initial.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(initial.problems, []);
  assert.equal(initial.score.display, "30.2");
  assert.equal(initial.warning.level, "warning");

  // Pass the three closely spaced custom limits through the preferences form.
  const saved = await flow.handle({
    action: ["save-levels"],
    warning: ["30.1"],
    slowDown: ["30.2"],
    strongWarning: ["30.3"],
    multiplier: ["5"],
  });
  assert.deepEqual(saved.problems, []);
  assert.deepEqual(saved.settings, customLimits);
  assert.equal(saved.score.display, "30.2");
  assert.equal(saved.warning.level, "slow-down");
  assert.equal(saved.warning.label, "Slow down");
  assert.equal(file.writes.length, 1);

  // Reopen the memory-backed storage via both openScoreSettings and a fresh flow.
  const reopenedStore = await openScoreSettings(file).read();
  assert.equal(reopenedStore.problem, null);
  assert.deepEqual(reopenedStore.settings, customLimits);

  const reopenedFlow = createScorePreferencesFlow({
    file,
    loadInput: representativeLoad,
    estimate: false,
    personPresent: true,
  });
  const reopened = await reopenedFlow.open();
  assert.deepEqual(reopened.problems, []);
  assert.deepEqual(reopened.settings, customLimits);
  assert.equal(reopened.score.display, "30.2");
  assert.equal(reopened.warning.level, "slow-down");

  // Evaluate loads just below, exactly at, and just above each displayed transition.
  const observedLevels = new Set();
  const observedLabels = new Set();
  const observedDisplays = new Set();

  for (const probe of probes) {
    const loadInput = loadInputForMilli(probe.milli);
    const score = scoreWithSettings(loadInput, reopened.settings);
    const warning = describeScore(score, {
      estimate: false,
      personPresent: true,
    });
    const expected = expectedFromDisplayed(score.display, reopened.settings);

    assert.equal(score.level, expected.level, `${probe.kind} (${probe.milli})`);
    assert.equal(
      warning.level,
      expected.level,
      `${probe.kind} (${probe.milli})`,
    );
    assert.equal(
      warning.label,
      expected.label,
      `${probe.kind} (${probe.milli})`,
    );
    assert.equal(
      warning.confirm,
      expected.confirm,
      `${probe.kind} (${probe.milli})`,
    );

    observedLevels.add(score.level);
    observedLabels.add(warning.label);
    observedDisplays.add(score.display);
  }

  // Confirm all four levels and their displayed labels are reachable.
  assert.deepEqual(
    observedLevels,
    new Set(["good", "warning", "slow-down", "strong-warning"]),
  );
  assert.deepEqual(
    observedLabels,
    new Set(["Good", "Warning", "Slow down", "Strong warning"]),
  );
  assert.deepEqual(
    observedDisplays,
    new Set(["30", "30.1", "30.2", "30.3", "30.4"]),
  );

  // Also confirm through the preferences flow at each exact displayed boundary.
  for (const [milli, expectedDisplay] of [
    [30_000, "30"],
    [30_100, "30.1"],
    [30_200, "30.2"],
    [30_300, "30.3"],
  ]) {
    const state = await createScorePreferencesFlow({
      file,
      loadInput: loadInputForMilli(milli),
      estimate: false,
      personPresent: true,
    }).open();
    const expected = expectedFromDisplayed(state.score.display, customLimits);
    assert.equal(state.score.display, expectedDisplay);
    assert.equal(state.warning.level, expected.level);
    assert.equal(state.warning.label, expected.label);
    assert.equal(state.warning.confirm, expected.confirm);
  }

  // Rejected edit making warning and slowDown equal leaves storage and state unchanged.
  const writesBeforeReject = file.writes.length;
  const contentBeforeReject = file.content;

  const equalWarningAndSlow = await reopenedFlow.handle({
    action: ["save-levels"],
    warning: ["30.2"],
    slowDown: ["30.2"],
    strongWarning: ["30.3"],
    multiplier: ["5"],
  });
  assert.ok(equalWarningAndSlow.problems.length > 0);
  assert.match(equalWarningAndSlow.problems[0], /lower than slow down limit/i);
  assert.deepEqual(equalWarningAndSlow.settings, customLimits);
  assert.equal(equalWarningAndSlow.score.display, "30.2");
  assert.equal(equalWarningAndSlow.warning.level, "slow-down");
  assert.equal(file.writes.length, writesBeforeReject);
  assert.equal(file.content, contentBeforeReject);

  // Rejected edit making slowDown and strongWarning equal also preserves earlier limits.
  const equalSlowAndStrong = await reopenedFlow.handle({
    action: ["save-levels"],
    warning: ["30.1"],
    slowDown: ["30.3"],
    strongWarning: ["30.3"],
    multiplier: ["5"],
  });
  assert.ok(equalSlowAndStrong.problems.length > 0);
  assert.match(
    equalSlowAndStrong.problems[0],
    /lower than strong warning limit/i,
  );
  assert.deepEqual(equalSlowAndStrong.settings, customLimits);
  assert.equal(equalSlowAndStrong.score.display, "30.2");
  assert.equal(equalSlowAndStrong.warning.level, "slow-down");
  assert.equal(file.writes.length, writesBeforeReject);
  assert.equal(file.content, contentBeforeReject);

  // Reopen storage after the rejected edits and confirm earlier values still govern scoring.
  const afterReject = await openScoreSettings(file).read();
  assert.equal(afterReject.problem, null);
  assert.deepEqual(afterReject.settings, customLimits);
  for (const probe of probes) {
    const score = scoreWithSettings(
      loadInputForMilli(probe.milli),
      afterReject.settings,
    );
    const warning = describeScore(score, {
      estimate: false,
      personPresent: true,
    });
    const expected = expectedFromDisplayed(score.display, customLimits);
    assert.equal(score.level, expected.level, `after reject: ${probe.kind}`);
    assert.equal(warning.label, expected.label, `after reject: ${probe.kind}`);
  }

  // Restore defaults through the preferences form and reopen storage.
  const restored = await reopenedFlow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restored.problems, []);
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(restored.score.display, "30.2");
  assert.equal(restored.warning.level, "warning");
  assert.equal(restored.warning.label, "Warning");
  assert.equal(restored.warning.confirm, "none");

  const reopenedDefaults = await openScoreSettings(file).read();
  assert.equal(reopenedDefaults.problem, null);
  assert.deepEqual(reopenedDefaults.settings, DEFAULT_SCORE_SETTINGS);

  // Compare the exact same load cases under the restored defaults.
  for (const probe of probes) {
    const score = scoreWithSettings(
      loadInputForMilli(probe.milli),
      reopenedDefaults.settings,
    );
    const warning = describeScore(score, {
      estimate: false,
      personPresent: true,
    });
    const expected = expectedFromDisplayed(
      score.display,
      DEFAULT_SCORE_SETTINGS,
    );
    assert.equal(
      score.level,
      expected.level,
      `defaults: ${probe.kind} (${probe.milli})`,
    );
    assert.equal(warning.level, "warning", `defaults: ${probe.kind}`);
    assert.equal(warning.label, "Warning", `defaults: ${probe.kind}`);
    assert.equal(warning.confirm, "none", `defaults: ${probe.kind}`);
  }
});
