import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  CANCEL_SKIPPED_EDIT_ACTION,
  CORRECT_CONTEXT_SIZE_ACTION,
  EDIT_SKIPPED_CONTEXT_SIZE_ACTION,
  SAVE_CONTEXT_SIZE_ACTION,
  UPDATE_SKIPPED_DRAFT_ACTION,
  createSkippedContextLateMeasurement,
} from "../packages/picker/src/skipped-context-late-measurement.ts";

function memoryFile(initial) {
  let content = initial;
  let writes = 0;
  let failWrites = false;
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    setFailWrites(value) {
      failWrites = value;
    },
    async read() {
      return content;
    },
    async replace(next) {
      if (failWrites) throw new Error("simulated write failure");
      content = next;
      writes += 1;
    },
  };
}

function seeded(entries) {
  const map = {};
  for (const [key, value] of entries) {
    map[JSON.stringify([key.agent, key.model])] = value;
  }
  return JSON.stringify(map);
}

test("isolates two models sharing the same label across different agents", async () => {
  const agentA = { agent: "agent-a", model: "shared-label" };
  const agentB = { agent: "agent-b", model: "shared-label" };
  const unasked = { agent: "agent-c", model: "other-model" };

  const file = memoryFile(
    seeded([
      [agentA, "skipped"],
      [agentB, "skipped"],
    ]),
  );
  const store = openContextSizes(file);
  const controller = createSkippedContextLateMeasurement({
    keys: [agentA, agentB, unasked],
    store,
  });

  const opened = await controller.open();
  assert.equal(opened.mode, "list");
  assert.equal(opened.entries.length, 2);
  assert.equal(opened.unansweredKeys.length, 1);
  assert.equal(opened.shouldPrompt, false);

  const editing = await controller.select(agentA);
  assert.equal(editing.mode, "editing");
  assert.deepEqual(editing.activeKey, agentA);
  assert.equal(editing.shouldPrompt, false);

  const drafted = controller.updateDraft("96k", agentA);
  assert.deepEqual(drafted.draft, { key: agentA, text: "96k" });
  assert.equal(drafted.problem, null);

  // Refuses draft update aimed at the other agent sharing the same model label.
  const wrongDraft = controller.updateDraft("128k", agentB);
  assert.match(wrongDraft.problem ?? "", /does not match/i);
  assert.deepEqual(wrongDraft.draft, { key: agentA, text: "96k" });
  assert.equal(file.writes, 0);

  // A report arriving for agentB with the same model label leaves agentA untouched.
  const afterOtherReport = await controller.receiveReport({
    key: agentB,
    report: { totalWindow: 200_000, freeSpace: 150_000 },
    phase: "mid-session",
    label: "agent-b late report",
  });
  assert.deepEqual(afterOtherReport.activeKey, agentA);
  assert.deepEqual(afterOtherReport.draft, { key: agentA, text: "96k" });
  assert.deepEqual(afterOtherReport.currentReport, {
    totalWindow: null,
    freeSpace: null,
  });
  assert.equal(afterOtherReport.lateReportReview?.reportStatus, "absent");
  assert.equal(afterOtherReport.activeSource?.ignoredObservations, 1);
  assert.equal(afterOtherReport.activeSource?.summary.totalMatching, 0);
  assert.equal(file.writes, 0);

  // Refuses saving with the other agent's identity.
  const wrongSave = await controller.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: [agentB.agent],
    model: [agentB.model],
    tokens: ["96000"],
  });
  assert.match(wrongSave.problem ?? "", /does not match/i);
  assert.equal(file.writes, 0);
  assert.deepEqual(await store.get(agentA), { state: "skipped" });
  assert.deepEqual(await store.get(agentB), { state: "skipped" });
});

test("keeps draft and explains active source when a report arrives mid-edit", async () => {
  const key = { agent: "codex", model: "model-one" };
  const file = memoryFile(seeded([[key, "skipped"]]));
  const store = openContextSizes(file);
  const controller = createSkippedContextLateMeasurement({
    keys: [key],
    store,
  });

  await controller.open();
  await controller.select(key);
  const drafted = controller.updateDraft("150,");
  assert.equal(drafted.draft?.text, "150,");

  const midEdit = await controller.receiveReport({
    key,
    report: { totalWindow: 128_000, freeSpace: null },
    phase: "mid-session",
    label: "Late window report",
    timestamp: "2027-01-01T14:00:00Z",
  });

  assert.equal(midEdit.mode, "editing");
  assert.deepEqual(midEdit.draft, { key, text: "150," });
  assert.equal(midEdit.lateReportReview?.reportStatus, "arrived");
  assert.equal(midEdit.lateReportReview?.draftStatus, "incomplete");
  assert.equal(midEdit.estimate, true);
  assert.equal(midEdit.freeSpaceLabel, "Free space: 128000 tokens (estimate)");
  assert.match(
    midEdit.activeSourceSummary,
    /Reported total window \(128000 tokens\) currently drives codex \/ model-one/,
  );
  assert.match(midEdit.activeSourceSummary, /\(estimate\)/);
  assert.equal(midEdit.activeSource?.observations.length, 1);
  assert.equal(
    midEdit.activeSource?.observations[0].saved.status,
    "superseded",
  );
  assert.equal(
    midEdit.activeSource?.observations[0].saved.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );
  assert.equal(midEdit.shouldPrompt, false);
  assert.equal(file.writes, 0);

  const html = renderNodes(midEdit.view.body);
  assert.match(html, /Draft bound to codex \/ model-one: 150,/);
  assert.match(html, /arrived for codex \/ model-one/);
  assert.match(html, /Free space: 128000 tokens \(estimate\)/);
  assert.match(
    midEdit.view.announcement ?? "",
    /arrived for codex \/ model-one/,
  );
});

test("handles loss of the report mid-edit and keeps free space clearly labelled", async () => {
  const key = { agent: "claude", model: "model-two" };
  const file = memoryFile(seeded([[key, "skipped"]]));
  const store = openContextSizes(file);
  const controller = createSkippedContextLateMeasurement({
    keys: [key],
    store,
  });

  await controller.open();
  await controller.select(key);
  controller.updateDraft("64000");

  await controller.receiveReport({
    key,
    report: { totalWindow: 200_000, freeSpace: null },
    phase: "mid-session",
    label: "Window arrived",
  });

  const lost = await controller.receiveReport({
    key,
    report: { totalWindow: null, freeSpace: null },
    phase: "mid-session",
    label: "Window lost",
  });

  assert.equal(lost.mode, "editing");
  assert.deepEqual(lost.draft, { key, text: "64000" });
  assert.equal(lost.lateReportReview?.reportStatus, "disappeared");
  assert.deepEqual(lost.previousReport, {
    totalWindow: 200_000,
    freeSpace: null,
  });
  assert.deepEqual(lost.currentReport, {
    totalWindow: null,
    freeSpace: null,
  });
  assert.equal(lost.estimate, true);
  assert.equal(lost.freeSpaceLabel, "Free space not known");
  assert.match(
    lost.activeSourceSummary,
    /No value currently drives estimates for claude \/ model-two/,
  );
  assert.equal(lost.activeSource?.observations.length, 2);
  assert.equal(lost.activeSource?.observations[0].saved.status, "superseded");
  assert.equal(lost.activeSource?.observations[1].saved.status, "insufficient");
  assert.equal(lost.activeSource?.observations[1].proposed?.status, "active");
  assert.equal(
    lost.activeSource?.observations[1].proposed?.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.equal(lost.shouldPrompt, false);
  assert.equal(file.writes, 0);
});

test("cancelling discards draft and returns to skipped list without a fresh automatic prompt", async () => {
  const key = { agent: "codex", model: "shared-label" };
  const other = { agent: "claude", model: "shared-label" };
  const file = memoryFile(
    seeded([
      [key, "skipped"],
      [other, "skipped"],
    ]),
  );
  const store = openContextSizes(file);
  const controller = createSkippedContextLateMeasurement({
    keys: [key, other],
    store,
  });

  await controller.open();
  await controller.select(key);
  controller.updateDraft("99999");

  const cancelled = await controller.cancel();
  assert.equal(cancelled.mode, "list");
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.draft, null);
  assert.equal(cancelled.shouldPrompt, false);
  assert.equal(cancelled.entries.length, 2);
  assert.equal(cancelled.estimate, true);
  assert.equal(cancelled.freeSpaceLabel, "Free space not known");
  assert.match(
    cancelled.notice ?? "",
    /Cancelled editing codex \/ shared-label/,
  );
  assert.match(cancelled.notice ?? "", /no new prompt/i);
  assert.equal(file.writes, 0);
  assert.deepEqual(await store.get(key), { state: "skipped" });

  // Also test cancel through form action.
  await controller.handle({
    action: [EDIT_SKIPPED_CONTEXT_SIZE_ACTION],
    agent: [key.agent],
    model: [key.model],
  });
  await controller.handle({
    action: [UPDATE_SKIPPED_DRAFT_ACTION],
    agent: [key.agent],
    model: [key.model],
    tokens: ["55000"],
  });
  const viaAction = await controller.handle({
    action: [CANCEL_SKIPPED_EDIT_ACTION],
    agent: [key.agent],
    model: [key.model],
  });
  assert.equal(viaAction.mode, "list");
  assert.equal(viaAction.cancelled, true);
  assert.equal(viaAction.shouldPrompt, false);
  assert.equal(file.writes, 0);
});

test("supports later manual correction and keeps every estimated free space value labelled", async () => {
  const agentA = { agent: "agent-a", model: "shared-label" };
  const agentB = { agent: "agent-b", model: "shared-label" };
  const file = memoryFile(
    seeded([
      [agentA, "skipped"],
      [agentB, "skipped"],
    ]),
  );
  const store = openContextSizes(file);
  const controller = createSkippedContextLateMeasurement({
    keys: [agentA, agentB],
    store,
    initialReports: [
      {
        key: agentA,
        report: { totalWindow: null, freeSpace: null },
        phase: "mid-session",
        label: "Initial absent report",
      },
    ],
  });

  await controller.open();
  await controller.select(agentA);
  controller.updateDraft("48000");
  await controller.cancel();

  // Invalid correction is refused with no writes.
  const bad = await controller.correct(agentA, "100");
  assert.ok(bad.problem !== null);
  assert.equal(file.writes, 0);

  // Unknown pair correction is refused with no writes.
  const unknown = await controller.correct(
    { agent: "unknown", model: "shared-label" },
    64_000,
  );
  assert.match(unknown.problem ?? "", /not in the known list/i);
  assert.equal(file.writes, 0);

  // First manual correction for agentA removes it from skipped list; agentB stays skipped.
  const corrected = await controller.correct(agentA, 64_000);
  assert.equal(corrected.mode, "list");
  assert.equal(corrected.entries.length, 1);
  assert.deepEqual(corrected.entries[0].key, agentB);
  assert.equal(corrected.estimate, true);
  assert.equal(corrected.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.match(
    corrected.activeSourceSummary,
    /Saved manual answer \(64000 tokens, estimate\) currently drives agent-a \/ shared-label/,
  );
  assert.equal(corrected.shouldPrompt, false);
  assert.deepEqual(await store.get(agentA), { state: "set", tokens: 64_000 });
  assert.deepEqual(await store.get(agentB), { state: "skipped" });

  // Later second correction updates the same exact pair via form action.
  const updated = await controller.handle({
    action: [CORRECT_CONTEXT_SIZE_ACTION],
    agent: [agentA.agent],
    model: [agentA.model],
    tokens: ["128000"],
  });
  assert.equal(updated.estimate, true);
  assert.equal(updated.freeSpaceLabel, "Free space: 128000 tokens (estimate)");
  assert.match(
    updated.activeSourceSummary,
    /Saved manual answer \(128000 tokens, estimate\) currently drives agent-a \/ shared-label/,
  );
  assert.equal(updated.shouldPrompt, false);
  assert.deepEqual(await store.get(agentA), { state: "set", tokens: 128_000 });
  assert.deepEqual(await store.get(agentB), { state: "skipped" });

  // Verify every observation using the saved answer stays labelled as estimate.
  assert.equal(updated.activeSource?.observations.length, 1);
  assert.equal(updated.activeSource?.observations[0].saved.estimate, true);
  assert.equal(
    updated.activeSource?.observations[0].saved.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );

  const html = renderNodes(updated.view.body);
  assert.match(html, /Free space: 128000 tokens \(estimate\)/);
});

test("distinguishes directly reported free space from estimates and refuses stale saves", async () => {
  const key = { agent: "gemini", model: "model-three" };
  const file = memoryFile(seeded([[key, "skipped"]]));
  const store = openContextSizes(file);
  const controller = createSkippedContextLateMeasurement({
    keys: [key],
    store,
  });

  await controller.open();
  await controller.select(key);

  const reported = await controller.receiveReport({
    key,
    report: { totalWindow: 200_000, freeSpace: 90_000 },
    phase: "mid-session",
    label: "Direct free space",
  });
  assert.equal(reported.estimate, false);
  assert.equal(reported.freeSpaceLabel, "Free space: 90000 tokens");
  assert.match(
    reported.activeSourceSummary,
    /Reported free space \(90000 tokens\) currently drives gemini \/ model-three/,
  );

  // External change while editing causes conditional save to refuse overwriting.
  await store.set(key, 100_000);
  const staleSave = await controller.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: [key.agent],
    model: [key.model],
    tokens: ["50000"],
  });
  assert.equal(staleSave.mode, "complete");
  assert.match(staleSave.problem ?? "", /changed elsewhere/i);
  assert.deepEqual(await store.get(key), { state: "set", tokens: 100_000 });
  assert.equal(staleSave.shouldPrompt, false);
});

test("handles store write failure without crashing or losing skipped state", async () => {
  const key = { agent: "codex", model: "model-fail" };
  const file = memoryFile(seeded([[key, "skipped"]]));
  const store = openContextSizes(file);
  const controller = createSkippedContextLateMeasurement({
    keys: [key],
    store,
  });

  await controller.open();
  file.setFailWrites(true);

  const failed = await controller.correct(key, 64_000);
  assert.match(failed.problem ?? "", /Could not save context size/i);
  assert.equal(failed.mode, "list");
  assert.equal(failed.entries.length, 1);
  assert.deepEqual(await store.get(key), { state: "skipped" });
  assert.equal(failed.shouldPrompt, false);
});
