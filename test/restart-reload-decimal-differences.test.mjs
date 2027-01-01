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

const baseOptions = {
  previousSessionId: "session-before",
  request: "requested",
  newSession: { supported: true },
};

test("redistributed fractional totals report exact zero subtotal without binary noise", () => {
  const result = composeRetainedRestartReloadedIdentities({
    ...baseOptions,
    previousItems: [
      item("skill:a", "alpha", 0.1),
      item("skill:b", "beta", 0.2),
      item("tool:c", "gamma", 0.3, { kind: "tool" }),
    ],
    observation: {
      sessionId: "session-after",
      items: [
        item("skill:a", "alpha", 0.3, { loaded: true }),
        item("skill:b", "beta", 0.1, { loaded: true }),
        item("tool:c", "gamma", 0.2, {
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
      ["tool:c", 0.3, 0.2, -0.1],
      ["skill:b", 0.2, 0.1, -0.1],
      ["skill:a", 0.1, 0.3, 0.2],
    ],
  );
  assert.deepEqual(result.subtotal, {
    previousTokens: 0.6,
    activeTokens: 0.6,
    difference: 0,
  });

  const html = renderNodes(result.body);
  const announcement = result.announcement ?? "";
  for (const text of [html, announcement]) {
    assert.match(
      text,
      /skill alpha \(skill:a\): previous retained 0\.1 tokens; active now 0\.3 tokens; difference \+0\.2 tokens\./,
    );
    assert.match(
      text,
      /skill beta \(skill:b\): previous retained 0\.2 tokens; active now 0\.1 tokens; difference -0\.1 tokens\./,
    );
    assert.match(
      text,
      /tool gamma \(tool:c\): previous retained 0\.3 tokens; active now 0\.2 tokens; difference -0\.1 tokens\./,
    );
    assert.match(
      text,
      /Subtotal for reloaded matches: previous retained 0\.6 tokens; active now 0\.6 tokens; difference 0 tokens\./,
    );
    assert.match(text, /do not mean the previous text survived the restart/i);
  }
});

test("reordered identities yield identical equivalent decimal subtotals and zero difference", () => {
  const forward = composeRetainedRestartReloadedIdentities({
    ...baseOptions,
    previousItems: [
      item("skill:first", "first", 0.1),
      item("skill:second", "second", 0.2),
      item("skill:third", "third", 0.3),
    ],
    observation: {
      sessionId: "session-after",
      items: [
        item("skill:third", "third", 0.3, { loaded: true }),
        item("skill:second", "second", 0.2, { loaded: true }),
        item("skill:first", "first", 0.1, { loaded: true }),
      ],
    },
  });

  const reversed = composeRetainedRestartReloadedIdentities({
    ...baseOptions,
    previousItems: [
      item("skill:third", "third", 0.3),
      item("skill:second", "second", 0.2),
      item("skill:first", "first", 0.1),
    ],
    observation: {
      sessionId: "session-after",
      items: [
        item("skill:first", "first", 0.1, { loaded: true }),
        item("skill:second", "second", 0.2, { loaded: true }),
        item("skill:third", "third", 0.3, { loaded: true }),
      ],
    },
  });

  assert.deepEqual(forward.subtotal, {
    previousTokens: 0.6,
    activeTokens: 0.6,
    difference: 0,
  });
  assert.deepEqual(reversed.subtotal, forward.subtotal);

  for (const result of [forward, reversed]) {
    const html = renderNodes(result.body);
    const announcement = result.announcement ?? "";
    for (const match of result.matches) {
      assert.equal(Object.is(match.difference, 0), true);
    }
    assert.match(
      html,
      /Subtotal for reloaded matches: previous retained 0\.6 tokens; active now 0\.6 tokens; difference 0 tokens\./,
    );
    assert.match(
      announcement,
      /Subtotal for reloaded matches: previous retained 0\.6 tokens; active now 0\.6 tokens; difference 0 tokens\./,
    );
    assert.doesNotMatch(html, /e-1[567]|000000000000/);
    assert.doesNotMatch(announcement, /e-1[567]|000000000000/);
  }
});

test("genuinely small fractional increases and decreases stay visible and signed", () => {
  const result = composeRetainedRestartReloadedIdentities({
    ...baseOptions,
    previousItems: [
      item("skill:up", "up", 1.0),
      item("skill:down", "down", 0.0005),
      item("tool:tiny", "tiny", 1e-10, { kind: "tool" }),
    ],
    observation: {
      sessionId: "session-after",
      items: [
        item("skill:up", "up", 1.0001, { loaded: true }),
        item("skill:down", "down", 0.0003, { loaded: true }),
        item("tool:tiny", "tiny", 2e-10, {
          kind: "tool",
          loaded: true,
          definitionInContext: true,
        }),
      ],
    },
  });

  assert.deepEqual(
    result.matches.map(({ id, difference }) => [id, difference]),
    [
      ["skill:up", 0.0001],
      ["skill:down", -0.0002],
      ["tool:tiny", 1e-10],
    ],
  );
  assert.deepEqual(result.subtotal, {
    previousTokens: 1.0005000001,
    activeTokens: 1.0004000002,
    difference: -0.0000999999,
  });

  const html = renderNodes(result.body);
  const announcement = result.announcement ?? "";
  for (const text of [html, announcement]) {
    assert.match(text, /skill up \(skill:up\):.*difference \+0\.0001 tokens\./);
    assert.match(
      text,
      /skill down \(skill:down\):.*difference -0\.0002 tokens\./,
    );
    assert.match(text, /tool tiny \(tool:tiny\):.*difference \+1e-10 tokens\./);
    assert.match(
      text,
      /Subtotal for reloaded matches: previous retained 1\.0005000001 tokens; active now 1\.0004000002 tokens; difference -0\.0000999999 tokens\./,
    );
  }
});

test("missing previous identity and same-name replacement are excluded from reload matches and subtotal", () => {
  const result = composeRetainedRestartReloadedIdentities({
    ...baseOptions,
    previousItems: [
      item("skill:kept", "kept", 0.1),
      item("skill:missing", "gone", 10.2),
      item("skill:old-id", "shared", 0.7),
    ],
    observation: {
      sessionId: "session-after",
      items: [
        item("skill:kept", "kept", 0.3, { loaded: true }),
        item("skill:new-id", "shared", 5.5, { loaded: true }),
      ],
    },
  });

  assert.equal(result.clearance.state, "reconciled");
  assert.deepEqual(
    result.matches.map(({ id }) => id),
    ["skill:kept"],
  );
  assert.deepEqual(result.subtotal, {
    previousTokens: 0.1,
    activeTokens: 0.3,
    difference: 0.2,
  });
  assert.deepEqual(
    result.clearance.absent.map(({ id }) => id),
    ["skill:missing", "skill:old-id"],
  );

  const html = renderNodes(result.body);
  assert.match(html, /Confirmed absent: skill gone, skill shared\./);
  assert.match(
    html,
    /skill kept \(skill:kept\): previous retained 0\.1 tokens; active now 0\.3 tokens; difference \+0\.2 tokens\./,
  );
  assert.match(
    html,
    /Subtotal for reloaded matches: previous retained 0\.1 tokens; active now 0\.3 tokens; difference \+0\.2 tokens\./,
  );
  assert.doesNotMatch(html, /skill:missing|skill:new-id/);
  assert.match(html, /Items still in the conversation/);
  assert.match(html, /Start a new session/);
});

test("unconfirmed restart (stale observation, unavailable, declined) produces no reload comparison", () => {
  const previousItems = [
    item("skill:a", "alpha", 0.1),
    item("skill:b", "beta", 0.2),
  ];
  const cases = [
    {
      name: "stale observation",
      expectedState: "stale",
      options: {
        ...baseOptions,
        previousItems,
        observation: {
          sessionId: "session-before",
          items: [
            item("skill:a", "alpha", 0.3, { loaded: true }),
            item("skill:b", "beta", 0.1, { loaded: true }),
          ],
        },
      },
    },
    {
      name: "unavailable observation",
      expectedState: "unavailable",
      options: {
        ...baseOptions,
        previousItems,
        observation: null,
      },
    },
    {
      name: "declined request",
      expectedState: "declined",
      options: {
        ...baseOptions,
        previousItems,
        request: "declined",
        observation: {
          sessionId: "session-after",
          items: [
            item("skill:a", "alpha", 0.3, { loaded: true }),
            item("skill:b", "beta", 0.1, { loaded: true }),
          ],
        },
      },
    },
  ];

  for (const { name, expectedState, options } of cases) {
    const result = composeRetainedRestartReloadedIdentities(options);
    assert.equal(result.clearance.state, expectedState, name);
    assert.deepEqual(result.matches, [], name);
    assert.equal(result.subtotal, null, name);
    const html = renderNodes(result.body);
    assert.doesNotMatch(html, /Reloaded matching identities/, name);
    assert.doesNotMatch(html, /Subtotal for reloaded matches/, name);
    assert.match(html, /Start a new session/, name);
  }
});
