import assert from "node:assert/strict";
import test from "node:test";
import {
  compareCodeMode,
  openCodeModeChoices,
} from "../packages/core/src/code-mode-suggestion.ts";

const settings = (
  warning,
  slowDown = warning + 10,
  strongWarning = slowDown + 10,
) => ({
  warning,
  slowDown,
  strongWarning,
  multiplier: 5,
});

function memoryFile(initial) {
  return {
    text: initial,
    async read() {
      return this.text;
    },
    async replace(text) {
      this.text = text;
    },
  };
}

test("custom thresholds can remove a crossing produced by default levels", () => {
  const items = Array.from({ length: 50 }, () => ({
    kind: "tool",
    tokens: 0,
    loaded: true,
  }));
  const defaults = compareCodeMode({
    items,
    context: { totalContext: 10_000 },
    listingTokens: 100,
  });
  assert.equal(defaults.normal.level, "warning");
  assert.equal(defaults.codeMode.level, "good");
  assert.equal(defaults.lowersLevel, true);

  const result = compareCodeMode({
    items,
    context: { totalContext: 10_000 },
    listingTokens: 100,
    settings: settings(2),
  });

  assert.equal(result.normal.display, "25");
  assert.equal(result.codeMode.display, "2.5");
  assert.equal(result.normal.level, "strong-warning");
  assert.equal(result.codeMode.level, "warning");
  assert.equal(result.lowersLevel, true);

  const custom = compareCodeMode({
    items,
    context: { totalContext: 10_000 },
    listingTokens: 100,
    settings: settings(2, 25.1, 75),
  });
  assert.equal(custom.normal.level, "warning");
  assert.equal(custom.codeMode.level, "warning");
  assert.equal(custom.lowersLevel, false);
});

test("custom thresholds can reveal a crossing hidden by default levels", () => {
  const result = compareCodeMode({
    items: Array.from({ length: 48 }, () => ({
      kind: "tool",
      tokens: 0,
      loaded: true,
    })),
    context: { totalContext: 10_000 },
    listingTokens: 100,
    settings: settings(10),
  });
  assert.equal(result.normal.display, "24");
  assert.equal(result.codeMode.display, "2.5");
  assert.equal(result.normal.level, "slow-down");
  assert.equal(result.codeMode.level, "good");
  assert.equal(result.lowersLevel, true);
});

test("custom levels use the half-up displayed score at a threshold tie", () => {
  const result = compareCodeMode({
    items: [],
    context: { totalContext: 1000 },
    listingTokens: 10,
    settings: settings(2.5),
  });
  assert.equal(result.codeMode.display, "2.5");
  assert.equal(result.codeMode.level, "warning");
  assert.equal(result.lowersLevel, false);
});

test("resident definitions, unknown capacity, and legacy callers retain behavior", () => {
  const resident = compareCodeMode({
    items: [
      { kind: "tool", tokens: 1000, loaded: true, resident: true },
      {
        kind: "tool",
        tokens: 500,
        loaded: false,
        inContext: true,
        definitionInContext: true,
      },
    ],
    context: { freeContext: 9000 },
    listingTokens: 100,
    settings: settings(25),
  });
  assert.equal(resident.normal.itemCount, 2);
  assert.equal(resident.codeMode.itemCount, 2);
  assert.equal(resident.codeMode.contextCapacity, 10_000);
  assert.equal(resident.codeMode.tokensUsed, resident.normal.tokensUsed + 100);

  const unknown = compareCodeMode({
    items: [{ kind: "tool", tokens: 500, loaded: true }],
    context: {},
    listingTokens: 100,
    settings: settings(25),
  });
  assert.equal(unknown.normal.level, null);
  assert.equal(unknown.codeMode.level, null);
  assert.equal(unknown.lowersLevel, false);

  const legacy = compareCodeMode({
    items: [],
    context: { totalContext: 1000 },
    listingTokens: 10,
  });
  assert.equal(legacy.codeMode.display, "2.5");
});

test("once per belt memory persists suggestions and a no-gain result does not ask", async () => {
  const file = memoryFile(undefined);
  const choices = openCodeModeChoices(file);
  const comparison = compareCodeMode({
    items: Array.from({ length: 48 }, () => ({
      kind: "tool",
      tokens: 0,
      loaded: true,
    })),
    context: { totalContext: 10_000 },
    listingTokens: 100,
    settings: settings(10),
  });
  assert.ok(comparison.lowersLevel);
  assert.equal(
    await choices.suggest({ belt: "belt-a", gain: "no-gain", comparison }),
    null,
  );
  assert.equal(file.text, undefined);

  assert.ok(
    await choices.suggest({ belt: "belt-a", gain: "gain", comparison }),
  );
  assert.equal(
    await openCodeModeChoices(file).suggest({
      belt: "belt-a",
      gain: "gain",
      comparison,
    }),
    null,
  );
  assert.equal(JSON.parse(file.text).belts["belt-a"].asked, true);
});
