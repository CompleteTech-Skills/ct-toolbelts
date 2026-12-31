import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSaveChoiceRangeRecovery,
  saveChoiceRangeRecoveryView,
} from "../packages/picker/src/save-choice-range-recovery.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const COMMIT_A = "a".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FP_4 = `sha256:${"4".repeat(64)}`;
const FP_5 = `sha256:${"5".repeat(64)}`;
const FP_6 = `sha256:${"6".repeat(64)}`;

function skill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example/skills",
    path: `skills/${name}`,
    commit: COMMIT_A,
  };
}

function tool(server, name, fingerprint, extra = {}) {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.0.0`,
    tools: [{ name, fingerprint }],
    ...extra,
  };
}

function loadAndUseEvents(usedRefs, allRefs) {
  const usedSet = new Set(usedRefs.map((ref) => `${ref.kind}\0${ref.id}`));
  const events = [];
  for (const ref of allRefs) {
    events.push({
      type: "load",
      item: ref,
      cause: usedSet.has(`${ref.kind}\0${ref.id}`) ? "user" : "automatic",
      time: TIME,
      round: 1,
    });
    if (usedSet.has(`${ref.kind}\0${ref.id}`)) {
      events.push({ type: "use", item: ref, time: TIME, round: 1 });
    }
  }
  return events;
}

function makeSixRowQuestion() {
  const refs = [
    { kind: "skill", id: "skill-alpha" },
    { kind: "tool", id: "tool:srv-a/search" },
    { kind: "tool", id: "tool:srv-a/read" },
    { kind: "tool", id: "tool:srv-b/search" },
    { kind: "skill", id: "skill-beta" },
    { kind: "tool", id: "tool:srv-b/write" },
  ];
  const usedRefs = [refs[0], refs[2], refs[3], refs[5]];
  return {
    refs,
    usedRefs,
    question: buildSaveQuestion({
      candidates: [
        { ref: refs[0], item: skill("alpha") },
        { ref: refs[1], item: tool("srv-a", "search", FP_1) },
        { ref: refs[2], item: tool("srv-a", "read", FP_2) },
        { ref: refs[3], item: tool("srv-b", "search", FP_3) },
        { ref: refs[4], item: skill("beta") },
        { ref: refs[5], item: tool("srv-b", "write", FP_4) },
      ],
      events: loadAndUseEvents(usedRefs, refs),
      job: "Long review check",
      takenNames: [],
    }),
  };
}

test("default used checks show only unused rows as unchecked ranges with zero used left out", () => {
  const { question } = makeSixRowQuestion();
  const snapshot = structuredClone(question);

  const recovery = buildSaveChoiceRangeRecovery(question);
  assert.equal(recovery.suggestedName, "long-review-check");
  assert.equal(recovery.totalRows, 6);
  assert.equal(recovery.selectedCount, 4);
  assert.equal(recovery.initialCheckedCount, 4);
  assert.equal(recovery.runCount, 2);
  assert.equal(recovery.totalUncheckedRows, 2);
  assert.equal(recovery.totalUsedLeftOutCount, 0);
  assert.deepEqual(recovery.runs, [
    {
      startRow: 2,
      endRow: 2,
      startIndex: 1,
      endIndex: 1,
      rowCount: 1,
      startLabel: "srv-a/search",
      endLabel: "srv-a/search",
      startRef: { kind: "tool", id: "tool:srv-a/search" },
      endRef: { kind: "tool", id: "tool:srv-a/search" },
      usedLeftOutCount: 0,
      unusedCount: 1,
    },
    {
      startRow: 5,
      endRow: 5,
      startIndex: 4,
      endIndex: 4,
      rowCount: 1,
      startLabel: "beta",
      endLabel: "beta",
      startRef: { kind: "skill", id: "skill-beta" },
      endRef: { kind: "skill", id: "skill-beta" },
      usedLeftOutCount: 0,
      unusedCount: 1,
    },
  ]);
  assert.equal(recovery.reconciliation.matchesReview, true);
  assert.equal(recovery.reconciliation.reviewSelectedCount, 4);
  assert.equal(recovery.reconciliation.reviewUncheckedCount, 2);
  assert.equal(recovery.reconciliation.reviewUsedLeftOutCount, 0);
  assert.equal(recovery.reconciliation.rangeUncheckedCount, 2);
  assert.equal(recovery.reconciliation.rangeUsedLeftOutCount, 0);
  assert.deepEqual(question, snapshot);
  assert.equal(Object.isFrozen(recovery), true);
  assert.equal(Object.isFrozen(recovery.runs), true);
  assert.equal(Object.isFrozen(recovery.runs[0]), true);

  const html = renderNodes([saveChoiceRangeRecoveryView(question)]);
  assert.match(html, /Unchecked row ranges/);
  assert.match(html, /2 of 6 rows unchecked in 2 ranges/);
  assert.match(html, /Row 2: srv-a\/search — 0 used items left out/);
  assert.match(html, /Row 5: beta — 0 used items left out/);
  assert.match(
    html,
    /Matches save review: 4 checked, 2 unchecked, 0 used left out\./,
  );
  assert.doesNotMatch(html, /<(form|button|input)\b/i);
});

test("deliberate deselection counts actually used items left out in each run", () => {
  const { question, refs } = makeSixRowQuestion();
  const explicitSelected = [refs[0], refs[5]];
  const selectedSnapshot = structuredClone(explicitSelected);

  const recovery = buildSaveChoiceRangeRecovery(question, explicitSelected);
  assert.equal(recovery.selectedCount, 2);
  assert.equal(recovery.runCount, 1);
  assert.equal(recovery.totalUncheckedRows, 4);
  assert.equal(recovery.totalUsedLeftOutCount, 2);
  assert.deepEqual(recovery.runs, [
    {
      startRow: 2,
      endRow: 5,
      startIndex: 1,
      endIndex: 4,
      rowCount: 4,
      startLabel: "srv-a/search",
      endLabel: "beta",
      startRef: { kind: "tool", id: "tool:srv-a/search" },
      endRef: { kind: "skill", id: "skill-beta" },
      usedLeftOutCount: 2,
      unusedCount: 2,
    },
  ]);
  assert.equal(recovery.reconciliation.matchesReview, true);
  assert.equal(recovery.reconciliation.reviewUsedLeftOutCount, 2);
  assert.deepEqual(explicitSelected, selectedSnapshot);

  const html = renderNodes([
    saveChoiceRangeRecoveryView(question, explicitSelected),
  ]);
  assert.match(
    html,
    /Rows 2–5: srv-a\/search to beta \(4 rows\) — 2 used items left out/,
  );
  assert.match(
    html,
    /Matches save review: 2 checked, 4 unchecked, 2 used left out\./,
  );
});

test("duplicate tool names on different servers stay distinct by server label and ref", () => {
  const refAlpha = { kind: "tool", id: "tool:alpha/search" };
  const refBeta = { kind: "tool", id: "tool:beta/search" };
  const refGamma = { kind: "tool", id: "tool:gamma/search" };
  const allRefs = [refAlpha, refBeta, refGamma];
  const question = buildSaveQuestion({
    candidates: [
      { ref: refAlpha, item: tool("alpha", "search", FP_5) },
      { ref: refBeta, item: tool("beta", "search", FP_6) },
      { ref: refGamma, item: tool("gamma", "search", FP_1) },
    ],
    events: loadAndUseEvents([refAlpha, refBeta], allRefs),
    job: "Duplicate search",
    takenNames: [],
  });

  // Deselect only beta/search; alpha/search remains checked.
  const recovery = buildSaveChoiceRangeRecovery(question, [refAlpha]);
  assert.equal(recovery.runCount, 1);
  assert.equal(recovery.runs[0]?.startRow, 2);
  assert.equal(recovery.runs[0]?.endRow, 3);
  assert.equal(recovery.runs[0]?.startLabel, "beta/search");
  assert.equal(recovery.runs[0]?.endLabel, "gamma/search");
  assert.equal(recovery.runs[0]?.usedLeftOutCount, 1);
  assert.equal(recovery.reconciliation.matchesReview, true);

  const html = renderNodes([saveChoiceRangeRecoveryView(question, [refAlpha])]);
  assert.match(
    html,
    /Rows 2–3: beta\/search to gamma\/search \(2 rows\) — 1 used item left out/,
  );
  assert.doesNotMatch(html, /alpha\/search/);
});

test("all checked produces zero runs and reconciles cleanly", () => {
  const { question, refs } = makeSixRowQuestion();
  const recovery = buildSaveChoiceRangeRecovery(question, refs);

  assert.equal(recovery.selectedCount, 6);
  assert.equal(recovery.runCount, 0);
  assert.equal(recovery.totalUncheckedRows, 0);
  assert.equal(recovery.totalUsedLeftOutCount, 0);
  assert.deepEqual(recovery.runs, []);
  assert.equal(recovery.reconciliation.matchesReview, true);

  const html = renderNodes([saveChoiceRangeRecoveryView(question, refs)]);
  assert.match(
    html,
    /All 6 rows checked for &quot;long-review-check&quot; \(0 unchecked, 0 used items left out\)\./,
  );
  assert.doesNotMatch(html, /<ul\b/i);
});

test("none checked produces one full-span range without falling back to defaults", () => {
  const { question } = makeSixRowQuestion();
  const recovery = buildSaveChoiceRangeRecovery(question, []);

  assert.equal(recovery.selectedCount, 0);
  assert.equal(recovery.runCount, 1);
  assert.equal(recovery.totalUncheckedRows, 6);
  assert.equal(recovery.totalUsedLeftOutCount, 4);
  assert.deepEqual(recovery.runs, [
    {
      startRow: 1,
      endRow: 6,
      startIndex: 0,
      endIndex: 5,
      rowCount: 6,
      startLabel: "alpha",
      endLabel: "srv-b/write",
      startRef: { kind: "skill", id: "skill-alpha" },
      endRef: { kind: "tool", id: "tool:srv-b/write" },
      usedLeftOutCount: 4,
      unusedCount: 2,
    },
  ]);
  assert.equal(recovery.reconciliation.matchesReview, true);

  const html = renderNodes([saveChoiceRangeRecoveryView(question, [])]);
  assert.match(
    html,
    /No rows checked for &quot;long-review-check&quot; \(6 rows unchecked in 1 range, 4 used items left out\)\./,
  );
  assert.match(
    html,
    /Rows 1–6: alpha to srv-b\/write \(6 rows\) — 4 used items left out/,
  );
});

test("two gaps joined by a single edit merge into one contiguous range", () => {
  const { question, refs } = makeSixRowQuestion();
  // Initially: row 2 (unused) and row 4 (used) unchecked, separated by row 3 (checked).
  const beforeSelected = [refs[0], refs[2], refs[4], refs[5]];
  const before = buildSaveChoiceRangeRecovery(question, beforeSelected);
  assert.equal(before.runCount, 2);
  assert.equal(before.totalUncheckedRows, 2);
  assert.equal(before.totalUsedLeftOutCount, 1);
  assert.deepEqual(
    before.runs.map((run) => [run.startRow, run.endRow, run.usedLeftOutCount]),
    [
      [2, 2, 0],
      [4, 4, 1],
    ],
  );
  assert.equal(before.reconciliation.matchesReview, true);

  // Single edit unchecks row 3 (refs[2]), joining the two gaps into rows 2–4.
  const afterSelected = [refs[0], refs[4], refs[5]];
  const after = buildSaveChoiceRangeRecovery(question, afterSelected);
  assert.equal(after.runCount, 1);
  assert.equal(after.totalUncheckedRows, 3);
  assert.equal(after.totalUsedLeftOutCount, 2);
  assert.deepEqual(
    after.runs.map((run) => [
      run.startRow,
      run.endRow,
      run.rowCount,
      run.startLabel,
      run.endLabel,
      run.usedLeftOutCount,
    ]),
    [[2, 4, 3, "srv-a/search", "srv-b/search", 2]],
  );
  assert.equal(after.reconciliation.matchesReview, true);
});

test("typed ref matching ignores wrong kind, unknown refs, and malformed entries", () => {
  const sharedSkillRef = { kind: "skill", id: "shared-id" };
  const sharedToolRef = { kind: "tool", id: "shared-id" };
  const question = buildSaveQuestion({
    candidates: [
      { ref: sharedSkillRef, item: skill("shared-skill") },
      { ref: sharedToolRef, item: tool("srv-c", "shared-tool", FP_2) },
    ],
    events: loadAndUseEvents(
      [sharedSkillRef, sharedToolRef],
      [sharedSkillRef, sharedToolRef],
    ),
    job: "Typed refs",
    takenNames: [],
  });

  const recovery = buildSaveChoiceRangeRecovery(question, [
    sharedSkillRef,
    { kind: "tool", id: "does-not-exist" },
    null,
    { kind: 123, id: "shared-id" },
  ]);
  assert.equal(recovery.selectedCount, 1);
  assert.equal(recovery.runCount, 1);
  assert.equal(recovery.runs[0]?.startRow, 2);
  assert.equal(recovery.runs[0]?.startLabel, "srv-c/shared-tool");
  assert.equal(recovery.runs[0]?.usedLeftOutCount, 1);
  assert.equal(recovery.reconciliation.matchesReview, true);
});

test("empty save question yields zero rows and zero runs", () => {
  const emptyQuestion = buildSaveQuestion({
    candidates: [],
    events: [],
    job: "Empty",
    takenNames: [],
  });
  const recovery = buildSaveChoiceRangeRecovery(emptyQuestion);
  assert.equal(recovery.totalRows, 0);
  assert.equal(recovery.selectedCount, 0);
  assert.equal(recovery.runCount, 0);
  assert.deepEqual(recovery.runs, []);
  assert.equal(recovery.reconciliation.matchesReview, true);

  const html = renderNodes([saveChoiceRangeRecoveryView(emptyQuestion)]);
  assert.match(
    html,
    /No items in save question &quot;empty&quot; \(0 of 0 checked\)\./,
  );
});
