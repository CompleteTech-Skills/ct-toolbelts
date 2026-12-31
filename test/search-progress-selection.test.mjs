import test from "node:test";
import assert from "node:assert/strict";
import { searchWithProgress } from "../packages/picker/src/search-progress-selection.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fakeTimers() {
  let callback;
  return {
    startTimer(fn) {
      callback = fn;
      return () => {
        callback = undefined;
      };
    },
    fire() {
      callback?.();
    },
  };
}

function rowFromResult(item, source) {
  return {
    id: item.id,
    kind: "skill",
    name: item.name,
    provider: null,
    sources: [source],
    trust: "Trust not known",
    scores: [{ source, label: "match", value: item.score }],
  };
}

function textOf(nodes) {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join("");
}

test("keeps checked rows through duplicate attribution and waits for pending sources before reporting missing selections", async () => {
  const delayed = deferred();
  const timers = fakeTimers();
  const updates = [];
  const running = searchWithProgress({
    text: "first query",
    input: "first query",
    timeLimitMs: 20,
    sources: [
      {
        source: "alpha",
        search: async () => ({
          ok: true,
          results: [{ id: "same", name: "Shared", score: 8 }],
        }),
      },
      {
        source: "beta",
        search: async () => ({
          ok: true,
          results: [{ id: "same", name: "Shared", score: 9 }],
        }),
      },
      { source: "slow", search: () => delayed.promise },
      {
        source: "offline",
        search: async () => ({
          ok: false,
          kind: "offline",
          message: "ignored",
        }),
      },
    ],
    selectedIds: ["same", "arrives-late", "gone"],
    rowFromResult,
    startTimer: timers.startTimer,
    onUpdate: (snapshot) => updates.push(snapshot),
  });

  await new Promise((resolve) => setImmediate(resolve));
  const partial = updates.at(-1);
  assert.deepEqual(partial.pendingSources, ["slow"]);
  assert.deepEqual(
    partial.skipped.map((entry) => entry.source),
    ["offline"],
  );
  assert.equal(partial.rows.length, 1);
  assert.equal(partial.rows[0].sources.includes("alpha"), true);
  assert.equal(partial.rows[0].sources.includes("beta"), true);
  assert.deepEqual(
    partial.view.body
      .filter((node) => typeof node !== "string")
      .map((node) => node.attrs["aria-label"])
      .filter(Boolean),
    ["Sources still searching", "Skipped sources", "Selected results"],
  );
  assert.match(renderUpdate(partial.view).main, /Still searching/);
  assert.match(
    renderUpdate(partial.view).announcement,
    /1 source still searching/,
  );
  assert.deepEqual(partial.selectedIds, ["same", "arrives-late", "gone"]);
  assert.deepEqual(partial.unresolvedSelectionIds, []);
  assert.match(textOf(partial.view.body), /Shared/);
  assert.doesNotMatch(textOf(partial.view.body), /no longer available/);
  assert.doesNotMatch(
    renderUpdate(partial.view).announcement,
    /no longer available/,
  );

  delayed.resolve({
    ok: true,
    results: [
      { id: "same", name: "Shared", score: 10 },
      { id: "arrives-late", name: "Late result", score: 7 },
    ],
  });
  const final = await running;
  assert.deepEqual(final.pendingSources, []);
  assert.deepEqual(final.selectedIds, ["same", "arrives-late", "gone"]);
  assert.deepEqual(final.unresolvedSelectionIds, []);
  assert.deepEqual(final.rows[0].sources, ["alpha", "beta", "slow"]);
  assert.match(renderUpdate(final.view).main, /value="same"[^>]* checked/);
  assert.match(
    renderUpdate(final.view).main,
    /value="arrives-late"[^>]* checked/,
  );
  assert.equal(
    final.view.body.some(
      (node) =>
        typeof node !== "string" &&
        node.attrs["aria-label"] === "Unresolved selections",
    ),
    false,
  );
  assert.match(
    textOf(final.view.body),
    /1 selected item could not be checked because these sources were skipped: offline/,
  );
  assert.match(
    renderUpdate(final.view).announcement,
    /1 selected item could not be checked because sources were skipped: offline/,
  );
  assert.match(renderUpdate(final.view).main, /could not be checked/);
});

test("offline sources leave absent picks unchecked and name the skipped sources", async () => {
  const result = await searchWithProgress({
    text: "offline query",
    input: "offline query",
    timeLimitMs: 10,
    selectedIds: ["a1"],
    sources: [
      {
        source: "alpha",
        search: async () => ({
          ok: false,
          kind: "offline",
          message: "offline",
        }),
      },
      {
        source: "beta",
        search: async () => ({
          ok: false,
          kind: "offline",
          message: "offline",
        }),
      },
    ],
    rowFromResult,
  });

  assert.deepEqual(result.unresolvedSelectionIds, []);
  assert.match(
    textOf(result.view.body),
    /1 selected item could not be checked because these sources were skipped: alpha, beta/,
  );
  assert.match(
    renderUpdate(result.view).announcement,
    /could not be checked because sources were skipped: alpha, beta/,
  );
  assert.doesNotMatch(textOf(result.view.body), /no longer available/);
});

test("keeps absent selections unconfirmed while a source has another page", async () => {
  const updates = [];
  const result = await searchWithProgress({
    text: "paged query",
    input: "paged query",
    timeLimitMs: 10,
    selectedIds: ["later-page"],
    sources: [
      {
        source: "paged",
        search: async () => ({
          ok: true,
          results: [{ id: "first-page", name: "First page", score: 1 }],
          more: true,
        }),
      },
    ],
    rowFromResult,
    onUpdate: (snapshot) => updates.push(snapshot),
  });

  assert.deepEqual(result.pendingSources, []);
  assert.deepEqual(result.unresolvedSelectionIds, []);
  assert.doesNotMatch(textOf(result.view.body), /no longer available/);
  assert.doesNotMatch(result.view.announcement, /no longer available/);
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].unresolvedSelectionIds, []);
});

test("timed out sources leave absent picks unchecked and name the skipped source", async () => {
  const delayed = deferred();
  const timers = fakeTimers();
  const running = searchWithProgress({
    text: "timeout query",
    input: "timeout query",
    timeLimitMs: 10,
    selectedIds: ["b1"],
    sources: [
      {
        source: "alpha",
        search: async () => ({
          ok: true,
          results: [{ id: "other", name: "Other", score: 1 }],
        }),
      },
      { source: "beta", search: () => delayed.promise },
    ],
    rowFromResult,
    startTimer: timers.startTimer,
  });
  await new Promise((resolve) => setImmediate(resolve));
  timers.fire();
  const result = await running;

  assert.equal(result.skipped[0].source, "beta");
  assert.equal(result.skipped[0].reason, "timeout");
  assert.deepEqual(result.unresolvedSelectionIds, []);
  assert.match(
    textOf(result.view.body),
    /1 selected item could not be checked because these sources were skipped: beta/,
  );
  assert.match(
    renderUpdate(result.view).announcement,
    /could not be checked because sources were skipped: beta/,
  );
  assert.doesNotMatch(textOf(result.view.body), /no longer available/);
  delayed.resolve({
    ok: true,
    results: [{ id: "b1", name: "Late", score: 1 }],
  });
});

test("clears old query progress, ignores its late response, and renders an empty final answer", async () => {
  const old = deferred();
  const timers = fakeTimers();
  const oldRun = searchWithProgress({
    text: "old",
    input: "old",
    timeLimitMs: 10,
    sources: [{ source: "late", search: () => old.promise }],
    rowFromResult,
    startTimer: timers.startTimer,
  });
  timers.fire();
  const oldFinal = await oldRun;
  assert.deepEqual(oldFinal.pendingSources, []);
  assert.equal(oldFinal.skipped[0].reason, "timeout");

  const replacement = await searchWithProgress({
    text: "new",
    input: "new",
    timeLimitMs: 10,
    selectedIds: ["old-choice"],
    sources: [
      { source: "empty", search: async () => ({ ok: true, results: [] }) },
    ],
    rowFromResult,
  });
  old.resolve({
    ok: true,
    results: [{ id: "old-choice", name: "Late", score: 1 }],
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(replacement.text, "new");
  assert.deepEqual(replacement.rows, []);
  assert.deepEqual(replacement.unresolvedSelectionIds, ["old-choice"]);
  assert.match(renderUpdate(replacement.view).main, /No results/);
  assert.doesNotMatch(renderUpdate(replacement.view).main, /Late/);
  assert.match(
    renderUpdate(replacement.view).announcement,
    /1 selected item no longer available/,
  );
});
