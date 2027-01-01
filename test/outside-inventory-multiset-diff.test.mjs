import test from "node:test";
import assert from "node:assert/strict";
import {
  compareOtherInventories,
  otherInventoryChangesSection,
} from "../packages/picker/src/other-inventory-changes.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const report = (items) => ({ supported: true, items });
const item = (kind, name, tokens) => ({ kind, name, tokens });

function permutations(values) {
  if (values.length < 2) return [values];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (tail) => [value, ...tail],
    ),
  );
}

function reference(before, after) {
  const added = [];
  const removed = [];
  const newlyEstimated = [];
  const keys = new Set(
    [...before, ...after].map((entry) => `${entry.kind}\0${entry.name}`),
  );

  for (const key of keys) {
    const compareSize = (a, b) => {
      if (a.tokens === null) return b.tokens === null ? 0 : 1;
      if (b.tokens === null) return -1;
      return a.tokens - b.tokens;
    };
    const oldItems = before
      .filter((entry) => `${entry.kind}\0${entry.name}` === key)
      .sort(compareSize);
    const newItems = after
      .filter((entry) => `${entry.kind}\0${entry.name}` === key)
      .sort(compareSize);
    const remainingOld = [...oldItems];
    const remainingNew = [...newItems];
    for (let index = remainingOld.length - 1; index >= 0; index -= 1) {
      const match = remainingNew.findIndex(
        (entry) => entry.tokens === remainingOld[index].tokens,
      );
      if (match !== -1) {
        remainingOld.splice(index, 1);
        remainingNew.splice(match, 1);
      }
    }
    for (let index = remainingOld.length - 1; index >= 0; index -= 1) {
      if (remainingOld[index].tokens !== null) continue;
      const match = remainingNew.findIndex((entry) => entry.tokens !== null);
      if (match !== -1) {
        newlyEstimated.push(remainingNew[match]);
        remainingOld.splice(index, 1);
        remainingNew.splice(match, 1);
      }
    }
    const paired = Math.min(remainingOld.length, remainingNew.length);
    removed.push(...remainingOld.slice(paired));
    added.push(...remainingNew.slice(paired));
  }
  const sort = (a, b) => {
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    if (a.tokens === null) return b.tokens === null ? 0 : 1;
    if (b.tokens === null) return -1;
    return a.tokens - b.tokens;
  };
  added.sort(sort);
  removed.sort(sort);
  newlyEstimated.sort(sort);
  return { comparable: true, added, removed, newlyEstimated };
}

test("matches duplicate labels like a reference matcher across permutations", () => {
  const before = [
    item("tool", "repeat", null),
    item("tool", "repeat", 0),
    item("tool", "repeat", 4),
    item("skill", "repeat", 2),
  ];
  const after = [
    item("tool", "repeat", 0),
    item("tool", "repeat", 7),
    item("tool", "repeat", null),
    item("skill", "repeat", 2),
    item("tool", "repeat", 9),
  ];
  for (const oldOrder of permutations(before)) {
    for (const newOrder of permutations(after)) {
      assert.deepEqual(
        compareOtherInventories(report(oldOrder), report(newOrder)),
        reference(oldOrder, newOrder),
      );
    }
  }
});

test("large repeated-name reports preserve counts and separate estimate changes", () => {
  const before = [
    ...Array.from({ length: 12_000 }, () => item("tool", "same", null)),
    ...Array.from({ length: 8_000 }, (_, index) =>
      item("skill", "same", index % 2 === 0 ? 0 : 1),
    ),
    item("tool", "removed", 8),
  ];
  const after = [
    ...Array.from({ length: 12_000 }, (_, index) =>
      item("tool", "same", index % 2 === 0 ? 0 : 3),
    ),
    ...Array.from({ length: 7_999 }, (_, index) =>
      item("skill", "same", index % 2 === 0 ? 0 : 1),
    ),
    item("skill", "same", 5),
    item("tool", "added", 9),
  ];
  const changes = compareOtherInventories(report(before), report(after));
  assert.equal(changes.comparable, true);
  if (!changes.comparable) return;
  assert.equal(changes.newlyEstimated.length, 12_000);
  assert.deepEqual(changes.removed, [item("tool", "removed", 8)]);
  assert.deepEqual(changes.added, [item("tool", "added", 9)]);
  assert.equal(
    changes.newlyEstimated.every((entry) => entry.tokens !== null),
    true,
  );
  const html = renderNodes([otherInventoryChangesSection(changes)]);
  assert.match(html, /Added/);
  assert.match(html, /Removed/);
  assert.match(html, /Newly available size estimates/);
  assert.match(html, /tool same: about 0 tokens \(estimate\)/);
  assert.match(html, /tool added: about 9 tokens \(estimate\)/);
});
