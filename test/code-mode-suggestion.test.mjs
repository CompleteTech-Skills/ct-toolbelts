import assert from "node:assert/strict";
import test from "node:test";
import {
  compareCodeMode,
  openCodeModeChoices,
} from "../packages/core/src/code-mode-suggestion.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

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

function comparison(items = [{ kind: "tool", tokens: 900, loaded: true }]) {
  return compareCodeMode({
    items,
    context: { totalContext: 10_000 },
    listingTokens: 100,
  });
}
const improves = comparison(
  Array.from({ length: 50 }, () => ({
    kind: "tool",
    tokens: 0,
    loaded: true,
  })),
);

test("suggests when code mode lowers warning to good and reports both estimates", async () => {
  const result = improves;
  assert.equal(result.normal.level, "warning");
  assert.equal(result.codeMode.level, "good");
  const choices = openCodeModeChoices(memoryFile(undefined));
  const suggestion = await choices.suggest({
    belt: "belt-a",
    gain: "not-measured",
    comparison: result,
  });
  assert.match(suggestion.text, /not been measured in this agent/);
  assert.match(suggestion.text, /warning/);
  assert.match(suggestion.text, /good/);
  assert.match(suggestion.text, /estimates/);
});

test("same level and no-gain do not ask", async () => {
  const choices = openCodeModeChoices(memoryFile(undefined));
  const same = comparison([{ kind: "tool", tokens: 100, loaded: true }]);
  assert.equal(same.lowersLevel, false);
  assert.equal(
    await choices.suggest({ belt: "a", gain: "gain", comparison: same }),
    null,
  );
  const better = improves;
  assert.equal(
    await choices.suggest({ belt: "a", gain: "no-gain", comparison: better }),
    null,
  );
  const unknown = compareCodeMode({
    items: [],
    context: {},
    listingTokens: 10,
  });
  assert.equal(unknown.lowersLevel, false);
});

test("asks once across calls and reopening, including concurrent calls", async () => {
  const file = memoryFile(undefined);
  const opts = { belt: "one", gain: "gain", comparison: improves };
  const first = openCodeModeChoices(file);
  const concurrent = await Promise.all([
    first.suggest(opts),
    first.suggest(opts),
  ]);
  assert.equal(concurrent.filter(Boolean).length, 1);
  assert.equal(await openCodeModeChoices(file).suggest(opts), null);
});

test("belt and all choices control state, default off, and setAll clears belt choices", async () => {
  const file = memoryFile(undefined);
  const choices = openCodeModeChoices(file);
  assert.equal(await choices.isOn("x"), false);
  await choices.setBelt("x", true);
  assert.equal(await choices.isOn("x"), true);
  assert.equal(await choices.isOn("y"), false);
  await choices.setAll(true);
  assert.equal(await choices.isOn("y"), true);
  await choices.setBelt("x", false);
  assert.equal(await choices.isOn("x"), false);
  await choices.setAll(false);
  assert.equal(await choices.isOn("y"), false);
  assert.equal(
    await choices.suggest({ belt: "x", gain: "gain", comparison: improves }),
    null,
  );
});

test("a failed suggestion save returns null and leaves future suggestion possible", async () => {
  const file = memoryFile(undefined);
  file.replace = async () => {
    throw new Error("write failed");
  };
  const choices = openCodeModeChoices(file);
  assert.equal(
    await choices.suggest({ belt: "x", gain: "gain", comparison: improves }),
    null,
  );
});

test("damaged files read off, reject writes, and remain untouched", async () => {
  const file = memoryFile("{bad");
  const choices = openCodeModeChoices(file);
  assert.equal(await choices.isOn("x"), false);
  assert.equal(
    await choices.suggest({ belt: "x", gain: "gain", comparison: improves }),
    null,
  );
  await assert.rejects(choices.setBelt("x", true));
  await assert.rejects(choices.setAll(true));
  assert.equal(file.text, "{bad");
});

test("resident tool remains in the code mode score and special ids are safe", async () => {
  const resident = comparison([
    { kind: "tool", tokens: 200, loaded: true, resident: true },
  ]);
  assert.equal(resident.normal.itemCount, resident.codeMode.itemCount);
  assert.equal(resident.codeMode.tokensUsed, resident.normal.tokensUsed + 100);
  const file = memoryFile(undefined);
  const choices = openCodeModeChoices(file);
  await choices.setBelt("__proto__", true);
  assert.equal(await choices.isOn("__proto__"), true);
});

test("listing token estimates must be finite and non-negative", () => {
  for (const listingTokens of [-1, Infinity, NaN]) {
    assert.throws(
      () => compareCodeMode({ items: [], context: {}, listingTokens }),
      RangeError,
    );
  }
});

test("no-item listing scores use exact half-up rounding", () => {
  const result = compareCodeMode({
    items: [],
    context: { totalContext: 1000 },
    listingTokens: 173,
  });
  assert.equal(result.codeMode.display, "43.3");
});

test("ordinary and mixed resident loads count each item's tokens once", () => {
  const ordinary = calculateLoadScore({
    items: [{ kind: "tool", tokens: 200, loaded: true }],
    totalContext: 1000,
  });
  assert.equal(ordinary.itemCount, 1);
  assert.equal(ordinary.tokensUsed, 200);

  const mixed = compareCodeMode({
    items: [
      { kind: "tool", tokens: 100, loaded: true, resident: true },
      { kind: "skill", tokens: 200, loaded: true },
    ],
    context: { freeContext: 900 },
    listingTokens: 50,
  });
  assert.equal(mixed.normal.itemCount, 2);
  assert.equal(mixed.codeMode.itemCount, 2);
  assert.equal(mixed.normal.tokensUsed, 300);
  assert.equal(mixed.codeMode.tokensUsed, 350);
});

test("keeps observed unloaded tool definitions in code mode", () => {
  const result = compareCodeMode({
    items: [
      {
        kind: "tool",
        tokens: 1000,
        loaded: false,
        inContext: true,
        definitionInContext: true,
      },
    ],
    context: { totalContext: 10_000 },
    listingTokens: 100,
  });
  assert.equal(result.normal.display, "25.5");
  assert.equal(result.codeMode.display, "28");
  assert.equal(result.codeMode.level, "warning");
  assert.equal(result.lowersLevel, false);
});

test("listing tokens do not increase measured resident capacity", () => {
  const residentSkill = compareCodeMode({
    items: [{ kind: "skill", tokens: 1000, loaded: true, resident: true }],
    context: { freeContext: 9000 },
    listingTokens: 1000,
  });
  assert.equal(residentSkill.codeMode.contextCapacity, 10_000);
  assert.equal(residentSkill.codeMode.display, "50.5");
  assert.equal(residentSkill.codeMode.level, "slow-down");

  const mixed = compareCodeMode({
    items: [
      { kind: "skill", tokens: 500, loaded: true, resident: true },
      { kind: "tool", tokens: 250, loaded: true },
    ],
    context: { freeContext: 1500 },
    listingTokens: 100,
  });
  assert.equal(mixed.normal.display, "94.8");
  assert.equal(mixed.codeMode.contextCapacity, 2000);
  assert.equal(mixed.codeMode.display, "75.5");
  assert.equal(mixed.codeMode.level, "strong-warning");
  assert.equal(mixed.lowersLevel, false);
});
