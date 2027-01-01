import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildRetainedAnnouncementDelta,
  computeRetainedAnnouncementDelta,
} from "../packages/picker/src/retained-announcement-delta.ts";
import { buildRetainedItemSizeShareView } from "../packages/picker/src/retained-item-size-share.ts";

const item = (id, kind, name, tokens, overrides = {}) => ({
  id,
  kind,
  name,
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

const retained = ({ id, kind, name, tokens }) => ({
  id,
  kind,
  name,
  tokens,
});

test("retained share and session delta follow identity through equal-size turnover", () => {
  const beforeSnapshot = [
    item("skill:departing", "skill", "Shared", 240),
    item("skill:zero", "skill", "Zero", 0),
  ];
  const before = beforeSnapshot.map(retained);
  const currentSnapshot = [
    item("skill:departing", "skill", "Shared", 240, { loaded: true }),
    item("tool:arriving", "tool", "Shared", 240),
    item("skill:zero", "skill", "Zero", 0),
    item("tool:active", "tool", "Active", 360, { loaded: true }),
  ];
  const after = [retained(currentSnapshot[1]), retained(currentSnapshot[2])];
  const newSession = { supported: true };

  const delta = computeRetainedAnnouncementDelta({
    previous: before,
    current: after,
    observations: currentSnapshot,
    newSession,
  });
  assert.equal(
    before.reduce((sum, row) => sum + row.tokens, 0),
    240,
  );
  assert.equal(
    after.reduce((sum, row) => sum + row.tokens, 0),
    240,
  );
  assert.deepEqual(
    delta.reloaded.map(({ id }) => id),
    ["skill:departing"],
  );
  assert.deepEqual(
    delta.newlyRetained.map(({ id }) => id),
    ["tool:arriving"],
  );
  assert.deepEqual(
    delta.stayed.map(({ id }) => id),
    ["skill:zero"],
  );

  const announcement = buildRetainedAnnouncementDelta({
    previous: before,
    current: after,
    observations: currentSnapshot,
    newSession,
  });
  assert.match(announcement, /Newly left in context: tool Shared/);
  assert.match(announcement, /Reloaded: skill Shared/);
  assert.match(announcement, /2 items still in the conversation/);

  const loaded = currentSnapshot.filter(({ loaded }) => loaded).map(retained);

  const view = buildRetainedItemSizeShareView({
    items: currentSnapshot,
    loaded,
    staying: after,
    newSession,
  });
  assert.equal(view.summary.loadedTokens, 600);
  assert.equal(view.summary.retainedTokens, 240);
  assert.equal(view.summary.totalTokens, 840);
  assert.equal(view.summary.retainedSharePercent, 28.6);
  assert.deepEqual(
    view.summary.retained.map(({ id, tokens }) => [id, tokens]),
    [
      ["tool:arriving", 240],
      ["skill:zero", 0],
    ],
  );
  const supportedHtml = renderNodes(view.body);
  assert.match(supportedHtml, /tool: Shared/);
  assert.match(supportedHtml, /skill: Zero/);
  assert.match(supportedHtml, /Start a new session/);
  assert.match(supportedHtml, /name="action" value="new-session"/);
  assert.match(supportedHtml, /28\.6%/);
  assert.doesNotMatch(supportedHtml, /Unload /);

  const unsupported = buildRetainedItemSizeShareView({
    items: currentSnapshot,
    loaded,
    staying: after,
    newSession: {
      supported: false,
      reason: "This agent cannot start a new session.",
    },
  });
  const unsupportedHtml = renderNodes(unsupported.body);
  assert.equal(unsupported.summary.loadedTokens, 600);
  assert.equal(unsupported.summary.totalTokens, 840);
  assert.equal(unsupported.summary.retainedSharePercent, 28.6);
  assert.match(unsupportedHtml, /28\.6%/);
  assert.match(unsupportedHtml, /This agent cannot start a new session/);
  assert.match(unsupportedHtml, /Start a new session in your agent/);
  assert.doesNotMatch(unsupportedHtml, /<button\b|<form\b|name="action"/);

  const clearedDelta = buildRetainedAnnouncementDelta({
    previous: after,
    current: [],
    observations: currentSnapshot.map((row) => ({
      ...row,
      loaded: false,
      inContext: false,
    })),
    newSession,
  });
  assert.match(clearedDelta, /No unloaded items remain in context/);
  const clearedView = buildRetainedItemSizeShareView({
    items: [],
    loaded: [],
    staying: [],
    newSession,
  });
  assert.deepEqual(clearedView.summary.retained, []);
  assert.equal(clearedView.summary.totalTokens, 0);
  assert.deepEqual(clearedView.body, []);
  assert.equal(clearedView.announcement, null);
});
