import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { composeRetainedRestartReloadedIdentities } from "../packages/picker/src/retained-restart-reloaded-identities.ts";

const item = (id, name = id, tokens = 100, overrides = {}) => ({
  id,
  kind: "skill",
  name,
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});
const options = {
  previousSessionId: "session-before",
  previousItems: [item("skill:guide", "guide", 120)],
  request: "requested",
  observation: {
    sessionId: "session-after",
    items: [item("skill:guide", "guide", 180, { loaded: true })],
  },
  newSession: { supported: true },
};

test("compares same identities after an observed session change, including size delta and subtotal", () => {
  const result = composeRetainedRestartReloadedIdentities({
    ...options,
    previousItems: [
      item("skill:guide", "guide", 120),
      item("tool:search", "search", 50, { kind: "tool" }),
    ],
    observation: {
      sessionId: "session-after",
      items: [
        item("skill:guide", "guide", 180, { loaded: true }),
        item("tool:search", "search", 35, {
          kind: "tool",
          loaded: true,
          definitionInContext: true,
        }),
      ],
    },
  });

  assert.equal(result.clearance.state, "reconciled");
  assert.deepEqual(
    result.matches.map(({ id, previousTokens, activeTokens, difference }) => [
      id,
      previousTokens,
      activeTokens,
      difference,
    ]),
    [
      ["skill:guide", 120, 180, 60],
      ["tool:search", 50, 35, -15],
    ],
  );
  assert.deepEqual(result.subtotal, {
    previousTokens: 170,
    activeTokens: 215,
    difference: 45,
  });
  const html = renderNodes(result.body);
  assert.match(html, /Reloaded matching identities/);
  assert.match(html, /guide.*120.*180.*\+60/);
  assert.match(html, /search.*50.*35.*-15/);
  assert.match(html, /Subtotal.*170.*215.*\+45/);
  assert.match(html, /Start a new session/);
  assert.match(result.announcement ?? "", /Reloaded matching identities/);
});

test("a same-name item with another identity is not a reload match", () => {
  const result = composeRetainedRestartReloadedIdentities({
    ...options,
    observation: {
      sessionId: "session-after",
      items: [item("skill:different", "guide", 180, { loaded: true })],
    },
  });
  assert.deepEqual(result.matches, []);
  assert.deepEqual(result.subtotal, {
    previousTokens: 0,
    activeTokens: 0,
    difference: 0,
  });
  assert.doesNotMatch(renderNodes(result.body), /Reloaded matching identities/);
});

test("hidden tool definitions are excluded from active reload matches", () => {
  const result = composeRetainedRestartReloadedIdentities({
    ...options,
    previousItems: [item("tool:hidden", "hidden", 70, { kind: "tool" })],
    observation: {
      sessionId: "session-after",
      items: [
        item("tool:hidden", "hidden", 90, {
          kind: "tool",
          loaded: true,
          definitionInContext: false,
        }),
      ],
    },
  });
  assert.deepEqual(result.matches, []);
});

test("unavailable fresh snapshot and declined restart do not claim reload comparisons", () => {
  const unavailable = composeRetainedRestartReloadedIdentities({
    ...options,
    observation: null,
  });
  const declined = composeRetainedRestartReloadedIdentities({
    ...options,
    request: "declined",
  });
  for (const result of [unavailable, declined]) {
    assert.notEqual(result.clearance.state, "reconciled");
    assert.deepEqual(result.matches, []);
    assert.equal(result.subtotal, null);
    const html = renderNodes(result.body);
    assert.doesNotMatch(html, /Reloaded matching identities/);
    assert.match(html, /Start a new session/);
  }
});
