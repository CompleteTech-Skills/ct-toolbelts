import assert from "node:assert/strict";
import test from "node:test";
import { contextDraftReadingView } from "../packages/picker/src/context-draft-reading-view.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function createMemoryStore(initial = new Map()) {
  const answers = new Map(initial);
  const calls = { get: 0, set: 0, skip: 0 };
  const keyOf = (key) => `${key.agent}\0${key.model}`;
  return {
    calls,
    store: {
      async get(key) {
        calls.get += 1;
        return answers.get(keyOf(key)) ?? { state: "unasked" };
      },
      async set(key, tokens) {
        calls.set += 1;
        answers.set(keyOf(key), { state: "set", tokens });
      },
      async skip(key) {
        calls.skip += 1;
        answers.set(keyOf(key), { state: "skipped" });
      },
    },
  };
}

function countOccurrences(html, pattern) {
  return (html.match(pattern) ?? []).length;
}

function assertSingleEditor(html) {
  assert.equal(countOccurrences(html, /<form\b/g), 2);
  assert.equal(
    countOccurrences(html, /name="action" value="save-context-size"/g),
    1,
  );
  assert.equal(
    countOccurrences(html, /name="action" value="skip-context-size"/g),
    1,
  );
  assert.equal(countOccurrences(html, /id="context-size"/g), 1);
  assert.equal(countOccurrences(html, /<button\b/g), 2);
}

test("distinguishes draft, saved answer, and free-space report when all three coincide", async () => {
  const key = { agent: "codex", model: "model-a" };
  const { store, calls } = createMemoryStore(
    new Map([["codex\0model-a", { state: "set", tokens: 128_000 }]]),
  );
  const flow = createContextPromptFlow(store);
  const state = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: 128_000 },
    personPresent: true,
    phase: "mid-session",
  });
  const before = JSON.stringify(state);
  const getCallsBefore = calls.get;

  const view = contextDraftReadingView({
    state,
    draft: { tokens: ["128000"] },
  });
  assert.notEqual(view, null);
  const html = renderNodes(view.body);

  assertSingleEditor(html);
  assert.match(html, /data-active-source="reported-free-space"/);
  assert.match(html, /data-report-matches-key="true"/);
  assert.match(html, /data-draft-comparison="shown"/);
  assert.match(
    html,
    /Active source: current free-space report \(128000 tokens\)\./,
  );
  assert.match(html, /Draft full context window \(unsaved\)/);
  assert.match(html, /128000 tokens \(estimate, unsaved draft\)/);
  assert.match(html, /Saved full-window answer/);
  assert.match(html, /128000 tokens \(estimate, saved answer\)/);
  assert.match(html, /Current free-space report/);
  assert.match(html, /128000 tokens \(current free-space report\)/);
  assert.match(
    html,
    /The numbers happen to be equal, but they describe different things\./,
  );
  assert.match(html, /Free space: 128000 tokens/);
  assert.equal(view.title, state.view.title);
  assert.equal(view.announcement, state.view.announcement);
  assert.equal(JSON.stringify(state), before);
  assert.equal(calls.get, getCallsBefore);
  assert.equal(calls.set, 0);
  assert.equal(calls.skip, 0);
});

test("explains a draft smaller than reported free space", async () => {
  const key = { agent: "codex", model: "model-a" };
  const { store } = createMemoryStore(
    new Map([["codex\0model-a", { state: "set", tokens: 200_000 }]]),
  );
  const flow = createContextPromptFlow(store);
  const state = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: 160_000 },
    personPresent: true,
    phase: "mid-session",
  });

  const view = contextDraftReadingView({
    state,
    draft: { tokens: ["96000"] },
  });
  const html = renderNodes(view.body);

  assertSingleEditor(html);
  assert.match(html, /data-draft-comparison="shown"/);
  assert.match(html, /96000 tokens \(estimate, unsaved draft\)/);
  assert.match(html, /200000 tokens \(estimate, saved answer\)/);
  assert.match(html, /160000 tokens \(current free-space report\)/);
  assert.match(
    html,
    /Your draft is smaller than the free space currently reported\./,
  );
  assert.match(html, /Draft full context window: 96000 tokens \(estimate\)\./);
  assert.match(html, /Current free space: 160000 tokens \(estimate\)\./);
});

test("explains a draft larger than reported free space", async () => {
  const key = { agent: "codex", model: "model-a" };
  const { store } = createMemoryStore(
    new Map([["codex\0model-a", { state: "set", tokens: 128_000 }]]),
  );
  const flow = createContextPromptFlow(store);
  const state = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: 64_000 },
    personPresent: true,
    phase: "mid-session",
  });

  const view = contextDraftReadingView({
    state,
    draft: { tokens: ["200000"] },
  });
  const html = renderNodes(view.body);

  assertSingleEditor(html);
  assert.match(html, /data-draft-comparison="shown"/);
  assert.match(html, /200000 tokens \(estimate, unsaved draft\)/);
  assert.match(html, /128000 tokens \(estimate, saved answer\)/);
  assert.match(html, /64000 tokens \(current free-space report\)/);
  assert.match(
    html,
    /Your draft is larger than the free space currently reported\./,
  );
});

test("treats zero reported free space as an active reading", async () => {
  const key = { agent: "codex", model: "model-a" };
  const { store } = createMemoryStore(
    new Map([["codex\0model-a", { state: "set", tokens: 128_000 }]]),
  );
  const flow = createContextPromptFlow(store);
  const state = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: 0 },
    personPresent: true,
    phase: "mid-session",
  });

  const view = contextDraftReadingView({
    state,
    draft: { tokens: ["128000"] },
  });
  const html = renderNodes(view.body);

  assertSingleEditor(html);
  assert.match(html, /data-active-source="reported-free-space"/);
  assert.match(html, /data-draft-comparison="shown"/);
  assert.match(html, /Active source: current free-space report \(0 tokens\)\./);
  assert.match(html, /0 tokens \(current free-space report\)/);
  assert.match(html, /Current free space: 0 tokens \(estimate\)\./);
  assert.match(
    html,
    /Your draft is larger than the free space currently reported\./,
  );
  assert.doesNotMatch(html, /Not reported/);
});

test("hides draft comparison when report belongs to a different model or agent", async () => {
  const key = { agent: "codex", model: "model-a" };
  const { store } = createMemoryStore(
    new Map([["codex\0model-a", { state: "set", tokens: 128_000 }]]),
  );
  const flow = createContextPromptFlow(store);
  const state = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: 100_000 },
    personPresent: true,
    phase: "mid-session",
  });

  for (const reportKey of [
    { agent: "codex", model: "model-b" },
    { agent: "claude-code", model: "model-a" },
  ]) {
    const view = contextDraftReadingView({
      state,
      reportKey,
      draft: { tokens: ["128000"] },
    });
    const html = renderNodes(view.body);
    assertSingleEditor(html);
    assert.match(html, /data-report-matches-key="false"/);
    assert.doesNotMatch(html, /data-draft-comparison="shown"/);
    assert.doesNotMatch(html, /Compare context sizes/);
    assert.match(
      html,
      /Not shown \(report belongs to a different agent or model\)/,
    );
  }
});

test("handles missing free-space readings while preserving saved-answer estimate labels", async () => {
  const key = { agent: "codex", model: "model-a" };
  const { store } = createMemoryStore(
    new Map([["codex\0model-a", { state: "set", tokens: 128_000 }]]),
  );
  const flow = createContextPromptFlow(store);
  const state = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
    phase: "start",
  });

  const view = contextDraftReadingView({
    state,
    draft: { tokens: ["128000"] },
  });
  const html = renderNodes(view.body);

  assertSingleEditor(html);
  assert.match(html, /data-active-source="saved-answer"/);
  assert.match(html, /data-report-status="saved-only"/);
  assert.doesNotMatch(html, /data-draft-comparison="shown"/);
  assert.match(
    html,
    /Active source: saved answer \(128000 tokens, estimate\)\./,
  );
  assert.match(html, /Not reported/);
  assert.match(html, /estimate/);
});

test("omits draft comparison for invalid or empty drafts and preserves existing errors without saving", async () => {
  const key = { agent: "codex", model: "model-a" };
  const { store, calls } = createMemoryStore(
    new Map([["codex\0model-a", { state: "set", tokens: 128_000 }]]),
  );
  const flow = createContextPromptFlow(store);
  await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: 100_000 },
    personPresent: true,
    phase: "mid-session",
  });
  const errorState = await flow.handle({
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: ["999"],
  });
  assert.ok(errorState.problem);

  const drafts = [
    {},
    { tokens: [""] },
    { tokens: ["   "] },
    { tokens: ["1,000"] },
    { tokens: ["1000.0"] },
    { tokens: ["999"] },
    { tokens: ["100000001"] },
    { tokens: ["128000", "200000"] },
  ];

  for (const draft of drafts) {
    const view = contextDraftReadingView({ state: errorState, draft });
    const html = renderNodes(view.body);
    assertSingleEditor(html);
    assert.doesNotMatch(html, /data-draft-comparison="shown"/);
    assert.match(html, /id="context-size-error"/);
    assert.match(html, /role="alert"/);
    assert.match(html, /aria-invalid="true"/);
    assert.equal(view.announcement, errorState.view.announcement);
    assert.deepEqual(view.attempted, errorState.view.attempted);
  }

  assert.equal(calls.set, 0);
  assert.equal(calls.skip, 0);
});

test("returns null when no editor view is open and does not prompt again", async () => {
  const key = { agent: "codex", model: "model-a" };
  const { store, calls } = createMemoryStore(
    new Map([["codex\0model-a", { state: "skipped" }]]),
  );
  const flow = createContextPromptFlow(store);
  const state = await flow.open({
    key,
    report: { totalWindow: null, freeSpace: 80_000 },
    personPresent: true,
    phase: "mid-session",
  });
  assert.equal(state.view, null);

  const view = contextDraftReadingView({
    state,
    draft: { tokens: ["128000"] },
  });
  assert.equal(view, null);
  assert.equal(calls.set, 0);
  assert.equal(calls.skip, 0);
});
