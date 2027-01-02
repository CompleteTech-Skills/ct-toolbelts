import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import {
  PREVIEW_USED_CHOICE,
  RESTORE_USED_CHOICE,
} from "../packages/picker/src/save-question-restore-used.ts";
import {
  CANCEL_RESTORE_PREVIEW_CHOICE,
  REVIEW_RANGE_CHOICE_PREFIX,
  buildSaveRangeRestoreReview,
  findNearestRemainingRangeIndex,
  saveQuestionWithRangeRestoreView,
  submitSaveQuestionWithRangeRestore,
} from "../packages/picker/src/save-range-restore-review.ts";

const TIME = "2026-12-30T10:00:00.000Z";

function makeSkill(name, path, commitChar) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example/skills",
    path,
    commit: commitChar.repeat(40),
  };
}

function makeTool(server, toolName, fpChar) {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.0.0`,
    tools: [{ name: toolName, fingerprint: `sha256:${fpChar.repeat(64)}` }],
  };
}

function eventsFor(candidates, usedIndexes) {
  const used = new Set(usedIndexes);
  const events = [];
  candidates.forEach((candidate, index) => {
    events.push({
      type: "load",
      item: candidate.ref,
      cause: used.has(index) ? "user" : "automatic",
      time: TIME,
      round: 1,
    });
    if (used.has(index)) {
      events.push({ type: "use", item: candidate.ref, time: TIME, round: 1 });
    }
  });
  return events;
}

function checkedIndexes(html) {
  const matches = [...html.matchAll(/name="selected" value="(\d+)" checked/g)];
  return matches.map((m) => m[1]);
}

function storingPut() {
  let writes = 0;
  let lastText = "";
  const put = async (text, origin) => {
    writes++;
    assert.equal(origin, "saved");
    lastText = text;
    const parsed = readBelt(text, "local");
    assert.equal(parsed.ok, true);
    return {
      status: "stored",
      entry: {
        id: "f".repeat(64),
        origin,
        storedAt: TIME,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      },
    };
  };
  return {
    put,
    get writes() {
      return writes;
    },
    get lastText() {
      return lastText;
    },
  };
}

function makeSplitRangesQuestion() {
  // 0: skill alpha (used)
  // 1: skill unused-1 (unused)
  // 2: tool srv-a/used-mid (used)
  // 3: skill beta (used) -> checked splitter
  // 4: skill unused-2 (unused)
  // 5: tool srv-b/used-end (used)
  const candidates = [
    {
      ref: { kind: "skill", id: "skill:alpha" },
      item: makeSkill("alpha", "skills/alpha", "a"),
    },
    {
      ref: { kind: "skill", id: "skill:unused-1" },
      item: makeSkill("unused-1", "skills/unused-1", "b"),
    },
    {
      ref: { kind: "tool", id: "tool:srv-a/used-mid" },
      item: makeTool("srv-a", "used_mid", "1"),
    },
    {
      ref: { kind: "skill", id: "skill:beta" },
      item: makeSkill("beta", "skills/beta", "c"),
    },
    {
      ref: { kind: "skill", id: "skill:unused-2" },
      item: makeSkill("unused-2", "skills/unused-2", "d"),
    },
    {
      ref: { kind: "tool", id: "tool:srv-b/used-end" },
      item: makeTool("srv-b", "used_end", "2"),
    },
  ];
  return buildSaveQuestion({
    candidates,
    events: eventsFor(candidates, [0, 2, 3, 5]),
    job: "Split ranges review",
    takenNames: [],
  });
}

test("two ranges split by a checked item show restore impact, accessible routes, and keep typed name", async () => {
  const q = makeSplitRangesQuestion();
  const snapshot = structuredClone(q);
  const store = storingPut();

  // Only row 0 (alpha) and row 3 (beta) are checked ->
  // Range 0: rows 2-3 (unused-1, srv-a/used_mid) -> would change (re-check srv-a/used_mid)
  // Range 1: rows 5-6 (unused-2, srv-b/used_end) -> would change (re-check srv-b/used_end)
  const editedSelected = [q.items[0].ref, q.items[3].ref];
  const review = buildSaveRangeRestoreReview(q, editedSelected);

  assert.equal(review.ranges.length, 2);
  assert.equal(review.changedRangeCount, 2);
  assert.equal(review.unchangedRangeCount, 0);
  assert.equal(review.ranges[0].startRow, 2);
  assert.equal(review.ranges[0].endRow, 3);
  assert.equal(review.ranges[0].wouldChangeOnRestore, true);
  assert.deepEqual(review.ranges[0].reCheckItems, [
    {
      index: 2,
      row: 3,
      ref: { kind: "tool", id: "tool:srv-a/used-mid" },
      label: "srv-a/used_mid",
    },
  ]);
  assert.equal(review.ranges[1].startRow, 5);
  assert.equal(review.ranges[1].endRow, 6);
  assert.equal(review.ranges[1].wouldChangeOnRestore, true);
  assert.deepEqual(review.ranges[1].reCheckItems, [
    {
      index: 5,
      row: 6,
      ref: { kind: "tool", id: "tool:srv-b/used-end" },
      label: "srv-b/used_end",
    },
  ]);
  assert.equal(store.writes, 0);
  assert.deepEqual(q, snapshot);

  const initialHtml = renderPage(
    saveQuestionWithRangeRestoreView(q, {
      name: "my-split-belt",
      selected: editedSelected,
    }),
  );
  assert.match(initialHtml, /2 unchecked ranges \(4 rows unchecked\)/);
  assert.match(initialHtml, /2 ranges would change/);
  assert.match(
    initialHtml,
    new RegExp(
      `type="submit" name="choice" value="${REVIEW_RANGE_CHOICE_PREFIX}0" formnovalidate`,
    ),
  );
  assert.match(
    initialHtml,
    new RegExp(
      `type="submit" name="choice" value="${REVIEW_RANGE_CHOICE_PREFIX}1" formnovalidate`,
    ),
  );
  assert.match(initialHtml, /aria-controls="save-range-row-1"/);
  assert.match(initialHtml, /aria-controls="save-range-row-4"/);
  assert.match(initialHtml, /id="save-range-row-1"/);
  assert.match(initialHtml, /id="save-range-row-4"/);
  assert.match(initialHtml, /name="name" value="my-split-belt"/);

  // Route to the second range (index 1, row 5).
  const focused = await submitSaveQuestionWithRangeRestore(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [`${REVIEW_RANGE_CHOICE_PREFIX}1`],
      name: ["my-split-belt"],
      selected: ["0", "3"],
    },
    store.put,
  );
  assert.equal(focused.action, "focused");
  assert.equal(focused.restored, false);
  assert.equal(focused.result, null);
  assert.equal(focused.focusedRangeIndex, 1);
  assert.equal(store.writes, 0);

  const focusedHtml = renderPage(focused.view);
  assert.match(focusedHtml, /name="name" value="my-split-belt"/);
  assert.match(
    focusedHtml,
    /id="save-range-row-4"[^>]*data-range-focus="true"/,
  );
  assert.match(focusedHtml, /name="range-anchor-row" value="5"/);
  assert.match(focusedHtml, /Viewing unchecked rows 5–6/);

  // Restore while anchored at row 5 -> recomputes ranges and keeps nearest (row 5: unused-2) in view.
  const restored = await submitSaveQuestionWithRangeRestore(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [RESTORE_USED_CHOICE],
      name: ["my-split-belt"],
      selected: ["0", "3"],
      "range-anchor-row": ["5"],
    },
    store.put,
  );
  assert.equal(restored.action, "restored");
  assert.equal(restored.restored, true);
  assert.equal(restored.result, null);
  assert.equal(store.writes, 0);
  assert.equal(restored.review.ranges.length, 2);
  assert.equal(restored.review.changedRangeCount, 0);
  assert.equal(restored.nearestRemainingRangeIndex, 1);
  assert.equal(restored.review.ranges[1].startRow, 5);
  assert.equal(restored.review.ranges[1].endRow, 5);

  const restoredHtml = renderPage(restored.view);
  assert.match(restoredHtml, /name="name" value="my-split-belt"/);
  assert.deepEqual(checkedIndexes(restoredHtml), ["0", "2", "3", "5"]);
  assert.match(
    restoredHtml,
    /Nearest remaining unchecked section: Row 5 \(unused-2\)\./,
  );
  assert.match(
    restoredHtml,
    /id="save-range-row-4"[^>]*data-range-focus="true"/,
  );
  assert.match(restoredHtml, /No change on restore/);

  // Only explicit save writes the library.
  const saved = await submitSaveQuestionWithRangeRestore(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["my-split-belt"],
      selected: checkedIndexes(restoredHtml),
    },
    store.put,
  );
  assert.equal(saved.action, "answered");
  assert.equal(saved.result?.status, "saved");
  assert.equal(store.writes, 1);
  const parsed = readBelt(store.lastText, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "my-split-belt");
  assert.deepEqual(
    parsed.belt.items.map((item) =>
      item.kind === "skill"
        ? item.name
        : `${item.server}/${item.tools[0].name}`,
    ),
    ["alpha", "srv-a/used_mid", "beta", "srv-b/used_end"],
  );
});

test("used tool between unused skills splits one unchecked range into two on restore", async () => {
  const candidates = [
    {
      ref: { kind: "skill", id: "skill:unused-before" },
      item: makeSkill("unused-before", "skills/unused-before", "a"),
    },
    {
      ref: { kind: "tool", id: "tool:mid/check" },
      item: makeTool("mid", "check", "1"),
    },
    {
      ref: { kind: "skill", id: "skill:unused-after" },
      item: makeSkill("unused-after", "skills/unused-after", "b"),
    },
  ];
  const q = buildSaveQuestion({
    candidates,
    events: eventsFor(candidates, [1]),
    job: "Tool between skills",
    takenNames: [],
  });
  const store = storingPut();

  const before = buildSaveRangeRestoreReview(q, []);
  assert.equal(before.ranges.length, 1);
  assert.equal(before.changedRangeCount, 1);
  assert.equal(before.ranges[0].startRow, 1);
  assert.equal(before.ranges[0].endRow, 3);
  assert.equal(before.ranges[0].reCheckItems.length, 1);
  assert.equal(before.ranges[0].reCheckItems[0].label, "mid/check");

  const restored = await submitSaveQuestionWithRangeRestore(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [RESTORE_USED_CHOICE],
      name: ["tool-split-belt"],
      selected: [],
      "range-anchor-row": ["3"],
    },
    store.put,
  );
  assert.equal(store.writes, 0);
  assert.equal(restored.restored, true);
  assert.equal(restored.review.ranges.length, 2);
  assert.equal(restored.review.changedRangeCount, 0);
  assert.deepEqual(
    restored.review.ranges.map((r) => [r.startRow, r.endRow, r.startLabel]),
    [
      [1, 1, "unused-before"],
      [3, 3, "unused-after"],
    ],
  );
  assert.equal(restored.nearestRemainingRangeIndex, 1);
  const html = renderPage(restored.view);
  assert.deepEqual(checkedIndexes(html), ["1"]);
  assert.match(html, /name="name" value="tool-split-belt"/);
  assert.match(
    html,
    /Nearest remaining unchecked section: Row 3 \(unused-after\)\./,
  );
});

test("identical labels with different references stay distinct across review, restore, and save", async () => {
  const candidates = [
    {
      ref: { kind: "skill", id: "skill:dup-used" },
      item: makeSkill("duplicate-item", "skills/dup-used", "a"),
    },
    {
      ref: { kind: "skill", id: "skill:dup-unused" },
      item: makeSkill("duplicate-item", "skills/dup-unused", "b"),
    },
    {
      ref: { kind: "tool", id: "tool:shared-id" },
      item: makeTool("alpha-tools", "shared", "1"),
    },
    {
      ref: { kind: "skill", id: "shared-id" },
      item: makeSkill("shared-skill", "skills/shared-skill", "c"),
    },
  ];
  const q = buildSaveQuestion({
    candidates,
    events: eventsFor(candidates, [0, 2]),
    job: "Identical labels",
    takenNames: [],
  });
  const store = storingPut();

  // Check unused duplicate (index 1) and uncheck used duplicate (index 0) and tool (index 2).
  const editedSelected = [q.items[1].ref, q.items[3].ref];
  const review = buildSaveRangeRestoreReview(q, editedSelected);

  assert.equal(review.ranges.length, 2);
  assert.equal(review.changedRangeCount, 2);
  assert.deepEqual(review.ranges[0].reCheckItems[0].ref, {
    kind: "skill",
    id: "skill:dup-used",
  });
  assert.deepEqual(review.ranges[1].reCheckItems[0].ref, {
    kind: "tool",
    id: "tool:shared-id",
  });

  const html = renderPage(
    saveQuestionWithRangeRestoreView(q, {
      name: "distinct-refs-belt",
      selected: editedSelected,
    }),
  );
  assert.match(html, /skill: skill:dup-used/);
  assert.match(html, /tool: tool:shared-id/);

  const restored = await submitSaveQuestionWithRangeRestore(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [RESTORE_USED_CHOICE],
      name: ["distinct-refs-belt"],
      selected: ["1", "3"],
    },
    store.put,
  );
  assert.equal(store.writes, 0);
  const restoredHtml = renderPage(restored.view);
  assert.deepEqual(checkedIndexes(restoredHtml), ["0", "2"]);
  assert.deepEqual(
    restored.review.ranges.map((r) => r.startRef),
    [
      { kind: "skill", id: "skill:dup-unused" },
      { kind: "skill", id: "shared-id" },
    ],
  );

  const saved = await submitSaveQuestionWithRangeRestore(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["distinct-refs-belt"],
      selected: checkedIndexes(restoredHtml),
    },
    store.put,
  );
  assert.equal(saved.result?.status, "saved");
  assert.equal(store.writes, 1);
  const parsed = readBelt(store.lastText, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.items[0].path, "skills/dup-used");
  assert.equal(parsed.belt.items[1].server, "alpha-tools");
});

test("no unchecked rows renders cleanly with no range routes and updates after restore", async () => {
  const q = makeSplitRangesQuestion();
  const store = storingPut();
  const allRefs = q.items.map((item) => item.ref);
  const allIndexes = q.items.map((_, index) => String(index));

  const review = buildSaveRangeRestoreReview(q, allRefs);
  assert.equal(review.ranges.length, 0);
  assert.equal(review.changedRangeCount, 0);
  assert.equal(review.nearestRemainingRangeIndex, null);
  assert.equal(findNearestRemainingRangeIndex([], 3), null);

  const html = renderPage(
    saveQuestionWithRangeRestoreView(q, {
      name: "all-checked-belt",
      selected: allRefs,
    }),
  );
  assert.match(html, /All rows are checked\. No unchecked ranges remain\./);
  assert.doesNotMatch(html, new RegExp(`value="${REVIEW_RANGE_CHOICE_PREFIX}`));
  assert.match(html, /name="name" value="all-checked-belt"/);

  // Restoring unchecks the two unused rows (1 and 4) and brings row 2 into view.
  const restored = await submitSaveQuestionWithRangeRestore(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [RESTORE_USED_CHOICE],
      name: ["all-checked-belt"],
      selected: allIndexes,
    },
    store.put,
  );
  assert.equal(store.writes, 0);
  assert.equal(restored.restored, true);
  assert.equal(restored.review.ranges.length, 2);
  assert.equal(restored.nearestRemainingRangeIndex, 0);
  const restoredHtml = renderPage(restored.view);
  assert.match(
    restoredHtml,
    /Nearest remaining unchecked section: Row 2 \(unused-1\)\./,
  );
  assert.match(restoredHtml, /name="name" value="all-checked-belt"/);
});

test("cancelling after preview keeps typed name and edited checks with no library writes", async () => {
  const q = makeSplitRangesQuestion();
  const store = storingPut();

  const previewed = await submitSaveQuestionWithRangeRestore(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [PREVIEW_USED_CHOICE],
      name: ["draft-before-cancel"],
      selected: ["0", "3"],
      "range-anchor-row": ["5"],
    },
    store.put,
  );
  assert.equal(previewed.action, "previewed");
  assert.equal(previewed.restored, false);
  assert.equal(previewed.result, null);
  assert.equal(store.writes, 0);

  const previewHtml = renderPage(previewed.view);
  assert.match(previewHtml, /Preview updated\. Nothing was saved\./);
  assert.match(previewHtml, /2 ranges would change/);
  assert.match(
    previewHtml,
    new RegExp(
      `type="submit" name="choice" value="${CANCEL_RESTORE_PREVIEW_CHOICE}" formnovalidate`,
    ),
  );
  assert.match(previewHtml, /name="name" value="draft-before-cancel"/);
  assert.deepEqual(checkedIndexes(previewHtml), ["0", "3"]);

  const cancelled = await submitSaveQuestionWithRangeRestore(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [CANCEL_RESTORE_PREVIEW_CHOICE],
      name: ["draft-before-cancel"],
      selected: ["0", "3"],
      "range-anchor-row": ["5"],
    },
    store.put,
  );
  assert.equal(cancelled.action, "cancelled");
  assert.equal(cancelled.restored, false);
  assert.equal(cancelled.result, null);
  assert.equal(store.writes, 0);

  const cancelledHtml = renderPage(cancelled.view);
  assert.match(
    cancelledHtml,
    /Cancelled restore preview\. Your checks and belt name were kept\. Nothing was saved\./,
  );
  assert.match(cancelledHtml, /name="name" value="draft-before-cancel"/);
  assert.deepEqual(checkedIndexes(cancelledHtml), ["0", "3"]);
  assert.doesNotMatch(
    cancelledHtml,
    new RegExp(`value="${CANCEL_RESTORE_PREVIEW_CHOICE}"`),
  );

  // Explicit decline or opt-out also make no library writes.
  const declined = await submitSaveQuestionWithRangeRestore(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: ["draft-before-cancel"],
      selected: ["0", "3"],
    },
    store.put,
  );
  assert.equal(declined.action, "answered");
  assert.equal(declined.result?.status, "not-saved");
  assert.equal(store.writes, 0);
});
