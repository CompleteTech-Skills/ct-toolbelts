import assert from "node:assert/strict";
import test from "node:test";
import { buildMergeSourceRankCrosswalk } from "../packages/core/src/merge-source-rank-crosswalk.ts";

function listing(source, name, listingUrl, repo = "github.com/example/skills") {
  return { source, name, listingUrl, repo, path: "skills/shared" };
}

function fieldKey(row) {
  return JSON.stringify([
    row.source,
    row.name,
    row.listingUrl,
    row.repo ?? null,
    row.path ?? null,
    row.refAndPath ?? null,
    row.contentHash ?? null,
  ]);
}

// Deliberately straightforward slot-array model for small output comparisons.
function referenceAttributions(groups, ordered) {
  const byObject = new Map();
  const slotsByKey = new Map();
  groups.forEach((group, groupIndex) => {
    for (const row of group.listings) {
      const objectGroups = byObject.get(row) ?? new Set();
      objectGroups.add(groupIndex);
      byObject.set(row, objectGroups);
      const key = fieldKey(row);
      const slots = slotsByKey.get(key) ?? [];
      slots.push(groupIndex);
      slotsByKey.set(key, slots);
    }
  });

  const out = new Array(ordered.length);
  const pending = [];
  for (let index = 0; index < ordered.length; index += 1) {
    const row = ordered[index];
    const refGroups = byObject.get(row);
    if (refGroups === undefined) {
      pending.push(index);
      continue;
    }
    if (refGroups.size !== 1) {
      out[index] = {
        status: "ambiguous",
        ids: [...refGroups].map((g) => groups[g].id),
      };
      continue;
    }
    const groupIndex = [...refGroups][0];
    const slots = slotsByKey.get(fieldKey(row)) ?? [];
    const slotIndex = slots.indexOf(groupIndex);
    if (slotIndex < 0) out[index] = { status: "unmatched" };
    else {
      slots.splice(slotIndex, 1);
      out[index] = { status: "attributed", id: groups[groupIndex].id };
    }
  }

  const cursors = new Map();
  for (const index of pending) {
    const key = fieldKey(ordered[index]);
    const slots = slotsByKey.get(key) ?? [];
    const cursor = cursors.get(key) ?? 0;
    const distinct = [...new Set(slots.slice(cursor))];
    if (distinct.length === 0) out[index] = { status: "unmatched" };
    else if (distinct.length > 1) {
      out[index] = {
        status: "ambiguous",
        ids: distinct.map((g) => groups[g].id),
      };
    } else {
      out[index] = { status: "attributed", id: groups[distinct[0]].id };
      cursors.set(key, cursor + 1);
    }
  }
  return out;
}

function actualAttributions(crosswalk, ordered) {
  const byIndex = new Array(ordered.length);
  for (const entry of crosswalk.entries) {
    for (const site of entry.sites) {
      for (const occurrence of site.occurrences) {
        byIndex[occurrence.inputIndex] = { status: "attributed", id: entry.id };
      }
    }
  }
  for (const item of crosswalk.ambiguousPositions) {
    byIndex[item.inputIndex] = {
      status: "ambiguous",
      ids: item.candidateGroupIds,
    };
  }
  for (const item of crosswalk.unmatchedPositions) {
    byIndex[item.inputIndex] = { status: "unmatched" };
  }
  return byIndex;
}

test("preserves exact reference priority and cloned fallback with excess repeats", () => {
  const originalA = listing("alpha", "shared", "https://alpha.example/shared");
  const originalB = listing("beta", "shared", "https://beta.example/shared");
  const groups = [
    {
      id: "origin-a",
      name: "shared",
      origin: { repo: originalA.repo, path: originalA.path },
      foundOn: ["alpha"],
      listings: [originalA],
    },
    {
      id: "origin-b",
      name: "shared",
      origin: { repo: originalB.repo, path: originalB.path },
      foundOn: ["beta"],
      listings: [originalB],
    },
  ];
  const ordered = [
    { ...originalA },
    originalB,
    { ...originalA },
    originalA,
    { ...originalB },
    { ...originalA },
    originalB,
    { ...originalB },
  ];

  const crosswalk = buildMergeSourceRankCrosswalk(groups, ordered);
  assert.deepEqual(
    actualAttributions(crosswalk, ordered),
    referenceAttributions(groups, ordered),
  );
  assert.equal(crosswalk.summary.allPositionsAccountedOnce, true);
  assert.equal(crosswalk.summary.unmatchedPositionCount, 6);
});

test("keeps distinct same-name origins aligned through cloned fallback", () => {
  const first = listing(
    "catalog",
    "twin",
    "https://catalog.example/twin-one",
    "github.com/one/skills",
  );
  const second = listing(
    "catalog",
    "twin",
    "https://catalog.example/twin-two",
    "github.com/two/skills",
  );
  const cloneFirst = { ...first };
  const cloneSecond = { ...second };
  const groups = [
    {
      id: "one",
      name: "twin",
      origin: { repo: first.repo, path: first.path },
      foundOn: ["catalog"],
      listings: [first, first],
    },
    {
      id: "two",
      name: "twin",
      origin: { repo: second.repo, path: second.path },
      foundOn: ["catalog"],
      listings: [second, second],
    },
  ];
  const ordered = [cloneFirst, first, cloneSecond, second];
  const crosswalk = buildMergeSourceRankCrosswalk(groups, ordered);

  assert.deepEqual(
    actualAttributions(crosswalk, ordered),
    referenceAttributions(groups, ordered),
  );
  assert.equal(crosswalk.entries[0].name, crosswalk.entries[1].name);
  assert.deepEqual(
    crosswalk.entries.map((entry) => entry.attribution.repo),
    ["github.com/one/skills", "github.com/two/skills"],
  );
});

test("handles thousands of repeated slots with bounded per-group work", () => {
  const repeated = listing("large", "repeat", "https://large.example/repeat");
  const smaller = listing("small", "repeat", "https://small.example/repeat");
  const groups = [
    {
      id: "large-group",
      name: "repeat",
      origin: { repo: repeated.repo, path: repeated.path },
      foundOn: ["large"],
      listings: [repeated],
    },
    {
      id: "small-group",
      name: "repeat",
      origin: { repo: smaller.repo, path: smaller.path },
      foundOn: ["small"],
      listings: [smaller],
    },
  ];
  const ordered = [
    repeated,
    ...Array.from({ length: 5_000 }, () => repeated),
    smaller,
  ];
  let searchedSlots = 0;
  let shiftedSlots = 0;
  const originalIndexOf = Array.prototype.indexOf;
  const originalSplice = Array.prototype.splice;
  Array.prototype.indexOf = function (...args) {
    searchedSlots += this.length;
    return originalIndexOf.apply(this, args);
  };
  Array.prototype.splice = function (...args) {
    shiftedSlots += this.length;
    return originalSplice.apply(this, args);
  };
  try {
    const crosswalk = buildMergeSourceRankCrosswalk(groups, ordered);
    assert.equal(crosswalk.summary.attributedPositionCount, 2);
    assert.equal(crosswalk.summary.unmatchedPositionCount, 5_000);
    assert.equal(crosswalk.entries[0].totalOccurrences, 1);
    assert.equal(crosswalk.entries[1].totalOccurrences, 1);
  } finally {
    Array.prototype.indexOf = originalIndexOf;
    Array.prototype.splice = originalSplice;
  }
  assert.equal(searchedSlots, 0);
  assert.equal(shiftedSlots, 0);
});
