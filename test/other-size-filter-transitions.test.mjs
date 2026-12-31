import test from "node:test";
import assert from "node:assert/strict";
import {
  compareOtherSizeFilterTransitions,
  otherItemsReportNavigationWithSizeTransitionsView,
} from "../packages/picker/src/other-size-filter-transitions.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeSnapshot(loaded = [], staying = [], score = "10") {
  return {
    loaded,
    staying,
    warning: {
      score,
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

function html(view) {
  return renderNodes(view.body);
}

test("explains disappearance from unknown-size filter when a zero estimate becomes available", () => {
  const previous = {
    report: {
      supported: true,
      items: [{ kind: "tool", name: "zero-tool", tokens: null }],
    },
    snapshot: makeSnapshot(),
  };
  const current = {
    report: {
      supported: true,
      items: [{ kind: "tool", name: "zero-tool", tokens: 0 }],
    },
    snapshot: makeSnapshot(),
  };

  const prevCopy = structuredClone(previous);
  const currCopy = structuredClone(current);

  const view = otherItemsReportNavigationWithSizeTransitionsView(
    previous,
    current,
    { kind: "tool", size: "unknown", expanded: true },
  );
  const rendered = html(view);

  assert.deepEqual(previous, prevCopy);
  assert.deepEqual(current, currCopy);
  assert.match(rendered, /Not loaded by Tool Belts/);
  assert.match(rendered, /No items match these filters\./);
  assert.match(
    rendered,
    /Active filter \(Unknown size, tool\): 1 to 0 items\./,
  );
  assert.match(
    rendered,
    /Moved between size filters \(not an inventory change\): 1 left, 0 entered\./,
  );
  assert.match(
    rendered,
    /tool zero-tool: left Unknown size because a size estimate became available \(about 0 tokens \(estimate\); was Size not known\)\./,
  );
  assert.equal(
    view.announcement,
    "Unknown size, tool: 1 to 0 items (1 item left due to size reporting changes).",
  );
  assert.doesNotMatch(rendered, /<button[^>]*>Unload/);
});

test("reports simultaneous moves in opposite directions when net count is unchanged", () => {
  const previous = {
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "lost-size", tokens: 120 },
        { kind: "tool", name: "gained-zero", tokens: null },
        { kind: "tool", name: "steady", tokens: 50 },
      ],
    },
    snapshot: makeSnapshot(),
  };
  const current = {
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "lost-size", tokens: null },
        { kind: "tool", name: "gained-zero", tokens: 0 },
        { kind: "tool", name: "steady", tokens: 50 },
      ],
    },
    snapshot: makeSnapshot(),
  };

  const known = compareOtherSizeFilterTransitions(previous, current, {
    kind: "any",
    size: "known",
  });
  assert.equal(known.status, "moved");
  assert.deepEqual(known.counts, {
    previousMatching: 2,
    currentMatching: 2,
    movedOut: 1,
    movedIn: 1,
    inventoryRemoved: 0,
    inventoryAdded: 0,
    ambiguousGroups: 0,
  });
  assert.equal(known.movedOut[0].name, "lost-size");
  assert.equal(known.movedOut[0].reason, "no-longer-reported");
  assert.equal(known.movedIn[0].name, "gained-zero");
  assert.equal(known.movedIn[0].reason, "newly-known");
  assert.equal(known.movedIn[0].currentTokens, 0);
  assert.equal(
    known.announcement,
    "Known size, all kinds: 2 to 2 items (1 item left due to size reporting changes; 1 item entered due to size reporting changes).",
  );

  const unknown = compareOtherSizeFilterTransitions(previous, current, {
    kind: "any",
    size: "unknown",
  });
  assert.equal(unknown.status, "moved");
  assert.deepEqual(unknown.counts, {
    previousMatching: 1,
    currentMatching: 1,
    movedOut: 1,
    movedIn: 1,
    inventoryRemoved: 0,
    inventoryAdded: 0,
    ambiguousGroups: 0,
  });
  assert.equal(unknown.movedOut[0].name, "gained-zero");
  assert.equal(unknown.movedIn[0].name, "lost-size");
});

test("distinguishes movement between filters from actual inventory changes", () => {
  const previous = {
    report: {
      supported: true,
      items: [
        { kind: "tool", name: "moved-out", tokens: 200 },
        { kind: "tool", name: "deleted", tokens: 90 },
      ],
    },
    snapshot: makeSnapshot(),
  };
  const current = {
    report: {
      supported: true,
      items: [
        { kind: "tool", name: "moved-out", tokens: null },
        { kind: "tool", name: "added-known", tokens: 40 },
      ],
    },
    snapshot: makeSnapshot(),
  };

  const view = otherItemsReportNavigationWithSizeTransitionsView(
    previous,
    current,
    { kind: "tool", size: "known", expanded: true },
  );
  const rendered = html(view);

  assert.match(rendered, /Active filter \(Known size, tool\): 2 to 1 item\./);
  assert.match(
    rendered,
    /Moved between size filters \(not an inventory change\): 1 left, 0 entered\./,
  );
  assert.match(
    rendered,
    /tool moved-out: left Known size because its size stopped being reported/,
  );
  assert.match(
    rendered,
    /Actual inventory changes in this filter: 1 removed, 1 added\./,
  );
  assert.match(
    rendered,
    /tool deleted: removed from inventory, no longer in Known size/,
  );
  assert.match(rendered, /tool added-known: added to inventory in Known size/);
  assert.equal(
    view.announcement,
    "Known size, tool: 2 to 1 item (1 item left due to size reporting changes; 1 item removed; 1 item added).",
  );
});

test("keeps ambiguous repeated names grouped without guessing individual matches", () => {
  const previous = {
    report: {
      supported: true,
      items: [
        { kind: "tool", name: "helper", tokens: 100 },
        { kind: "tool", name: "helper", tokens: null },
      ],
    },
    snapshot: makeSnapshot(),
  };
  const current = {
    report: {
      supported: true,
      items: [
        { kind: "tool", name: "helper", tokens: 0 },
        { kind: "tool", name: "helper", tokens: 100 },
      ],
    },
    snapshot: makeSnapshot(),
  };

  const result = compareOtherSizeFilterTransitions(previous, current, {
    kind: "tool",
    size: "known",
  });
  assert.equal(result.status, "ambiguous");
  assert.equal(result.movedOut.length, 0);
  assert.equal(result.movedIn.length, 0);
  assert.equal(result.inventoryAdded.length, 0);
  assert.equal(result.inventoryRemoved.length, 0);
  assert.equal(result.ambiguous.length, 1);
  assert.deepEqual(result.ambiguous[0], {
    kind: "tool",
    name: "helper",
    previousMatchingCount: 1,
    currentMatchingCount: 2,
    previousTotalCount: 2,
    currentTotalCount: 2,
    previousTokens: [100, null],
    currentTokens: [0, 100],
    inventoryCountChanged: false,
  });

  const view = otherItemsReportNavigationWithSizeTransitionsView(
    previous,
    current,
    { kind: "tool", size: "known", expanded: true },
  );
  const rendered = html(view);
  assert.match(rendered, /Ambiguous repeated labels kept grouped \(1\):/);
  assert.match(
    rendered,
    /tool helper: ambiguous repeated label \(1 in Known size before, 2 in Known size now; 2 total before and now\); kept grouped without guessing individual matches\./,
  );
  assert.match(
    view.announcement,
    /1 ambiguous repeated label group kept grouped/,
  );
});

test("handles same-named tools and skills independently and respects active kind filter", () => {
  const previous = {
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "shared", tokens: 300 },
        { kind: "tool", name: "shared", tokens: null },
      ],
    },
    snapshot: makeSnapshot(),
  };
  const current = {
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "shared", tokens: null },
        { kind: "tool", name: "shared", tokens: 75 },
      ],
    },
    snapshot: makeSnapshot(),
  };

  const skillOnly = compareOtherSizeFilterTransitions(previous, current, {
    kind: "skill",
    size: "known",
  });
  assert.deepEqual(skillOnly.counts, {
    previousMatching: 1,
    currentMatching: 0,
    movedOut: 1,
    movedIn: 0,
    inventoryRemoved: 0,
    inventoryAdded: 0,
    ambiguousGroups: 0,
  });
  assert.equal(skillOnly.movedOut[0].kind, "skill");
  assert.equal(
    skillOnly.announcement,
    "Known size, skill: 1 to 0 items (1 item left due to size reporting changes).",
  );

  const toolOnly = compareOtherSizeFilterTransitions(previous, current, {
    kind: "tool",
    size: "known",
  });
  assert.deepEqual(toolOnly.counts, {
    previousMatching: 0,
    currentMatching: 1,
    movedOut: 0,
    movedIn: 1,
    inventoryRemoved: 0,
    inventoryAdded: 0,
    ambiguousGroups: 0,
  });
  assert.equal(toolOnly.movedIn[0].kind, "tool");
  assert.equal(
    toolOnly.announcement,
    "Known size, tool: 0 to 1 item (1 item entered due to size reporting changes).",
  );
});

test("handles lost reporting, regained reporting, and both-unsupported without claiming removals", () => {
  const supported = {
    report: {
      supported: true,
      items: [{ kind: "skill", name: "alpha", tokens: 100 }],
    },
    snapshot: makeSnapshot(),
  };
  const unsupported = {
    report: { supported: false, reason: "agent stopped reporting sizes" },
    snapshot: makeSnapshot(),
  };
  const otherUnsupported = {
    report: { supported: false, reason: "no API" },
    snapshot: makeSnapshot(),
  };

  const lostView = otherItemsReportNavigationWithSizeTransitionsView(
    supported,
    unsupported,
    { kind: "skill", size: "known", expanded: true },
  );
  const lostHtml = html(lostView);
  assert.match(lostHtml, /Reporting stopped for Known size, skill/);
  assert.match(lostHtml, /not a confirmed removal/);
  assert.equal(
    lostView.announcement,
    "Known size, skill: reporting stopped (1 item previously matched).",
  );

  const regained = compareOtherSizeFilterTransitions(unsupported, supported, {
    kind: "skill",
    size: "known",
  });
  assert.equal(regained.status, "became-supported");
  assert.equal(
    regained.announcement,
    "Known size, skill: reporting is now supported (1 item matching).",
  );

  const both = compareOtherSizeFilterTransitions(
    unsupported,
    otherUnsupported,
    { kind: "tool", size: "unknown" },
  );
  assert.equal(both.status, "both-unsupported");
  assert.equal(
    both.announcement,
    "Unknown size, tool: reporting is unsupported in both snapshots.",
  );
});

test("keeps external items outside load score totals and unload actions", () => {
  const snapshotBefore = makeSnapshot(
    [{ id: "loaded-tool", kind: "tool", name: "managed", tokens: 300 }],
    [{ id: "staying-skill", kind: "skill", name: "retained", tokens: 200 }],
  );
  const scoreBefore = managedScore(snapshotBefore);

  const previous = {
    report: {
      supported: true,
      items: [
        { kind: "tool", name: "managed", tokens: 900 },
        { kind: "skill", name: "external", tokens: null },
      ],
    },
    snapshot: snapshotBefore,
  };
  const current = {
    report: {
      supported: true,
      items: [
        { kind: "tool", name: "managed", tokens: 900 },
        { kind: "skill", name: "external", tokens: 500 },
      ],
    },
    snapshot: makeSnapshot(
      [{ id: "loaded-tool", kind: "tool", name: "managed", tokens: 300 }],
      [{ id: "staying-skill", kind: "skill", name: "retained", tokens: 200 }],
    ),
  };

  const view = otherItemsReportNavigationWithSizeTransitionsView(
    previous,
    current,
    { kind: "skill", size: "unknown", expanded: true },
  );
  const rendered = html(view);

  assert.deepEqual(managedScore(current.snapshot), scoreBefore);
  assert.match(rendered, /do not change the load score/);
  assert.match(rendered, /cannot unload these items/);
  assert.doesNotMatch(rendered, /<button[^>]*>Unload/);
  assert.doesNotMatch(rendered, /tool managed:/);
});
