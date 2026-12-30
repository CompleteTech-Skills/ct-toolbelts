import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  compareOtherItemSizeCorrections,
  otherItemSizeCorrectionsSection,
  withOtherItemSizeCorrectionsSection,
} from "../packages/picker/src/other-item-size-corrections.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function collectTags(node, out = []) {
  if (!node || typeof node !== "object") return out;
  out.push(node.tag.toLowerCase());
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectTags(child, out);
  }
  return out;
}

function collectElements(node, tag, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === tag) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectElements(child, tag, out);
  }
  return out;
}

function textContent(node) {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object" || !Array.isArray(node.children)) {
    return "";
  }
  return node.children.map(textContent).join("");
}

function makeSnapshot() {
  return {
    loaded: [
      { id: "tool-search", kind: "tool", name: "search", tokens: 300 },
      { id: "skill-notes", kind: "skill", name: "notes", tokens: 500 },
    ],
    staying: [{ id: "tool-old", kind: "tool", name: "legacy", tokens: 200 }],
    warning: {
      score: "10",
      level: "good",
      label: "Good",
      symbol: "✓",
      message: "The load is small.",
      note: "Estimate: the agent did not report its context size.",
      confirm: "none",
    },
  };
}

function managedScore(snapshot) {
  return calculateLoadScore({
    items: [...snapshot.loaded, ...snapshot.staying].map(
      ({ kind, tokens }) => ({
        kind,
        tokens,
        loaded: true,
      }),
    ),
    totalContext: 10_000,
  });
}

test("distinguishes newly known sizes (including zero), no longer reported, and changed estimates", () => {
  const previous = {
    supported: true,
    items: [
      { kind: "tool", name: "alpha", tokens: null },
      { kind: "skill", name: "beta", tokens: 150 },
      { kind: "tool", name: "gamma", tokens: 100 },
      { kind: "skill", name: "stable", tokens: 50 },
      { kind: "tool", name: "still-unknown", tokens: null },
    ],
  };
  const current = {
    supported: true,
    items: [
      { kind: "tool", name: "alpha", tokens: 0 },
      { kind: "skill", name: "beta", tokens: null },
      { kind: "tool", name: "gamma", tokens: 220 },
      { kind: "skill", name: "stable", tokens: 50 },
      { kind: "tool", name: "still-unknown", tokens: null },
    ],
  };

  const prevCopy = structuredClone(previous);
  const currCopy = structuredClone(current);
  const result = compareOtherItemSizeCorrections(previous, current);

  assert.deepEqual(previous, prevCopy);
  assert.deepEqual(current, currCopy);
  assert.equal(result.status, "corrected");
  assert.equal(result.inventoryUnchanged, true);
  assert.equal(result.hasChanges, true);
  assert.equal(result.unchangedCount, 2);
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.ambiguous, []);

  assert.deepEqual(result.corrections, [
    {
      kind: "skill",
      name: "beta",
      change: "no-longer-reported",
      previousTokens: 150,
      currentTokens: null,
      deltaTokens: null,
    },
    {
      kind: "tool",
      name: "alpha",
      change: "newly-known",
      previousTokens: null,
      currentTokens: 0,
      deltaTokens: null,
    },
    {
      kind: "tool",
      name: "gamma",
      change: "changed-estimate",
      previousTokens: 100,
      currentTokens: 220,
      deltaTokens: 120,
    },
  ]);

  assert.deepEqual(result.totals, {
    previousCount: 5,
    currentCount: 5,
    previousKnownTokens: 300,
    currentKnownTokens: 270,
    knownTokenDelta: -30,
    previousUnknownSizes: 2,
    currentUnknownSizes: 2,
    unknownSizeDelta: 0,
  });

  const html = renderNodes([otherItemSizeCorrectionsSection(result)]);
  assert.match(html, /1 newly known, 1 no longer reported, 1 changed estimate/);
  assert.match(
    html,
    /tool alpha: size now known — about 0 tokens \(estimate\) \(was Size not known\)/,
  );
  assert.match(
    html,
    /skill beta: size no longer reported \(was about 150 tokens \(estimate\)\)/,
  );
  assert.match(
    html,
    /tool gamma: about 100 tokens to about 220 tokens \(\+120 tokens, estimate\)/,
  );
});

test("reports explicit zero estimate transitions without confusing zero with null", () => {
  const result = compareOtherItemSizeCorrections(
    {
      supported: true,
      items: [
        { kind: "tool", name: "zero-to-null", tokens: 0 },
        { kind: "skill", name: "zero-to-zero", tokens: 0 },
        { kind: "tool", name: "zero-to-nonzero", tokens: 0 },
        { kind: "skill", name: "nonzero-to-zero", tokens: 80 },
      ],
    },
    {
      supported: true,
      items: [
        { kind: "tool", name: "zero-to-null", tokens: null },
        { kind: "skill", name: "zero-to-zero", tokens: 0 },
        { kind: "tool", name: "zero-to-nonzero", tokens: 45 },
        { kind: "skill", name: "nonzero-to-zero", tokens: 0 },
      ],
    },
  );

  assert.equal(result.status, "corrected");
  assert.equal(result.unchangedCount, 1);
  assert.deepEqual(result.corrections, [
    {
      kind: "skill",
      name: "nonzero-to-zero",
      change: "changed-estimate",
      previousTokens: 80,
      currentTokens: 0,
      deltaTokens: -80,
    },
    {
      kind: "tool",
      name: "zero-to-nonzero",
      change: "changed-estimate",
      previousTokens: 0,
      currentTokens: 45,
      deltaTokens: 45,
    },
    {
      kind: "tool",
      name: "zero-to-null",
      change: "no-longer-reported",
      previousTokens: 0,
      currentTokens: null,
      deltaTokens: null,
    },
  ]);

  const html = renderNodes([otherItemSizeCorrectionsSection(result)]);
  assert.match(
    html,
    /tool zero-to-null: size no longer reported \(was about 0 tokens \(estimate\)\)/,
  );
  assert.match(
    html,
    /skill nonzero-to-zero: about 80 tokens to about 0 tokens \(-80 tokens, estimate\)/,
  );
  assert.doesNotMatch(html, /skill zero-to-zero/);
});

test("equal and opposite corrections with unchanged total are still reported as corrected", () => {
  const result = compareOtherItemSizeCorrections(
    {
      supported: true,
      items: [
        { kind: "skill", name: "docs", tokens: 100 },
        { kind: "tool", name: "lint", tokens: 300 },
      ],
    },
    {
      supported: true,
      items: [
        { kind: "skill", name: "docs", tokens: 200 },
        { kind: "tool", name: "lint", tokens: 200 },
      ],
    },
  );

  assert.equal(result.status, "corrected");
  assert.equal(result.hasChanges, true);
  assert.equal(result.totals.previousKnownTokens, 400);
  assert.equal(result.totals.currentKnownTokens, 400);
  assert.equal(result.totals.knownTokenDelta, 0);
  assert.deepEqual(
    result.corrections.map((c) => c.deltaTokens),
    [100, -100],
  );

  const html = renderNodes([otherItemSizeCorrectionsSection(result)]);
  assert.match(html, /2 changed estimates/);
  assert.match(html, /Total known estimate is unchanged \(about 400 tokens\)/);
  assert.match(html, /\+100 tokens, estimate/);
  assert.match(html, /-100 tokens, estimate/);
});

test("keeps a skill and a tool sharing the same name completely separate", () => {
  const result = compareOtherItemSizeCorrections(
    {
      supported: true,
      items: [
        { kind: "skill", name: "shared", tokens: 120 },
        { kind: "tool", name: "shared", tokens: null },
      ],
    },
    {
      supported: true,
      items: [
        { kind: "skill", name: "shared", tokens: 90 },
        { kind: "tool", name: "shared", tokens: 40 },
      ],
    },
  );

  assert.equal(result.status, "corrected");
  assert.deepEqual(result.ambiguous, []);
  assert.deepEqual(result.corrections, [
    {
      kind: "skill",
      name: "shared",
      change: "changed-estimate",
      previousTokens: 120,
      currentTokens: 90,
      deltaTokens: -30,
    },
    {
      kind: "tool",
      name: "shared",
      change: "newly-known",
      previousTokens: null,
      currentTokens: 40,
      deltaTokens: null,
    },
  ]);
});

test("treats repeated ambiguous labels conservatively without guessing pairings", () => {
  const result = compareOtherItemSizeCorrections(
    {
      supported: true,
      items: [
        { kind: "tool", name: "dup", tokens: 200 },
        { kind: "tool", name: "dup", tokens: 100 },
        { kind: "skill", name: "unique", tokens: 50 },
      ],
    },
    {
      supported: true,
      items: [
        { kind: "tool", name: "dup", tokens: 150 },
        { kind: "tool", name: "dup", tokens: 250 },
        { kind: "skill", name: "unique", tokens: 75 },
      ],
    },
  );

  assert.equal(result.status, "corrected");
  assert.equal(result.inventoryUnchanged, true);
  assert.deepEqual(result.corrections, [
    {
      kind: "skill",
      name: "unique",
      change: "changed-estimate",
      previousTokens: 50,
      currentTokens: 75,
      deltaTokens: 25,
    },
  ]);
  assert.deepEqual(result.ambiguous, [
    {
      kind: "tool",
      name: "dup",
      previousCount: 2,
      currentCount: 2,
      previousTokens: [100, 200],
      currentTokens: [150, 250],
    },
  ]);

  const html = renderNodes([otherItemSizeCorrectionsSection(result)]);
  assert.match(html, /not matched automatically/);
  assert.match(html, /tool dup: ambiguous repeated label/);

  // Only ambiguous duplicates and no unambiguous corrections
  const ambiguousOnly = compareOtherItemSizeCorrections(
    {
      supported: true,
      items: [
        { kind: "tool", name: "dup", tokens: 100 },
        { kind: "tool", name: "dup", tokens: 200 },
      ],
    },
    {
      supported: true,
      items: [
        { kind: "tool", name: "dup", tokens: 200 },
        { kind: "tool", name: "dup", tokens: 100 },
      ],
    },
  );
  assert.equal(ambiguousOnly.status, "ambiguous");
  assert.equal(ambiguousOnly.hasChanges, false);
});

test("reports inventory changes when a repeated label count changes", () => {
  const result = compareOtherItemSizeCorrections(
    {
      supported: true,
      items: [
        { kind: "tool", name: "dup", tokens: 100 },
        { kind: "tool", name: "dup", tokens: 200 },
        { kind: "skill", name: "unique", tokens: 50 },
      ],
    },
    {
      supported: true,
      items: [
        { kind: "tool", name: "dup", tokens: 100 },
        { kind: "skill", name: "unique", tokens: 75 },
      ],
    },
  );

  assert.equal(result.status, "inventory-changed");
  assert.equal(result.inventoryUnchanged, false);
  assert.equal(result.corrections.length, 1);
  assert.equal(result.ambiguous[0].previousCount, 2);
  assert.equal(result.ambiguous[0].currentCount, 1);

  const html = renderNodes([otherItemSizeCorrectionsSection(result)]);
  assert.match(html, /inventory changed between reports/);
  assert.match(
    html,
    /tool dup: ambiguous repeated label \(2 entries before, 1 entry now\)/,
  );
});

test("distinguishes unsupported reports from empty inventories and handles a temporary gap in reporting", () => {
  const before = {
    supported: true,
    items: [{ kind: "tool", name: "helper", tokens: 100 }],
  };
  const gap = {
    supported: false,
    reason: "agent temporarily omitted preexisting items",
  };
  const after = {
    supported: true,
    items: [{ kind: "tool", name: "helper", tokens: 160 }],
  };
  const empty = { supported: true, items: [] };

  const enterGap = compareOtherItemSizeCorrections(before, gap);
  assert.equal(enterGap.status, "became-unsupported");
  assert.equal(enterGap.previousCount, 1);
  assert.equal(enterGap.currentReason, gap.reason);
  assert.equal(enterGap.totals, null);

  const exitGap = compareOtherItemSizeCorrections(gap, after);
  assert.equal(exitGap.status, "became-supported");
  assert.equal(exitGap.currentCount, 1);
  assert.equal(exitGap.previousReason, gap.reason);
  assert.equal(exitGap.totals, null);

  const acrossGap = compareOtherItemSizeCorrections(before, after);
  assert.equal(acrossGap.status, "corrected");
  assert.equal(acrossGap.corrections[0].deltaTokens, 60);

  const bothUnsupported = compareOtherItemSizeCorrections(gap, {
    supported: false,
    reason: "still unavailable",
  });
  assert.equal(bothUnsupported.status, "both-unsupported");
  assert.equal(bothUnsupported.totals, null);

  const bothEmpty = compareOtherItemSizeCorrections(empty, empty);
  assert.equal(bothEmpty.status, "empty");
  assert.equal(bothEmpty.inventoryUnchanged, true);
  assert.equal(bothEmpty.hasChanges, false);
  assert.deepEqual(bothEmpty.totals, {
    previousCount: 0,
    currentCount: 0,
    previousKnownTokens: 0,
    currentKnownTokens: 0,
    knownTokenDelta: 0,
    previousUnknownSizes: 0,
    currentUnknownSizes: 0,
    unknownSizeDelta: 0,
  });

  const gapHtml = renderNodes([otherItemSizeCorrectionsSection(enterGap)]);
  const resumeHtml = renderNodes([otherItemSizeCorrectionsSection(exitGap)]);
  const emptyHtml = renderNodes([otherItemSizeCorrectionsSection(bothEmpty)]);
  assert.notEqual(gapHtml, emptyHtml);
  assert.notEqual(resumeHtml, emptyHtml);
  assert.match(gapHtml, /currently unsupported/);
  assert.match(resumeHtml, /now supported after a gap/);
  assert.match(
    emptyHtml,
    /No items outside Tool Belts were reported in either report/,
  );
});

test("reports inventory changes separately when items are added or removed", () => {
  const result = compareOtherItemSizeCorrections(
    {
      supported: true,
      items: [
        { kind: "tool", name: "kept", tokens: 100 },
        { kind: "skill", name: "gone", tokens: 50 },
      ],
    },
    {
      supported: true,
      items: [
        { kind: "tool", name: "kept", tokens: 140 },
        { kind: "tool", name: "new-item", tokens: 25 },
      ],
    },
  );

  assert.equal(result.status, "inventory-changed");
  assert.equal(result.inventoryUnchanged, false);
  assert.equal(result.corrections.length, 1);
  assert.equal(result.removed.length, 1);
  assert.equal(result.added.length, 1);

  const html = renderNodes([otherItemSizeCorrectionsSection(result)]);
  assert.match(html, /inventory changed between reports/);
  assert.match(html, /only in previous report/);
  assert.match(html, /only in current report/);
});

test("appends a separate read-only picker section with no unload actions or load score effect", () => {
  const snapshot = makeSnapshot();
  const baseView = loadedItemsView(snapshot);
  const scoreBefore = managedScore(snapshot);

  const comparison = compareOtherItemSizeCorrections(
    {
      supported: true,
      items: [{ kind: "tool", name: "external", tokens: 100 }],
    },
    {
      supported: true,
      items: [{ kind: "tool", name: "external", tokens: 180 }],
    },
  );

  const combined = withOtherItemSizeCorrectionsSection(baseView, comparison);
  const scoreAfter = managedScore(snapshot);

  assert.deepEqual(scoreAfter, scoreBefore);
  assert.equal(combined.title, baseView.title);
  assert.equal(combined.announcement, baseView.announcement);
  assert.equal(combined.body.length, baseView.body.length + 1);

  const section = combined.body[combined.body.length - 1];
  const heading = collectElements(section, "h2")[0];
  assert.equal(
    textContent(heading),
    "Size corrections for items not loaded by Tool Belts",
  );

  const forbiddenTags = new Set(["button", "form", "input", "select", "a"]);
  for (const tag of collectTags(section)) {
    assert.equal(forbiddenTags.has(tag), false, `unexpected tag: ${tag}`);
  }

  const sectionHtml = renderNodes([section]);
  assert.doesNotMatch(sectionHtml, /Unload /);
  assert.match(sectionHtml, /do not change the load score/);
});

test("rejects invalid token sizes with RangeError without side effects", () => {
  const valid = {
    supported: true,
    items: [{ kind: "tool", name: "ok", tokens: 10 }],
  };
  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "10"]) {
    assert.throws(
      () =>
        compareOtherItemSizeCorrections(valid, {
          supported: true,
          items: [{ kind: "tool", name: "bad", tokens: bad }],
        }),
      RangeError,
    );
  }
});

test("escapes hostile item names and unsupported reasons in full page render", () => {
  const hostile = `<script>alert("x")</script>&'`;
  const snapshot = makeSnapshot();
  const baseView = loadedItemsView(snapshot);

  const itemComparison = compareOtherItemSizeCorrections(
    { supported: true, items: [{ kind: "tool", name: hostile, tokens: 10 }] },
    { supported: true, items: [{ kind: "tool", name: hostile, tokens: 20 }] },
  );
  const itemPage = renderPage(
    withOtherItemSizeCorrectionsSection(baseView, itemComparison),
  );
  assert.doesNotMatch(itemPage, /<script>/);
  assert.match(
    itemPage,
    /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;&amp;&#39;/,
  );

  const reasonComparison = compareOtherItemSizeCorrections(
    { supported: false, reason: hostile },
    { supported: false, reason: hostile },
  );
  const reasonPage = renderPage(
    withOtherItemSizeCorrectionsSection(baseView, reasonComparison),
  );
  assert.doesNotMatch(reasonPage, /<script>/);
  assert.match(
    reasonPage,
    /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;&amp;&#39;/,
  );
});

test("does not import or reference load-score", async () => {
  const source = await readFile(
    new URL(
      "../packages/picker/src/other-item-size-corrections.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.doesNotMatch(source, /load-score/);
});
