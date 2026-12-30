import test from "node:test";
import assert from "node:assert/strict";
import {
  loadPinnedBelts,
  pinnedInstructions,
} from "../packages/server/src/pinned-load.ts";

const item = (name) => ({ kind: "skill", name, shown: name });
const loaded = (...names) => ({ status: "loaded", items: names.map(item) });

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("loads distinct belts one at a time in order with automatic cause", async () => {
  const calls = [];
  const result = await loadPinnedBelts({
    belts: ["first", "second", "first"],
    async load(belt, options) {
      calls.push([belt, options.cause]);
      return loaded(belt);
    },
  });
  assert.deepEqual(calls, [
    ["first", "automatic"],
    ["second", "automatic"],
  ]);
  assert.deepEqual(
    result.loaded.map(({ belt }) => belt),
    ["first", "second"],
  );
});

test("records waiting belts and continues to the next belt", async () => {
  const calls = [];
  const result = await loadPinnedBelts({
    belts: ["waiting", "ready"],
    async load(belt) {
      calls.push(belt);
      return belt === "waiting"
        ? { status: "waiting", message: "approval needed" }
        : loaded("ready-skill");
    },
  });
  assert.deepEqual(calls, ["waiting", "ready"]);
  assert.deepEqual(result.notLoaded, [
    { belt: "waiting", status: "waiting", reason: "approval needed" },
  ]);
  assert.deepEqual(
    result.loaded.map(({ belt }) => belt),
    ["ready"],
  );
});

test("records thrown errors and malformed answers as failed", async () => {
  const result = await loadPinnedBelts({
    belts: ["throws", "malformed"],
    async load(belt) {
      if (belt === "throws") throw new Error("load broke");
      return { status: "loaded", items: "bad" };
    },
  });
  assert.deepEqual(
    result.notLoaded.map(({ belt, status }) => [belt, status]),
    [
      ["throws", "failed"],
      ["malformed", "failed"],
    ],
  );
});

test("times out, aborts, clears its timer, and ignores a late rejection", async () => {
  const late = deferred();
  let callback;
  let cancelCount = 0;
  let timedOutSignal;
  const resultPromise = loadPinnedBelts({
    belts: ["slow", "next"],
    timeoutMs: 17,
    startTimer(cb, ms) {
      assert.equal(ms, 17);
      callback = cb;
      return () => cancelCount++;
    },
    load(belt, options) {
      if (belt === "slow") timedOutSignal = options.signal;
      return belt === "slow" ? late.promise : Promise.resolve(loaded("next"));
    },
  });
  await Promise.resolve();
  callback();
  const result = await resultPromise;
  assert.equal(timedOutSignal.aborted, true);
  assert.equal(cancelCount, 2);
  late.reject(new Error("late"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(result.notLoaded, [
    { belt: "slow", status: "timed-out", reason: "Load timed out." },
  ]);
  assert.deepEqual(
    result.loaded.map(({ belt }) => belt),
    ["next"],
  );
});

test("instructions name loaded and skipped belts without exposing reasons", () => {
  const result = {
    loaded: [
      {
        belt: "one",
        items: [
          item("skill/a"),
          { kind: "tool", server: "srv", name: "tool", shown: "x" },
        ],
      },
    ],
    notLoaded: [{ belt: "two", status: "waiting", reason: "secret reason" }],
  };
  const text = pinnedInstructions("Base.", result);
  assert.equal(
    text,
    "Base. Already loaded: skill/a. Load for tool definitions: srv/tool. Not loaded: two (waiting).",
  );
  assert.doesNotMatch(text, /secret reason/);
});

test("tool lookup mode reports pinned tools as ready", () => {
  const result = {
    loaded: [
      {
        belt: "one",
        items: [{ kind: "tool", server: "srv", name: "tool", shown: "x" }],
      },
    ],
    notLoaded: [],
  };
  assert.equal(
    pinnedInstructions("Base.", result, 250, true),
    "Base. Already loaded: srv/tool.",
  );
});

test("instruction names are sanitized, bounded, and report omitted belts", () => {
  const result = {
    loaded: [
      {
        belt: "belt",
        items: [
          item("bad name"),
          { kind: "tool", server: "srv", name: "format", shown: "x" },
          ...Array.from({ length: 30 }, (_, i) => item(`skill-${i}`)),
        ],
      },
    ],
    notLoaded: [{ belt: "pending", status: "failed", reason: "hidden" }],
  };
  const text = pinnedInstructions("Base", result);
  assert.ok(text.length <= 250, text);
  assert.match(text, /an item/);
  assert.match(text, /Load for tool definitions:/);
  assert.match(text, /Not loaded: pending \(failed\)/);
  assert.match(text, /and \d+ more/);
});

test("keeps the generic skipped-belt fallback within the character limit", () => {
  const result = {
    loaded: [],
    notLoaded: [{ belt: "a", status: "failed", reason: "hidden" }],
  };

  const short = pinnedInstructions("Base.", result, 20);
  assert.equal(short, "Base. Not loaded.");
  assert.ok(short.length <= 20);

  const defaultLimit = pinnedInstructions("A".repeat(240), result);
  assert.match(defaultLimit, /a \(failed\)/);
  assert.ok(!defaultLimit.startsWith("A".repeat(240)));
  assert.ok(defaultLimit.length <= 250);
});

test("reserves space to name loaded items after a long base", () => {
  const result = {
    loaded: [{ belt: "ready", items: [item("skill")] }],
    notLoaded: [],
  };
  const text = pinnedInstructions("A".repeat(300), result);
  assert.match(text, /Already loaded: skill\./);
  assert.ok(text.length <= 250);
});

test("returns the base unchanged when nothing is pinned", () => {
  assert.equal(
    pinnedInstructions("Base", { loaded: [], notLoaded: [] }),
    "Base",
  );
});
