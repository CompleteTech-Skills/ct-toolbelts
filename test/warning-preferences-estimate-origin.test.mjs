import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { scoreWarningText } from "../packages/picker/src/score-warning.ts";

function memoryFile() {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(value) {
      content = value;
    },
  };
}

const cases = [
  {
    name: "estimated usage with measured free space",
    estimate: true,
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    note: "Estimate: item sizes are estimated.",
  },
  {
    name: "measured usage with a user setting",
    estimate: true,
    usageBasis: "reported",
    contextBasis: "user-setting",
    usageEstimate: false,
    contextEstimate: true,
    note: "Estimate: context size uses your setting.",
  },
  {
    name: "estimated usage and a reported window",
    estimate: true,
    usageBasis: "estimated",
    contextBasis: "total-window",
    usageEstimate: true,
    contextEstimate: true,
    note: "Estimate: item sizes are estimated and free space is estimated from the reported window.",
  },
  {
    name: "measured usage and measured free space",
    estimate: false,
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    note: null,
  },
];

function expectedText(warning) {
  return [warning.score, warning.label, warning.message, warning.note]
    .filter((part) => part !== null)
    .join(" ");
}

for (const scenario of cases) {
  test(`keeps ${scenario.name} attribution throughout score preferences`, async () => {
    const flow = createScorePreferencesFlow({
      file: memoryFile(),
      loadInput: {
        items: Array.from({ length: 20 }, () => ({
          kind: "tool",
          tokens: 900,
          loaded: true,
        })),
        totalContext: 200_000,
      },
      estimate: scenario.estimate,
      usageBasis: scenario.usageBasis,
      contextBasis: scenario.contextBasis,
      usageEstimate: scenario.usageEstimate,
      contextEstimate: scenario.contextEstimate,
      personPresent: true,
    });

    const assertAttribution = (state) => {
      assert.equal(state.warning.note, scenario.note);
      assert.equal(
        scoreWarningText(state.warning),
        expectedText(state.warning),
      );
    };

    const opened = await flow.open();
    assertAttribution(opened);

    const saved = await flow.handle({
      action: ["save-levels"],
      warning: ["20"],
      slowDown: ["40"],
      strongWarning: ["60"],
      multiplier: ["8"],
    });
    assert.deepEqual(saved.problems, []);
    assertAttribution(saved);

    const invalid = await flow.handle({
      action: ["save-levels"],
      warning: ["40"],
      slowDown: ["40"],
      strongWarning: ["60"],
      multiplier: ["8"],
    });
    assert.ok(invalid.problems.length > 0);
    assertAttribution(invalid);

    const reset = await flow.handle({ action: ["reset-levels"] });
    assert.deepEqual(reset.settings, DEFAULT_SCORE_SETTINGS);
    assertAttribution(reset);
  });
}
