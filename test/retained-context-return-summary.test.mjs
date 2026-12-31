import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import { summarizeRetainedContextReturn } from "../packages/picker/src/retained-context-return-summary.ts";

const item = (id, tokens, overrides = {}) => ({
  id,
  kind: "skill",
  name: id,
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

test("distinguishes simultaneous reload and disappearance with equal display names by stable ID", () => {
  const previousSnapshot = [
    item("skill:reloaded", 300, { name: "helper" }),
    item("skill:gone", 250, { name: "helper" }),
    item("tool:staying", 200, {
      kind: "tool",
      name: "helper",
      definitionInContext: true,
    }),
  ];
  const currentSnapshot = [
    item("skill:reloaded", 300, { name: "helper", loaded: true }),
    item("skill:gone", 250, {
      name: "helper",
      loaded: false,
      inContext: false,
    }),
    item("tool:staying", 200, {
      kind: "tool",
      name: "helper",
      definitionInContext: true,
    }),
  ];

  const result = summarizeRetainedContextReturn({
    previousSnapshot,
    currentSnapshot,
    newSession: { supported: true },
  });

  assert.deepEqual(
    result.reloaded.map((entry) => [entry.id, entry.kind, entry.name]),
    [["skill:reloaded", "skill", "helper"]],
  );
  assert.deepEqual(
    result.leftConversation.map(({ item: left, reason }) => [
      left.id,
      left.kind,
      left.name,
      reason,
    ]),
    [["skill:gone", "skill", "helper", "left-context"]],
  );
  assert.deepEqual(
    result.stillRetained.map(({ item: kept }) => [kept.id, kept.kind]),
    [["tool:staying", "tool"]],
  );
  assert.deepEqual(result.newlyRetained, []);

  const html = renderNodes(result.body);
  assert.match(html, /Loaded again:.*skill helper \(skill:reloaded\)/);
  assert.match(html, /Left the conversation:.*skill helper \(skill:gone\)/);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /tool: helper \(tool:staying\)/);
  assert.match(html, /Start a new session/);
  assert.match(html, /name="action" value="new-session"/);
});

test("identifies a single reload and its unchanged namesake in both views", () => {
  const a = item("a", 100, { name: "helper" });
  const b = item("b", 100, { name: "helper" });
  const result = summarizeRetainedContextReturn({
    previousSnapshot: [a, b],
    currentSnapshot: [{ ...a, loaded: true }, b],
    newSession: { supported: true },
  });

  const html = renderNodes(result.body);
  assert.match(html, /Loaded again: skill helper \(a\)\./);
  assert.match(html, /skill: helper \(b\)/);
  assert.match(
    result.announcement,
    /Loaded again: skill helper \(a\)\. Still in the conversation: skill helper \(b\)\./,
  );
  assert.equal(result.reloaded[0].name, "helper");
  assert.equal(result.currentRetained[0].name, "helper");
});

test("distinguishes a changed estimate from a newly retained namesake", () => {
  const a = item("a", 100, { name: "helper" });
  const result = summarizeRetainedContextReturn({
    previousSnapshot: [a],
    currentSnapshot: [
      { ...a, tokens: 150 },
      item("b", 100, { name: "helper" }),
    ],
    newSession: { supported: true },
  });

  const html = renderNodes(result.body);
  assert.match(html, /Estimate changed for skill helper \(a\): 100 to 150/);
  assert.match(html, /skill: helper \(a\)/);
  assert.match(html, /skill: helper \(b\)/);
  assert.match(result.announcement, /Estimate changed for skill helper \(a\)/);
  assert.match(
    result.announcement,
    /Still in the conversation: skill helper \(a\), skill helper \(b\)\./,
  );
});

test("identifies retained namesakes even without a previous summary", () => {
  const result = summarizeRetainedContextReturn({
    previousSnapshot: [],
    currentSnapshot: [
      item("a", 100, { name: "helper" }),
      item("b", 100, { name: "helper" }),
    ],
    newSession: { supported: true },
  });

  assert.equal(result.summarySection, null);
  const html = renderNodes(result.body);
  assert.match(html, /skill: helper \(a\)/);
  assert.match(html, /skill: helper \(b\)/);
  assert.match(result.announcement, /skill helper \(a\), skill helper \(b\)/);
});

test("reports a retained item whose token estimate changed and keeps it in the existing section", () => {
  const previousSnapshot = [
    item("skill:alpha", 300, { name: "alpha" }),
    item("tool:beta", 150, {
      kind: "tool",
      name: "beta",
      definitionInContext: true,
    }),
  ];
  const currentSnapshot = [
    item("skill:alpha", 450, { name: "alpha" }),
    item("tool:beta", 150, {
      kind: "tool",
      name: "beta",
      definitionInContext: true,
    }),
  ];

  const result = summarizeRetainedContextReturn({
    previousSnapshot,
    currentSnapshot,
    newSession: { supported: true },
  });

  assert.deepEqual(result.reloaded, []);
  assert.deepEqual(result.leftConversation, []);
  assert.deepEqual(
    result.stillRetained.map((entry) => ({
      id: entry.item.id,
      previousTokens: entry.previousTokens,
      currentTokens: entry.currentTokens,
      tokenDifference: entry.tokenDifference,
    })),
    [
      {
        id: "skill:alpha",
        previousTokens: 300,
        currentTokens: 450,
        tokenDifference: 150,
      },
      {
        id: "tool:beta",
        previousTokens: 150,
        currentTokens: 150,
        tokenDifference: 0,
      },
    ],
  );

  const html = renderNodes(result.body);
  assert.match(
    html,
    /Estimate changed for skill alpha: 300 to 450 tokens \(\+150\)\./,
  );
  assert.doesNotMatch(html, /Estimate changed for tool beta/);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /about 450 tokens \(estimate\)/);
  assert.match(html, /Start a new session/);
});

test("handles an empty follow-up snapshot without claiming missing measurements cleared anything", () => {
  const previousSnapshot = [
    item("skill:alpha", 300, { name: "alpha" }),
    item("tool:beta", 200, {
      kind: "tool",
      name: "beta",
      definitionInContext: true,
    }),
  ];

  const result = summarizeRetainedContextReturn({
    previousSnapshot,
    currentSnapshot: [],
    newSession: { supported: true },
  });

  assert.deepEqual(result.reloaded, []);
  assert.deepEqual(result.stillRetained, []);
  assert.deepEqual(result.currentRetained, []);
  assert.equal(result.retained, null);
  assert.deepEqual(
    result.leftConversation.map(({ item: left, reason }) => [left.id, reason]),
    [
      ["skill:alpha", "not-in-snapshot"],
      ["tool:beta", "not-in-snapshot"],
    ],
  );

  const html = renderNodes(result.body);
  assert.match(
    html,
    /No longer in the latest snapshot:.*skill alpha.*tool beta/,
  );
  assert.match(
    html,
    /Missing measurements do not confirm that anything was cleared\./,
  );
  assert.doesNotMatch(html, /Still in the conversation/);
  assert.doesNotMatch(html, /Start a new session/);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<form\b/i);
  assert.match(
    result.announcement ?? "",
    /Missing measurements do not confirm that anything was cleared\./,
  );
});

test("reports a code-mode tool as reloaded when its definition leaves context", () => {
  const tool = item("t", 200, {
    kind: "tool",
    name: "lookup",
    definitionInContext: true,
  });
  const result = summarizeRetainedContextReturn({
    previousSnapshot: [tool],
    currentSnapshot: [{ ...tool, loaded: true, definitionInContext: false }],
    newSession: { supported: true },
  });

  assert.deepEqual(result.reloaded, [
    {
      id: "t",
      kind: "tool",
      name: "lookup",
      previousTokens: 200,
      currentTokens: 200,
      tokenDifference: 0,
    },
  ]);
  assert.deepEqual(result.leftConversation, []);
  assert.deepEqual(result.currentRetained, []);
  const html = renderNodes(result.body);
  assert.match(html, /Loaded again: tool lookup\./);
  assert.doesNotMatch(html, /Left the conversation|Start a new session/);
  assert.equal(result.announcement, "Loaded again: tool lookup.");
});

test("reports a matching loaded skill as reloaded even outside context", () => {
  const skill = item("s", 100, { name: "helper" });
  const result = summarizeRetainedContextReturn({
    previousSnapshot: [skill],
    currentSnapshot: [{ ...skill, loaded: true, inContext: false }],
    newSession: { supported: true },
  });

  assert.deepEqual(
    result.reloaded.map(({ id }) => id),
    ["s"],
  );
  assert.deepEqual(result.leftConversation, []);
  assert.equal(result.announcement, "Loaded again: skill helper.");
});

test("treats an unloaded tool whose definition left context as having left the conversation", () => {
  const previousSnapshot = [
    item("tool:def", 200, {
      kind: "tool",
      name: "def-tool",
      definitionInContext: true,
    }),
  ];
  const currentSnapshot = [
    item("tool:def", 200, {
      kind: "tool",
      name: "def-tool",
      definitionInContext: false,
    }),
  ];

  const result = summarizeRetainedContextReturn({
    previousSnapshot,
    currentSnapshot,
    newSession: { supported: true },
  });

  assert.deepEqual(result.reloaded, []);
  assert.deepEqual(result.stillRetained, []);
  assert.equal(result.retained, null);
  assert.deepEqual(
    result.leftConversation.map(({ item: left, reason }) => [left.id, reason]),
    [["tool:def", "left-context"]],
  );

  const html = renderNodes(result.body);
  assert.match(html, /Left the conversation:.*tool def-tool/);
  assert.doesNotMatch(html, /Start a new session/);
});

test("does not offer a new session form when new session support is unavailable", () => {
  const result = summarizeRetainedContextReturn({
    previousSnapshot: [item("skill:a", 120, { name: "alpha" })],
    currentSnapshot: [item("skill:a", 120, { name: "alpha" })],
    newSession: {
      supported: false,
      reason: "This agent cannot start a new session.",
    },
  });

  const html = renderNodes(result.body);
  assert.match(
    html,
    /No previously retained items were reloaded or left the conversation/,
  );
  assert.match(html, /Still in the conversation/);
  assert.match(html, /This agent cannot start a new session\./);
  assert.match(html, /Start a new session in your agent\./);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<form\b/i);
});

test("returns empty body when both snapshots have no retained items", () => {
  const result = summarizeRetainedContextReturn({
    previousSnapshot: [item("skill:a", 100, { loaded: true })],
    currentSnapshot: [item("skill:b", 200, { loaded: true })],
    newSession: { supported: true },
  });

  assert.equal(result.summarySection, null);
  assert.equal(result.retained, null);
  assert.deepEqual(result.body, []);
  assert.equal(result.announcement, null);
});

test("omits summary section when retained items only appear in the follow-up snapshot", () => {
  const result = summarizeRetainedContextReturn({
    previousSnapshot: [item("skill:new", 180, { loaded: true })],
    currentSnapshot: [item("skill:new", 180, { loaded: false })],
    newSession: { supported: true },
  });

  assert.equal(result.summarySection, null);
  assert.equal(result.newlyRetained.length, 1);
  assert.ok(result.retained !== null);

  const html = renderNodes(result.body);
  assert.doesNotMatch(html, /Since your previous check/);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /Start a new session/);
});

test("escapes hostile names and ids and does not mutate input arrays", () => {
  const hostile = `<img src=x onerror="alert(1)">`;
  const previousSnapshot = [
    item("id<1>", 100, { name: hostile }),
    item("id<2>", 200, { name: hostile }),
  ];
  const currentSnapshot = [
    item("id<1>", 100, { name: hostile, loaded: true }),
    item("id<2>", 250, { name: hostile }),
  ];
  const prevCopy = structuredClone(previousSnapshot);
  const currCopy = structuredClone(currentSnapshot);

  const result = summarizeRetainedContextReturn({
    previousSnapshot,
    currentSnapshot,
    newSession: { supported: false, reason: `No: ${hostile}` },
  });

  assert.deepEqual(previousSnapshot, prevCopy);
  assert.deepEqual(currentSnapshot, currCopy);

  const page = renderPage({
    title: "Return summary",
    body: result.body,
    announcement: result.announcement,
  });
  assert.doesNotMatch(page, /<img\b/i);
  assert.doesNotMatch(page, /onerror="/i);
  assert.match(page, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(page, /id&lt;1&gt;/);
  assert.match(page, /id&lt;2&gt;/);
});

test("rejects duplicate ids and invalid tokens via retained-items validation", () => {
  assert.throws(
    () =>
      summarizeRetainedContextReturn({
        previousSnapshot: [item("dup", 10), item("dup", 20)],
        currentSnapshot: [],
        newSession: { supported: true },
      }),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeRetainedContextReturn({
        previousSnapshot: [],
        currentSnapshot: [item("bad", -1)],
        newSession: { supported: true },
      }),
    RangeError,
  );
});

test("treats a mismatched kind for the same id as not matching the previous item", () => {
  const result = summarizeRetainedContextReturn({
    previousSnapshot: [
      item("shared-id", 100, { kind: "skill", name: "shared" }),
    ],
    currentSnapshot: [
      item("shared-id", 100, { kind: "tool", name: "shared", loaded: true }),
    ],
    newSession: { supported: true },
  });

  assert.deepEqual(result.reloaded, []);
  assert.deepEqual(
    result.leftConversation.map(({ item: left, reason }) => [left.id, reason]),
    [["shared-id", "kind-mismatch"]],
  );
});
