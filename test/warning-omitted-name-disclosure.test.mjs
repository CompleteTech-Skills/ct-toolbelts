import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { compareWarningPreviewWithResult } from "../packages/picker/src/warning-preview-versus-result.ts";

const requested = [
  { id: "tool-a", name: "shared", kind: "tool" },
  { id: "tool-b", name: "shared", kind: "tool" },
  { id: "skill-a", name: "shared", kind: "skill" },
];

function report(display, personPresent = true) {
  const score = calculateLoadScore({
    items: [{ kind: "tool", tokens: 12_400, loaded: true }],
    totalContext: 100_000,
    multiplier: (Number(display) * 2 - 1) / 12.4,
  });
  return {
    score,
    options: { estimate: false, personPresent },
  };
}

function resultText(result) {
  return renderNodes(result.view.body);
}

const twinsAndSkill = [
  "tool: shared (requested ID: tool-a)",
  "tool: shared (requested ID: tool-b)",
  "skill: shared (requested ID: skill-a)",
];

test("qualifies same-name omissions using all requested members in either delivery order", () => {
  for (const deliveredIds of [
    ["tool-b"],
    ["skill-a"],
    ["tool-a", "skill-a"],
    ["skill-a", "tool-a"],
  ]) {
    const result = compareWarningPreviewWithResult({
      preview: report("50"),
      actual: report("49.9"),
      requested,
      deliveredIds,
    });
    const visible = resultText(result);
    for (const description of twinsAndSkill) {
      if (
        !deliveredIds.some((id) => description.includes(`requested ID: ${id})`))
      ) {
        assert.ok(
          visible.includes(description),
          `${description}; delivered ${deliveredIds}`,
        );
        assert.ok(result.view.announcement.includes(description), description);
      }
    }
  }
});

test("qualifies every same-name member when delivery is empty", () => {
  const result = compareWarningPreviewWithResult({
    preview: report("74.9"),
    actual: report("75"),
    requested: [...requested].reverse(),
    deliveredIds: [],
  });
  for (const description of twinsAndSkill) {
    assert.ok(resultText(result).includes(description), description);
    assert.ok(result.view.announcement.includes(description), description);
  }
  assert.match(resultText(result), /0 of 3 requested members arrived/);
});

test("preview and actual labels follow rounded scores at 75, including unattended state", () => {
  const preview = report("74.9", false);
  const actual = report("75", false);
  const result = compareWarningPreviewWithResult({
    preview,
    actual,
    requested,
    deliveredIds: ["tool-a", "tool-b", "skill-a"],
  });

  assert.equal(result.previewWarning.score, "74.9");
  assert.equal(result.previewWarning.label, "Slow down");
  assert.equal(result.previewWarning.confirm, "none");
  assert.equal(result.actualWarning.score, "75");
  assert.equal(result.actualWarning.label, "Strong warning");
  assert.equal(result.actualWarning.confirm, "waiting");
  assert.match(resultText(result), /Slow down: 74\.9/);
  assert.match(resultText(result), /Strong warning: 75/);
  assert.match(result.view.announcement, /^75 Strong warning/);
});
