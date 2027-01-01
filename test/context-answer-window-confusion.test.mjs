import assert from "node:assert/strict";
import test from "node:test";
import { contextAnswerWindowConfusion } from "../packages/picker/src/context-answer-window-confusion.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function comparison({ free = 128_000, draft = "128000", key, reportKey } = {}) {
  const view = contextAnswerWindowConfusion({
    key: key ?? { agent: "codex", model: "model-a" },
    reportKey: reportKey ?? key ?? { agent: "codex", model: "model-a" },
    reportedFreeSpace: free,
    draft: { tokens: [draft] },
  });
  return view === null ? null : renderNodes(view.body);
}

test("compares equal free space and draft values with units and model identity", () => {
  const text = comparison();
  assert.match(text, /codex \/ model-a/);
  assert.match(text, /Current free space: 128000 tokens/);
  assert.match(text, /Draft full context window: 128000 tokens/);
  assert.match(text, /numbers happen to be equal/);
  assert.match(text, /conversation uses or releases context/);
  assert.match(text, /saved full-window answer stays fixed/);
  assert.match(text, /save your draft or skip/);
});

test("explains a draft smaller than the observed free space", () => {
  const text = comparison({ free: 160_000, draft: "96000" });
  assert.match(text, /Current free space: 160000 tokens/);
  assert.match(text, /Draft full context window: 96000 tokens/);
  assert.match(text, /draft is smaller than the free space/);
  assert.match(
    text,
    /These numbers cannot both describe this model&#39;s context window, so check the reading and your draft\./,
  );
  assert.doesNotMatch(text, /That can happen because free space/);
});

test("does not compare without a free-space reading", () => {
  assert.equal(comparison({ free: null }), null);
});

test("does not compare a reading from another agent or model", () => {
  assert.equal(
    comparison({ reportKey: { agent: "codex", model: "model-b" } }),
    null,
  );
  assert.equal(
    comparison({ reportKey: { agent: "claude-code", model: "model-a" } }),
    null,
  );
});

test("does not show a comparison for an invalid draft", () => {
  for (const draft of ["", "1,000", "1000.0", "999", "100000001"]) {
    assert.equal(comparison({ draft }), null, draft);
  }
});
