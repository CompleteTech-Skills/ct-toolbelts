import assert from "node:assert/strict";
import test from "node:test";
import { contextAnswerUnitPreview } from "../packages/picker/src/context-answer-unit-preview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function copy(view) {
  return `${renderNodes(view.body)} ${view.announcement ?? ""}`;
}

test("shows an unanswered form without inventing a candidate or saving", () => {
  const view = contextAnswerUnitPreview({
    key: { agent: "codex", model: "model-a" },
    report: { totalWindow: null, freeSpace: null },
    saved: { state: "unasked" },
    values: {},
  });
  const text = copy(view);
  assert.match(text, /codex.*model-a/i);
  assert.match(text, /Current full context window: not set/);
  assert.match(text, /Estimated free space: not known/);
  assert.doesNotMatch(text, /Proposed full context window: \d/);
});

test("previews the accepted whole-token input and distinguishes free space", () => {
  const view = contextAnswerUnitPreview({
    key: { agent: "claude-code", model: "sonnet" },
    report: { totalWindow: null, freeSpace: 4_200 },
    saved: { state: "set", tokens: 100_000 },
    values: { tokens: ["250000"] },
  });
  const text = copy(view);
  assert.match(text, /Proposed full context window: 250000 tokens/);
  assert.match(text, /Current full context window setting: 100000 tokens/);
  assert.match(text, /Agent reported free space: 4200 tokens/);
  assert.match(text, /claude-code.*sonnet/i);
});

test("a reported full window takes precedence over the proposed answer", () => {
  const view = contextAnswerUnitPreview({
    key: { agent: "codex", model: "model-a" },
    report: { totalWindow: 180_000, freeSpace: 12_000 },
    saved: { state: "unasked" },
    values: { tokens: ["240000"] },
  });
  const text = copy(view);
  assert.match(text, /Proposed full context window: 240000 tokens/);
  assert.match(text, /Agent reported full context window: 180000 tokens/);
  assert.match(text, /agent report takes precedence/i);
  assert.match(text, /Agent reported free space: 12000 tokens/);
  assert.match(view.announcement ?? "", /report takes precedence/i);
});

test("uses the existing validation for ambiguous, malformed, and out of range input", () => {
  for (const raw of [
    "",
    "1,000",
    "1e6",
    "1000.0",
    " 1000",
    "999",
    "100000001",
  ]) {
    const view = contextAnswerUnitPreview({
      key: { agent: "codex", model: "model-a" },
      report: { totalWindow: null, freeSpace: null },
      saved: { state: "unasked" },
      values: { tokens: [raw] },
    });
    assert.match(
      copy(view),
      /whole number using digits only|context size from 1,000 to 100,000,000 tokens/i,
      raw,
    );
    assert.doesNotMatch(copy(view), /Proposed full context window: \d/);
  }
  const repeated = contextAnswerUnitPreview({
    key: { agent: "codex", model: "model-a" },
    report: { totalWindow: null, freeSpace: null },
    saved: { state: "unasked" },
    values: { tokens: ["12000", "13000"] },
  });
  assert.match(copy(repeated), /whole number using digits only/);
});

test("re-evaluates a corrected answer for the newly selected model", () => {
  const view = contextAnswerUnitPreview({
    key: { agent: "codex", model: "model-b" },
    report: { totalWindow: null, freeSpace: null },
    saved: { state: "unasked" },
    values: { tokens: ["320000"] },
  });
  const text = copy(view);
  assert.match(text, /codex.*model-b/i);
  assert.match(text, /Proposed full context window: 320000 tokens/);
  assert.match(text, /Current full context window: not set/);
});
