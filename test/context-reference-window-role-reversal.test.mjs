import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseContextSize,
  freeSpaceText,
  openContextSizes,
  shouldAskContextSize,
} from "../packages/core/src/context-size-setting.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { explainContextAnswerCrossModelImpact } from "../packages/picker/src/context-answer-cross-model-impact.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function createMemorySettingsFile() {
  let content;
  let reads = 0;
  let writes = 0;

  return {
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    openHandle() {
      return {
        async read() {
          reads += 1;
          return content;
        },
        async replace(next) {
          content = next;
          writes += 1;
        },
      };
    },
  };
}

function directScore(totalContext, items) {
  return calculateLoadScore({
    totalContext,
    items: items.map((item) => ({ ...item, loaded: true })),
  });
}

function savedWindowOrNull(answer) {
  return answer.state === "set" ? answer.tokens : null;
}

const sampleItems = [
  { kind: "skill", tokens: 6_000 },
  { kind: "tool", tokens: 3_800 },
];

test("exchanging current and reference roles keeps transient reports, edits, and estimates isolated", async () => {
  const file = createMemorySettingsFile();
  const modelA = { agent: "codex", model: "model-alpha" };
  const modelB = { agent: "claude-code", model: "model-beta" };

  const savedA = 100_000;
  const reportedA = 128_000;
  const savedBInitial = 80_000;
  const savedBEdited = 40_000;

  // Persist distinct synthetic answers for both models.
  const seedStore = openContextSizes(file.openHandle());
  await seedStore.set(modelA, savedA);
  await seedStore.set(modelB, savedBInitial);
  assert.equal(file.writes, 2);

  // Session 1: modelA is current with a transient reported window; modelB is reference.
  const session1 = openContextSizes(file.openHandle());
  const s1A = await session1.get(modelA);
  const s1B = await session1.get(modelB);
  assert.deepEqual(s1A, { state: "set", tokens: savedA });
  assert.deepEqual(s1B, { state: "set", tokens: savedBInitial });
  assert.equal(shouldAskContextSize(reportedA, s1A, true), false);
  assert.equal(shouldAskContextSize(null, s1B, true), false);
  assert.deepEqual(chooseContextSize(reportedA, s1A), {
    tokens: reportedA,
    estimate: false,
  });
  assert.equal(freeSpaceText(reportedA, false), "Free space: 128000 tokens");
  assert.deepEqual(chooseContextSize(null, s1B), {
    tokens: savedBInitial,
    estimate: true,
  });
  assert.equal(
    freeSpaceText(savedBInitial, true),
    "Free space: 80000 tokens (estimate)",
  );

  const preview1 = explainContextAnswerCrossModelImpact({
    current: {
      key: modelA,
      savedWindow: s1A.tokens,
      reportedWindow: reportedA,
    },
    reference: {
      key: modelB,
      savedWindow: savedWindowOrNull(s1B),
    },
    items: sampleItems,
  });

  assert.equal(preview1.available, true);
  assert.equal(preview1.activeSavedWindow, savedA);
  assert.equal(preview1.current.window, reportedA);
  assert.equal(preview1.current.windowSource, "agent-reported");
  assert.equal(preview1.current.estimate, true);
  assert.deepEqual(preview1.current.score, directScore(reportedA, sampleItems));
  assert.equal(preview1.reference?.window, savedBInitial);
  assert.equal(preview1.reference?.windowSource, "saved-answer");
  assert.equal(preview1.reference?.estimate, true);
  assert.deepEqual(
    preview1.reference?.score,
    directScore(savedBInitial, sampleItems),
  );
  assert.equal(preview1.current.level, "good");
  assert.equal(preview1.reference?.level, "warning");
  assert.match(preview1.details[0], /agent reported; takes precedence/);
  assert.match(preview1.details[1], /saved answer, estimate/);
  assert.match(preview1.details.at(-1), /remains 100000 tokens.*model-alpha/);
  assert.match(renderNodes(preview1.nodes), /agent reported; takes precedence/);
  assert.match(renderNodes(preview1.nodes), /saved answer, estimate/);
  assert.equal(file.writes, 2);

  // Session 2: switch to modelB with no report; modelA's transient report must not appear.
  const session2 = openContextSizes(file.openHandle());
  const s2B = await session2.get(modelB);
  const s2A = await session2.get(modelA);
  assert.deepEqual(s2A, { state: "set", tokens: savedA });
  assert.deepEqual(s2B, { state: "set", tokens: savedBInitial });
  assert.equal(shouldAskContextSize(null, s2B, true), false);
  assert.equal(shouldAskContextSize(null, s2A, true), false);

  const preview2BeforeEdit = explainContextAnswerCrossModelImpact({
    current: {
      key: modelB,
      savedWindow: s2B.tokens,
      reportedWindow: null,
    },
    reference: {
      key: modelA,
      savedWindow: savedWindowOrNull(s2A),
    },
    items: sampleItems,
  });

  assert.equal(preview2BeforeEdit.available, true);
  assert.equal(preview2BeforeEdit.current.window, savedBInitial);
  assert.equal(preview2BeforeEdit.current.windowSource, "saved-answer");
  assert.equal(preview2BeforeEdit.current.estimate, true);
  assert.deepEqual(
    preview2BeforeEdit.current.score,
    directScore(savedBInitial, sampleItems),
  );
  assert.equal(preview2BeforeEdit.reference?.window, savedA);
  assert.equal(preview2BeforeEdit.reference?.windowSource, "saved-answer");
  assert.equal(preview2BeforeEdit.reference?.estimate, true);
  assert.deepEqual(
    preview2BeforeEdit.reference?.score,
    directScore(savedA, sampleItems),
  );
  assert.doesNotMatch(renderNodes(preview2BeforeEdit.nodes), /128000/);
  assert.equal(file.writes, 2);

  // Edit only modelB's saved answer.
  await session2.set(modelB, savedBEdited);
  assert.equal(file.writes, 3);

  const s2BAfterEdit = await session2.get(modelB);
  const s2AAfterEdit = await session2.get(modelA);
  assert.deepEqual(s2BAfterEdit, { state: "set", tokens: savedBEdited });
  assert.deepEqual(s2AAfterEdit, { state: "set", tokens: savedA });
  assert.equal(shouldAskContextSize(null, s2BAfterEdit, true), false);

  const preview2AfterEdit = explainContextAnswerCrossModelImpact({
    current: {
      key: modelB,
      savedWindow: s2BAfterEdit.tokens,
    },
    reference: {
      key: modelA,
      savedWindow: savedWindowOrNull(s2AAfterEdit),
    },
    items: sampleItems,
  });

  assert.equal(preview2AfterEdit.current.window, savedBEdited);
  assert.equal(preview2AfterEdit.current.windowSource, "saved-answer");
  assert.equal(preview2AfterEdit.current.estimate, true);
  assert.deepEqual(
    preview2AfterEdit.current.score,
    directScore(savedBEdited, sampleItems),
  );
  assert.equal(preview2AfterEdit.reference?.window, savedA);
  assert.equal(preview2AfterEdit.reference?.windowSource, "saved-answer");
  assert.equal(preview2AfterEdit.reference?.estimate, true);
  assert.deepEqual(
    preview2AfterEdit.reference?.score,
    directScore(savedA, sampleItems),
  );
  assert.equal(preview2AfterEdit.current.level, "slow-down");
  assert.equal(preview2AfterEdit.reference?.level, "warning");
  assert.match(preview2AfterEdit.levelChange, /Slow down.*Warning/);
  assert.match(renderNodes(preview2AfterEdit.nodes), /saved answer, estimate/);
  assert.equal(file.writes, 3);

  // Session 3: switch back to modelA with no report; reference reflects only modelB's edit.
  const session3 = openContextSizes(file.openHandle());
  const s3A = await session3.get(modelA);
  const s3B = await session3.get(modelB);
  assert.deepEqual(s3A, { state: "set", tokens: savedA });
  assert.deepEqual(s3B, { state: "set", tokens: savedBEdited });
  assert.equal(shouldAskContextSize(null, s3A, true), false);
  assert.equal(shouldAskContextSize(null, s3B, true), false);
  assert.deepEqual(chooseContextSize(null, s3A), {
    tokens: savedA,
    estimate: true,
  });
  assert.equal(
    freeSpaceText(savedA, true),
    "Free space: 100000 tokens (estimate)",
  );

  const preview3 = explainContextAnswerCrossModelImpact({
    current: {
      key: modelA,
      savedWindow: s3A.tokens,
    },
    reference: {
      key: modelB,
      savedWindow: savedWindowOrNull(s3B),
    },
    items: sampleItems,
  });

  assert.equal(preview3.available, true);
  assert.equal(preview3.activeSavedWindow, savedA);
  assert.equal(preview3.current.window, savedA);
  assert.equal(preview3.current.windowSource, "saved-answer");
  assert.equal(preview3.current.estimate, true);
  assert.deepEqual(preview3.current.score, directScore(savedA, sampleItems));
  assert.equal(preview3.reference?.window, savedBEdited);
  assert.equal(preview3.reference?.windowSource, "saved-answer");
  assert.equal(preview3.reference?.estimate, true);
  assert.deepEqual(
    preview3.reference?.score,
    directScore(savedBEdited, sampleItems),
  );
  assert.equal(preview3.current.level, "warning");
  assert.equal(preview3.reference?.level, "slow-down");
  assert.match(preview3.levelChange, /Warning.*Slow down/);
  assert.match(preview3.details[0], /saved answer, estimate/);
  assert.match(preview3.details[1], /saved answer, estimate/);
  assert.match(preview3.details.at(-1), /remains 100000 tokens.*model-alpha/);
  assert.doesNotMatch(renderNodes(preview3.nodes), /128000/);
  assert.doesNotMatch(renderNodes(preview3.nodes), /80000/);
  assert.equal(file.writes, 3);
});

test("missing reference answer leaves the active saved answer intact and stays promptable", async () => {
  const file = createMemorySettingsFile();
  const currentKey = { agent: "codex", model: "model-alpha" };
  const missingKey = { agent: "claude-code", model: "model-unanswered" };

  const store = openContextSizes(file.openHandle());
  await store.set(currentKey, 100_000);
  assert.equal(file.writes, 1);

  const reopened = openContextSizes(file.openHandle());
  const savedCurrent = await reopened.get(currentKey);
  const savedMissing = await reopened.get(missingKey);

  assert.deepEqual(savedCurrent, { state: "set", tokens: 100_000 });
  assert.deepEqual(savedMissing, { state: "unasked" });
  assert.equal(shouldAskContextSize(null, savedCurrent, true), false);
  assert.equal(shouldAskContextSize(null, savedMissing, true), true);
  assert.equal(chooseContextSize(null, savedMissing), null);
  assert.equal(freeSpaceText(null, true), "Free space not known");

  const preview = explainContextAnswerCrossModelImpact({
    current: {
      key: currentKey,
      savedWindow: savedCurrent.tokens,
    },
    reference: {
      key: missingKey,
      savedWindow: savedWindowOrNull(savedMissing),
    },
    items: sampleItems,
  });

  assert.equal(preview.available, false);
  assert.equal(preview.reference, null);
  assert.equal(preview.activeSavedWindow, 100_000);
  assert.equal(preview.current.window, 100_000);
  assert.equal(preview.current.windowSource, "saved-answer");
  assert.equal(preview.current.estimate, true);
  assert.deepEqual(preview.current.score, directScore(100_000, sampleItems));
  assert.match(preview.levelChange, /unavailable/i);
  assert.match(preview.details[0], /saved answer, estimate/);
  assert.match(preview.details[1], /reference window unavailable/i);
  assert.match(preview.details.at(-1), /remains 100000 tokens.*model-alpha/);
  assert.match(renderNodes(preview.nodes), /data-comparison-available="false"/);
  assert.match(renderNodes(preview.nodes), /reference window unavailable/i);
  assert.equal(file.writes, 1);
  assert.deepEqual(await reopened.get(missingKey), { state: "unasked" });
});

test("same model label under a second agent keeps independent answers and transient reports when roles swap", async () => {
  const file = createMemorySettingsFile();
  const codexKey = { agent: "codex", model: "shared-label" };
  const claudeKey = { agent: "claude-code", model: "shared-label" };

  const codexSaved = 100_000;
  const codexReported = 128_000;
  const claudeSaved = 80_000;
  const claudeEdited = 40_000;

  const store = openContextSizes(file.openHandle());
  await store.set(codexKey, codexSaved);
  await store.set(claudeKey, claudeSaved);
  assert.equal(file.writes, 2);

  // Codex current with a transient report, claude-code reference.
  const session1 = openContextSizes(file.openHandle());
  const c1 = await session1.get(codexKey);
  const l1 = await session1.get(claudeKey);
  assert.equal(shouldAskContextSize(codexReported, c1, true), false);
  assert.equal(shouldAskContextSize(null, l1, true), false);

  const preview1 = explainContextAnswerCrossModelImpact({
    current: {
      key: codexKey,
      savedWindow: c1.tokens,
      reportedWindow: codexReported,
    },
    reference: {
      key: claudeKey,
      savedWindow: savedWindowOrNull(l1),
    },
    items: sampleItems,
  });

  assert.equal(preview1.current.key.agent, "codex");
  assert.equal(preview1.reference?.key.agent, "claude-code");
  assert.equal(preview1.current.window, codexReported);
  assert.equal(preview1.current.windowSource, "agent-reported");
  assert.deepEqual(
    preview1.current.score,
    directScore(codexReported, sampleItems),
  );
  assert.equal(preview1.reference?.window, claudeSaved);
  assert.equal(preview1.reference?.estimate, true);
  assert.deepEqual(
    preview1.reference?.score,
    directScore(claudeSaved, sampleItems),
  );
  assert.equal(file.writes, 2);

  // Switch to claude-code with no report; edit only claude-code.
  const session2 = openContextSizes(file.openHandle());
  const l2 = await session2.get(claudeKey);
  const c2 = await session2.get(codexKey);
  assert.deepEqual(c2, { state: "set", tokens: codexSaved });
  assert.deepEqual(l2, { state: "set", tokens: claudeSaved });

  await session2.set(claudeKey, claudeEdited);
  assert.equal(file.writes, 3);

  const preview2 = explainContextAnswerCrossModelImpact({
    current: {
      key: claudeKey,
      savedWindow: (await session2.get(claudeKey)).tokens,
    },
    reference: {
      key: codexKey,
      savedWindow: savedWindowOrNull(await session2.get(codexKey)),
    },
    items: sampleItems,
  });

  assert.equal(preview2.current.key.agent, "claude-code");
  assert.equal(preview2.reference?.key.agent, "codex");
  assert.equal(preview2.current.window, claudeEdited);
  assert.equal(preview2.current.windowSource, "saved-answer");
  assert.equal(preview2.current.estimate, true);
  assert.deepEqual(
    preview2.current.score,
    directScore(claudeEdited, sampleItems),
  );
  assert.equal(preview2.reference?.window, codexSaved);
  assert.equal(preview2.reference?.windowSource, "saved-answer");
  assert.equal(preview2.reference?.estimate, true);
  assert.deepEqual(
    preview2.reference?.score,
    directScore(codexSaved, sampleItems),
  );
  assert.doesNotMatch(renderNodes(preview2.nodes), /128000/);

  // Switch back to codex with no report; verify claude-code's edit is isolated.
  const session3 = openContextSizes(file.openHandle());
  const c3 = await session3.get(codexKey);
  const l3 = await session3.get(claudeKey);
  assert.deepEqual(c3, { state: "set", tokens: codexSaved });
  assert.deepEqual(l3, { state: "set", tokens: claudeEdited });
  assert.equal(shouldAskContextSize(null, c3, true), false);
  assert.equal(shouldAskContextSize(null, l3, true), false);

  const preview3 = explainContextAnswerCrossModelImpact({
    current: {
      key: codexKey,
      savedWindow: c3.tokens,
    },
    reference: {
      key: claudeKey,
      savedWindow: savedWindowOrNull(l3),
    },
    items: sampleItems,
  });

  assert.equal(preview3.current.window, codexSaved);
  assert.equal(preview3.current.estimate, true);
  assert.deepEqual(
    preview3.current.score,
    directScore(codexSaved, sampleItems),
  );
  assert.equal(preview3.reference?.window, claudeEdited);
  assert.equal(preview3.reference?.estimate, true);
  assert.deepEqual(
    preview3.reference?.score,
    directScore(claudeEdited, sampleItems),
  );
  assert.match(
    renderNodes(preview3.nodes),
    /codex \/ shared-label.*claude-code \/ shared-label/,
  );
  assert.equal(file.writes, 3);
});
