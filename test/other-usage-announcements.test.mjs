import test from "node:test";
import assert from "node:assert/strict";
import {
  appendOtherItemsAnnouncement,
  announceOtherItemsChange,
} from "../packages/picker/src/other-usage-announcements.ts";

const snapshot = {
  loaded: [{ id: "loaded", kind: "tool", name: "search", tokens: 80 }],
  staying: [{ id: "retained", kind: "skill", name: "notes", tokens: 90 }],
  warning: {
    score: "12",
    level: "good",
    label: "Good",
    symbol: "✓",
    message: null,
    note: null,
    confirm: "none",
  },
};

test("announces unsupported reporting becoming a reported empty set", () => {
  assert.match(
    announceOtherItemsChange(
      { supported: false, reason: "not available" },
      { supported: true, items: [] },
      snapshot,
    ),
    /other items are now reported: none reported/i,
  );
});

test("announces report count and known and unknown size transitions", () => {
  const before = {
    supported: true,
    items: [
      { kind: "tool", name: "search", tokens: 80 },
      { kind: "skill", name: "notes", tokens: 90 },
      { kind: "tool", name: "outside", tokens: 40 },
    ],
  };
  const after = {
    supported: true,
    items: [
      { kind: "tool", name: "outside", tokens: null },
      { kind: "skill", name: "new", tokens: 25 },
    ],
  };

  const message = announceOtherItemsChange(before, after, snapshot);
  assert.match(message, /other items changed: 1 item to 2 items/i);
  assert.match(message, /about 40 tokens to about 25 tokens/i);
  assert.match(message, /0 to 1 item of unknown size/i);
});

test("does not announce reordered equivalent filtered rows", () => {
  const first = {
    supported: true,
    items: [
      { kind: "tool", name: "search", tokens: 80 },
      { kind: "tool", name: "alpha", tokens: 20 },
      { kind: "skill", name: "beta", tokens: null },
    ],
  };
  const reordered = {
    supported: true,
    items: [
      { kind: "skill", name: "beta", tokens: null },
      { kind: "tool", name: "alpha", tokens: 20 },
      { kind: "tool", name: "search", tokens: 80 },
    ],
  };

  assert.equal(announceOtherItemsChange(first, reordered, snapshot), null);
});

test("filters a retained item attributed to Tool Belts before comparing", () => {
  const before = {
    supported: true,
    items: [
      { kind: "skill", name: "notes", tokens: 90 },
      { kind: "tool", name: "outside", tokens: 10 },
    ],
  };
  const after = {
    supported: true,
    items: [{ kind: "tool", name: "outside", tokens: 10 }],
  };

  assert.equal(announceOtherItemsChange(before, after, snapshot), null);
});

test("appends support loss while preserving an existing unload and warning announcement", () => {
  const baseView = {
    title: "Loaded items",
    body: [{ tag: "section", attrs: {}, children: ["loaded controls"] }],
    announcement: "guide unloaded. Good 12",
  };
  const view = appendOtherItemsAnnouncement(
    baseView,
    { supported: true, items: [] },
    { supported: false, reason: "agent stopped reporting" },
    snapshot,
  );
  assert.equal(view.title, baseView.title);
  assert.deepEqual(view.body, baseView.body);
  assert.match(view.announcement, /^guide unloaded\. Good 12 /);
  assert.match(
    view.announcement,
    /other item reporting is no longer supported/i,
  );
});
