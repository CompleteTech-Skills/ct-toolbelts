import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile() {
  let content;
  let writes = 0;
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
    async replace(next) {
      content = next;
      writes += 1;
    },
  };
}

function saveValues(key, tokens) {
  return {
    action: ["save-context-size"],
    agent: [key.agent],
    model: [key.model],
    tokens: [String(tokens)],
  };
}

function skipValues(key) {
  return {
    action: ["skip-context-size"],
    agent: [key.agent],
    model: [key.model],
  };
}

const key = { agent: "synthetic-agent", model: "synthetic-model" };
const missingReport = { totalWindow: null, freeSpace: null };
const realReport = { totalWindow: 96_000, freeSpace: null };

async function runAbsentPeriod(file) {
  const store = openContextSizes(file);

  const initialFlow = createContextPromptFlow(store);
  const initial = await initialFlow.open({
    key,
    report: missingReport,
    personPresent: false,
  });
  assert.deepEqual(initial.saved, { state: "unasked" });
  assert.equal(initial.chosen, null);
  assert.equal(initial.userSetting, null);
  assert.equal(initial.shouldPrompt, false);
  assert.equal(initial.view, null);
  assert.equal(initial.estimate, true);
  assert.equal(initial.freeSpaceLabel, "Free space not known");
  assert.deepEqual(initial.scoreInput, { items: [] });

  // Submitting while nobody is present is refused with no stored side effects.
  const refusedSave = await initialFlow.handle(saveValues(key, 64_000));
  assert.match(refusedSave.problem ?? "", /no context size prompt is open/i);
  assert.deepEqual(refusedSave.saved, { state: "unasked" });
  assert.equal(refusedSave.view, null);
  assert.equal(file.writes, 0);
  assert.equal(file.content, undefined);

  const refusedSkip = await initialFlow.handle(skipValues(key));
  assert.match(refusedSkip.problem ?? "", /no context size prompt is open/i);
  assert.deepEqual(refusedSkip.saved, { state: "unasked" });
  assert.equal(refusedSkip.view, null);
  assert.equal(file.writes, 0);
  assert.equal(file.content, undefined);

  // Reopen across several simulated item changes while size remains unknown and absent.
  const afterLoadFlow = createContextPromptFlow(openContextSizes(file));
  const afterLoad = await afterLoadFlow.open({
    key,
    report: missingReport,
    personPresent: false,
    phase: "mid-session",
    previousContext: initial.context,
    change: {
      type: "load",
      items: [{ id: "skill-1", kind: "skill", tokens: 6_000 }],
    },
  });
  assert.deepEqual(afterLoad.saved, { state: "unasked" });
  assert.equal(afterLoad.shouldPrompt, false);
  assert.equal(afterLoad.view, null);
  assert.equal(afterLoad.estimate, true);
  assert.equal(afterLoad.freeSpaceLabel, "Free space not known");
  assert.equal(afterLoad.scoreInput.items.length, 1);
  assert.equal(afterLoad.scoreInput.items[0].tokens, 6_000);
  assert.equal(afterLoad.scoreInput.totalContext, undefined);

  const afterExpandFlow = createContextPromptFlow(openContextSizes(file));
  const afterExpand = await afterExpandFlow.open({
    key,
    report: missingReport,
    personPresent: false,
    phase: "mid-session",
    previousContext: afterLoad.context,
    change: {
      type: "expand",
      items: [{ id: "skill-1", kind: "skill", tokens: 10_000 }],
    },
  });
  assert.deepEqual(afterExpand.saved, { state: "unasked" });
  assert.equal(afterExpand.shouldPrompt, false);
  assert.equal(afterExpand.view, null);
  assert.equal(afterExpand.estimate, true);
  assert.equal(afterExpand.freeSpaceLabel, "Free space not known");
  assert.equal(afterExpand.scoreInput.items[0].tokens, 10_000);

  const afterToolLoadFlow = createContextPromptFlow(openContextSizes(file));
  const afterToolLoad = await afterToolLoadFlow.open({
    key,
    report: missingReport,
    personPresent: false,
    phase: "mid-session",
    previousContext: afterExpand.context,
    change: {
      type: "load",
      items: [
        {
          id: "tool-1",
          kind: "tool",
          tokens: 4_000,
          definitionInContext: false,
        },
      ],
    },
  });
  assert.deepEqual(afterToolLoad.saved, { state: "unasked" });
  assert.equal(afterToolLoad.shouldPrompt, false);
  assert.equal(afterToolLoad.view, null);
  assert.equal(afterToolLoad.estimate, true);
  assert.equal(afterToolLoad.freeSpaceLabel, "Free space not known");
  assert.equal(afterToolLoad.scoreInput.items.length, 2);

  const afterUnloadFlow = createContextPromptFlow(openContextSizes(file));
  const afterUnload = await afterUnloadFlow.open({
    key,
    report: missingReport,
    personPresent: false,
    phase: "mid-session",
    previousContext: afterToolLoad.context,
    change: {
      type: "unload",
      ids: ["skill-1"],
      removedIds: ["skill-1"],
    },
  });
  assert.deepEqual(afterUnload.saved, { state: "unasked" });
  assert.equal(afterUnload.shouldPrompt, false);
  assert.equal(afterUnload.view, null);
  assert.equal(afterUnload.estimate, true);
  assert.equal(afterUnload.freeSpaceLabel, "Free space not known");
  assert.equal(afterUnload.scoreInput.items.length, 1);

  assert.equal(file.writes, 0);
  assert.equal(file.content, undefined);
  assert.deepEqual(await store.get(key), { state: "unasked" });

  return { store, lastContext: afterUnload.context };
}

test("unanswered question stays unasked when absent; only explicit skip records a skip and manual editing preserves estimate labels", async () => {
  // Branch A: a real size arrives before the person returns.
  const branchAFile = memoryFile();
  const branchA = await runAbsentPeriod(branchAFile);

  const branchAReportedFlow = createContextPromptFlow(
    openContextSizes(branchAFile),
  );
  const branchAReported = await branchAReportedFlow.open({
    key,
    report: realReport,
    personPresent: false,
  });
  assert.deepEqual(branchAReported.saved, { state: "unasked" });
  assert.deepEqual(branchAReported.chosen, {
    tokens: 96_000,
    estimate: false,
  });
  assert.equal(branchAReported.userSetting, null);
  assert.equal(branchAReported.shouldPrompt, false);
  assert.equal(branchAReported.view, null);
  assert.equal(branchAReported.estimate, true);
  assert.equal(
    branchAReported.freeSpaceLabel,
    "Free space: 96000 tokens (estimate)",
  );
  assert.deepEqual(branchAReported.scoreInput, {
    items: [],
    totalContext: 96_000,
  });
  assert.equal(branchAFile.writes, 0);

  // Person returns while the real size is still reported: no prompt, no skip recorded.
  const branchAReturnedFlow = createContextPromptFlow(
    openContextSizes(branchAFile),
  );
  const branchAReturned = await branchAReturnedFlow.open({
    key,
    report: realReport,
    personPresent: true,
  });
  assert.deepEqual(branchAReturned.saved, { state: "unasked" });
  assert.equal(branchAReturned.shouldPrompt, false);
  assert.equal(branchAReturned.view, null);
  assert.equal(branchAReturned.estimate, true);
  assert.equal(
    branchAReturned.freeSpaceLabel,
    "Free space: 96000 tokens (estimate)",
  );
  assert.equal(branchAFile.writes, 0);
  assert.equal(branchAFile.content, undefined);

  // Branch B: the person returns while size remains unknown, then explicitly skips.
  const branchBFile = memoryFile();
  const branchB = await runAbsentPeriod(branchBFile);

  const branchBPromptFlow = createContextPromptFlow(branchB.store);
  const branchBPrompt = await branchBPromptFlow.open({
    key,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(branchBPrompt.saved, { state: "unasked" });
  assert.equal(branchBPrompt.shouldPrompt, true);
  assert.ok(branchBPrompt.view !== null);
  assert.equal(branchBPrompt.estimate, true);
  assert.equal(branchBPrompt.freeSpaceLabel, "Free space not known");
  const promptHtml = renderNodes(branchBPrompt.view.body);
  assert.match(promptHtml, /name="action" value="skip-context-size"/);
  assert.match(promptHtml, /name="action" value="save-context-size"/);
  assert.match(promptHtml, /name="agent" value="synthetic-agent"/);
  assert.match(promptHtml, /name="model" value="synthetic-model"/);

  const branchBSkipped = await branchBPromptFlow.handle(skipValues(key));
  assert.equal(branchBSkipped.problem, null);
  assert.deepEqual(branchBSkipped.saved, { state: "skipped" });
  assert.equal(branchBSkipped.shouldPrompt, false);
  assert.equal(branchBSkipped.view, null);
  assert.equal(branchBSkipped.estimate, true);
  assert.equal(branchBSkipped.freeSpaceLabel, "Free space not known");
  assert.equal(branchBFile.writes, 1);

  const branchBReopenedFlow = createContextPromptFlow(branchB.store);
  const branchBReopened = await branchBReopenedFlow.open({
    key,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(branchBReopened.saved, { state: "skipped" });
  assert.equal(branchBReopened.shouldPrompt, false);
  assert.equal(branchBReopened.view, null);
  assert.equal(branchBReopened.estimate, true);
  assert.equal(branchBReopened.freeSpaceLabel, "Free space not known");
  assert.equal(branchBFile.writes, 1);

  // Confirm only Branch B recorded a skip.
  assert.deepEqual(await branchA.store.get(key), { state: "unasked" });
  assert.deepEqual(await branchB.store.get(key), { state: "skipped" });
  assert.equal(branchAFile.writes, 0);
  assert.equal(branchBFile.writes, 1);

  // In Branch A, a later missing report still prompts because nothing was skipped.
  const branchAMissingAgain = await createContextPromptFlow(
    openContextSizes(branchAFile),
  ).open({
    key,
    report: missingReport,
    personPresent: true,
  });
  assert.deepEqual(branchAMissingAgain.saved, { state: "unasked" });
  assert.equal(branchAMissingAgain.shouldPrompt, true);
  assert.ok(branchAMissingAgain.view !== null);

  // Manual editing still works in Branch A and labels free space as an estimate.
  const branchAEditFlow = createContextPromptFlow(
    openContextSizes(branchAFile),
  );
  const branchAEditing = await branchAEditFlow.edit({
    key,
    report: missingReport,
    personPresent: true,
  });
  assert.ok(branchAEditing.view !== null);
  const branchASaved = await branchAEditFlow.handle(saveValues(key, 64_000));
  assert.equal(branchASaved.problem, null);
  assert.deepEqual(branchASaved.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(branchASaved.chosen, { tokens: 64_000, estimate: true });
  assert.equal(branchASaved.estimate, true);
  assert.equal(
    branchASaved.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.deepEqual(branchASaved.scoreInput, {
    items: [],
    totalContext: 64_000,
  });
  assert.equal(branchAFile.writes, 1);

  // Manual editing still works in Branch B after skipping and labels free space as an estimate.
  const branchBEditing = await branchBReopenedFlow.edit();
  assert.ok(branchBEditing.view !== null);
  assert.match(
    renderNodes(branchBEditing.view.body),
    /chose not to set a context size/i,
  );
  const branchBSaved = await branchBReopenedFlow.handle(
    saveValues(key, 64_000),
  );
  assert.equal(branchBSaved.problem, null);
  assert.deepEqual(branchBSaved.saved, { state: "set", tokens: 64_000 });
  assert.deepEqual(branchBSaved.chosen, { tokens: 64_000, estimate: true });
  assert.equal(branchBSaved.estimate, true);
  assert.equal(
    branchBSaved.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.deepEqual(branchBSaved.scoreInput, {
    items: [],
    totalContext: 64_000,
  });
  assert.equal(branchBFile.writes, 2);

  // Mid-session load after manual edit keeps the estimate label and deducts counted tokens.
  const branchBMid = await createContextPromptFlow(branchB.store).open({
    key,
    report: missingReport,
    personPresent: true,
    phase: "mid-session",
    previousContext: branchBSaved.context,
    change: {
      type: "load",
      items: [{ id: "skill-2", kind: "skill", tokens: 12_000 }],
    },
  });
  assert.deepEqual(branchBMid.saved, { state: "set", tokens: 64_000 });
  assert.equal(branchBMid.estimate, true);
  assert.equal(
    branchBMid.freeSpaceLabel,
    "Free space: 52000 tokens (estimate)",
  );
  assert.equal(branchBMid.scoreInput.totalContext, 64_000);
});
