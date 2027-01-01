import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

const slowDownMessage =
  "Hey bro, slow down. This may not perform as well as you think.";
const estimateNote =
  "Estimate: item sizes are estimated and free space is estimated from the reported window.";

function projectedWarning(
  tokens,
  { capacityKnown = true, personPresent = false } = {},
) {
  const input = {
    items: [{ kind: "tool", tokens, loaded: true }],
    ...(capacityKnown ? { freeContext: 1_000 } : {}),
  };
  const score = calculateLoadScore(input);
  const warning = describeScore(score, {
    estimate: true,
    personPresent,
    usageBasis: "estimated",
    contextBasis: capacityKnown ? "total-window" : "unknown",
    usageEstimate: true,
    contextEstimate: true,
  });
  return { score, warning, text: scoreWarningText(warning) };
}

test("projected loads beyond a small remaining window keep their score and warning context", () => {
  const cases = [
    { name: "exactly fills the window", tokens: 1_000, display: "250.5" },
    { name: "exceeds the window", tokens: 1_500, display: "375.5" },
    { name: "greatly exceeds the window", tokens: 2_000, display: "500.5" },
  ];

  const displays = new Set();
  for (const scenario of cases) {
    const { score, warning, text } = projectedWarning(scenario.tokens);
    displays.add(score.display);
    assert.equal(score.display, scenario.display, scenario.name);
    assert.equal(warning.score, scenario.display, scenario.name);
    assert.equal(warning.level, "strong-warning", scenario.name);
    assert.equal(warning.label, "Strong warning", scenario.name);
    assert.equal(warning.message, slowDownMessage, scenario.name);
    assert.equal(warning.note, estimateNote, scenario.name);
    assert.equal(warning.confirm, "waiting", scenario.name);
    assert.ok(text.includes(scenario.display), scenario.name);
    assert.ok(text.includes("Strong warning"), scenario.name);
    assert.ok(text.includes(slowDownMessage), scenario.name);
    assert.ok(text.includes(estimateNote), scenario.name);
    assert.equal(
      text,
      `${scenario.display} Strong warning ${slowDownMessage} ${estimateNote}`,
    );
  }
  assert.equal(displays.size, cases.length);
});

test("unknown capacity drops the projected score while a much smaller proposal stays below strong warning", () => {
  const unknown = projectedWarning(2_000, { capacityKnown: false });
  assert.equal(unknown.score.display, "unknown");
  assert.equal(unknown.warning.level, null);
  assert.equal(unknown.warning.label, "Unknown");
  assert.equal(unknown.warning.confirm, "none");
  assert.match(unknown.text, /context capacity is unknown/);
  assert.doesNotMatch(unknown.text, /500\.5|Strong warning/);

  const smaller = projectedWarning(100);
  assert.equal(smaller.score.display, "25.5");
  assert.equal(smaller.warning.level, "warning");
  assert.equal(smaller.warning.label, "Warning");
  assert.equal(smaller.warning.confirm, "none");
  assert.match(
    smaller.text,
    /^25\.5 Warning Results may suffer with this much loaded\./,
  );
  assert.ok(smaller.text.includes(estimateNote));
});
