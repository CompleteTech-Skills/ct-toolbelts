import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import {
  buildFilterRecoveryHiddenReasons,
  filterRecoveryHiddenReasonsText,
} from "../packages/picker/src/filter-recovery-hidden-reasons.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function entry(id, kindOrigin = "stated") {
  return checkIndexEntry({
    id,
    name: id,
    kind: { value: "skill", origin: kindOrigin },
    category: { value: "security", origin: "stated" },
    tasks: { value: [{ verb: "scan", object: "secrets" }], origin: "stated" },
    sources: { value: [`https://example.test/${id}`], origin: "stated" },
    private: false,
    mayBeSaved: true,
  });
}

const filters = { task: "scan secrets", category: "security", kind: "tool" };

test("overlapping reasons separate newly visible matches from remaining constraints", () => {
  const snapshot = Object.freeze({ ...filters });
  const result = buildFilterRecoveryHiddenReasons(
    {
      total: 5,
      best: [
        { id: "a", line: "A", hiddenBy: ["kind"] },
        { id: "b", line: "B", hiddenBy: ["kind", "category"] },
        { id: "c", line: "C", hiddenBy: ["kind", "task"] },
        { id: "d", line: "D", hiddenBy: ["kind", "category", "task"] },
      ],
    },
    "kind",
    snapshot,
    { pageCount: 2, total: 8 },
    [entry("a", "worked-out"), entry("b"), entry("c"), entry("d")],
  );
  assert.equal(result.newlyVisibleInSample, 1);
  assert.deepEqual(
    result.groups.map(({ remaining, count }) => [remaining, count]),
    [
      [[], 1],
      [["category"], 1],
      [["task"], 1],
      [["task", "category"], 1],
    ],
  );
  const view = filterRecoveryHiddenReasonsText(result, snapshot);
  assert.deepEqual(
    accessibilityProblems({
      title: "Recovery",
      body: [view],
      announcement: "",
    }),
    [],
  );
  const text = renderNodes([view]);
  assert.match(text, /2 results on this page, 8 results total/);
  assert.match(text, /5 hidden text matches total; this explanation samples 4/);
  assert.match(text, /1 sampled match becomes visible/);
  assert.match(text, /category security/);
  assert.match(text, /task scan secrets and category security/);
  assert.match(text, /1 worked out by Tool Belts/);
  assert.deepEqual(snapshot, filters);
});

test("three remaining filters leave a sampled match as a removal dead end", () => {
  const result = buildFilterRecoveryHiddenReasons(
    {
      total: 1,
      best: [
        {
          id: "dead",
          line: "Dead end",
          hiddenBy: ["kind", "category", "task"],
        },
      ],
    },
    "kind",
    filters,
    { pageCount: 0, total: 0 },
  );
  assert.equal(result.newlyVisibleInSample, 0);
  const text = renderNodes([filterRecoveryHiddenReasonsText(result, filters)]);
  assert.match(
    text,
    /1 sampled match remains hidden by task scan secrets and category security/,
  );
});

test("equal counts retain distinct remaining reasons", () => {
  const result = buildFilterRecoveryHiddenReasons(
    {
      total: 2,
      best: [
        { id: "by-task", line: "Task", hiddenBy: ["kind", "task"] },
        { id: "by-category", line: "Category", hiddenBy: ["kind", "category"] },
      ],
    },
    "kind",
    filters,
    { pageCount: 0, total: 0 },
  );
  assert.deepEqual(
    result.groups.map(({ remaining, count }) => [remaining, count]),
    [
      [["category"], 1],
      [["task"], 1],
    ],
  );
  const text = renderNodes([filterRecoveryHiddenReasonsText(result, filters)]);
  assert.match(text, /1 sampled match remains hidden by category security/);
  assert.match(text, /1 sampled match remains hidden by task scan secrets/);
});

test("a genuine text miss is explicit and cannot be repaired by filter removal", () => {
  const result = buildFilterRecoveryHiddenReasons(
    { total: 0, best: [] },
    "kind",
    filters,
    { pageCount: 0, total: 0 },
  );
  assert.equal(result.textMiss, true);
  assert.equal(
    renderNodes([filterRecoveryHiddenReasonsText(result, filters)]),
    "<p>No text matches were found. Removing the type filter cannot reveal a result.</p>",
  );
});
