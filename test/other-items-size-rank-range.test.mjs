import test from "node:test";
import assert from "node:assert/strict";
import {
  otherItemsSizeRankRangeSection,
  rankOtherItemSizes,
} from "../packages/picker/src/other-items-size-rank-range.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const html = (report) => renderNodes([otherItemsSizeRankRangeSection(report)]);

function collectTags(node, tags = []) {
  if (typeof node === "string") return tags;
  tags.push(node.tag);
  for (const child of node.children) collectTags(child, tags);
  return tags;
}

test("shows largest known tool rank and range with unknown neighbours", () => {
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "large", tokens: 900 },
      { kind: "skill", name: "unknown-a", tokens: null },
      { kind: "tool", name: "small", tokens: 200 },
      { kind: "skill", name: "unknown-b", tokens: null },
    ],
  };
  const result = rankOtherItemSizes(report);
  assert.equal(result.supported, true);
  assert.deepEqual(
    result.knownItems.map(({ position, knownRank, possibleRankRange }) => ({
      position,
      knownRank,
      possibleRankRange,
    })),
    [
      { position: 1, knownRank: 1, possibleRankRange: [1, 3] },
      { position: 3, knownRank: 2, possibleRankRange: [2, 4] },
    ],
  );
  const rendered = html(report);
  assert.match(
    rendered,
    /tool large \[report position 1\].*rank 1st.*possible rank 1st–3rd/,
  );
  assert.match(rendered, /2 items with missing size/);
  assert.match(rendered, /do not change the load score/);
  assert.deepEqual(
    collectTags(otherItemsSizeRankRangeSection(report)).filter((tag) =>
      ["button", "form", "input", "select"].includes(tag),
    ),
    [],
  );
});

test("ties equal skills and retains repeated labels by kind and position", () => {
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "repeat", tokens: 500 },
      { kind: "skill", name: "repeat", tokens: 500 },
      { kind: "tool", name: "repeat", tokens: 500 },
      { kind: "skill", name: "after", tokens: 100 },
    ],
  };
  const result = rankOtherItemSizes(report);
  assert.equal(result.supported, true);
  assert.deepEqual(
    result.knownItems.map(({ kind, name, position, knownRank }) => ({
      kind,
      name,
      position,
      knownRank,
    })),
    [
      { kind: "skill", name: "repeat", position: 1, knownRank: 1 },
      { kind: "skill", name: "repeat", position: 2, knownRank: 1 },
      { kind: "tool", name: "repeat", position: 3, knownRank: 1 },
      { kind: "skill", name: "after", position: 4, knownRank: 4 },
    ],
  );
  assert.equal(
    (html(report).match(/skill repeat \[report position/g) ?? []).length,
    2,
  );
  assert.match(html(report), /1st \(tied\)/);
});

test("distinguishes measured zero from missing and handles unsupported reports", () => {
  const zero = {
    supported: true,
    items: [{ kind: "tool", name: "zero", tokens: 0 }],
  };
  const missing = {
    supported: true,
    items: [{ kind: "tool", name: "gap", tokens: null }],
  };
  assert.match(html(zero), /about 0 tokens/);
  assert.match(html(missing), /size not known/);
  assert.doesNotMatch(html(missing), /about 0 tokens/);

  const unsupported = { supported: false, reason: "not reported" };
  const ranked = rankOtherItemSizes(unsupported);
  assert.deepEqual(ranked, { supported: false, reason: "not reported" });
  assert.match(html(unsupported), /Ranks unavailable/);
  assert.doesNotMatch(html(unsupported), /rank 1st/);
});

test("a refresh filling every size removes rank uncertainty", () => {
  const before = {
    supported: true,
    items: [
      { kind: "tool", name: "known", tokens: 300 },
      { kind: "skill", name: "gap", tokens: null },
    ],
  };
  const after = {
    supported: true,
    items: [
      { kind: "tool", name: "known", tokens: 300 },
      { kind: "skill", name: "gap", tokens: 600 },
    ],
  };
  const beforeResult = rankOtherItemSizes(before);
  const afterResult = rankOtherItemSizes(after);
  assert.equal(beforeResult.supported, true);
  assert.equal(afterResult.supported, true);
  assert.deepEqual(beforeResult.knownItems[0].possibleRankRange, [1, 2]);
  assert.deepEqual(
    afterResult.knownItems.map(({ name, knownRank, possibleRankRange }) => ({
      name,
      knownRank,
      possibleRankRange,
    })),
    [
      { name: "gap", knownRank: 1, possibleRankRange: [1, 1] },
      { name: "known", knownRank: 2, possibleRankRange: [2, 2] },
    ],
  );
  assert.deepEqual(collectTags(otherItemsSizeRankRangeSection(after)), [
    "section",
    "h2",
    "p",
    "ul",
    "li",
    "li",
  ]);
});
