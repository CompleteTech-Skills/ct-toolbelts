import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { findRetained } from "../packages/picker/src/retained-items.ts";
import {
  buildRetainedItemSizeShareView,
  summarizeRetainedItemSizeShare,
} from "../packages/picker/src/retained-item-size-share.ts";
import { composeRetainedRepeatDepartures } from "../packages/picker/src/retained-repeat-departures.ts";

const makeItem = (id, kind, name, tokens, overrides = {}) => ({
  id,
  kind,
  name,
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

const toRow = ({ id, kind, name, tokens }) => ({ id, kind, name, tokens });

test("tracks two retained stays across unload, reload with new size, failed restart, and confirmed new session", () => {
  const active = makeItem("skill:active", "skill", "active", 500, {
    loaded: true,
  });
  const companion = makeItem("tool:lookup", "tool", "lookup", 200, {
    definitionInContext: true,
  });

  const unload1 = [
    makeItem("skill:notes", "skill", "notes", 300),
    companion,
    active,
  ];
  const reloadDifferentSize = [
    makeItem("skill:notes", "skill", "notes", 450, { loaded: true }),
    companion,
    active,
  ];
  const unload2 = [
    makeItem("skill:notes", "skill", "notes", 450),
    companion,
    active,
  ];
  const failedRestart = [
    makeItem("skill:notes", "skill", "notes", 450),
    companion,
    active,
  ];
  const confirmedNewSession = [];

  const snapshots = [
    unload1,
    reloadDifferentSize,
    unload2,
    failedRestart,
    confirmedNewSession,
  ];
  const newSession = { supported: true };

  // Step 0: initial unload — both notes (300) and lookup (200) are retained.
  const share0 = summarizeRetainedItemSizeShare({
    items: snapshots[0],
    loaded: [toRow(active)],
    newSession,
  });
  assert.equal(share0.loadedTokens, 500);
  assert.equal(share0.retainedTokens, 500);
  assert.equal(share0.totalTokens, 1000);
  assert.equal(share0.retainedSharePercent, 50);
  assert.deepEqual(
    share0.retained.map(({ id, tokens }) => [id, tokens]),
    [
      ["skill:notes", 300],
      ["tool:lookup", 200],
    ],
  );

  // Step 1: reloaded at a different size (450) — excluded from retained even if stale in staying.
  const share1 = summarizeRetainedItemSizeShare({
    items: snapshots[1],
    loaded: [toRow(active), toRow(reloadDifferentSize[0])],
    staying: [toRow(unload1[0]), toRow(companion)],
    newSession,
  });
  assert.equal(share1.loadedTokens, 950);
  assert.equal(share1.retainedTokens, 200);
  assert.equal(share1.totalTokens, 1150);
  assert.equal(share1.retainedSharePercent, 17.4);
  assert.deepEqual(
    share1.retained.map(({ id, tokens }) => [id, tokens]),
    [["tool:lookup", 200]],
  );

  // Step 2: unloaded again at 450 — counts only the active stay at its latest size (not 300 + 450).
  const share2 = summarizeRetainedItemSizeShare({
    items: snapshots[2],
    loaded: [toRow(active)],
    newSession,
  });
  assert.equal(share2.loadedTokens, 500);
  assert.equal(share2.retainedTokens, 650);
  assert.equal(share2.totalTokens, 1150);
  assert.equal(share2.retainedSharePercent, 56.5);
  assert.deepEqual(
    share2.contributors.map(({ id, tokens, sharePercent }) => [
      id,
      tokens,
      sharePercent,
    ]),
    [
      ["skill:notes", 450, 39.1],
      ["tool:lookup", 200, 17.4],
    ],
  );

  // Step 3: failed restart — both stays distinguishable in history, current share uses active stay only.
  const observationsThroughFailure = [
    { items: findRetained(snapshots[0]) },
    { items: findRetained(snapshots[1]), snapshot: snapshots[1] },
    { items: findRetained(snapshots[2]), snapshot: snapshots[2] },
    { items: findRetained(snapshots[3]), snapshot: snapshots[3] },
  ];
  const atFailure = composeRetainedRepeatDepartures({
    observations: observationsThroughFailure,
    restart: "failed",
    newSession,
  });

  assert.deepEqual(
    atFailure.history.map(({ item, beganAt, endedAt, departure }) => [
      item.id,
      item.tokens,
      beganAt,
      endedAt,
      departure,
    ]),
    [
      ["skill:notes", 300, 0, 1, "reloaded"],
      ["tool:lookup", 200, 0, null, null],
      ["skill:notes", 450, 2, null, null],
    ],
  );
  assert.deepEqual(
    atFailure.current.map(({ id, tokens }) => [id, tokens]),
    [
      ["skill:notes", 450],
      ["tool:lookup", 200],
    ],
  );

  const failureHtml = renderNodes(atFailure.body);
  assert.match(
    failureHtml,
    /Restart failed; retained items remain in this conversation\./,
  );
  assert.match(failureHtml, /Retained history/);
  assert.match(
    failureHtml,
    /skill notes began at check 1; ended at check 2 through reloaded\./,
  );
  assert.match(failureHtml, /skill notes; this stay began at check 3\./);
  assert.match(failureHtml, /tool lookup; this stay began at check 1\./);
  assert.match(failureHtml, /Still in the conversation/);
  assert.match(failureHtml, /name="action" value="new-session"/);
  assert.match(failureHtml, /Start a new session/);
  assert.doesNotMatch(failureHtml, /name="action" value="unload"/);
  assert.equal(
    atFailure.announcement,
    "Currently retained: skill notes, tool lookup.",
  );

  const shareViewAtFailure = buildRetainedItemSizeShareView({
    items: snapshots[3],
    loaded: [toRow(active)],
    newSession,
    evidenceLabel: "simulated session snapshots",
  });
  assert.equal(shareViewAtFailure.summary.retainedTokens, 650);
  assert.equal(shareViewAtFailure.summary.totalTokens, 1150);
  assert.equal(shareViewAtFailure.summary.retainedSharePercent, 56.5);
  const shareHtml = renderNodes(shareViewAtFailure.body);
  assert.match(
    shareHtml,
    /About 650 retained tokens out of 1150 counted item tokens \(56\.5% — estimate from simulated session snapshots\)\./,
  );
  assert.match(shareHtml, /Unloaded, still in context/);
  assert.match(shareHtml, /name="action" value="new-session"/);
  assert.doesNotMatch(shareHtml, /name="action" value="unload"/);

  // Step 4: confirmed new session clears both active stays while preserving both historical stays.
  const afterClear = composeRetainedRepeatDepartures({
    observations: [
      ...observationsThroughFailure,
      {
        items: findRetained(snapshots[4]),
        snapshot: snapshots[4],
        confirmedNewSession: true,
      },
    ],
    newSession,
  });

  assert.deepEqual(
    afterClear.history.map(({ item, beganAt, endedAt, departure }) => [
      item.id,
      item.tokens,
      beganAt,
      endedAt,
      departure,
    ]),
    [
      ["skill:notes", 300, 0, 1, "reloaded"],
      ["tool:lookup", 200, 0, 4, "session-cleared"],
      ["skill:notes", 450, 2, 4, "session-cleared"],
    ],
  );
  assert.deepEqual(afterClear.current, []);
  assert.equal(afterClear.retained, null);
  assert.equal(afterClear.announcement, null);
  const clearedHtml = renderNodes(afterClear.body);
  assert.match(clearedHtml, /confirmed new session/);
  assert.doesNotMatch(clearedHtml, /Still in the conversation/);
  assert.doesNotMatch(clearedHtml, /name="action" value="new-session"/);

  const shareAfterClear = buildRetainedItemSizeShareView({
    items: snapshots[4],
    loaded: [],
    newSession,
  });
  assert.deepEqual(shareAfterClear.summary.retained, []);
  assert.equal(shareAfterClear.summary.loadedTokens, 0);
  assert.equal(shareAfterClear.summary.retainedTokens, 0);
  assert.equal(shareAfterClear.summary.totalTokens, 0);
  assert.equal(shareAfterClear.summary.retainedSharePercent, null);
  assert.equal(shareAfterClear.shareSection, null);
  assert.equal(shareAfterClear.retained, null);
  assert.deepEqual(shareAfterClear.body, []);
  assert.equal(shareAfterClear.announcement, null);
});

test("records a missing observation as unknown departure and still counts only the returning stay's latest size", () => {
  const companion = makeItem("tool:lookup", "tool", "lookup", 200, {
    definitionInContext: true,
  });
  const firstStayNotes = makeItem("skill:notes", "skill", "notes", 300);
  const returningNotes = makeItem("skill:notes", "skill", "notes", 500);
  const active = makeItem("skill:active", "skill", "active", 300, {
    loaded: true,
  });

  const view = composeRetainedRepeatDepartures({
    observations: [
      { items: [toRow(firstStayNotes), toRow(companion)] },
      // Missing snapshot: notes is absent without explanation.
      { items: [toRow(companion)] },
      // Notes returns at a new size.
      { items: [toRow(returningNotes), toRow(companion)] },
    ],
    newSession: { supported: true },
  });

  assert.deepEqual(
    view.history.map(({ item, beganAt, endedAt, departure }) => [
      item.id,
      item.tokens,
      beganAt,
      endedAt,
      departure,
    ]),
    [
      ["skill:notes", 300, 0, 1, "unknown"],
      ["tool:lookup", 200, 0, null, null],
      ["skill:notes", 500, 2, null, null],
    ],
  );
  const html = renderNodes(view.body);
  assert.match(
    html,
    /skill notes began at check 1; ended at check 2 through departure unknown\./,
  );
  assert.match(html, /skill notes; this stay began at check 3\./);
  assert.match(html, /tool lookup; this stay began at check 1\./);

  const share = summarizeRetainedItemSizeShare({
    items: [returningNotes, companion, active],
    loaded: [toRow(active)],
    newSession: { supported: true },
  });
  assert.equal(share.loadedTokens, 300);
  assert.equal(share.retainedTokens, 700);
  assert.equal(share.totalTokens, 1000);
  assert.equal(share.retainedSharePercent, 70);
  assert.deepEqual(
    share.retained.map(({ id, tokens }) => [id, tokens]),
    [
      ["skill:notes", 500],
      ["tool:lookup", 200],
    ],
  );
});

test("omits new-session form when unsupported and never mutates input snapshots", () => {
  const items = [
    makeItem("skill:notes", "skill", "notes", 450),
    makeItem("tool:lookup", "tool", "lookup", 200, {
      definitionInContext: true,
    }),
  ];
  const loaded = [toRow(makeItem("skill:active", "skill", "active", 350))];
  const observations = [{ items: findRetained(items) }];
  const itemsCopy = structuredClone(items);
  const loadedCopy = structuredClone(loaded);
  const observationsCopy = structuredClone(observations);
  const newSession = {
    supported: false,
    reason: "This agent cannot start a new session automatically.",
  };

  const repeatView = composeRetainedRepeatDepartures({
    observations,
    newSession,
  });
  const shareView = buildRetainedItemSizeShareView({
    items,
    loaded,
    newSession,
  });

  assert.deepEqual(items, itemsCopy);
  assert.deepEqual(loaded, loadedCopy);
  assert.deepEqual(observations, observationsCopy);

  for (const view of [repeatView, shareView]) {
    const html = renderNodes(view.body);
    assert.match(html, /Still in the conversation/);
    assert.match(html, /This agent cannot start a new session automatically\./);
    assert.match(html, /Start a new session in your agent\./);
    assert.doesNotMatch(html, /<button\b/i);
    assert.doesNotMatch(html, /<form\b/i);
    assert.doesNotMatch(html, /name="action" value="unload"/);
  }
});
