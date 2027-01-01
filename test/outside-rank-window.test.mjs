import test from "node:test";
import assert from "node:assert/strict";
import {
  OTHER_ITEMS_SIZE_RANK_PAGE_ACTION,
  otherItemsSizeRankRangePageSection,
  otherItemsSizeRankRangeSection,
  paginateOtherItemSizeRanks,
  rankOtherItemSizes,
} from "../packages/picker/src/other-items-size-rank-range.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function listRowTexts(section) {
  return collectElements(section, (el) => el.tag === "li").map((li) =>
    renderNodes(li.children),
  );
}

function pageButtons(section) {
  return collectElements(section, (el) => el.tag === "button").map((btn) =>
    renderNodes(btn.children),
  );
}

function hiddenInputs(form) {
  const inputs = {};
  for (const child of form.children) {
    if (child.tag === "input" && child.attrs.type === "hidden") {
      inputs[child.attrs.name] = child.attrs.value;
    }
  }
  return inputs;
}

function assertNoRowUnloadControls(section) {
  const rows = collectElements(section, (el) => el.tag === "li");
  for (const row of rows) {
    const controls = collectElements(row, (el) =>
      ["button", "form", "input", "select", "a"].includes(el.tag),
    );
    assert.deepEqual(controls, []);
  }
  const rendered = renderNodes([section]);
  assert.doesNotMatch(rendered, /unload\s+button|remove\s+item/i);
  const forms = collectElements(section, (el) => el.tag === "form");
  for (const form of forms) {
    const inputs = hiddenInputs(form);
    assert.equal(inputs.action, OTHER_ITEMS_SIZE_RANK_PAGE_ACTION);
    assert.deepEqual(Object.keys(inputs).sort(), [
      "action",
      "page",
      "pageSize",
    ]);
  }
}

test("ties across a page boundary preserve full rank, tie label, possible range, and namesake positions", () => {
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "top", tokens: 900 },
      { kind: "skill", name: "twin", tokens: 500 },
      { kind: "skill", name: "twin", tokens: 500 },
      { kind: "tool", name: "small", tokens: 100 },
      { kind: "skill", name: "missing-a", tokens: null },
      { kind: "tool", name: "missing-b", tokens: null },
    ],
  };

  const page0 = paginateOtherItemSizeRanks(report, { page: 0, pageSize: 2 });
  const page1 = paginateOtherItemSizeRanks(report, { page: 1, pageSize: 2 });
  assert.equal(page0.supported, true);
  assert.equal(page1.supported, true);

  assert.equal(
    page0.announcement,
    "Showing items 1–2 of 6 (page 1 of 3). 4 with known size, 2 with missing size.",
  );
  assert.equal(
    page1.announcement,
    "Showing items 3–4 of 6 (page 2 of 3). 4 with known size, 2 with missing size.",
  );

  // Both tied namesakes share rank 2 and use full unknownCount (2) -> possible range [2, 4]
  assert.deepEqual(
    page0.knownItems.map(
      ({ name, position, knownRank, possibleRankRange }) => ({
        name,
        position,
        knownRank,
        possibleRankRange,
      }),
    ),
    [
      { name: "top", position: 1, knownRank: 1, possibleRankRange: [1, 3] },
      { name: "twin", position: 2, knownRank: 2, possibleRankRange: [2, 4] },
    ],
  );
  assert.deepEqual(
    page1.knownItems.map(
      ({ name, position, knownRank, possibleRankRange }) => ({
        name,
        position,
        knownRank,
        possibleRankRange,
      }),
    ),
    [
      { name: "twin", position: 3, knownRank: 2, possibleRankRange: [2, 4] },
      { name: "small", position: 4, knownRank: 4, possibleRankRange: [4, 6] },
    ],
  );

  const section0 = otherItemsSizeRankRangePageSection(report, {
    page: 0,
    pageSize: 2,
  });
  const section1 = otherItemsSizeRankRangePageSection(report, {
    page: 1,
    pageSize: 2,
  });
  assert.match(
    renderNodes([section0]),
    /skill twin \[report position 2\]: about 500 tokens; rank 2nd \(tied\) among known sizes; possible rank 2nd–4th/,
  );
  assert.match(
    renderNodes([section1]),
    /skill twin \[report position 3\]: about 500 tokens; rank 2nd \(tied\) among known sizes; possible rank 2nd–4th/,
  );
  assert.deepEqual(pageButtons(section0), ["Next page"]);
  assert.deepEqual(pageButtons(section1), ["Previous page", "Next page"]);
  assertNoRowUnloadControls(section0);
  assertNoRowUnloadControls(section1);
});

test("transitions from known to unknown sizes keep groups separate on the same page", () => {
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "large", tokens: 800 },
      { kind: "skill", name: "gap-first", tokens: null },
      { kind: "tool", name: "small", tokens: 200 },
      { kind: "skill", name: "gap-second", tokens: null },
    ],
  };

  const page = paginateOtherItemSizeRanks(report, { page: 0, pageSize: 3 });
  assert.equal(page.supported, true);
  assert.deepEqual(
    page.entries.map((entry) => ({
      group: entry.group,
      name: entry.item.name,
      position: entry.item.position,
    })),
    [
      { group: "known", name: "large", position: 1 },
      { group: "known", name: "small", position: 3 },
      { group: "unknown", name: "gap-first", position: 2 },
    ],
  );

  const section = otherItemsSizeRankRangePageSection(report, {
    page: 0,
    pageSize: 3,
  });
  const html = renderNodes([section]);
  assert.match(
    html,
    /tool small \[report position 3\]: about 200 tokens; rank 2nd among known sizes; possible rank 2nd–4th/,
  );
  assert.match(html, /Items with missing size:/);
  assert.match(html, /skill gap-first \[report position 2\]: size not known\./);
  assert.deepEqual(pageButtons(section), ["Next page"]);
  assertNoRowUnloadControls(section);

  const tailSection = otherItemsSizeRankRangePageSection(report, {
    page: 1,
    pageSize: 3,
  });
  const tailHtml = renderNodes([tailSection]);
  assert.match(
    tailHtml,
    /skill gap-second \[report position 4\]: size not known\./,
  );
  assert.doesNotMatch(tailHtml, /among known sizes/);
  assert.deepEqual(pageButtons(tailSection), ["Previous page"]);
  assertNoRowUnloadControls(tailSection);
});

test("shorter refreshed report clamps the requested page to the last available page", () => {
  const shorter = {
    supported: true,
    items: [
      { kind: "tool", name: "only-known", tokens: 400 },
      { kind: "skill", name: "only-small", tokens: 100 },
    ],
  };

  const clamped = paginateOtherItemSizeRanks(shorter, { page: 4, pageSize: 2 });
  assert.equal(clamped.supported, true);
  assert.equal(clamped.page, 0);
  assert.equal(clamped.totalPages, 1);
  assert.equal(clamped.hasPrevious, false);
  assert.equal(clamped.hasNext, false);
  assert.equal(
    clamped.announcement,
    "Showing items 1–2 of 2 (page 1 of 1). Ranks use all reported known sizes.",
  );

  const section = otherItemsSizeRankRangePageSection(shorter, {
    page: 4,
    pageSize: 2,
  });
  assert.deepEqual(pageButtons(section), []);
  assertNoRowUnloadControls(section);

  const empty = { supported: true, items: [] };
  const emptyPage = paginateOtherItemSizeRanks(empty, { page: 2, pageSize: 3 });
  assert.equal(emptyPage.supported, true);
  assert.equal(emptyPage.page, 0);
  assert.equal(emptyPage.rangeStart, 0);
  assert.equal(emptyPage.rangeEnd, 0);
  assert.equal(
    emptyPage.announcement,
    "Showing 0 of 0 external items; no external items are reported.",
  );
  assert.match(
    renderNodes([otherItemsSizeRankRangePageSection(empty, { page: 2 })]),
    /No external items are reported\./,
  );
});

test("all unknown sizes stay separate with no known ranks and keep report positions", () => {
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "dup", tokens: null },
      { kind: "skill", name: "dup", tokens: null },
      { kind: "tool", name: "third", tokens: null },
    ],
  };

  const page0 = paginateOtherItemSizeRanks(report, { page: 0, pageSize: 2 });
  const page1 = paginateOtherItemSizeRanks(report, { page: 1, pageSize: 2 });
  assert.equal(page0.supported, true);
  assert.equal(page1.supported, true);
  assert.equal(page0.knownItems.length, 0);
  assert.equal(page0.unknownCount, 3);
  assert.equal(
    page0.announcement,
    "Showing items 1–2 of 3 (page 1 of 2). All 3 items have missing size.",
  );

  const html0 = renderNodes([
    otherItemsSizeRankRangePageSection(report, { page: 0, pageSize: 2 }),
  ]);
  const html1 = renderNodes([
    otherItemsSizeRankRangePageSection(report, { page: 1, pageSize: 2 }),
  ]);
  assert.match(html0, /skill dup \[report position 1\]: size not known\./);
  assert.match(html0, /skill dup \[report position 2\]: size not known\./);
  assert.match(html1, /tool third \[report position 3\]: size not known\./);
  assert.doesNotMatch(html0, /among known sizes/);
  assert.doesNotMatch(html1, /among known sizes/);
  assertNoRowUnloadControls(
    otherItemsSizeRankRangePageSection(report, { page: 0, pageSize: 2 }),
  );
});

test("unsupported reporting shows no paging controls or rows", () => {
  const unsupported = { supported: false, reason: "agent omits inventory" };
  const page = paginateOtherItemSizeRanks(unsupported, {
    page: 1,
    pageSize: 2,
  });
  assert.deepEqual(page, {
    supported: false,
    reason: "agent omits inventory",
    announcement:
      "Ranks unavailable because this agent does not report external items: agent omits inventory",
  });

  const section = otherItemsSizeRankRangePageSection(unsupported, {
    page: 1,
    pageSize: 2,
  });
  assert.deepEqual(pageButtons(section), []);
  assert.deepEqual(listRowTexts(section), []);
  assert.match(
    renderNodes([section]),
    /Ranks unavailable.*agent omits inventory/,
  );
});

test("reading every page reproduces the full unpaged order and text with no row unload controls", () => {
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "alpha", tokens: 0 },
      { kind: "skill", name: "beta", tokens: null },
      { kind: "tool", name: "alpha", tokens: 600 },
      { kind: "skill", name: "gamma", tokens: 600 },
      { kind: "tool", name: "delta", tokens: 250 },
      { kind: "skill", name: "epsilon", tokens: null },
      { kind: "tool", name: "zeta", tokens: 250 },
    ],
  };

  const fullSection = otherItemsSizeRankRangeSection(report);
  const fullRows = listRowTexts(fullSection);
  const fullRank = rankOtherItemSizes(report);
  assert.equal(fullRank.supported, true);

  const pageSize = 2;
  const firstPage = paginateOtherItemSizeRanks(report, { page: 0, pageSize });
  assert.equal(firstPage.supported, true);

  const collectedRows = [];
  const collectedKeys = [];
  for (let page = 0; page < firstPage.totalPages; page += 1) {
    const paged = paginateOtherItemSizeRanks(report, { page, pageSize });
    assert.equal(paged.supported, true);
    for (const entry of paged.entries) {
      collectedKeys.push(
        `${entry.group}:${entry.item.kind}:${entry.item.name}:${entry.item.position}`,
      );
    }
    const section = otherItemsSizeRankRangePageSection(report, {
      page,
      pageSize,
    });
    assertNoRowUnloadControls(section);
    collectedRows.push(...listRowTexts(section));
  }

  assert.deepEqual(collectedRows, fullRows);
  assert.deepEqual(collectedKeys, [
    ...fullRank.knownItems.map(
      (item) => `known:${item.kind}:${item.name}:${item.position}`,
    ),
    ...fullRank.unknownItems.map(
      (item) => `unknown:${item.kind}:${item.name}:${item.position}`,
    ),
  ]);
});

test("rejects invalid pageSize and keeps negative page clamped to first page", () => {
  const report = {
    supported: true,
    items: [{ kind: "tool", name: "one", tokens: 100 }],
  };
  assert.throws(
    () => paginateOtherItemSizeRanks(report, { pageSize: 0 }),
    RangeError,
  );
  assert.throws(
    () => paginateOtherItemSizeRanks(report, { pageSize: 1.5 }),
    RangeError,
  );
  const negative = paginateOtherItemSizeRanks(report, {
    page: -3,
    pageSize: 2,
  });
  assert.equal(negative.supported, true);
  assert.equal(negative.page, 0);
});
