import test from "node:test";
import assert from "node:assert/strict";
import { loadPinnedBelts } from "../packages/server/src/pinned-load.ts";
import { reconcilePinnedResults } from "../packages/server/src/pin-startup-reconciliation.ts";

const skill = (name) => ({ kind: "skill", name, shown: name });
const tool = (server, name) => ({
  kind: "tool",
  server,
  name,
  shown: `${server}/${name}`,
});
const loaded = (belt, ...items) => ({ belt, items });
const failed = (belt, reason, status = "failed") => ({ belt, status, reason });
const result = (loadedBelts = [], notLoaded = []) => ({
  loaded: loadedBelts,
  notLoaded,
});

test("reconciles by belt when selection order changes and preserves shared returned items", () => {
  const before = result(
    [loaded("already-ok", skill("steady"))],
    [failed("recover-a", "old a"), failed("recover-b", "old b")],
  );
  const after = result([
    loaded("recover-b", skill("shared"), tool("docs", "read")),
    loaded("recover-a", skill("shared"), skill("fresh-name")),
    loaded("already-ok", skill("steady")),
  ]);

  assert.deepEqual(reconcilePinnedResults(before, after), [
    {
      belt: "recover-b",
      status: "recovered",
      items: ["shared", "docs/read"],
    },
    {
      belt: "recover-a",
      status: "recovered",
      items: ["shared", "fresh-name"],
    },
  ]);
});

test("reports unavailable pins, changed reasons, newly failed pins, and removals distinctly", () => {
  const before = result(
    [loaded("became-unavailable", skill("was-ready"))],
    [
      failed("same", "still blocked"),
      failed("changed", "old reason", "refused"),
      failed("removed", "no longer selected"),
    ],
  );
  const after = result(
    [],
    [
      failed("became-unavailable", "newly blocked", "waiting"),
      failed("same", "still blocked"),
      failed("changed", "new reason", "failed"),
      failed("fresh-failure", "newly selected and blocked"),
    ],
  );

  assert.deepEqual(reconcilePinnedResults(before, after), [
    {
      belt: "became-unavailable",
      status: "newly-failed",
      reason: "newly blocked",
    },
    { belt: "same", status: "unavailable", reason: "still blocked" },
    {
      belt: "changed",
      status: "failure-changed",
      previousReason: "old reason",
      reason: "new reason",
    },
    {
      belt: "fresh-failure",
      status: "newly-failed",
      reason: "newly selected and blocked",
    },
    {
      belt: "removed",
      status: "removed",
      previousReason: "no longer selected",
    },
  ]);
});

test("an empty later selection marks every earlier pin removed", () => {
  assert.deepEqual(
    reconcilePinnedResults(
      result([loaded("one", skill("one"))], [failed("two", "blocked")]),
      result(),
    ),
    [
      { belt: "one", status: "removed" },
      { belt: "two", status: "removed", previousReason: "blocked" },
    ],
  );
});

test("recovered rows contain only later returned names, with no previous failure reason", () => {
  const rows = reconcilePinnedResults(
    result([], [failed("recover", "sensitive old detail")]),
    result([loaded("recover", skill("actual-later-name"))]),
  );
  assert.deepEqual(rows, [
    { belt: "recover", status: "recovered", items: ["actual-later-name"] },
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /sensitive old detail/);
});

test("compares synthetic waiting, refusal, timeout, and success load outcomes", async () => {
  const run = (belts, answers, startTimer) =>
    loadPinnedBelts({
      belts,
      timeoutMs: 17,
      startTimer,
      load: async (belt, options) => {
        assert.equal(options.cause, "automatic");
        return answers[belt];
      },
    });
  const noTimeout = () => () => {};

  const first = await run(
    ["wait", "refuse", "success"],
    {
      wait: { status: "waiting", message: "approval pending" },
      refuse: { status: "refused", message: "declined" },
      success: { status: "loaded", items: [skill("returned")] },
    },
    noTimeout,
  );
  const pending = new Promise(() => {});
  let timerCount = 0;
  const timedOut = await run(
    ["wait", "refuse", "success"],
    {
      wait: pending,
      refuse: { status: "refused", message: "declined" },
      success: { status: "loaded", items: [skill("returned")] },
    },
    (callback, ms) => {
      assert.equal(ms, 17);
      if (timerCount++ === 0) queueMicrotask(callback);
      return () => {};
    },
  );

  assert.deepEqual(first, {
    loaded: [loaded("success", skill("returned"))],
    notLoaded: [
      failed("wait", "approval pending", "waiting"),
      failed("refuse", "declined", "refused"),
    ],
  });
  assert.deepEqual(timedOut, {
    loaded: [loaded("success", skill("returned"))],
    notLoaded: [
      failed("wait", "Load timed out.", "timed-out"),
      failed("refuse", "declined", "refused"),
    ],
  });
  assert.deepEqual(reconcilePinnedResults(first, timedOut), [
    {
      belt: "wait",
      status: "failure-changed",
      previousReason: "approval pending",
      reason: "Load timed out.",
    },
    { belt: "refuse", status: "unavailable", reason: "declined" },
  ]);
});
