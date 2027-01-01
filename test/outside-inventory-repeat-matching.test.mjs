import test from "node:test";
import assert from "node:assert/strict";
import {
  compareOtherInventories,
  otherInventoryChangesSection,
} from "../packages/picker/src/other-inventory-changes.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const report = (items) => ({ supported: true, items });
const item = (kind, name, tokens) => ({ kind, name, tokens });

function compareLabel(a, b) {
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.tokens === null && b.tokens !== null) return 1;
  if (a.tokens !== null && b.tokens === null) return -1;
  if (a.tokens === null || b.tokens === null) return 0;
  return a.tokens - b.tokens;
}

/** Simple independent reference matcher for small inputs. */
function referenceCompare(previousItems, currentItems) {
  const keys = new Set();
  const group = (items) => {
    const map = new Map();
    for (const entry of items) {
      const key = `${entry.kind}\0${entry.name}`;
      keys.add(key);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(entry);
    }
    for (const list of map.values()) list.sort(compareLabel);
    return map;
  };

  const before = group(previousItems);
  const after = group(currentItems);
  const added = [];
  const removed = [];
  const newlyEstimated = [];

  for (const key of keys) {
    const oldList = [...(before.get(key) ?? [])];
    const newList = [...(after.get(key) ?? [])];

    // 1. Reserve exact size matches (including null with null).
    for (let i = oldList.length - 1; i >= 0; i -= 1) {
      const idx = newList.findIndex(
        (candidate) => candidate.tokens === oldList[i].tokens,
      );
      if (idx >= 0) {
        oldList.splice(i, 1);
        newList.splice(idx, 1);
      }
    }
    oldList.reverse();

    // 2. Match remaining unknown sizes to remaining estimates in order.
    const stillOld = [];
    for (const oldEntry of oldList) {
      if (oldEntry.tokens === null) {
        const idx = newList.findIndex((candidate) => candidate.tokens !== null);
        if (idx >= 0) {
          newlyEstimated.push(newList.splice(idx, 1)[0]);
          continue;
        }
      }
      stillOld.push(oldEntry);
    }

    // 3. Pair remaining revisions; only surplus occurrences are churn.
    const paired = Math.min(stillOld.length, newList.length);
    for (let i = paired; i < stillOld.length; i += 1) removed.push(stillOld[i]);
    for (let i = paired; i < newList.length; i += 1) added.push(newList[i]);
  }

  added.sort(compareLabel);
  removed.sort(compareLabel);
  newlyEstimated.sort(compareLabel);
  return { comparable: true, added, removed, newlyEstimated };
}

function permutations(values) {
  if (values.length <= 1) return [values];
  const out = [];
  for (let i = 0; i < values.length; i += 1) {
    const rest = values.slice(0, i).concat(values.slice(i + 1));
    for (const perm of permutations(rest)) {
      out.push([values[i], ...perm]);
    }
  }
  return out;
}

test("small permutations match the independent reference matcher across kinds, zeros, and multiple unknowns", () => {
  const cases = [
    {
      name: "zeros, unknowns, and revisions for one tool",
      before: [
        item("tool", "dup", 0),
        item("tool", "dup", null),
        item("tool", "dup", null),
        item("tool", "dup", 15),
      ],
      after: [
        item("tool", "dup", 0),
        item("tool", "dup", 5),
        item("tool", "dup", null),
        item("tool", "dup", 20),
      ],
    },
    {
      name: "surplus additions and removals with both kinds",
      before: [
        item("skill", "shared", null),
        item("skill", "shared", 10),
        item("tool", "shared", 0),
        item("tool", "shared", null),
      ],
      after: [
        item("skill", "shared", 0),
        item("skill", "shared", 10),
        item("skill", "shared", 25),
        item("tool", "shared", null),
      ],
    },
    {
      name: "more unknowns than estimates on the previous side",
      before: [
        item("skill", "repeat", null),
        item("skill", "repeat", null),
        item("skill", "repeat", null),
      ],
      after: [item("skill", "repeat", 0), item("skill", "repeat", 12)],
    },
  ];

  for (const testCase of cases) {
    const expected = referenceCompare(testCase.before, testCase.after);
    const beforePerms = permutations(testCase.before);
    const afterPerms = permutations(testCase.after);
    for (const prev of beforePerms) {
      for (const curr of afterPerms) {
        const actual = compareOtherInventories(report(prev), report(curr));
        assert.deepEqual(actual, expected, testCase.name);
      }
    }
  }
});

test("large repeated group runs efficiently without passing surplus lists as arguments", () => {
  const count = 4000;
  const previousItems = [];
  const currentItems = [];

  // Exact matches (including zeros and unknowns), newly estimated, and a large surplus.
  for (let i = 0; i < count; i += 1) {
    previousItems.push(item("tool", "repeated", i % 2 === 0 ? 0 : null));
    currentItems.push(item("tool", "repeated", i % 2 === 0 ? 0 : 10 + (i % 7)));
  }
  // Extra surplus additions beyond any stack-argument limit concern.
  const surplusAdded = 150000;
  for (let i = 0; i < surplusAdded; i += 1) {
    currentItems.push(item("tool", "repeated", 1000 + (i % 5)));
  }
  // Extra surplus removals for another repeated skill group.
  const surplusRemoved = 150000;
  for (let i = 0; i < surplusRemoved; i += 1) {
    previousItems.push(item("skill", "gone-bulk", i % 3 === 0 ? null : 50));
  }

  const changes = compareOtherInventories(
    report(previousItems),
    report(currentItems),
  );
  assert.equal(changes.comparable, true);
  assert.equal(changes.newlyEstimated.length, count / 2);
  assert.equal(changes.added.length, surplusAdded);
  assert.equal(changes.removed.length, surplusRemoved);

  // Verify stable sort order: by kind, name, tokens ascending, nulls last.
  for (let i = 1; i < changes.newlyEstimated.length; i += 1) {
    assert.ok(
      compareLabel(changes.newlyEstimated[i - 1], changes.newlyEstimated[i]) <=
        0,
    );
  }
  for (let i = 1; i < changes.added.length; i += 1) {
    assert.ok(compareLabel(changes.added[i - 1], changes.added[i]) <= 0);
  }
  for (let i = 1; i < changes.removed.length; i += 1) {
    assert.ok(compareLabel(changes.removed[i - 1], changes.removed[i]) <= 0);
  }
});

test("section describes estimates without unload actions and handles a report becoming unavailable", () => {
  const previous = report([
    item("tool", "repeated", null),
    item("tool", "repeated", 0),
    item("skill", "repeated", 10),
  ]);
  const current = report([
    item("tool", "repeated", 0),
    item("tool", "repeated", 25),
    item("skill", "repeated", 10),
    item("skill", "repeated", null),
  ]);

  const changes = compareOtherInventories(previous, current);
  assert.deepEqual(changes, {
    comparable: true,
    added: [item("skill", "repeated", null)],
    removed: [],
    newlyEstimated: [item("tool", "repeated", 25)],
  });

  const html = renderNodes([otherInventoryChangesSection(changes)]);
  assert.match(html, /about 25 tokens \(estimate\)/);
  assert.match(html, /Size not known/);
  assert.match(html, /Repeated kind and name labels are counted/);
  assert.doesNotMatch(
    html,
    /<\/(?:button|form|input|select|a)>|<button\b|<form\b|<input\b|<select\b|<a\b/i,
  );
  assert.doesNotMatch(html, /\bunload\b/i);

  const unavailable = compareOtherInventories(previous, {
    supported: false,
    reason: "report dropped",
  });
  assert.deepEqual(unavailable, {
    comparable: false,
    reason: "report dropped",
  });
  const unavailableHtml = renderNodes([
    otherInventoryChangesSection(unavailable),
  ]);
  assert.match(unavailableHtml, /Comparison unavailable: report dropped/);
  assert.match(unavailableHtml, /No additions or removals are inferred/);
  assert.doesNotMatch(unavailableHtml, /Added:|Removed:/);
});
