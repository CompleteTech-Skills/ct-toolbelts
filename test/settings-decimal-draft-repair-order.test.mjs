import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SCORE_SETTINGS,
  openScoreSettings,
} from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import {
  readScoreSettings,
  scoreSettingsView,
} from "../packages/picker/src/score-settings-view.ts";

const lowerError = "Warning limit must be lower than slow down limit.";
const upperError = "Slow down limit must be lower than strong warning limit.";
const labels = {
  good: "Good",
  warning: "Warning",
  "slow-down": "Slow down",
  "strong-warning": "Strong warning",
};
const corrected = {
  warning: 12.7,
  slowDown: 12.8,
  strongWarning: 12.9,
  multiplier: 1.25,
};

function editor(file, tokens = 4940) {
  return createScorePreferencesFlow({
    file,
    loadInput: {
      items: [{ kind: "tool", loaded: true, tokens }],
      totalContext: 25_000,
    },
    estimate: false,
    personPresent: true,
  });
}

function elements(nodes) {
  return nodes.flatMap((node) =>
    typeof node === "string" ? [] : [node, ...elements(node.children)],
  );
}

// Read the next draft from the actual controls, including all trailing zeros.
function checkForm(state, problems = [], submitted) {
  const { view, settings } = state;
  assert.deepEqual(state.problems, problems);
  assert.equal(view.announcement, problems.join(" ") || null);
  const nodes = elements(view.body);
  const alerts = nodes.filter((node) => node.attrs.role === "alert");
  assert.deepEqual(
    alerts.map((alert) => alert.children.map((item) => item.children.join(""))),
    problems.length ? [problems] : [],
  );

  const messages = {
    warning: problems.includes(lowerError) ? lowerError : undefined,
    slowDown: problems.join(" ") || undefined,
    strongWarning: problems.includes(upperError) ? upperError : undefined,
    multiplier: undefined,
  };
  const draft = {};
  for (const [name, message] of Object.entries(messages)) {
    const inputs = nodes.filter(
      (node) => node.tag === "input" && node.attrs.name === name,
    );
    assert.equal(inputs.length, 1, name);
    const { attrs } = inputs[0];
    draft[name] = [attrs.value];
    assert.equal(
      attrs.value,
      submitted ? submitted[name][0] : String(settings[name]),
      name,
    );
    const errorId = `score-setting-${name}-error`;
    assert.equal(attrs["aria-invalid"], message ? "true" : undefined, name);
    assert.equal(
      attrs["aria-describedby"],
      message ? errorId : undefined,
      name,
    );
    const errors = nodes.filter((node) => node.attrs.id === errorId);
    assert.deepEqual(
      errors.map((node) => node.children.join("")),
      message ? [message] : [],
      name,
    );
  }
  return draft;
}

// One tool scores 0.5 + tokens / 400 at 1.25, or 0.5 + tokens / 100 at 5.
// Check the last input before each half-up transition, the tie and the exact limit.
const boundaries = [
  // Tokens, saved display and level, restored display and level
  [4859, ["12.6", "good"], ["49.1", "warning"]],
  [4860, ["12.7", "warning"], ["49.1", "warning"]],
  [4880, ["12.7", "warning"], ["49.3", "warning"]],
  [4899, ["12.7", "warning"], ["49.5", "warning"]],
  [4900, ["12.8", "slow-down"], ["49.5", "warning"]],
  [4920, ["12.8", "slow-down"], ["49.7", "warning"]],
  [4939, ["12.8", "slow-down"], ["49.9", "warning"]],
  [4940, ["12.9", "strong-warning"], ["49.9", "warning"]],
  [4944, ["12.9", "strong-warning"], ["49.9", "warning"]],
  [4945, ["12.9", "strong-warning"], ["50", "slow-down"]],
  [4960, ["12.9", "strong-warning"], ["50.1", "slow-down"]],
  [4980, ["13", "strong-warning"], ["50.3", "slow-down"]],
];

async function checkReopened(file, state, settings) {
  assert.deepEqual(state.settings, settings);
  checkForm(state);
  assert.deepEqual(JSON.parse(await file.read()), settings);
  assert.deepEqual(await openScoreSettings(file).read(), {
    settings,
    problem: null,
  });
  assert.deepEqual(await editor(file).open(), state);

  for (const [tokens, saved, restored] of boundaries) {
    const [display, level] =
      settings === DEFAULT_SCORE_SETTINGS ? restored : saved;
    const reopened = await editor(file, tokens).open();
    assert.deepEqual(reopened.problems, []);
    assert.deepEqual(reopened.settings, settings);
    const { score, warning } = reopened;
    assert.equal(score.display, display, `${tokens} tokens`);
    assert.equal(score.level, level, `${tokens} tokens`);
    assert.equal(warning.score, display);
    assert.equal(warning.level, level);
    assert.equal(warning.label, labels[level]);
    assert.equal(
      warning.confirm,
      level === "strong-warning" ? "click" : "none",
    );
  }
}

test("equal decimal limits can be repaired in either order, saved and reset", async () => {
  const initial = {
    warning: 10,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 2,
  };
  const writes = [];
  const file = {
    async read() {
      return writes.at(-1) ?? JSON.stringify(initial);
    },
    async replace(text) {
      writes.push(text);
    },
  };

  const decreaseWarning = { warning: ["12.700"] };
  const increaseStrong = { strongWarning: ["12.90000"] };
  for (const [first, remaining, second] of [
    [decreaseWarning, upperError, increaseStrong],
    [increaseStrong, lowerError, decreaseWarning],
  ]) {
    const original = await file.read();
    const count = writes.length;
    const flow = editor(file);
    const before = await flow.open();
    assert.deepEqual(before.settings, JSON.parse(original));
    checkForm(before);

    async function reject(draft, problems) {
      assert.deepEqual(readScoreSettings(structuredClone(draft)), {
        ok: false,
        problems,
      });
      const refused = await flow.handle({ action: ["save-levels"], ...draft });
      assert.deepEqual(refused.settings, before.settings);
      assert.deepEqual(refused.score, before.score);
      assert.deepEqual(refused.warning, before.warning);
      assert.equal(writes.length, count);
      assert.equal(await file.read(), original);
      assert.deepEqual(
        refused.view,
        scoreSettingsView(before.settings, problems, draft),
      );
      return checkForm(refused, problems, draft);
    }

    const equal = await reject(
      {
        warning: ["12.80"],
        slowDown: ["12.800"],
        strongWarning: ["12.8000"],
        multiplier: ["1.2500"],
      },
      [lowerError, upperError],
    );
    const partial = await reject({ ...equal, ...first }, [remaining]);
    const valid = { ...partial, ...second };
    assert.deepEqual(readScoreSettings(valid), {
      ok: true,
      settings: corrected,
    });
    const saved = await flow.handle({ action: ["save-levels"], ...valid });
    await checkReopened(file, saved, corrected);
    assert.equal(writes.length, count + 1);

    const reset = await flow.handle({ action: ["reset-levels"] });
    await checkReopened(file, reset, DEFAULT_SCORE_SETTINGS);
    assert.equal(writes.length, count + 2);
  }
});
