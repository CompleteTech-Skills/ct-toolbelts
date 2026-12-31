import test from "node:test";
import assert from "node:assert/strict";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";

function memoryFile(initial) {
  let content = initial;
  let rejectWrites = false;
  return {
    set rejectWrites(value) {
      rejectWrites = value;
    },
    async read() {
      return content;
    },
    async replace(value) {
      if (rejectWrites) throw new Error("write rejected");
      content = value;
    },
  };
}

const settings = {
  warning: ["25"],
  slowDown: ["50"],
  strongWarning: ["75"],
  multiplier: ["8"],
};

const cases = [
  {
    name: "reported window with estimated items",
    estimate: true,
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    note: "Estimate: item sizes are estimated.",
  },
  {
    name: "measured items with a user setting",
    estimate: true,
    usageBasis: "reported",
    contextBasis: "user-setting",
    usageEstimate: false,
    contextEstimate: true,
    note: "Estimate: context size uses your setting.",
  },
  {
    name: "both estimated",
    estimate: true,
    usageBasis: "estimated",
    contextBasis: "user-setting",
    usageEstimate: true,
    contextEstimate: true,
    note: "Estimate: item sizes are estimated and context size uses your setting.",
  },
  {
    name: "both reported",
    estimate: false,
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    note: null,
  },
];

for (const scenario of cases) {
  test(`preserves estimate attribution for ${scenario.name} throughout preferences`, async () => {
    const file = memoryFile();
    const input = {
      file,
      loadInput: {
        items: [{ kind: "tool", tokens: 900, loaded: true }],
        totalContext: 20_000,
      },
      estimate: scenario.estimate,
      usageBasis: scenario.usageBasis,
      contextBasis: scenario.contextBasis,
      usageEstimate: scenario.usageEstimate,
      contextEstimate: scenario.contextEstimate,
      personPresent: true,
    };
    const expected = (score) =>
      describeScore(score, {
        estimate: scenario.estimate,
        usageBasis: scenario.usageBasis,
        contextBasis: scenario.contextBasis,
        usageEstimate: scenario.usageEstimate,
        contextEstimate: scenario.contextEstimate,
        personPresent: true,
      });
    const flow = createScorePreferencesFlow(input);

    const opened = await flow.open();
    assert.deepEqual(opened.warning, expected(opened.score));
    assert.equal(opened.warning.note, scenario.note);

    const invalid = await flow.handle({
      action: ["save-levels"],
      warning: ["50"],
      slowDown: ["25"],
      strongWarning: ["75"],
      multiplier: ["8"],
    });
    assert.deepEqual(invalid.warning, expected(invalid.score));
    assert.ok(invalid.problems.length > 0);

    const saved = await flow.handle({ action: ["save-levels"], ...settings });
    assert.deepEqual(saved.warning, expected(saved.score));

    file.rejectWrites = true;
    const rejected = await flow.handle({
      action: ["save-levels"],
      ...settings,
      multiplier: ["9"],
    });
    assert.deepEqual(rejected.warning, expected(rejected.score));
    assert.match(rejected.problems[0], /Could not save/);

    const restored = await flow.handle({ action: ["reset-levels"] });
    assert.deepEqual(restored.warning, expected(restored.score));
  });
}
