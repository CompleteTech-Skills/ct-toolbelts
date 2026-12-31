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

const missingReport = { totalWindow: null, freeSpace: null };
const zeroFreeReport = { totalWindow: null, freeSpace: 0 };
const zeroTotalReport = { totalWindow: 0, freeSpace: null };
const primary = { agent: "agent-a", model: "model-1" };
const otherModel = { agent: "agent-a", model: "model-2" };

test("skips once per model, distinguishes missing from reported zero, never replaces zero with saved total, and isolates keys", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);

  // 1. Initial prompt for primary model; person skips.
  const firstFlow = createContextPromptFlow(store);
  const initial = await firstFlow.open({
    key: primary,
    report: missingReport,
    personPresent: true,
  });
  assert.equal(initial.shouldPrompt, true);
  assert.deepEqual(initial.saved, { state: "unasked" });
  assert.equal(initial.estimate, true);
  assert.equal(initial.freeSpaceLabel, "Free space not known");
  assert.ok(initial.view !== null);
  const initialHtml = renderNodes(initial.view.body);
  assert.match(initialHtml, /name="action" value="save-context-size"/);
  assert.match(initialHtml, /name="action" value="skip-context-size"/);
  assert.match(initialHtml, /name="agent" value="agent-a"/);
  assert.match(initialHtml, /name="model" value="model-1"/);

  const skipped = await firstFlow.handle({
    action: ["skip-context-size"],
    agent: [primary.agent],
    model: [primary.model],
  });
  assert.equal(skipped.problem, null);
  assert.deepEqual(skipped.saved, { state: "skipped" });
  assert.equal(skipped.chosen, null);
  assert.equal(skipped.userSetting, null);
  assert.equal(skipped.shouldPrompt, false);
  assert.equal(skipped.view, null);
  assert.equal(skipped.estimate, true);
  assert.equal(skipped.freeSpaceLabel, "Free space not known");
  assert.equal(file.writes.length, 1);

  // 2. Compare mid-session missing free space, zero with no residents, and zero with retained text.
  const missingMidFlow = createContextPromptFlow(store);
  const missingMid = await missingMidFlow.open({
    key: primary,
    report: missingReport,
    personPresent: true,
    phase: "mid-session",
    previousContext: {
      available: { tokens: null, basis: "unknown", estimate: true },
      items: [{ id: "skill-retained", kind: "skill", tokens: 12_000 }],
    },
    change: { type: "load", items: [] },
  });
  assert.deepEqual(missingMid.saved, { state: "skipped" });
  assert.equal(missingMid.shouldPrompt, false);
  assert.equal(missingMid.view, null);
  assert.equal(missingMid.estimate, true);
  assert.deepEqual(missingMid.context.available, {
    tokens: null,
    basis: "unknown",
    estimate: true,
  });
  assert.equal(missingMid.context.measurement, undefined);
  assert.equal(missingMid.scoreInput.freeContext, undefined);
  assert.equal(missingMid.scoreInput.totalContext, undefined);
  assert.equal(missingMid.freeSpaceLabel, "Free space not known");

  // Zero free space with no residents.
  const zeroNoResidents = await missingMidFlow.open({
    key: primary,
    report: zeroFreeReport,
    personPresent: true,
    phase: "mid-session",
    previousContext: {
      available: { tokens: null, basis: "unknown", estimate: true },
      items: [],
    },
    change: { type: "load", items: [] },
  });
  assert.deepEqual(zeroNoResidents.saved, { state: "skipped" });
  assert.equal(zeroNoResidents.shouldPrompt, false);
  assert.equal(zeroNoResidents.view, null);
  assert.equal(zeroNoResidents.estimate, false);
  assert.deepEqual(zeroNoResidents.context.available, {
    tokens: 0,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(zeroNoResidents.context.measurement, {
    freeSpace: 0,
    residentItems: [],
  });
  assert.equal(zeroNoResidents.scoreInput.freeContext, 0);
  assert.equal(zeroNoResidents.scoreInput.totalContext, undefined);
  assert.deepEqual(zeroNoResidents.scoreInput.items, []);
  assert.equal(zeroNoResidents.freeSpaceLabel, "Free space: 0 tokens");

  // Zero free space with retained text (unloaded without removedIds) and a non-resident tool.
  const zeroWithRetained = await missingMidFlow.open({
    key: primary,
    report: zeroFreeReport,
    personPresent: true,
    phase: "mid-session",
    previousContext: {
      available: { tokens: null, basis: "unknown", estimate: true },
      items: [
        { id: "skill-retained", kind: "skill", tokens: 12_000 },
        {
          id: "tool-deferred",
          kind: "tool",
          tokens: 8_000,
          definitionInContext: false,
        },
      ],
    },
    change: { type: "unload", ids: ["skill-retained"] },
  });
  assert.deepEqual(zeroWithRetained.saved, { state: "skipped" });
  assert.equal(zeroWithRetained.shouldPrompt, false);
  assert.equal(zeroWithRetained.view, null);
  assert.equal(zeroWithRetained.estimate, false);
  assert.deepEqual(zeroWithRetained.context.available, {
    tokens: 12_000,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(zeroWithRetained.context.measurement, {
    freeSpace: 0,
    residentItems: [{ id: "skill-retained", kind: "skill", tokens: 12_000 }],
  });
  assert.equal(zeroWithRetained.scoreInput.freeContext, 0);
  assert.equal(zeroWithRetained.scoreInput.totalContext, undefined);
  assert.deepEqual(zeroWithRetained.scoreInput.items, [
    {
      kind: "skill",
      tokens: 12_000,
      loaded: true,
      resident: true,
      residentTokens: 12_000,
    },
    {
      kind: "tool",
      tokens: 8_000,
      loaded: true,
      definitionInContext: false,
    },
  ]);
  assert.equal(zeroWithRetained.freeSpaceLabel, "Free space: 0 tokens");

  // Zero free space where unloaded item text was removed from active items
  // still reflects its resident contribution from the pre-change snapshot.
  const zeroWithRemovedAfterSnapshot = await missingMidFlow.open({
    key: primary,
    report: zeroFreeReport,
    personPresent: true,
    phase: "mid-session",
    previousContext: {
      available: { tokens: null, basis: "unknown", estimate: true },
      items: [{ id: "skill-retained", kind: "skill", tokens: 12_000 }],
    },
    change: {
      type: "unload",
      ids: ["skill-retained"],
      removedIds: ["skill-retained"],
    },
  });
  assert.deepEqual(zeroWithRemovedAfterSnapshot.context.available, {
    tokens: 12_000,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(zeroWithRemovedAfterSnapshot.context.measurement, {
    freeSpace: 0,
    residentItems: [{ id: "skill-retained", kind: "skill", tokens: 12_000 }],
  });
  assert.equal(zeroWithRemovedAfterSnapshot.scoreInput.freeContext, 0);
  assert.deepEqual(zeroWithRemovedAfterSnapshot.scoreInput.items, [
    {
      kind: "skill",
      tokens: 12_000,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 12_000,
    },
  ]);
  assert.equal(
    zeroWithRemovedAfterSnapshot.freeSpaceLabel,
    "Free space: 0 tokens",
  );

  // 3. Restore a missing report, then explicitly edit the saved answer to 64000.
  const restoreFlow = createContextPromptFlow(store);
  const restoredMissing = await restoreFlow.open({
    key: primary,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(restoredMissing.saved, { state: "skipped" });
  assert.equal(restoredMissing.shouldPrompt, false);
  assert.equal(restoredMissing.view, null);
  assert.equal(restoredMissing.estimate, true);
  assert.equal(restoredMissing.freeSpaceLabel, "Free space not known");

  const editView = await restoreFlow.edit();
  assert.ok(editView.view !== null);
  assert.match(
    renderNodes(editView.view.body),
    /chose not to set a context size/i,
  );

  const edited = await restoreFlow.handle({
    action: ["save-context-size"],
    agent: [primary.agent],
    model: [primary.model],
    tokens: ["64000"],
  });
  assert.equal(edited.problem, null);
  assert.deepEqual(edited.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(edited.chosen, { tokens: 64_000, estimate: true });
  assert.equal(edited.userSetting, 64_000);
  assert.equal(edited.shouldPrompt, false);
  assert.equal(edited.view, null);
  assert.equal(edited.estimate, true);
  assert.equal(edited.scoreInput.totalContext, 64_000);
  assert.equal(edited.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.equal(file.writes.length, 2);

  // 4. Verify reported zero is never replaced by the saved total simply because it is falsy.
  const zeroCheckFlow = createContextPromptFlow(store);
  const startZeroTotal = await zeroCheckFlow.open({
    key: primary,
    report: zeroTotalReport,
    personPresent: true,
  });
  assert.deepEqual(startZeroTotal.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(startZeroTotal.chosen, { tokens: 0, estimate: false });
  assert.equal(startZeroTotal.userSetting, 64_000);
  assert.equal(startZeroTotal.shouldPrompt, false);
  assert.equal(startZeroTotal.view, null);
  assert.equal(startZeroTotal.estimate, false);
  assert.deepEqual(startZeroTotal.context.available, {
    tokens: 0,
    basis: "total-window",
    estimate: false,
  });
  assert.equal(startZeroTotal.scoreInput.totalContext, 0);
  assert.equal(startZeroTotal.freeSpaceLabel, "Free space: 0 tokens");

  const midZeroNoResidents = await zeroCheckFlow.open({
    key: primary,
    report: zeroFreeReport,
    personPresent: true,
    phase: "mid-session",
    previousContext: {
      available: { tokens: 64_000, basis: "user-setting", estimate: true },
      items: [],
    },
    change: { type: "load", items: [] },
  });
  assert.deepEqual(midZeroNoResidents.saved, { state: "set", tokens: 64_000 });
  assert.equal(midZeroNoResidents.shouldPrompt, false);
  assert.equal(midZeroNoResidents.view, null);
  assert.equal(midZeroNoResidents.estimate, false);
  assert.deepEqual(midZeroNoResidents.context.available, {
    tokens: 0,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(midZeroNoResidents.context.measurement, {
    freeSpace: 0,
    residentItems: [],
  });
  assert.equal(midZeroNoResidents.scoreInput.freeContext, 0);
  assert.equal(midZeroNoResidents.scoreInput.totalContext, undefined);
  assert.equal(midZeroNoResidents.freeSpaceLabel, "Free space: 0 tokens");

  const midZeroWithTotalAndZeroFree = await zeroCheckFlow.open({
    key: primary,
    report: { totalWindow: 64_000, freeSpace: 0 },
    personPresent: true,
    phase: "mid-session",
    previousContext: {
      available: { tokens: 64_000, basis: "user-setting", estimate: true },
      items: [],
    },
    change: { type: "load", items: [] },
  });
  assert.equal(midZeroWithTotalAndZeroFree.estimate, false);
  assert.deepEqual(midZeroWithTotalAndZeroFree.context.available, {
    tokens: 0,
    basis: "free-space",
    estimate: false,
  });
  assert.equal(midZeroWithTotalAndZeroFree.scoreInput.freeContext, 0);
  assert.equal(midZeroWithTotalAndZeroFree.scoreInput.totalContext, undefined);
  assert.equal(
    midZeroWithTotalAndZeroFree.freeSpaceLabel,
    "Free space: 0 tokens",
  );

  const midZeroWithRetained = await zeroCheckFlow.open({
    key: primary,
    report: zeroFreeReport,
    personPresent: true,
    phase: "mid-session",
    previousContext: {
      available: { tokens: 64_000, basis: "user-setting", estimate: true },
      items: [{ id: "skill-retained", kind: "skill", tokens: 12_000 }],
    },
    change: { type: "load", items: [] },
  });
  assert.equal(midZeroWithRetained.estimate, false);
  assert.deepEqual(midZeroWithRetained.context.available, {
    tokens: 12_000,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(midZeroWithRetained.context.measurement, {
    freeSpace: 0,
    residentItems: [{ id: "skill-retained", kind: "skill", tokens: 12_000 }],
  });
  assert.equal(midZeroWithRetained.scoreInput.freeContext, 0);
  assert.equal(midZeroWithRetained.scoreInput.totalContext, undefined);
  assert.equal(midZeroWithRetained.freeSpaceLabel, "Free space: 0 tokens");

  // 5. Reopen under the same key with missing report: saved estimate returns.
  const reopenedSame = await createContextPromptFlow(store).open({
    key: primary,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(reopenedSame.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(reopenedSame.chosen, { tokens: 64_000, estimate: true });
  assert.equal(reopenedSame.shouldPrompt, false);
  assert.equal(reopenedSame.view, null);
  assert.equal(reopenedSame.estimate, true);
  assert.equal(reopenedSame.scoreInput.totalContext, 64_000);
  assert.equal(
    reopenedSame.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );

  // 6. Reopen under a different model on the same agent: saved key is isolated.
  const reopenedOther = await createContextPromptFlow(store).open({
    key: otherModel,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(reopenedOther.saved, { state: "unasked" });
  assert.equal(reopenedOther.chosen, null);
  assert.equal(reopenedOther.userSetting, null);
  assert.equal(reopenedOther.shouldPrompt, true);
  assert.ok(reopenedOther.view !== null);
  const otherHtml = renderNodes(reopenedOther.view.body);
  assert.match(otherHtml, /name="agent" value="agent-a"/);
  assert.match(otherHtml, /name="model" value="model-2"/);
  assert.equal(reopenedOther.estimate, true);
  assert.equal(reopenedOther.scoreInput.totalContext, undefined);
  assert.equal(reopenedOther.freeSpaceLabel, "Free space not known");

  // Different model with reported zero totalWindow does not prompt and uses exact 0.
  const otherZeroTotal = await createContextPromptFlow(store).open({
    key: otherModel,
    report: zeroTotalReport,
    personPresent: true,
  });
  assert.deepEqual(otherZeroTotal.saved, { state: "unasked" });
  assert.equal(otherZeroTotal.shouldPrompt, false);
  assert.equal(otherZeroTotal.view, null);
  assert.equal(otherZeroTotal.estimate, false);
  assert.equal(otherZeroTotal.scoreInput.totalContext, 0);
  assert.equal(otherZeroTotal.freeSpaceLabel, "Free space: 0 tokens");

  // Different model with reported zero freeSpace but missing totalWindow still prompts
  // because totalWindow is unknown, while reporting exact 0 free space.
  const otherZeroFree = await createContextPromptFlow(store).open({
    key: otherModel,
    report: zeroFreeReport,
    personPresent: true,
    phase: "mid-session",
    previousContext: {
      available: { tokens: null, basis: "unknown", estimate: true },
      items: [],
    },
    change: { type: "load", items: [] },
  });
  assert.deepEqual(otherZeroFree.saved, { state: "unasked" });
  assert.equal(otherZeroFree.shouldPrompt, true);
  assert.ok(otherZeroFree.view !== null);
  assert.equal(otherZeroFree.estimate, false);
  assert.equal(otherZeroFree.scoreInput.freeContext, 0);
  assert.equal(otherZeroFree.freeSpaceLabel, "Free space: 0 tokens");

  // Final store state preserves exact isolation.
  assert.deepEqual(await store.get(primary), { state: "set", tokens: 64_000 });
  assert.deepEqual(await store.get(otherModel), { state: "unasked" });
});

test("refuses unsolicited or mismatched submissions during a zero-free-space report with no side effects", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);

  const flow = createContextPromptFlow(store);
  await flow.open({
    key: primary,
    report: missingReport,
    personPresent: true,
  });
  await flow.handle({
    action: ["skip-context-size"],
    agent: [primary.agent],
    model: [primary.model],
  });
  assert.equal(file.writes.length, 1);

  const zeroState = await flow.open({
    key: primary,
    report: zeroFreeReport,
    personPresent: true,
    phase: "mid-session",
    previousContext: {
      available: { tokens: null, basis: "unknown", estimate: true },
      items: [],
    },
    change: { type: "load", items: [] },
  });
  assert.equal(zeroState.shouldPrompt, false);
  assert.equal(zeroState.freeSpaceLabel, "Free space: 0 tokens");

  // Unsolicited submission while prompt is closed is refused.
  const closedSubmit = await flow.handle({
    action: ["save-context-size"],
    agent: [primary.agent],
    model: [primary.model],
    tokens: ["48000"],
  });
  assert.match(closedSubmit.problem ?? "", /no context size prompt is open/i);
  assert.deepEqual(closedSubmit.saved, { state: "skipped" });
  assert.equal(closedSubmit.estimate, false);
  assert.equal(closedSubmit.scoreInput.freeContext, 0);
  assert.equal(closedSubmit.freeSpaceLabel, "Free space: 0 tokens");
  assert.equal(file.writes.length, 1);

  // Explicit edit rejecting mismatched model leaves both keys untouched.
  await flow.edit();
  const wrongModel = await flow.handle({
    action: ["save-context-size"],
    agent: [otherModel.agent],
    model: [otherModel.model],
    tokens: ["48000"],
  });
  assert.match(wrongModel.problem ?? "", /does not match/i);
  assert.deepEqual(wrongModel.key, primary);
  assert.deepEqual(wrongModel.saved, { state: "skipped" });
  assert.equal(wrongModel.estimate, false);
  assert.equal(wrongModel.freeSpaceLabel, "Free space: 0 tokens");
  assert.equal(file.writes.length, 1);

  // Valid edit saves under primary while keeping the active zero free space report exact.
  const saved = await flow.handle({
    action: ["save-context-size"],
    agent: [primary.agent],
    model: [primary.model],
    tokens: ["48000"],
  });
  assert.equal(saved.problem, null);
  assert.deepEqual(saved.saved, { state: "set", tokens: 48_000 });
  assert.equal(saved.estimate, false);
  assert.deepEqual(saved.context.available, {
    tokens: 0,
    basis: "free-space",
    estimate: false,
  });
  assert.equal(saved.scoreInput.freeContext, 0);
  assert.equal(saved.scoreInput.totalContext, undefined);
  assert.equal(saved.freeSpaceLabel, "Free space: 0 tokens");
  assert.equal(file.writes.length, 2);

  assert.deepEqual(await store.get(primary), { state: "set", tokens: 48_000 });
  assert.deepEqual(await store.get(otherModel), { state: "unasked" });
});
