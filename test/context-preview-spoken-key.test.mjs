import assert from "node:assert/strict";
import test from "node:test";
import {
  openContextSizes,
  shouldAskContextSize,
} from "../packages/core/src/context-size-setting.ts";
import { contextAnswerUnitPreview } from "../packages/picker/src/context-answer-unit-preview.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function stripParagraphs(view) {
  return view.body.map((node) => {
    const html = renderNodes([node]);
    return html.replace(/<[^>]+>/g, "");
  });
}

function expectedSpokenFromBody(view) {
  return stripParagraphs(view)
    .map((line) => (line.endsWith(".") ? line : `${line}.`))
    .join(" ");
}

function memorySettingsFile(initial) {
  let text = initial === undefined ? undefined : JSON.stringify(initial);
  let replaceCount = 0;
  return {
    get replaceCount() {
      return replaceCount;
    },
    async read() {
      return text;
    },
    async replace(next) {
      replaceCount += 1;
      text = next;
    },
  };
}

test("unanswered preview shows identity, current window, and free space with null announcement", () => {
  const view = contextAnswerUnitPreview({
    key: { agent: "codex", model: "model-alpha" },
    report: { totalWindow: null, freeSpace: null },
    saved: { state: "unasked" },
    values: {},
  });
  const paragraphs = stripParagraphs(view);
  assert.deepEqual(paragraphs, [
    "Preview for codex and model-alpha.",
    "Current full context window: not set",
    "Estimated free space: not known",
  ]);
  assert.equal(view.announcement, null);
});

test("equal proposals on two models are distinguished in spoken announcements", () => {
  const first = contextAnswerUnitPreview({
    key: { agent: "codex", model: "model-alpha" },
    report: { totalWindow: null, freeSpace: 6_400 },
    saved: { state: "set", tokens: 120_000 },
    values: { tokens: ["200000"] },
  });
  const second = contextAnswerUnitPreview({
    key: { agent: "codex", model: "model-beta" },
    report: { totalWindow: null, freeSpace: 6_400 },
    saved: { state: "set", tokens: 120_000 },
    values: { tokens: ["200000"] },
  });
  const otherAgent = contextAnswerUnitPreview({
    key: { agent: "claude-code", model: "model-alpha" },
    report: { totalWindow: null, freeSpace: 6_400 },
    saved: { state: "set", tokens: 120_000 },
    values: { tokens: ["200000"] },
  });

  assert.notEqual(first.announcement, second.announcement);
  assert.notEqual(first.announcement, otherAgent.announcement);
  assert.equal(first.announcement, expectedSpokenFromBody(first));
  assert.equal(second.announcement, expectedSpokenFromBody(second));
  assert.equal(otherAgent.announcement, expectedSpokenFromBody(otherAgent));

  assert.match(first.announcement ?? "", /Preview for codex and model-alpha\./);
  assert.match(
    first.announcement ?? "",
    /Current full context window setting: 120000 tokens \(estimate\)\./,
  );
  assert.match(
    first.announcement ?? "",
    /Agent reported free space: 6400 tokens\./,
  );
  assert.match(
    first.announcement ?? "",
    /Proposed full context window: 200000 tokens\./,
  );

  assert.match(second.announcement ?? "", /Preview for codex and model-beta\./);
  assert.doesNotMatch(second.announcement ?? "", /model-alpha/);

  assert.match(
    otherAgent.announcement ?? "",
    /Preview for claude-code and model-alpha\./,
  );
  assert.doesNotMatch(otherAgent.announcement ?? "", /codex/);
});

test("partial reports preserve reported versus estimated wording in body and announcement", () => {
  const totalOnly = contextAnswerUnitPreview({
    key: { agent: "codex", model: "model-a" },
    report: { totalWindow: 128_000, freeSpace: null },
    saved: { state: "set", tokens: 64_000 },
    values: { tokens: ["150000"] },
  });
  assert.equal(totalOnly.announcement, expectedSpokenFromBody(totalOnly));
  assert.match(totalOnly.announcement ?? "", /Preview for codex and model-a\./);
  assert.match(
    totalOnly.announcement ?? "",
    /Agent reported full context window: 128000 tokens\./,
  );
  assert.match(
    totalOnly.announcement ?? "",
    /Estimated free space: not known\./,
  );
  assert.match(
    totalOnly.announcement ?? "",
    /Proposed full context window: 150000 tokens\./,
  );
  assert.match(
    totalOnly.announcement ?? "",
    /The agent report takes precedence over a saved or proposed context size\./,
  );
  assert.doesNotMatch(totalOnly.announcement ?? "", /\.\./);

  const freeOnlyWithSaved = contextAnswerUnitPreview({
    key: { agent: "claude-code", model: "sonnet" },
    report: { totalWindow: null, freeSpace: 5_000 },
    saved: { state: "set", tokens: 100_000 },
    values: { tokens: ["250000"] },
  });
  assert.equal(
    freeOnlyWithSaved.announcement,
    expectedSpokenFromBody(freeOnlyWithSaved),
  );
  assert.match(
    freeOnlyWithSaved.announcement ?? "",
    /Current full context window setting: 100000 tokens \(estimate\)\./,
  );
  assert.match(
    freeOnlyWithSaved.announcement ?? "",
    /Agent reported free space: 5000 tokens\./,
  );
  assert.match(
    freeOnlyWithSaved.announcement ?? "",
    /Proposed full context window: 250000 tokens\./,
  );

  const freeOnlyUnasked = contextAnswerUnitPreview({
    key: { agent: "claude-code", model: "haiku" },
    report: { totalWindow: null, freeSpace: 5_000 },
    saved: { state: "unasked" },
    values: { tokens: ["180000"] },
  });
  assert.equal(
    freeOnlyUnasked.announcement,
    expectedSpokenFromBody(freeOnlyUnasked),
  );
  assert.match(
    freeOnlyUnasked.announcement ?? "",
    /Current full context window: not set\./,
  );
  assert.match(
    freeOnlyUnasked.announcement ?? "",
    /Agent reported free space: 5000 tokens\./,
  );

  const skippedNoReport = contextAnswerUnitPreview({
    key: { agent: "codex", model: "model-s" },
    report: { totalWindow: null, freeSpace: null },
    saved: { state: "skipped" },
    values: { tokens: ["90000"] },
  });
  assert.equal(
    skippedNoReport.announcement,
    expectedSpokenFromBody(skippedNoReport),
  );
  assert.match(
    skippedNoReport.announcement ?? "",
    /Current full context window: not set\./,
  );
  assert.match(
    skippedNoReport.announcement ?? "",
    /Estimated free space: not known\./,
  );
});

test("reported zero free space is announced as reported zero tokens, not unknown", () => {
  const view = contextAnswerUnitPreview({
    key: { agent: "codex", model: "model-zero" },
    report: { totalWindow: null, freeSpace: 0 },
    saved: { state: "set", tokens: 128_000 },
    values: { tokens: ["128000"] },
  });
  assert.equal(view.announcement, expectedSpokenFromBody(view));
  assert.match(view.announcement ?? "", /Preview for codex and model-zero\./);
  assert.match(
    view.announcement ?? "",
    /Agent reported free space: 0 tokens\./,
  );
  assert.doesNotMatch(view.announcement ?? "", /not known/i);
  assert.match(
    view.announcement ?? "",
    /Current full context window setting: 128000 tokens \(estimate\)\./,
  );
  assert.match(
    view.announcement ?? "",
    /Proposed full context window: 128000 tokens\./,
  );
});

test("invalid edits include active agent, model, current window, free space, and validation error", () => {
  const invalidInputs = [
    [""],
    ["1,000"],
    ["1e6"],
    ["1000.0"],
    [" 1000"],
    ["999"],
    ["100000001"],
    ["12000", "13000"],
  ];

  for (const tokens of invalidInputs) {
    const view = contextAnswerUnitPreview({
      key: { agent: "codex", model: "model-edit" },
      report: { totalWindow: null, freeSpace: 0 },
      saved: { state: "set", tokens: 100_000 },
      values: { tokens },
    });
    assert.equal(view.announcement, expectedSpokenFromBody(view));
    assert.match(
      view.announcement ?? "",
      /Preview for codex and model-edit\./,
      JSON.stringify(tokens),
    );
    assert.match(
      view.announcement ?? "",
      /Current full context window setting: 100000 tokens \(estimate\)\./,
      JSON.stringify(tokens),
    );
    assert.match(
      view.announcement ?? "",
      /Agent reported free space: 0 tokens\./,
      JSON.stringify(tokens),
    );
    assert.match(
      view.announcement ?? "",
      /whole number using digits only\.|context size from 1,000 to 100,000,000 tokens\./i,
      JSON.stringify(tokens),
    );
    assert.doesNotMatch(
      view.announcement ?? "",
      /Proposed full context window: \d/,
      JSON.stringify(tokens),
    );
    assert.doesNotMatch(view.announcement ?? "", /\.\./);
  }
});

test("a late reported total takes precedence and agrees across visible body and announcement", () => {
  const key = { agent: "claude-code", model: "opus" };
  const saved = { state: "set", tokens: 100_000 };
  const before = contextAnswerUnitPreview({
    key,
    report: { totalWindow: null, freeSpace: 12_000 },
    saved,
    values: { tokens: ["240000"] },
  });
  const after = contextAnswerUnitPreview({
    key,
    report: { totalWindow: 180_000, freeSpace: 12_000 },
    saved,
    values: { tokens: ["240000"] },
  });
  const afterInvalid = contextAnswerUnitPreview({
    key,
    report: { totalWindow: 180_000, freeSpace: 12_000 },
    saved,
    values: { tokens: ["bad"] },
  });

  assert.equal(before.announcement, expectedSpokenFromBody(before));
  assert.doesNotMatch(before.announcement ?? "", /takes precedence/i);

  assert.equal(after.announcement, expectedSpokenFromBody(after));
  assert.match(after.announcement ?? "", /Preview for claude-code and opus\./);
  assert.match(
    after.announcement ?? "",
    /Agent reported full context window: 180000 tokens\./,
  );
  assert.match(
    after.announcement ?? "",
    /Agent reported free space: 12000 tokens\./,
  );
  assert.match(
    after.announcement ?? "",
    /Proposed full context window: 240000 tokens\./,
  );
  assert.match(
    after.announcement ?? "",
    /The agent report takes precedence over a saved or proposed context size\./,
  );
  assert.doesNotMatch(after.announcement ?? "", /\.\./);

  assert.equal(afterInvalid.announcement, expectedSpokenFromBody(afterInvalid));
  assert.match(
    afterInvalid.announcement ?? "",
    /Preview for claude-code and opus\./,
  );
  assert.match(
    afterInvalid.announcement ?? "",
    /Agent reported full context window: 180000 tokens\./,
  );
  assert.match(
    afterInvalid.announcement ?? "",
    /Agent reported free space: 12000 tokens\./,
  );
  assert.match(
    afterInvalid.announcement ?? "",
    /Enter a whole number using digits only\./,
  );
  assert.match(
    afterInvalid.announcement ?? "",
    /The agent report takes precedence over a saved or proposed context size\./,
  );
  assert.doesNotMatch(afterInvalid.announcement ?? "", /\.\./);
});

test("previewing valid and invalid edits neither writes an answer nor changes prompt frequency", async () => {
  const key = { agent: "codex", model: "model-pure" };
  const file = memorySettingsFile(undefined);
  const store = openContextSizes(file);
  const initialSaved = await store.get(key);
  const askBefore = shouldAskContextSize(null, initialSaved, true);

  for (const values of [
    {},
    { tokens: ["200000"] },
    { tokens: ["not-a-number"] },
    { tokens: ["100000001"] },
  ]) {
    const view = contextAnswerUnitPreview({
      key,
      report: { totalWindow: null, freeSpace: 4_000 },
      saved: initialSaved,
      values,
    });
    const html = renderPage(view);
    if (view.announcement !== null) {
      assert.ok(html.includes(view.announcement));
    }
  }

  assert.equal(file.replaceCount, 0);
  const afterSaved = await store.get(key);
  assert.deepEqual(afterSaved, initialSaved);
  assert.equal(shouldAskContextSize(null, afterSaved, true), askBefore);
});
