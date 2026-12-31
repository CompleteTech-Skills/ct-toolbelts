import assert from "node:assert/strict";
import test from "node:test";
import { explainContextAnswerCrossModelImpact } from "../packages/picker/src/context-answer-cross-model-impact.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const oneItem = [{ kind: "skill", tokens: 9_800 }];

test("equal windows under different model names keep the same warning level", () => {
  const result = explainContextAnswerCrossModelImpact({
    current: {
      key: { agent: "codex", model: "model-current" },
      savedWindow: 100_000,
    },
    reference: {
      key: { agent: "claude", model: "model-reference" },
      savedWindow: 100_000,
    },
    items: oneItem,
  });

  assert.equal(result.available, true);
  assert.equal(result.current.level, "warning");
  assert.equal(result.reference?.level, "warning");
  assert.match(
    result.headline,
    /codex.*model-current.*claude.*model-reference/i,
  );
  assert.match(result.levelChange, /stays Warning/i);
  assert.match(renderNodes(result.nodes), /saved answer, estimate/);
  assert.equal(result.activeSavedWindow, 100_000);
});

test("an unavailable reference leaves the active answer clear", () => {
  const result = explainContextAnswerCrossModelImpact({
    current: {
      key: { agent: "codex", model: "active" },
      savedWindow: 128_000,
    },
    reference: {
      key: { agent: "claude", model: "unknown" },
      savedWindow: null,
    },
    items: oneItem,
  });

  assert.equal(result.available, false);
  assert.equal(result.reference, null);
  assert.match(result.levelChange, /unavailable/i);
  assert.match(result.details.at(-1), /remains 128000 tokens.*active/);
  assert.match(renderNodes(result.nodes), /reference window unavailable/i);
});

test("a rounded score crossing explains the warning-level change", () => {
  const result = explainContextAnswerCrossModelImpact({
    current: {
      key: { agent: "codex", model: "near-boundary" },
      savedWindow: 100_000,
    },
    reference: {
      key: { agent: "claude", model: "larger-window" },
      savedWindow: 100_300,
    },
    items: oneItem,
  });

  assert.equal(result.current.score.display, "25");
  assert.equal(result.current.level, "warning");
  assert.equal(result.reference?.score.display, "24.9");
  assert.equal(result.reference?.level, "good");
  assert.match(result.levelChange, /Warning.*Good/);
});

test("an agent-reported window takes precedence while retaining the saved answer", () => {
  const result = explainContextAnswerCrossModelImpact({
    current: {
      key: { agent: "codex", model: "active" },
      savedWindow: 100_000,
      reportedWindow: 100_300,
    },
    reference: {
      key: { agent: "claude", model: "reference" },
      savedWindow: 100_000,
    },
    items: oneItem,
  });

  assert.equal(result.current.window, 100_300);
  assert.equal(result.current.windowSource, "agent-reported");
  assert.equal(result.current.level, "good");
  assert.equal(result.activeSavedWindow, 100_000);
  assert.match(result.details[0], /agent reported; takes precedence/);
  assert.match(result.details.at(-1), /remains 100000 tokens.*active/);
});
