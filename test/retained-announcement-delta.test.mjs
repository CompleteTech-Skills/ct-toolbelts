import assert from "node:assert/strict";
import test from "node:test";
import { findRetained } from "../packages/picker/src/retained-items.ts";
import {
  buildRetainedAnnouncementDelta,
  computeRetainedAnnouncementDelta,
} from "../packages/picker/src/retained-announcement-delta.ts";

const sessionItem = (id, tokens, overrides = {}) => ({
  id,
  kind: "skill",
  name: id,
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

const retained = (id, tokens, overrides = {}) => ({
  id,
  kind: "skill",
  name: id,
  tokens,
  ...overrides,
});

test("returns null for a long unchanged list without re-reading items", () => {
  const items = Array.from({ length: 12 }, (_, index) =>
    sessionItem(`skill:item-${index}`, 100 + index * 10, {
      name: `item-${index}`,
    }),
  );
  const previous = findRetained(items);
  const current = findRetained(items);

  const delta = computeRetainedAnnouncementDelta({
    previous,
    current,
    observations: items,
    newSession: { supported: true },
  });
  assert.equal(delta.unchanged, true);
  assert.equal(delta.changedCount, 0);
  assert.equal(delta.totalRetained, 12);
  assert.equal(delta.stayed.length, 12);

  const announcement = buildRetainedAnnouncementDelta({
    previous,
    current,
    observations: items,
    newSession: { supported: true },
  });
  assert.equal(announcement, null);
});

test("returns null when both previous and current are empty in the same session", () => {
  const announcement = buildRetainedAnnouncementDelta({
    previous: [],
    current: [],
    previousSessionId: "session-1",
    currentSessionId: "session-1",
    newSession: { supported: true },
  });
  assert.equal(announcement, null);
});

test("announces a single reloaded item without listing unchanged inventory", () => {
  const all = Array.from({ length: 8 }, (_, index) =>
    sessionItem(`skill:s-${index}`, 100 + index * 10, {
      name: `skill-${index}`,
    }),
  );
  const previous = findRetained(all);
  const observations = all.map((item) =>
    item.id === "skill:s-0" ? { ...item, loaded: true } : item,
  );
  const current = findRetained(observations);

  const announcement = buildRetainedAnnouncementDelta({
    previous,
    current,
    observations,
    newSession: { supported: true },
  });

  assert.ok(announcement !== null);
  assert.match(announcement, /Reloaded: skill skill-0\./);
  assert.match(announcement, /7 items still in the conversation\./);
  assert.match(
    announcement,
    /These unloaded items still use context and count in the load score until a new session starts\./,
  );
  for (let index = 1; index < 8; index += 1) {
    assert.doesNotMatch(announcement, new RegExp(`skill-${index}`));
  }
});

test("detects an equal-count exchange by stable id", () => {
  const previous = findRetained([
    sessionItem("skill:a", 300, { name: "alpha" }),
    sessionItem("skill:b", 200, { name: "beta" }),
    sessionItem("skill:c", 100, { name: "gamma" }),
  ]);
  const observations = [
    sessionItem("skill:a", 300, { name: "alpha", loaded: true }),
    sessionItem("skill:b", 200, { name: "beta" }),
    sessionItem("skill:c", 100, { name: "gamma" }),
    sessionItem("skill:d", 250, { name: "delta" }),
  ];
  const current = findRetained(observations);

  assert.equal(previous.length, 3);
  assert.equal(current.length, 3);

  const announcement = buildRetainedAnnouncementDelta({
    previous,
    current,
    observations,
    newSession: { supported: true },
  });

  assert.ok(announcement !== null);
  assert.match(announcement, /Newly left in context: skill delta\./);
  assert.match(announcement, /Reloaded: skill alpha\./);
  assert.match(announcement, /3 items still in the conversation\./);
  assert.doesNotMatch(announcement, /beta/);
  assert.doesNotMatch(announcement, /gamma/);
});

test("disambiguates same-name items by stable id", () => {
  const previous = findRetained([
    sessionItem("skill:helper-1", 300, { name: "helper" }),
    sessionItem("skill:helper-2", 200, { name: "helper" }),
  ]);
  const observations = [
    sessionItem("skill:helper-1", 300, { name: "helper", loaded: true }),
    sessionItem("skill:helper-2", 200, { name: "helper" }),
    sessionItem("skill:helper-3", 400, { name: "helper" }),
  ];
  const current = findRetained(observations);

  const announcement = buildRetainedAnnouncementDelta({
    previous,
    current,
    observations,
    newSession: { supported: true },
  });

  assert.ok(announcement !== null);
  assert.match(
    announcement,
    /Newly left in context: skill helper \(skill:helper-3\)\./,
  );
  assert.match(announcement, /Reloaded: skill helper \(skill:helper-1\)\./);
  assert.doesNotMatch(announcement, /skill:helper-2/);
});

test("handles a switch to a new session with empty and non-empty retained lists", () => {
  const previous = [
    retained("skill:old-1", 300, { name: "old-one" }),
    retained("skill:old-2", 200, { name: "old-two" }),
  ];

  const emptySwitch = buildRetainedAnnouncementDelta({
    previous,
    current: [],
    previousSessionId: "session-1",
    currentSessionId: "session-2",
    newSession: { supported: true },
  });
  assert.equal(
    emptySwitch,
    "Started a new session. No unloaded items are still in the conversation.",
  );

  const smallSwitch = buildRetainedAnnouncementDelta({
    previous,
    current: [retained("skill:fresh", 150, { name: "fresh" })],
    previousSessionId: "session-1",
    currentSessionId: "session-2",
    newSession: { supported: true },
  });
  assert.ok(smallSwitch !== null);
  assert.match(smallSwitch, /^Started a new session\./);
  assert.match(smallSwitch, /Still in the conversation: skill fresh\./);
  assert.doesNotMatch(smallSwitch, /old-one/);
  assert.doesNotMatch(smallSwitch, /old-two/);
  assert.match(smallSwitch, /until a new session starts\./);

  const largeCurrent = Array.from({ length: 5 }, (_, index) =>
    retained(`skill:new-${index}`, 100 + index, { name: `new-${index}` }),
  );
  const largeSwitch = buildRetainedAnnouncementDelta({
    previous,
    current: largeCurrent,
    previousSessionId: "session-1",
    currentSessionId: "session-2",
    newSession: { supported: true },
  });
  assert.ok(largeSwitch !== null);
  assert.match(largeSwitch, /^Started a new session\./);
  assert.match(largeSwitch, /5 unloaded items still in the conversation\./);
  assert.match(largeSwitch, /Still in the conversation section/);
  assert.doesNotMatch(largeSwitch, /new-0/);
});

test("distinguishes newly left in context, reloaded, observed gone, and unknown", () => {
  const previous = findRetained([
    sessionItem("skill:reloaded", 500, { name: "reloaded-item" }),
    sessionItem("skill:gone", 400, { name: "gone-item" }),
    sessionItem("tool:no-def", 300, {
      kind: "tool",
      name: "tool-no-def",
      definitionInContext: true,
    }),
    sessionItem("skill:missing-obs", 200, { name: "missing-obs" }),
    sessionItem("skill:kind-mismatch", 150, { name: "mismatch-item" }),
    sessionItem("skill:inconsistent", 100, { name: "inconsistent-item" }),
  ]);
  const observations = [
    sessionItem("skill:reloaded", 500, {
      name: "reloaded-item",
      loaded: true,
    }),
    sessionItem("skill:gone", 400, {
      name: "gone-item",
      loaded: false,
      inContext: false,
    }),
    sessionItem("tool:no-def", 300, {
      kind: "tool",
      name: "tool-no-def",
      loaded: false,
      inContext: true,
      definitionInContext: false,
    }),
    sessionItem("skill:kind-mismatch", 150, {
      kind: "tool",
      name: "mismatch-item",
      loaded: true,
    }),
    sessionItem("skill:inconsistent", 100, {
      name: "inconsistent-item",
      loaded: false,
      inContext: true,
    }),
    sessionItem("skill:new-arrival", 600, { name: "new-arrival" }),
  ];
  const current = [retained("skill:new-arrival", 600, { name: "new-arrival" })];

  const delta = computeRetainedAnnouncementDelta({
    previous,
    current,
    observations,
    newSession: { supported: true },
  });

  assert.deepEqual(
    delta.newlyRetained.map((item) => item.id),
    ["skill:new-arrival"],
  );
  assert.deepEqual(
    delta.reloaded.map((item) => item.id),
    ["skill:reloaded"],
  );
  assert.deepEqual(
    delta.observedGone.map((item) => item.id),
    ["skill:gone", "tool:no-def"],
  );
  assert.deepEqual(
    delta.unknown.map((item) => item.id),
    ["skill:missing-obs", "skill:kind-mismatch", "skill:inconsistent"],
  );

  // Small-threshold check names each category explicitly
  const smallAnnouncement = buildRetainedAnnouncementDelta({
    previous,
    current,
    observations,
    maxNamedItems: 10,
    newSession: { supported: true },
  });
  assert.ok(smallAnnouncement !== null);
  assert.match(smallAnnouncement, /Newly left in context: skill new-arrival\./);
  assert.match(smallAnnouncement, /Reloaded: skill reloaded-item\./);
  assert.match(
    smallAnnouncement,
    /Observed gone: skill gone-item, tool tool-no-def\./,
  );
  assert.match(
    smallAnnouncement,
    /State unknown: skill missing-obs, skill mismatch-item, skill inconsistent-item\./,
  );
  assert.match(
    smallAnnouncement,
    /A missing report does not prove released context or a restart\./,
  );

  // Default threshold switches to counts + a reference to currently retained items.
  const largeAnnouncement = buildRetainedAnnouncementDelta({
    previous,
    current,
    observations,
    newSession: { supported: true },
  });
  assert.ok(largeAnnouncement !== null);
  assert.match(
    largeAnnouncement,
    /Retained items updated: 1 newly left in context, 1 reloaded, 2 observed gone, 3 state unknown\./,
  );
  assert.match(
    largeAnnouncement,
    /See the Still in the conversation section for the 1 item still in the conversation\./,
  );
  assert.doesNotMatch(largeAnnouncement, /new-arrival/);
  assert.doesNotMatch(largeAnnouncement, /reloaded-item/);
});

test("omits the section reference when a large update retains nothing", () => {
  const previous = Array.from({ length: 6 }, (_, index) =>
    retained(`skill:item-${index}`, 100 + index, { name: `item-${index}` }),
  );
  const announcement = buildRetainedAnnouncementDelta({
    previous,
    current: [],
    newSession: { supported: true },
  });

  assert.ok(announcement !== null);
  assert.match(announcement, /6 state unknown\./);
  assert.doesNotMatch(announcement, /Still in the conversation section/);
  assert.doesNotMatch(announcement, /No unloaded items remain in context\./);
});

test("does not infer released context from a missing observation report", () => {
  const announcement = buildRetainedAnnouncementDelta({
    previous: [retained("skill:a", 120, { name: "alpha" })],
    current: [],
    newSession: { supported: true },
  });

  assert.ok(announcement !== null);
  assert.match(announcement, /State unknown: skill alpha\./);
  assert.match(
    announcement,
    /A missing report does not prove released context or a restart\./,
  );
  assert.doesNotMatch(announcement, /Observed gone/);
  assert.doesNotMatch(announcement, /No unloaded items remain in context\./);
});

test("distinguishes unsupported restart and preserves guidance", () => {
  const announcement = buildRetainedAnnouncementDelta({
    previous: [retained("skill:a", 100, { name: "alpha" })],
    current: [
      retained("skill:a", 100, { name: "alpha" }),
      retained("skill:b", 200, { name: "beta" }),
    ],
    newSession: {
      supported: false,
      reason: "This agent cannot start a new session",
    },
  });

  assert.ok(announcement !== null);
  assert.match(announcement, /Newly left in context: skill beta\./);
  assert.match(
    announcement,
    /This agent cannot start a new session\. Start a new session in your agent\./,
  );
});

test("reports when all previous items were observed gone or reloaded", () => {
  const announcement = buildRetainedAnnouncementDelta({
    previous: [retained("skill:a", 100, { name: "alpha" })],
    current: [],
    observations: [
      sessionItem("skill:a", 100, { name: "alpha", inContext: false }),
    ],
    newSession: { supported: true },
  });

  assert.equal(
    announcement,
    "Observed gone: skill alpha. No unloaded items remain in context.",
  );
});

test("validates inputs and does not mutate input arrays", () => {
  const previous = [retained("b", 10), retained("a", 20)];
  const current = [retained("a", 20), retained("c", 30)];
  const previousCopy = structuredClone(previous);
  const currentCopy = structuredClone(current);

  computeRetainedAnnouncementDelta({
    previous,
    current,
    newSession: { supported: true },
  });

  assert.deepEqual(previous, previousCopy);
  assert.deepEqual(current, currentCopy);

  assert.throws(
    () =>
      computeRetainedAnnouncementDelta({
        previous: [retained("dup", 1), retained("dup", 2)],
        current: [],
        newSession: { supported: true },
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeRetainedAnnouncementDelta({
        previous: [],
        current: [retained("bad", -1)],
        newSession: { supported: true },
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeRetainedAnnouncementDelta({
        previous: [],
        current: [],
        observations: [sessionItem("bad", Number.NaN)],
        newSession: { supported: true },
      }),
    RangeError,
  );
  assert.throws(
    () =>
      buildRetainedAnnouncementDelta({
        previous: [],
        current: [],
        maxNamedItems: 0,
        newSession: { supported: true },
      }),
    RangeError,
  );
});
