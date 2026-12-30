import test from "node:test";
import assert from "node:assert/strict";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  let failNext = false;
  return {
    get content() {
      return content;
    },
    failNext() {
      failNext = true;
    },
    async read() {
      return content;
    },
    async replace(next) {
      if (failNext) {
        failNext = false;
        throw new Error("write failed");
      }
      content = next;
    },
  };
}

const base = {
  loadInput: {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 900,
      loaded: true,
    })),
    totalContext: 200_000,
  },
  estimate: true,
  personPresent: false,
};

test("score settings save and restore receipts name the action and resulting score", async () => {
  const file = memoryFile(undefined);
  const flow = createScorePreferencesFlow({ ...base, file });
  const opened = await flow.open();
  assert.equal(opened.view.announcement, null);

  const multiplier = await flow.handle({
    action: ["save-levels"],
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["10"],
  });
  assert.equal(multiplier.score.display, "55");
  assert.equal(multiplier.warning.level, "slow-down");
  assert.match(multiplier.view.announcement, /saved.*55.*Slow down/i);
  assert.match(multiplier.view.announcement, /Estimate:/);
  assert.match(renderPage(multiplier.view), /Score settings saved/);

  const threshold = await flow.handle({
    action: ["save-levels"],
    warning: ["60"],
    slowDown: ["70"],
    strongWarning: ["80"],
    multiplier: ["10"],
  });
  assert.match(threshold.view.announcement, /saved.*55.*Good/i);

  const restored = await flow.handle({ action: ["reset-levels"] });
  assert.match(restored.view.announcement, /restored.*32\.5.*Warning/i);

  file.failNext();
  const failed = await flow.handle({
    action: ["save-levels"],
    warning: ["10"],
    slowDown: ["20"],
    strongWarning: ["30"],
    multiplier: ["2"],
  });
  assert.match(failed.view.announcement, /could not save/i);
  assert.doesNotMatch(failed.view.announcement, /settings saved/i);

  const retried = await flow.handle({
    action: ["save-levels"],
    warning: ["10"],
    slowDown: ["20"],
    strongWarning: ["30"],
    multiplier: ["2"],
  });
  assert.match(retried.view.announcement, /saved.*19.*Warning/i);

  const reopened = await flow.open();
  assert.equal(reopened.view.announcement, null);
});

test("receipt identifies an unknown score and retains estimate details", async () => {
  const flow = createScorePreferencesFlow({
    ...base,
    file: memoryFile(undefined),
    loadInput: { items: [], totalContext: 0 },
  });
  await flow.open();
  const saved = await flow.handle({
    action: ["save-levels"],
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.equal(saved.score.display, "unknown");
  assert.match(saved.view.announcement, /saved.*unknown.*Unknown/i);
  assert.match(saved.view.announcement, /context size is not known/i);
});
