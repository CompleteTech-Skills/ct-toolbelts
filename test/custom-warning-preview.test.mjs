import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { beltView, readLoadRequest } from "../packages/picker/src/belt-view.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const CUSTOM_SETTINGS = {
  warning: 20,
  slowDown: 40,
  strongWarning: 50,
  multiplier: 5,
};
const PERSON_PRESENT = true;
const ITEM_IDS = ["skill-alpha", "tool-beta"];

function makeLoad(tokensEach) {
  return {
    items: ITEM_IDS.map((id, index) => ({
      kind: index === 0 ? "skill" : "tool",
      tokens: tokensEach,
      loaded: true,
    })),
    totalContext: 100_000,
  };
}

function preview(score, requestId, tokensEach) {
  const warning = describeScore(score, {
    estimate: false,
    personPresent: PERSON_PRESENT,
  });
  const input = {
    requestId,
    name: "Preview belt",
    description: "A fixed preview fixture.",
    items: ITEM_IDS.map((id, index) => ({
      id,
      kind: index === 0 ? "skill" : "tool",
      name: index === 0 ? "Alpha skill" : "Beta tool",
      description: "Preview item.",
      provider: "Acme",
      trust: "verified",
      tokens: tokensEach,
    })),
    warning,
  };
  const html = renderNodes(beltView(input).body);
  return { warning, input, html };
}

function assertPreview(state, expected) {
  assert.equal(state.warning.score, expected.score);
  assert.equal(state.warning.level, expected.level);
  assert.equal(state.warning.label, expected.label);
  assert.equal(state.warning.symbol, expected.symbol);
  assert.equal(state.warning.message, expected.message);
  assert.equal(state.warning.confirm, expected.confirm);
  assert.match(
    state.html,
    new RegExp(
      `${expected.symbol === ">" ? "&gt;" : expected.symbol} ${expected.label}: ${expected.score}`,
    ),
  );
  if (expected.message === null) {
    assert.doesNotMatch(state.html, /Results may suffer|Hey bro, slow down/);
  } else {
    assert.ok(state.html.includes(expected.message));
  }
  if (expected.confirm === "click") {
    assert.match(state.html, /name="confirmed" value="yes" required/);
    assert.match(state.html, /value="load-items">Load<\/button>/);
  } else {
    assert.doesNotMatch(state.html, /name="confirmed"/);
    assert.match(state.html, /value="load-items">Load<\/button>/);
  }
  assert.deepEqual(
    readLoadRequest(
      { request: [state.input.requestId], item: ITEM_IDS },
      state.input,
    ),
    expected.confirm === "click"
      ? {
          ok: false,
          message: "Confirm the strong warning before loading.",
        }
      : { ok: true, items: ITEM_IDS },
  );
}

test("custom warning threshold preview follows displayed score and restores defaults", () => {
  const below = scoreWithSettings(makeLoad(9_788), CUSTOM_SETTINGS);
  const halfUp = scoreWithSettings(makeLoad(9_790), CUSTOM_SETTINGS);
  const above = scoreWithSettings(makeLoad(9_792), CUSTOM_SETTINGS);

  assert.equal(below.rawScore, 49.94);
  assert.equal(below.display, "49.9");
  assert.equal(below.level, "slow-down");
  assert.equal(halfUp.rawScore, 49.95);
  assert.equal(halfUp.display, "50");
  assert.equal(halfUp.level, "strong-warning");
  assert.equal(above.rawScore, 49.96);
  assert.equal(above.display, "50");
  assert.equal(above.level, "strong-warning");

  const slowMessage =
    "Hey bro, slow down. This may not perform as well as you think.";
  const customBelow = preview(below, "req-custom-below", 9_788);
  assertPreview(customBelow, {
    score: "49.9",
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    message: slowMessage,
    confirm: "none",
  });

  const customHalfUp = preview(halfUp, "req-custom-half-up", 9_790);
  assertPreview(customHalfUp, {
    score: "50",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: slowMessage,
    confirm: "click",
  });

  const customAbove = preview(above, "req-custom-above", 9_792);
  assertPreview(customAbove, {
    score: "50",
    level: "strong-warning",
    label: "Strong warning",
    symbol: "!!",
    message: slowMessage,
    confirm: "click",
  });

  const defaultScore = scoreWithSettings(
    makeLoad(9_790),
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(defaultScore.display, "50");
  assert.equal(defaultScore.level, "slow-down");
  const restored = preview(defaultScore, "req-default-restored", 9_790);
  assertPreview(restored, {
    score: "50",
    level: "slow-down",
    label: "Slow down",
    symbol: ">",
    message: slowMessage,
    confirm: "none",
  });
});
