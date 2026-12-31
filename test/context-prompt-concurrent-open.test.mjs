import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    async read() {
      return content;
    },
    async replace(text) {
      writes.push(text);
      content = text;
    },
  };
}

function assertMatchesChosenSource(
  state,
  {
    saved,
    chosen,
    basis,
    estimate,
    freeSpaceLabel,
    scoreInput,
    shouldPrompt,
    viewOpen,
  },
) {
  assert.deepEqual(state.saved, saved);
  assert.deepEqual(state.chosen, chosen);
  assert.equal(state.userSetting, saved.state === "set" ? saved.tokens : null);
  assert.equal(state.context.available.basis, basis);
  assert.equal(state.context.available.estimate, estimate);
  assert.equal(state.estimate, estimate);
  assert.equal(state.freeSpaceLabel, freeSpaceLabel);
  assert.deepEqual(state.scoreInput, scoreInput);
  assert.equal(state.shouldPrompt, shouldPrompt);
  assert.equal(state.view !== null, viewOpen);
  assert.equal(state.problem, null);
}

const unreported = { totalWindow: null, freeSpace: null };

test("answering in one concurrently opened flow suppresses reopen prompts while keeping explicit edit", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "codex", model: "model-a" };

  const flowA = createContextPromptFlow(store);
  const flowB = createContextPromptFlow(store);

  // Open both flows before either has answered.
  const openA = await flowA.open({
    key,
    report: unreported,
    personPresent: true,
  });
  const openB = await flowB.open({
    key,
    report: unreported,
    personPresent: true,
  });

  const initialExpected = {
    saved: { state: "unasked" },
    chosen: null,
    basis: "unknown",
    estimate: true,
    freeSpaceLabel: "Free space not known",
    scoreInput: { items: [] },
    shouldPrompt: true,
    viewOpen: true,
  };
  assertMatchesChosenSource(openA, initialExpected);
  assertMatchesChosenSource(openB, initialExpected);
  assert.equal(file.writes.length, 0);

  // Answer in flow A only; dismiss flow B without submitting stale data.
  const answeredA = await flowA.handle({
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: ["64000"],
  });
  const savedExpected = {
    saved: { state: "set", tokens: 64_000 },
    chosen: { tokens: 64_000, estimate: true },
    basis: "user-setting",
    estimate: true,
    freeSpaceLabel: "Free space: 64000 tokens (estimate)",
    scoreInput: { items: [], totalContext: 64_000 },
    shouldPrompt: false,
    viewOpen: false,
  };
  assertMatchesChosenSource(answeredA, savedExpected);
  assert.equal(file.writes.length, 1);

  const contentAfterAnswer = file.content;

  // Reopen both flows through their public open methods.
  const reopenA = await flowA.open({
    key,
    report: unreported,
    personPresent: true,
  });
  const reopenB = await flowB.open({
    key,
    report: unreported,
    personPresent: true,
  });
  assertMatchesChosenSource(reopenA, savedExpected);
  assertMatchesChosenSource(reopenB, savedExpected);
  assert.equal(file.writes.length, 1);
  assert.equal(file.content, contentAfterAnswer);

  // Unsolicited submit on the closed reopened flow is refused without side effects.
  const refused = await flowB.handle({
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: ["12000"],
  });
  assert.match(refused.problem ?? "", /no context size prompt is open/i);
  assert.equal(refused.view, null);
  assert.equal(file.writes.length, 1);
  assert.equal(file.content, contentAfterAnswer);

  // Explicit edit remains available on both flows and pre-fills the stored value.
  const editA = await flowA.edit();
  const editB = await flowB.edit();
  assert.ok(editA.view !== null);
  assert.ok(editB.view !== null);
  assert.match(renderNodes(editA.view.body), /value="64000"/);
  assert.match(renderNodes(editB.view.body), /value="64000"/);
  assert.equal(editB.shouldPrompt, false);
  assert.equal(editB.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.equal(editB.estimate, true);
  assert.deepEqual(editB.scoreInput, { items: [], totalContext: 64_000 });
});

test("skipping in one concurrently opened flow suppresses reopen prompts while keeping explicit edit", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "claude", model: "sonnet" };

  const flowA = createContextPromptFlow(store);
  const flowB = createContextPromptFlow(store);

  const openA = await flowA.open({
    key,
    report: unreported,
    personPresent: true,
  });
  const openB = await flowB.open({
    key,
    report: unreported,
    personPresent: true,
  });
  assert.equal(openA.shouldPrompt, true);
  assert.equal(openB.shouldPrompt, true);
  assert.equal(file.writes.length, 0);

  // Skip in flow A; dismiss flow B without submitting stale data.
  const skippedA = await flowA.handle({
    action: ["skip-context-size"],
    agent: [key.agent],
    model: [key.model],
  });
  const skippedExpected = {
    saved: { state: "skipped" },
    chosen: null,
    basis: "unknown",
    estimate: true,
    freeSpaceLabel: "Free space not known",
    scoreInput: { items: [] },
    shouldPrompt: false,
    viewOpen: false,
  };
  assertMatchesChosenSource(skippedA, skippedExpected);
  assert.equal(file.writes.length, 1);

  const contentAfterSkip = file.content;

  // Reopen both flows through their public open methods.
  const reopenA = await flowA.open({
    key,
    report: unreported,
    personPresent: true,
  });
  const reopenB = await flowB.open({
    key,
    report: unreported,
    personPresent: true,
  });
  assertMatchesChosenSource(reopenA, skippedExpected);
  assertMatchesChosenSource(reopenB, skippedExpected);
  assert.equal(file.writes.length, 1);
  assert.equal(file.content, contentAfterSkip);

  // Explicit edit remains available after a skip.
  const editA = await flowA.edit();
  const editB = await flowB.edit();
  assert.ok(editA.view !== null);
  assert.ok(editB.view !== null);
  assert.match(
    renderNodes(editA.view.body),
    /chose not to set a context size/i,
  );
  assert.match(
    renderNodes(editB.view.body),
    /chose not to set a context size/i,
  );
  assert.equal(editB.freeSpaceLabel, "Free space not known");
  assert.equal(editB.estimate, true);
  assert.deepEqual(editB.scoreInput, { items: [] });
});

test("an unrelated model still prompts in both concurrently opened flows", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const answeredKey = { agent: "codex", model: "model-a" };
  const otherModelKey = { agent: "codex", model: "model-b" };

  const flowA = createContextPromptFlow(store);
  const flowB = createContextPromptFlow(store);

  // Answer model-a first via concurrent open.
  await flowA.open({
    key: answeredKey,
    report: unreported,
    personPresent: true,
  });
  await flowB.open({
    key: answeredKey,
    report: unreported,
    personPresent: true,
  });
  await flowA.handle({
    action: ["save-context-size"],
    agent: [answeredKey.agent],
    model: [answeredKey.model],
    tokens: ["32000"],
  });
  assert.equal(file.writes.length, 1);

  // Open both flows for an unrelated model on the same agent.
  const otherOpenA = await flowA.open({
    key: otherModelKey,
    report: unreported,
    personPresent: true,
  });
  const otherOpenB = await flowB.open({
    key: otherModelKey,
    report: unreported,
    personPresent: true,
  });
  const unaskedExpected = {
    saved: { state: "unasked" },
    chosen: null,
    basis: "unknown",
    estimate: true,
    freeSpaceLabel: "Free space not known",
    scoreInput: { items: [] },
    shouldPrompt: true,
    viewOpen: true,
  };
  assertMatchesChosenSource(otherOpenA, unaskedExpected);
  assertMatchesChosenSource(otherOpenB, unaskedExpected);

  // Answer model-b in flow B, dismiss flow A without submitting stale data.
  const otherAnsweredB = await flowB.handle({
    action: ["save-context-size"],
    agent: [otherModelKey.agent],
    model: [otherModelKey.model],
    tokens: ["96000"],
  });
  const otherSavedExpected = {
    saved: { state: "set", tokens: 96_000 },
    chosen: { tokens: 96_000, estimate: true },
    basis: "user-setting",
    estimate: true,
    freeSpaceLabel: "Free space: 96000 tokens (estimate)",
    scoreInput: { items: [], totalContext: 96_000 },
    shouldPrompt: false,
    viewOpen: false,
  };
  assertMatchesChosenSource(otherAnsweredB, otherSavedExpected);
  assert.equal(file.writes.length, 2);

  // Reopen both flows for model-b and verify model-a is still intact.
  const otherReopenA = await flowA.open({
    key: otherModelKey,
    report: unreported,
    personPresent: true,
  });
  const otherReopenB = await flowB.open({
    key: otherModelKey,
    report: unreported,
    personPresent: true,
  });
  assertMatchesChosenSource(otherReopenA, otherSavedExpected);
  assertMatchesChosenSource(otherReopenB, otherSavedExpected);

  const originalReopenA = await flowA.open({
    key: answeredKey,
    report: unreported,
    personPresent: true,
  });
  assertMatchesChosenSource(originalReopenA, {
    saved: { state: "set", tokens: 32_000 },
    chosen: { tokens: 32_000, estimate: true },
    basis: "user-setting",
    estimate: true,
    freeSpaceLabel: "Free space: 32000 tokens (estimate)",
    scoreInput: { items: [], totalContext: 32_000 },
    shouldPrompt: false,
    viewOpen: false,
  });
  assert.equal(file.writes.length, 2);
});

test("later fixture report supersedes manual and skipped choices without overwriting stored answers", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const manualKey = { agent: "codex", model: "model-manual" };
  const skippedKey = { agent: "codex", model: "model-skipped" };

  const flowA = createContextPromptFlow(store);
  const flowB = createContextPromptFlow(store);

  // Save a manual answer for model-manual.
  await flowA.open({ key: manualKey, report: unreported, personPresent: true });
  await flowB.open({ key: manualKey, report: unreported, personPresent: true });
  await flowA.handle({
    action: ["save-context-size"],
    agent: [manualKey.agent],
    model: [manualKey.model],
    tokens: ["32000"],
  });

  // Skip model-skipped.
  await flowA.open({
    key: skippedKey,
    report: unreported,
    personPresent: true,
  });
  await flowB.open({
    key: skippedKey,
    report: unreported,
    personPresent: true,
  });
  await flowB.handle({
    action: ["skip-context-size"],
    agent: [skippedKey.agent],
    model: [skippedKey.model],
  });
  const writesBeforeReports = file.writes.length;
  const contentBeforeReports = file.content;

  // Later real total-window report via fixture input only.
  const totalWindowReport = { totalWindow: 150_000, freeSpace: null };
  const manualTotalA = await flowA.open({
    key: manualKey,
    report: totalWindowReport,
    personPresent: true,
  });
  const manualTotalB = await flowB.open({
    key: manualKey,
    report: totalWindowReport,
    personPresent: true,
  });
  const manualTotalExpected = {
    saved: { state: "set", tokens: 32_000 },
    chosen: { tokens: 150_000, estimate: false },
    basis: "total-window",
    estimate: false,
    freeSpaceLabel: "Free space: 150000 tokens",
    scoreInput: { items: [], totalContext: 150_000 },
    shouldPrompt: false,
    viewOpen: false,
  };
  assertMatchesChosenSource(manualTotalA, manualTotalExpected);
  assertMatchesChosenSource(manualTotalB, manualTotalExpected);

  const skippedTotalA = await flowA.open({
    key: skippedKey,
    report: totalWindowReport,
    personPresent: true,
  });
  const skippedTotalExpected = {
    saved: { state: "skipped" },
    chosen: { tokens: 150_000, estimate: false },
    basis: "total-window",
    estimate: false,
    freeSpaceLabel: "Free space: 150000 tokens",
    scoreInput: { items: [], totalContext: 150_000 },
    shouldPrompt: false,
    viewOpen: false,
  };
  assertMatchesChosenSource(skippedTotalA, skippedTotalExpected);

  // Later mid-session free-space report via fixture input only.
  const freeSpaceReport = { totalWindow: 150_000, freeSpace: 112_000 };
  const manualFreeA = await flowA.open({
    key: manualKey,
    report: freeSpaceReport,
    personPresent: true,
    phase: "mid-session",
    previousContext: manualTotalA.context,
  });
  const manualFreeB = await flowB.open({
    key: manualKey,
    report: freeSpaceReport,
    personPresent: true,
    phase: "mid-session",
    previousContext: manualTotalB.context,
  });
  const manualFreeExpected = {
    saved: { state: "set", tokens: 32_000 },
    chosen: { tokens: 150_000, estimate: false },
    basis: "free-space",
    estimate: false,
    freeSpaceLabel: "Free space: 112000 tokens",
    scoreInput: { items: [], freeContext: 112_000 },
    shouldPrompt: false,
    viewOpen: false,
  };
  assertMatchesChosenSource(manualFreeA, manualFreeExpected);
  assertMatchesChosenSource(manualFreeB, manualFreeExpected);

  // Fixture reports never overwrite stored preferences.
  assert.equal(file.writes.length, writesBeforeReports);
  assert.equal(file.content, contentBeforeReports);
});
