import assert from "node:assert/strict";
import test from "node:test";
import { compareCumulativeDrift } from "../packages/core/src/estimate-cumulative-drift.ts";
import { compareItemEstimates } from "../packages/core/src/item-estimate-comparison.ts";

// Synthetic counts exercise arithmetic only and make no accuracy claims.
function observation(id, context, measuredTokens, source = "synthetic:drift") {
  return { id, context, measuredTokens, source };
}

function expand(sessionId, label, id, context, measuredTokens, source) {
  return {
    sessionId,
    label,
    type: "expand",
    observation: observation(id, context, measuredTokens, source),
  };
}

function release(sessionId, label, id) {
  return { sessionId, label, type: "release", id };
}

function remove(sessionId, label, id) {
  return { sessionId, label, type: "remove", id };
}

function fullReplay(updates) {
  const itemsBySession = new Map();
  const intervalsBySession = new Map();
  const snapshots = [];
  const intervals = [];

  for (let index = 0; index < updates.length; index += 1) {
    const update = updates[index];
    let items = itemsBySession.get(update.sessionId);
    if (items === undefined) {
      items = new Map();
      itemsBySession.set(update.sessionId, items);
    }

    if (update.type === "expand") {
      items.set(update.observation.id, {
        observation: update.observation,
        loaded: true,
      });
    } else if (update.type === "release") {
      items.get(update.id).loaded = false;
    } else {
      items.delete(update.id);
    }

    const comparison = compareItemEstimates(
      [...items.values()].map(({ observation: entry }) => entry),
    );
    let estimatedTokens = 0;
    let measuredTokens = 0;
    for (const item of comparison.items) {
      estimatedTokens += item.estimatedTokens;
      if (item.status === "measured") measuredTokens += item.measuredTokens;
    }
    const measured = comparison.unknownCount === 0;
    const signedDifference = measured ? estimatedTokens - measuredTokens : null;

    snapshots.push({
      index,
      sessionId: update.sessionId,
      label: update.label,
      status: measured ? "measured" : "unknown",
      itemCount: comparison.items.length,
      measuredItemCount: comparison.sampleCount,
      unknownItemCount: comparison.unknownCount,
      estimatedTokens,
      measuredTokens: measured ? measuredTokens : null,
      signedDifference,
    });

    const previous = intervalsBySession.get(update.sessionId);
    const direction =
      signedDifference === null || signedDifference === 0
        ? null
        : signedDifference > 0
          ? "overestimation"
          : "underestimation";
    if (previous !== undefined && direction !== previous.direction) {
      intervals.push({
        ...previous,
        endedAt: { index: previous.endIndex, label: previous.endLabel },
      });
      intervalsBySession.delete(update.sessionId);
    }
    if (direction !== null && signedDifference !== null) {
      const current = intervalsBySession.get(update.sessionId);
      if (current === undefined) {
        intervalsBySession.set(update.sessionId, {
          sessionId: update.sessionId,
          direction,
          startIndex: index,
          startLabel: update.label,
          endIndex: index,
          endLabel: update.label,
          peakSignedDifference: signedDifference,
        });
      } else {
        current.endIndex = index;
        current.endLabel = update.label;
        if (
          Math.abs(signedDifference) > Math.abs(current.peakSignedDifference)
        ) {
          current.peakSignedDifference = signedDifference;
        }
      }
    }
  }

  for (const interval of intervalsBySession.values()) {
    intervals.push({
      ...interval,
      endedAt: { index: interval.endIndex, label: interval.endLabel },
    });
  }
  intervals.sort((left, right) => left.startIndex - right.startIndex);
  return { snapshots, intervals };
}

// estimateItemSize iterates each supplied string once via Symbol.iterator.
function countStringScans(run) {
  const original = String.prototype[Symbol.iterator];
  const scans = new Map();
  try {
    String.prototype[Symbol.iterator] = function () {
      const key = String(this);
      scans.set(key, (scans.get(key) ?? 0) + 1);
      return original.call(this);
    };
    const result = run();
    return { result, scans };
  } finally {
    String.prototype[Symbol.iterator] = original;
  }
}

test("matches full replay across interleaved sessions, Unicode fragments, rereads, and reused IDs", () => {
  const texts = [
    "café",
    "cafe\u0301",
    "abc🧭",
    "a\uD83D", // lone high surrogate fragment
    "\uDE00b", // lone low surrogate fragment
    "𐐷𐐸𐐹",
    "",
  ];
  const updates = [
    // Interleaved expansions across two sessions with Unicode fragments
    expand("s1", "s1-nfc", "item-a", texts[0], 0, "synthetic:a"),
    expand("s2", "s2-nfd", "item-a", texts[1], 3, "synthetic:b"),
    expand("s1", "s1-emoji", "item-b", texts[2], null, "synthetic:a"),
    expand("s2", "s2-surr-hi", "item-b", texts[3], -0, "synthetic:b"),
    // Moving between unknown and measured zero
    expand("s1", "s1-b-zero", "item-b", texts[2], 0, "synthetic:a"),
    expand("s1", "s1-b-unknown", "item-b", texts[2], undefined, "synthetic:a"),
    expand("s1", "s1-b-measured", "item-b", texts[2], 4, "synthetic:a"),
    // Release keeps cost until removal; reread of another item preserves state
    release("s1", "s1-release-a", "item-a"),
    expand("s1", "s1-reread-b", "item-b", texts[2], 6, "synthetic:a"),
    expand("s2", "s2-surr-lo", "item-c", texts[4], 1, "synthetic:b"),
    // Replace released item directly and verify peak sign retention
    expand("s1", "s1-reuse-released", "item-a", texts[5], 10, "synthetic:a"),
    release("s1", "s1-release-a2", "item-a"),
    remove("s1", "s1-remove-a2", "item-a"),
    // Re-add removed ID with empty text and measured zero
    expand("s1", "s1-readd-empty", "item-a", texts[6], 0, "synthetic:a"),
    // Cross zero and flip direction in s2
    expand("s2", "s2-flip-over", "item-a", texts[5], 0, "synthetic:b"),
    release("s2", "s2-release-c", "item-c"),
    remove("s2", "s2-remove-c", "item-c"),
    expand("s2", "s2-balance", "item-a", texts[0], 1, "synthetic:b"),
  ];

  const actual = compareCumulativeDrift(updates);
  const expected = fullReplay(updates);
  assert.deepEqual(actual, expected);

  const serialized = JSON.stringify(actual);
  for (const text of texts) {
    if (text !== "") {
      assert.equal(serialized.includes(text), false);
    }
  }
});

test("replacing measurements subtracts prior contribution between unknown and measured zero", () => {
  const updates = [
    expand("s", "init-unknown", "x", "abcdefgh", null),
    expand("s", "to-zero", "x", "abcdefgh", 0),
    expand("s", "to-neg-zero", "x", "abcd", -0),
    expand("s", "to-unknown-again", "x", "abcd", undefined),
    expand("s", "to-measured-three", "x", "abcd", 3),
    release("s", "release-x", "x"),
    remove("s", "remove-x", "x"),
  ];

  const actual = compareCumulativeDrift(updates);
  assert.deepEqual(actual, fullReplay(updates));
  assert.deepEqual(
    actual.snapshots.map(
      ({
        status,
        itemCount,
        measuredItemCount,
        unknownItemCount,
        estimatedTokens,
        measuredTokens,
        signedDifference,
      }) => ({
        status,
        itemCount,
        measuredItemCount,
        unknownItemCount,
        estimatedTokens,
        measuredTokens,
        signedDifference,
      }),
    ),
    [
      {
        status: "unknown",
        itemCount: 1,
        measuredItemCount: 0,
        unknownItemCount: 1,
        estimatedTokens: 2,
        measuredTokens: null,
        signedDifference: null,
      },
      {
        status: "measured",
        itemCount: 1,
        measuredItemCount: 1,
        unknownItemCount: 0,
        estimatedTokens: 2,
        measuredTokens: 0,
        signedDifference: 2,
      },
      {
        status: "measured",
        itemCount: 1,
        measuredItemCount: 1,
        unknownItemCount: 0,
        estimatedTokens: 1,
        measuredTokens: 0,
        signedDifference: 1,
      },
      {
        status: "unknown",
        itemCount: 1,
        measuredItemCount: 0,
        unknownItemCount: 1,
        estimatedTokens: 1,
        measuredTokens: null,
        signedDifference: null,
      },
      {
        status: "measured",
        itemCount: 1,
        measuredItemCount: 1,
        unknownItemCount: 0,
        estimatedTokens: 1,
        measuredTokens: 3,
        signedDifference: -2,
      },
      {
        status: "measured",
        itemCount: 1,
        measuredItemCount: 1,
        unknownItemCount: 0,
        estimatedTokens: 1,
        measuredTokens: 3,
        signedDifference: -2,
      },
      {
        status: "measured",
        itemCount: 0,
        measuredItemCount: 0,
        unknownItemCount: 0,
        estimatedTokens: 0,
        measuredTokens: 0,
        signedDifference: 0,
      },
    ],
  );
});

test("detects aggregate absolute error overflow across combined measured counts", () => {
  const halfPlus = 5_000_000_000_000_000;

  // Combining two individually valid items overflows safe integer precision.
  assert.throws(
    () =>
      compareCumulativeDrift([
        expand("s", "first", "a", "abcd", halfPlus),
        expand("s", "second", "b", "abcd", halfPlus),
      ]),
    {
      name: "RangeError",
      message: "Aggregate absolute error exceeds safe integer precision",
    },
  );

  // Replacing the same ID subtracts its previous contribution before checking overflow.
  const replaced = compareCumulativeDrift([
    expand("s", "first", "a", "abcd", halfPlus),
    expand("s", "replace-a", "a", "abcd", halfPlus),
  ]);
  assert.equal(replaced.snapshots[1].measuredTokens, halfPlus);
  assert.equal(replaced.snapshots[1].itemCount, 1);

  // Removing a released large item makes room for a new large item.
  const freed = compareCumulativeDrift([
    expand("s", "first", "a", "abcd", halfPlus),
    release("s", "release-a", "a"),
    remove("s", "remove-a", "a"),
    expand("s", "second", "b", "abcd", halfPlus),
  ]);
  assert.equal(freed.snapshots[3].measuredTokens, halfPlus);
  assert.equal(freed.snapshots[3].itemCount, 1);
});

test("does not reread unchanged item texts across long histories", () => {
  const itemCount = 40;
  const updates = [];
  const texts = [];

  for (let i = 0; i < itemCount; i += 1) {
    const text = `entry-${String(i).padStart(3, "0")}-🧭`;
    texts.push(text);
    updates.push(expand("long", `add-${i}`, `id-${i}`, text, i));
  }

  for (let i = 0; i < itemCount; i += 1) {
    updates.push(release("long", `rel-${i}`, `id-${i}`));
  }

  for (let i = 0; i < itemCount; i += 1) {
    updates.push(remove("long", `rem-${i}`, `id-${i}`));
  }

  const { result, scans } = countStringScans(() =>
    compareCumulativeDrift(updates),
  );
  assert.equal(result.snapshots.length, updates.length);
  assert.equal(result.snapshots[result.snapshots.length - 1].itemCount, 0);

  for (const text of texts) {
    assert.equal(
      scans.get(text),
      1,
      `expected unchanged text to be scanned exactly once, got ${scans.get(text)}`,
    );
  }
});

test("rejects invalid release and removal transitions without leaking text", () => {
  const secret = "do-not-leak-this-context";
  assert.throws(
    () =>
      compareCumulativeDrift([
        expand("s", "load", "a", secret, 1),
        remove("s", "premature-remove", "a"),
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );
  assert.throws(
    () =>
      compareCumulativeDrift([
        expand("s", "load", "a", secret, 1),
        release("s", "release-1", "a"),
        release("s", "release-2", "a"),
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );
});
