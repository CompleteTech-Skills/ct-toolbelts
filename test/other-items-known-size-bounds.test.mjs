import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import {
  loadedItemsWithKnownSizeBounds,
  otherItemsKnownSizeBounds,
  otherItemsKnownSizeBoundsSection,
} from "../packages/picker/src/other-items-known-size-bounds.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const loaded = [{ id: "a", kind: "tool", name: "shared", tokens: 800 }];
const staying = [{ id: "b", kind: "skill", name: "retained", tokens: 200 }];
function score({ loaded, staying }) {
  return calculateLoadScore({
    items: [
      ...loaded.map((row) => ({ ...row, loaded: true })),
      ...staying.map((row) => ({ ...row, loaded: false, inContext: true })),
    ],
    totalContext: 10_000,
  });
}
const snapshot = {
  loaded,
  staying,
  warning: describeScore(score({ loaded, staying }), {
    estimate: true,
    personPresent: true,
  }),
};

function sectionHtml(report) {
  const section = otherItemsKnownSizeBoundsSection(report, snapshot);
  assert.equal(section.tag, "section");
  const html = renderNodes([section]);
  assert.doesNotMatch(html, /<(form|button|input|select|a)\b/i);
  return html;
}

test("omits an absent report and distinguishes unavailable and empty inventories", () => {
  assert.deepEqual(
    loadedItemsWithKnownSizeBounds(snapshot, undefined, "Updated"),
    loadedItemsView(snapshot, "Updated"),
  );
  const unavailable = { supported: false, reason: "No report & no sizes" };
  assert.deepEqual(
    otherItemsKnownSizeBounds(unavailable, snapshot),
    unavailable,
  );
  assert.match(
    sectionHtml(unavailable),
    /unavailable.*No report &amp; no sizes/,
  );
  const empty = sectionHtml({ supported: true, items: [] });
  assert.match(empty, /No items outside Tool Belts/);
  assert.doesNotMatch(empty, /<li>|unavailable|0 tokens/);
  assert.equal(
    sectionHtml({ supported: true, items: [...loaded, ...staying] }),
    empty,
  );
});

test("entirely unknown sizes have neither estimates nor ranks", () => {
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "notes", tokens: null },
      { kind: "tool", name: "find", tokens: null },
    ],
  };
  const bounds = otherItemsKnownSizeBounds(report, snapshot);
  assert.deepEqual(bounds.knownItems, []);
  assert.equal(bounds.unknownCount, 2);
  const html = sectionHtml(report);
  assert.match(html, /No sizes were reported/);
  assert.match(html, /skill notes.*size unknown/);
  assert.match(html, /tool find.*size unknown/);
  assert.doesNotMatch(html, /tokens|rank \d/i);
});

const partial = {
  supported: true,
  items: [
    { kind: "tool", name: "shared", tokens: 9999 },
    { kind: "skill", name: "retained", tokens: null },
    { kind: "tool", name: "zero", tokens: 0 },
    { kind: "skill", name: "shared", tokens: 40 },
    { kind: "tool", name: "a & b", tokens: null },
    { kind: "skill", name: "shared", tokens: 40 },
    { kind: "skill", name: "notes", tokens: null },
  ],
};

test("filters before ranking, preserving ties, repeated names and known zero", () => {
  const original = structuredClone(partial);
  const bounds = otherItemsKnownSizeBounds(partial, snapshot);
  assert.deepEqual(
    bounds.knownItems.map(
      ({ name, position, knownRank, possibleRankRange }) => [
        name,
        position,
        knownRank,
        possibleRankRange,
      ],
    ),
    [
      ["shared", 2, 1, [1, 3]],
      ["shared", 4, 1, [1, 3]],
      ["zero", 1, 3, [3, 5]],
    ],
  );
  assert.deepEqual(
    bounds.unknownItems.map((item) => item.name),
    ["a & b", "notes"],
  );
  const html = sectionHtml(partial);
  assert.match(html, /smaller or equal.*larger/);
  assert.match(html, /Equal estimates share a rank/);
  assert.equal(html.match(/skill shared/g)?.length, 2);
  assert.match(
    html,
    /40 estimated tokens\. Rank 1 of 3 known sizes\. Possible rank 1 to 3/,
  );
  assert.match(
    html,
    /tool zero.*0 estimated tokens\. Rank 3 of 3 known sizes\. Possible rank 3 to 5/,
  );
  assert.match(html, /tool a &amp; b.*size unknown\.<\/li>/);
  assert.doesNotMatch(html, /tool shared|retained|9999/);
  assert.deepEqual(partial, original);
});

test("a complete follow-up report resolves the ranges and reorders items", () => {
  const complete = structuredClone(partial);
  complete.items[4].tokens = 60;
  complete.items[6].tokens = 1;
  const before = otherItemsKnownSizeBounds(partial, snapshot);
  const after = otherItemsKnownSizeBounds(complete, snapshot);
  assert.deepEqual(
    after.knownItems.map(({ name, knownRank, possibleRankRange }) => [
      name,
      knownRank,
      possibleRankRange,
    ]),
    [
      ["a & b", 1, [1, 1]],
      ["shared", 2, [2, 2]],
      ["shared", 2, [2, 2]],
      ["notes", 4, [4, 4]],
      ["zero", 5, [5, 5]],
    ],
  );
  assert.equal(after.unknownCount, 0);
  assert.equal(before.unknownCount, 2);
  const html = sectionHtml(complete);
  assert.match(html, /1 estimated token\. Rank 4 of 5/);
  assert.doesNotMatch(html, /Possible rank|unknown/);
});

test("adding the section leaves the score, notice and loaded controls unchanged", () => {
  const before = score(snapshot);
  const base = loadedItemsView(snapshot, "Refreshed");
  const view = loadedItemsWithKnownSizeBounds(snapshot, partial, "Refreshed");
  assert.deepEqual(view, {
    ...base,
    body: [...base.body, otherItemsKnownSizeBoundsSection(partial, snapshot)],
  });
  assert.deepEqual(score(snapshot), before);
  const html = renderNodes([view.body.at(-1)]);
  assert.match(html, /outside Tool Belts/);
  assert.match(html, /do not change the load score/);
  assert.doesNotMatch(html, /<(form|button|input|select|a)\b/i);
});

test("invalid sizes fail validation without changing the snapshot", () => {
  const original = structuredClone(snapshot);
  for (const tokens of [-1, NaN, Infinity]) {
    const report = {
      supported: true,
      items: [{ kind: "tool", name: "bad", tokens }],
    };
    assert.throws(
      () => loadedItemsWithKnownSizeBounds(snapshot, report),
      RangeError,
    );
  }
  assert.deepEqual(snapshot, original);
});
