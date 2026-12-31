import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import { findRetained } from "../packages/picker/src/retained-items.ts";
import {
  compareRetained,
  composeRetainedBeforeAfterView,
  retainedChangeNote,
} from "../packages/picker/src/retained-session-before-after.ts";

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

test("distinguishes identical names strictly by stable ID", () => {
  const before = findRetained([
    sessionItem("skill:alpha", 300, { name: "helper" }),
    sessionItem("skill:beta", 200, { name: "helper" }),
  ]);
  const after = findRetained([
    sessionItem("skill:beta", 200, { name: "helper" }),
    sessionItem("skill:gamma", 400, { name: "helper" }),
  ]);
  const snapshot = [
    sessionItem("skill:alpha", 300, { name: "helper", loaded: true }),
    sessionItem("skill:beta", 200, { name: "helper" }),
    sessionItem("skill:gamma", 400, { name: "helper" }),
  ];

  const result = composeRetainedBeforeAfterView({
    before,
    after,
    currentSnapshot: snapshot,
    newSession: { supported: true },
  });

  assert.deepEqual(
    result.diff.added.map((item) => item.id),
    ["skill:gamma"],
  );
  assert.deepEqual(
    result.diff.stayed.map((item) => item.id),
    ["skill:beta"],
  );
  assert.deepEqual(
    result.diff.departed.map(({ item, reason }) => [item.id, reason]),
    [["skill:alpha", "reloaded"]],
  );
  assert.equal(result.diff.unchanged, false);

  const html = renderNodes(result.body);
  assert.match(html, /Newly retained:.*skill helper \(skill:gamma\)/);
  assert.match(html, /Already retained:.*skill helper \(skill:beta\)/);
  assert.match(html, /Reloaded:.*skill helper \(skill:alpha\)/);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /Start a new session/);
  assert.match(html, /name="action" value="new-session"/);
});

test("handles simultaneous arrivals and departures with distinct departure reasons", () => {
  const before = findRetained([
    sessionItem("skill:reloaded", 500, { name: "reloaded-skill" }),
    sessionItem("skill:gone", 400, { name: "gone-skill" }),
    sessionItem("tool:no-def", 300, {
      kind: "tool",
      name: "no-def-tool",
      definitionInContext: true,
    }),
    sessionItem("skill:unknown", 250, { name: "unknown-skill" }),
    sessionItem("skill:kept", 200, { name: "kept-skill" }),
  ]);
  const snapshot = [
    sessionItem("skill:reloaded", 500, {
      name: "reloaded-skill",
      loaded: true,
    }),
    sessionItem("skill:gone", 400, {
      name: "gone-skill",
      loaded: false,
      inContext: false,
    }),
    sessionItem("tool:no-def", 300, {
      kind: "tool",
      name: "no-def-tool",
      loaded: false,
      inContext: true,
      definitionInContext: false,
    }),
    sessionItem("skill:kept", 200, { name: "kept-skill" }),
    sessionItem("skill:new-arrival", 600, { name: "new-skill" }),
  ];
  const after = findRetained(snapshot);

  const result = composeRetainedBeforeAfterView({
    before,
    after,
    currentSnapshot: snapshot,
    newSession: { supported: true },
  });

  assert.deepEqual(
    result.diff.added.map((item) => item.id),
    ["skill:new-arrival"],
  );
  assert.deepEqual(
    result.diff.stayed.map((item) => item.id),
    ["skill:kept"],
  );
  assert.deepEqual(
    result.diff.departed.map(({ item, reason }) => [item.id, reason]),
    [
      ["skill:reloaded", "reloaded"],
      ["skill:gone", "left-context"],
      ["tool:no-def", "left-context"],
      ["skill:unknown", "unknown"],
    ],
  );

  const html = renderNodes(result.body);
  assert.match(html, /Newly retained:.*skill new-skill/);
  assert.match(html, /Already retained:.*skill kept-skill/);
  assert.match(html, /Reloaded:.*skill reloaded-skill/);
  assert.match(
    html,
    /Left context:.*skill gone-skill.*tool no-def-tool|Left context:.*tool no-def-tool.*skill gone-skill/,
  );
  assert.match(
    html,
    /No longer retained \(cause not in snapshot\):.*skill unknown-skill/,
  );
  assert.match(html, /Disappearance does not prove a restart\./);
  assert.match(html, /Start a new session/);
  assert.match(result.announcement ?? "", /Newly retained: skill new-skill/);
  assert.match(
    result.announcement ?? "",
    /Disappearance does not prove a restart\./,
  );
});

test("reports an unchanged refresh while preserving retainedSection and offer", () => {
  const before = [retained("skill:a", 150, { name: "alpha" })];
  const after = [retained("skill:a", 150, { name: "alpha" })];

  const result = composeRetainedBeforeAfterView({
    before,
    after,
    newSession: { supported: true },
  });

  assert.equal(result.diff.unchanged, true);
  assert.deepEqual(result.diff.added, []);
  assert.deepEqual(result.diff.departed, []);
  assert.deepEqual(
    result.diff.stayed.map((item) => item.id),
    ["skill:a"],
  );

  const html = renderNodes(result.body);
  assert.match(html, /No change in retained items since the previous check\./);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /Start a new session/);
  assert.match(html, /name="action" value="new-session"/);
});

test("preserves unsupported session creation with no button or form", () => {
  const result = composeRetainedBeforeAfterView({
    before: [retained("skill:old", 100, { name: "old-skill" })],
    after: [
      retained("skill:old", 100, { name: "old-skill" }),
      retained("skill:new", 200, { name: "new-skill" }),
    ],
    newSession: {
      supported: false,
      reason: "This agent cannot start a new session.",
    },
  });

  const html = renderNodes(result.body);
  assert.match(html, /Newly retained:.*skill new-skill/);
  assert.match(html, /This agent cannot start a new session\./);
  assert.match(html, /Start a new session in your agent\./);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /name="action" value="new-session"/);
});

test("does not claim disappearance proves a restart when all items leave without a snapshot", () => {
  const result = composeRetainedBeforeAfterView({
    before: [retained("skill:a", 120, { name: "alpha" })],
    after: [],
    newSession: { supported: true },
  });

  assert.equal(result.retained, null);
  assert.deepEqual(
    result.diff.departed.map(({ item, reason }) => [item.id, reason]),
    [["skill:a", "unknown"]],
  );

  const html = renderNodes(result.body);
  assert.match(
    html,
    /No longer retained \(cause not in snapshot\):.*skill alpha/,
  );
  assert.match(html, /Disappearance does not prove a restart\./);
  assert.doesNotMatch(html, /Still in the conversation/);
  assert.doesNotMatch(html, /Start a new session/);
  assert.doesNotMatch(html, /name="action" value="new-session"/);
});

test("returns null change note and empty body when both before and after are empty", () => {
  const result = composeRetainedBeforeAfterView({
    before: [],
    after: [],
    newSession: { supported: true },
  });

  assert.equal(result.diff.unchanged, true);
  assert.equal(result.changeNote, null);
  assert.equal(result.retained, null);
  assert.deepEqual(result.body, []);
  assert.equal(result.announcement, null);
  assert.equal(retainedChangeNote(result.diff), null);
});

test("does not mutate input arrays and rejects duplicate ids or invalid tokens", () => {
  const before = [retained("b", 10), retained("a", 20)];
  const after = [retained("a", 20), retained("c", 30)];
  const beforeCopy = structuredClone(before);
  const afterCopy = structuredClone(after);

  const diff = compareRetained(before, after);
  assert.deepEqual(before, beforeCopy);
  assert.deepEqual(after, afterCopy);
  assert.deepEqual(
    diff.added.map((item) => item.id),
    ["c"],
  );

  assert.throws(
    () => compareRetained([retained("dup", 1), retained("dup", 2)], []),
    RangeError,
  );
  assert.throws(() => compareRetained([], [retained("bad", -5)]), RangeError);
  assert.throws(
    () =>
      compareRetained([retained("a", 1)], [], [sessionItem("a", Number.NaN)]),
    RangeError,
  );
});

test("escapes hostile names and ids in rendered HTML", () => {
  const hostile = `<img src=x onerror="alert(1)">`;
  const result = composeRetainedBeforeAfterView({
    before: [retained("id<1>", 10, { name: hostile })],
    after: [retained("id<2>", 20, { name: hostile })],
    newSession: { supported: false, reason: `No: ${hostile}` },
  });

  const page = renderPage({
    title: "Retained changes",
    body: result.body,
    announcement: result.announcement,
  });
  assert.doesNotMatch(page, /<img\b/i);
  assert.doesNotMatch(page, /onerror="/i);
  assert.match(page, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(page, /id&lt;1&gt;/);
  assert.match(page, /id&lt;2&gt;/);
});

test("ignores snapshot entry with mismatched kind when classifying departure", () => {
  const diff = compareRetained(
    [retained("shared-id", 100, { kind: "skill", name: "shared" })],
    [],
    [sessionItem("shared-id", 100, { kind: "tool", loaded: true })],
  );

  assert.deepEqual(
    diff.departed.map(({ item, reason }) => [item.id, reason]),
    [["shared-id", "unknown"]],
  );
});
