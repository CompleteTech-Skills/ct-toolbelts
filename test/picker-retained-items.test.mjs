import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  findRetained,
  isNewSessionRequest,
  retainedAnnouncement,
  retainedSection,
} from "../packages/picker/src/retained-items.ts";

const item = (id, tokens, overrides = {}) => ({
  id,
  kind: "tool",
  name: id,
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

test("finds only unloaded items that remain in context", () => {
  assert.deepEqual(
    findRetained([
      item("retained", 20),
      item("shared", 30, { loaded: true }),
      item("gone", 40, { inContext: false }),
    ]),
    [{ id: "retained", kind: "tool", name: "retained", tokens: 20 }],
  );
});

test("excludes code-mode tools without a definition in context", () => {
  assert.deepEqual(
    findRetained([
      item("missing-definition", 20, {
        kind: "tool",
        definitionInContext: false,
      }),
      item("shown-definition", 30, {
        kind: "tool",
        definitionInContext: true,
      }),
      item("skill", 10, { kind: "skill" }),
    ]).map(({ id }) => id),
    ["shown-definition", "skill"],
  );
});

test("sorts by descending tokens, then code unit name and id without changing input", () => {
  const items = [
    item("z", 10, { name: "same" }),
    item("b", 20),
    item("a", 10, { name: "same" }),
    item("lower", 10, { name: "alpha" }),
  ];
  const before = structuredClone(items);
  assert.deepEqual(
    findRetained(items).map(({ id }) => id),
    ["b", "lower", "a", "z"],
  );
  assert.deepEqual(items, before);
});

test("returns null for empty retained views and announcements", () => {
  assert.equal(retainedSection([], { supported: true }), null);
  assert.equal(retainedAnnouncement([]), null);
});

test("renders a marked retained row and a confirmed new-session action", () => {
  const section = retainedSection([item("one", 123)], { supported: true });
  const html = renderNodes([section]);
  assert.match(html, /Still in the conversation/);
  assert.match(
    html,
    /unloaded, still use context and still count in the load score until a new session starts/i,
  );
  assert.match(html, /tool/);
  assert.match(html, /one/);
  assert.match(html, /about 123 tokens \(estimate\)/);
  assert.match(html, /Unloaded, still in context/);
  assert.match(html, /Start a new session/);
  assert.match(html, /name="action" value="new-session"/);
  assert.match(html, /name="confirm" value="yes"/);
  assert.doesNotMatch(html, /<button[^>]*>[^<]*unload/i);
});

test("unsupported new sessions show the reason and manual instruction without a button", () => {
  const html = renderNodes([
    retainedSection([item("one", 1)], {
      supported: false,
      reason: "This agent cannot start sessions.",
    }),
  ]);
  assert.match(html, /This agent cannot start sessions\./);
  assert.match(html, /Start a new session in your agent\./);
  assert.doesNotMatch(html, /<button/);
  assert.doesNotMatch(html, /name="action"/);
});

test("escapes hostile names and creates a plain text announcement", () => {
  const itemWithHostileName = item("x", 4, {
    name: `<img src=x onerror='bad'>`,
  });
  const html = renderNodes([
    retainedSection([itemWithHostileName], { supported: false, reason: "No." }),
  ]);
  assert.match(html, /&lt;img src=x onerror=&#39;bad&#39;&gt;/);
  assert.doesNotMatch(html, /<img/);
  assert.match(retainedAnnouncement([itemWithHostileName]), /<img/);
});

test("rejects invalid tokens and duplicate ids", () => {
  for (const tokens of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => findRetained([item("bad", tokens)]), RangeError);
  }
  assert.throws(
    () => findRetained([item("same", 1), item("same", 2)]),
    RangeError,
  );
});

test("accepts only one exact yes confirmation", () => {
  assert.equal(isNewSessionRequest({ confirm: ["yes"] }), true);
  for (const values of [
    {},
    { confirm: [] },
    { confirm: ["no"] },
    { confirm: ["yes", "yes"] },
    { confirm: ["YES"] },
  ]) {
    assert.equal(isNewSessionRequest(values), false);
  }
});
