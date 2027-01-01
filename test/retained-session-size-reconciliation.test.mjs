import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { reconcileRetainedSessionSizes } from "../packages/picker/src/retained-session-size-reconciliation.ts";

const item = (id, name = id, overrides = {}) => ({
  id,
  kind: "skill",
  name,
  tokens: 120,
  loaded: false,
  inContext: true,
  ...overrides,
});

const supported = { supported: true };
const unsupported = {
  supported: false,
  reason: "This agent cannot start a new session from the picker.",
};

test("larger reloaded skill is never reported as freed space and keeps previous and observed sizes separate", () => {
  const previousItems = [
    item("skill:grow", "formatter", { tokens: 120 }),
    item("skill:gone", "old-helper", { tokens: 80 }),
  ];
  const observation = {
    sessionId: "session-2",
    items: [item("skill:grow", "formatter", { loaded: true, tokens: 350 })],
  };

  const result = reconcileRetainedSessionSizes({
    previousSessionId: "session-1",
    previousItems,
    request: "requested",
    observation,
    newSession: supported,
  });

  assert.equal(result.state, "reconciled");
  assert.equal(result.activeAgain.length, 1);
  assert.equal(result.activeAgain[0].id, "skill:grow");
  assert.equal(result.activeAgain[0].previousTokens, 120);
  assert.equal(result.activeAgain[0].observedTokens, 350);
  assert.equal(result.activeAgain[0].tokenDelta, 230);

  assert.equal(result.absent.length, 1);
  assert.equal(result.absent[0].id, "skill:gone");
  assert.equal(result.absent[0].previousTokens, 80);
  assert.equal(result.absent[0].observedTokens, null);
  assert.equal(result.absent[0].absentReason, "missing");

  assert.equal(result.totals.previousRetainedTokens, 200);
  assert.equal(result.totals.confirmedAbsentPreviousTokens, 80);
  assert.equal(result.totals.activeAgainPreviousTokens, 120);
  assert.equal(result.totals.activeAgainObservedTokens, 350);
  assert.equal(result.totals.observedRetainedAndActiveTokens, 350);

  const html = renderNodes(result.body);
  assert.match(html, /Active again: skill formatter/);
  assert.match(html, /previous about 120 tokens \(estimate\)/);
  assert.match(html, /newly observed about 350 tokens \(estimate\)/);
  assert.match(html, /\+230 tokens, larger than before/);
  assert.match(html, /not freed/);
  assert.match(
    html,
    /Confirmed absent \(previous size only\): about 80 tokens/,
  );
  assert.match(html, /Items still in the conversation/);
  assert.match(html, /Start a new session/);
});

test("still-retained item with updated size keeps previous and observed sizes separate and shows retained marker", () => {
  const result = reconcileRetainedSessionSizes({
    previousSessionId: "session-1",
    previousItems: [item("skill:stay", "lint", { tokens: 100 })],
    request: "requested",
    observation: {
      sessionId: "session-2",
      items: [item("skill:stay", "lint", { loaded: false, tokens: 160 })],
    },
    newSession: supported,
  });

  assert.equal(result.stillRetained.length, 1);
  assert.equal(result.stillRetained[0].previousTokens, 100);
  assert.equal(result.stillRetained[0].observedTokens, 160);
  assert.equal(result.stillRetained[0].tokenDelta, 60);
  assert.equal(result.totals.confirmedAbsentPreviousTokens, 0);
  assert.equal(result.totals.stillRetainedPreviousTokens, 100);
  assert.equal(result.totals.stillRetainedObservedTokens, 160);

  const html = renderNodes(result.body);
  assert.match(html, /Unloaded, still in context/);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /Start a new session/);
  assert.match(
    html,
    /previous about 100 tokens \(estimate\), newly observed about 160 tokens \(estimate\)/,
  );
});

test("new unrelated item with the same name is not merged with the disappeared previous item", () => {
  const result = reconcileRetainedSessionSizes({
    previousSessionId: "session-1",
    previousItems: [item("skill:old", "helper", { tokens: 90 })],
    request: "requested",
    observation: {
      sessionId: "session-2",
      items: [item("skill:new", "helper", { tokens: 240 })],
    },
    newSession: supported,
  });

  assert.equal(result.absent.length, 1);
  assert.equal(result.absent[0].id, "skill:old");
  assert.equal(result.absent[0].previousTokens, 90);
  assert.equal(result.absent[0].observedTokens, null);
  assert.equal(result.absent[0].absentReason, "missing");

  assert.equal(result.newRetained.length, 1);
  assert.equal(result.newRetained[0].id, "skill:new");
  assert.equal(result.newRetained[0].previousTokens, null);
  assert.equal(result.newRetained[0].observedTokens, 240);
  assert.equal(result.newRetained[0].tokenDelta, null);

  assert.equal(result.totals.confirmedAbsentPreviousTokens, 90);
  assert.equal(result.totals.newRetainedObservedTokens, 240);
  assert.equal(result.totals.observedRetainedAndActiveTokens, 240);

  const html = renderNodes(result.body);
  assert.match(html, /skill helper \(skill:old\)/);
  assert.match(html, /skill helper \(skill:new\)/);
  assert.match(html, /not previously present; unrelated/);
  assert.match(html, /Unloaded, still in context/);
  assert.match(html, /Start a new session/);
});

test("hidden tool with definitionInContext false is reported absent with hidden-tool reason", () => {
  const previousItems = [
    item("tool:hidden", "search_docs", { kind: "tool", tokens: 150 }),
    item("skill:out", "notes", { kind: "skill", tokens: 60 }),
  ];
  const result = reconcileRetainedSessionSizes({
    previousSessionId: "session-1",
    previousItems,
    request: "requested",
    observation: {
      sessionId: "session-2",
      items: [
        item("tool:hidden", "search_docs", {
          kind: "tool",
          loaded: true,
          inContext: true,
          definitionInContext: false,
          tokens: 150,
        }),
        item("skill:out", "notes", {
          kind: "skill",
          loaded: true,
          inContext: false,
          tokens: 60,
        }),
      ],
    },
    newSession: supported,
  });

  assert.equal(result.state, "reconciled");
  assert.equal(result.activeAgain.length, 0);
  assert.equal(result.stillRetained.length, 0);
  assert.equal(result.absent.length, 2);

  const hiddenTool = result.absent.find((entry) => entry.id === "tool:hidden");
  assert.ok(hiddenTool);
  assert.equal(hiddenTool.previousTokens, 150);
  assert.equal(hiddenTool.observedTokens, null);
  assert.equal(hiddenTool.absentReason, "hidden-tool");

  const outsideSkill = result.absent.find((entry) => entry.id === "skill:out");
  assert.ok(outsideSkill);
  assert.equal(outsideSkill.previousTokens, 60);
  assert.equal(outsideSkill.absentReason, "outside-context");

  assert.equal(result.totals.confirmedAbsentPreviousTokens, 210);
  assert.equal(result.totals.observedRetainedAndActiveTokens, 0);

  const html = renderNodes(result.body);
  assert.match(html, /tool definition is hidden from context/);
  assert.match(html, /loaded outside context/);
  assert.doesNotMatch(html, /Start a new session/);
});

test("kind-changed item still retained in context is observed as new retained", () => {
  const result = reconcileRetainedSessionSizes({
    previousSessionId: "session-1",
    previousItems: [item("item:x", "helper", { tokens: 100 })],
    request: "requested",
    observation: {
      sessionId: "session-2",
      items: [
        item("item:x", "helper", {
          kind: "tool",
          tokens: 300,
          loaded: false,
        }),
      ],
    },
    newSession: supported,
  });

  assert.deepEqual(result.absent, []);
  assert.deepEqual(result.clearance.absent, []);
  assert.equal(result.items[0].outcome, "previous-only");
  assert.equal(result.items[0].kind, "skill");
  assert.equal(result.items[0].previousTokens, 100);
  assert.equal(result.items[0].observedTokens, null);
  assert.equal(result.newRetained.length, 1);
  assert.equal(result.newRetained[0].kind, "tool");
  assert.equal(result.newRetained[0].previousTokens, null);
  assert.equal(result.newRetained[0].observedTokens, 300);
  assert.equal(result.totals.previousRetainedTokens, 100);
  assert.equal(result.totals.confirmedAbsentPreviousTokens, 0);
  assert.equal(result.totals.observedRetainedAndActiveTokens, 300);

  const html = renderNodes(result.body);
  assert.match(html, /tool helper/);
  assert.match(html, /skill helper.*previous size only/);
  assert.match(html, /newly observed about 300 tokens/);
  assert.doesNotMatch(html, /Confirmed absent: skill helper/);
});

test("same-id kind changes are not labeled as unrelated retained items", () => {
  const result = reconcileRetainedSessionSizes({
    previousSessionId: "session-1",
    previousItems: [
      item("item:same", "alpha", { tokens: 100 }),
      item("item:active", "gamma", { tokens: 15, loaded: true }),
    ],
    request: "requested",
    observation: {
      sessionId: "session-2",
      items: [
        item("item:same", "alpha", {
          kind: "tool",
          tokens: 40,
          loaded: false,
        }),
        item("item:new", "beta", {
          kind: "tool",
          tokens: 7,
          loaded: false,
        }),
        item("item:active", "gamma", {
          kind: "tool",
          tokens: 9,
          loaded: false,
        }),
      ],
    },
    newSession: supported,
  });

  const html = renderNodes(result.body);
  assert.match(
    html,
    /tool alpha \(item:same\): newly observed about 40 tokens \(estimate\) \(previously retained as skill; kind changed; retained in context\)/,
  );
  assert.match(html, /Retained after kind change: about 40 tokens/);
  assert.match(
    html,
    /tool gamma: newly observed about 9 tokens \(estimate\) \(previously observed as skill; retained in context\)/,
  );
  assert.match(html, /Previously observed items now retained: about 9 tokens/);
  assert.match(html, /Newly observed unrelated retained items: about 7 tokens/);
  assert.match(
    result.announcement ?? "",
    /Retained after kind change: about 40 tokens \(estimate\)\. Previously observed items now retained: about 9 tokens \(estimate\)\. Newly observed unrelated retained: about 7 tokens \(estimate\)\./,
  );
  assert.doesNotMatch(html, /tool alpha:.*not previously retained/);
  assert.doesNotMatch(
    result.announcement ?? "",
    /unrelated retained: about 40 tokens/,
  );
});

test("kind-changed item active in context is observed as active again", () => {
  const result = reconcileRetainedSessionSizes({
    previousSessionId: "session-1",
    previousItems: [item("item:x", "helper", { tokens: 100 })],
    request: "requested",
    observation: {
      sessionId: "session-2",
      items: [
        item("item:x", "helper", {
          kind: "tool",
          tokens: 300,
          loaded: true,
        }),
      ],
    },
    newSession: supported,
  });

  assert.deepEqual(result.absent, []);
  assert.equal(result.clearance.active.length, 1);
  assert.equal(result.clearance.active[0].kind, "skill");
  assert.equal(result.clearance.active[0].tokens, 100);
  assert.equal(result.clearance.activeObserved[0].kind, "tool");
  assert.equal(result.clearance.activeObserved[0].tokens, 300);
  assert.equal(result.items[0].outcome, "previous-only");
  assert.equal(result.items[0].kind, "skill");
  assert.equal(result.items[0].previousTokens, 100);
  assert.equal(result.items[0].observedTokens, null);
  assert.equal(result.activeAgain.length, 1);
  assert.equal(result.activeAgain[0].kind, "tool");
  assert.equal(result.activeAgain[0].previousTokens, null);
  assert.equal(result.activeAgain[0].observedTokens, 300);
  assert.equal(result.totals.activeAgainPreviousTokens, null);
  assert.equal(result.totals.previousRetainedTokens, 100);
  assert.equal(result.totals.confirmedAbsentPreviousTokens, 0);
  assert.equal(result.totals.observedRetainedAndActiveTokens, 300);

  const html = renderNodes(result.body);
  assert.match(html, /Active again: tool helper/);
  assert.match(html, /skill helper.*previous size only/);
  assert.match(html, /newly observed about 300 tokens/);
  assert.match(
    html,
    /previous size is unavailable for items whose kind changed/,
  );
  assert.doesNotMatch(html, /null tokens|previous about 0 tokens/);
  assert.doesNotMatch(html, /Confirmed absent: skill helper/);
  assert.doesNotMatch(
    result.announcement ?? "",
    /null tokens|previous about 0 tokens/,
  );
});

test("kind-changed item hidden or outside context remains confirmed absent", () => {
  const cases = [
    {
      name: "hidden tool",
      overrides: { kind: "tool", definitionInContext: false },
      reason: "kind-changed",
    },
    {
      name: "outside context",
      overrides: { inContext: false },
      reason: "kind-changed",
    },
  ];

  for (const scenario of cases) {
    const result = reconcileRetainedSessionSizes({
      previousSessionId: "session-1",
      previousItems: [item("item:x", "helper", { tokens: 100 })],
      request: "requested",
      observation: {
        sessionId: "session-2",
        items: [
          item("item:x", "helper", {
            kind: "tool",
            tokens: 300,
            ...scenario.overrides,
          }),
        ],
      },
      newSession: supported,
    });

    assert.equal(result.absent.length, 1, scenario.name);
    assert.equal(result.absent[0].previousTokens, 100, scenario.name);
    assert.equal(result.absent[0].absentReason, scenario.reason, scenario.name);
    assert.equal(
      result.totals.confirmedAbsentPreviousTokens,
      100,
      scenario.name,
    );
    assert.equal(
      result.totals.observedRetainedAndActiveTokens,
      0,
      scenario.name,
    );
  }
});

test("active-again summary does not imply a partial prior total after a kind change", () => {
  const result = reconcileRetainedSessionSizes({
    previousSessionId: "session-1",
    previousItems: [
      item("item:changed", "helper", { tokens: 100 }),
      item("skill:same", "formatter", { tokens: 50 }),
    ],
    request: "requested",
    observation: {
      sessionId: "session-2",
      items: [
        item("item:changed", "helper", {
          kind: "tool",
          tokens: 300,
          loaded: true,
        }),
        item("skill:same", "formatter", { tokens: 80, loaded: true }),
      ],
    },
    newSession: supported,
  });

  assert.equal(result.activeAgain.length, 2);
  assert.equal(result.totals.activeAgainPreviousTokens, null);
  assert.match(
    renderNodes(result.body),
    /previous size is unavailable for items whose kind changed/,
  );
  assert.match(
    result.announcement ?? "",
    /previous size unavailable for items whose kind changed/,
  );
});

test("declined, unavailable, and stale observations never claim anything was cleared", () => {
  const cases = [
    {
      name: "declined",
      request: "declined",
      observation: { sessionId: "session-2", items: [] },
      expectedState: "declined",
      expectedText: /declined/,
    },
    {
      name: "unavailable",
      request: "requested",
      observation: null,
      expectedState: "unavailable",
      expectedText: /unavailable/,
    },
    {
      name: "stale",
      request: "requested",
      observation: { sessionId: "session-1", items: [] },
      expectedState: "stale",
      expectedText: /previous session/,
    },
  ];

  for (const scenario of cases) {
    const result = reconcileRetainedSessionSizes({
      previousSessionId: "session-1",
      previousItems: [item("skill:old", "helper", { tokens: 120 })],
      request: scenario.request,
      observation: scenario.observation,
      newSession: supported,
    });

    assert.equal(result.state, scenario.expectedState, scenario.name);
    assert.deepEqual(result.absent, [], scenario.name);
    assert.deepEqual(result.activeAgain, [], scenario.name);
    assert.deepEqual(result.stillRetained, [], scenario.name);
    assert.equal(result.unconfirmed.length, 1, scenario.name);
    assert.equal(result.unconfirmed[0].previousTokens, 120, scenario.name);
    assert.equal(result.unconfirmed[0].observedTokens, null, scenario.name);
    assert.equal(result.unconfirmed[0].tokenDelta, null, scenario.name);
    assert.equal(result.totals.previousRetainedTokens, 120, scenario.name);
    assert.equal(
      result.totals.confirmedAbsentPreviousTokens,
      null,
      scenario.name,
    );
    assert.equal(result.totals.activeAgainObservedTokens, null, scenario.name);

    const html = renderNodes(result.body);
    assert.match(html, /Nothing was confirmed cleared/, scenario.name);
    assert.match(html, scenario.expectedText, scenario.name);
    assert.match(html, /Unloaded, still in context/, scenario.name);
    assert.match(html, /Start a new session/, scenario.name);
    assert.doesNotMatch(html, /Confirmed absent/, scenario.name);
    assert.match(
      result.announcement ?? "",
      /Nothing was confirmed cleared/,
      scenario.name,
    );
  }
});

test("unsupported new-session hosts show the existing manual fallback text", () => {
  const result = reconcileRetainedSessionSizes({
    previousSessionId: "session-1",
    previousItems: [item("skill:old", "helper", { tokens: 120 })],
    request: "requested",
    observation: {
      sessionId: "session-2",
      items: [item("skill:old", "helper", { loaded: true, tokens: 200 })],
    },
    newSession: unsupported,
  });

  const html = renderNodes(result.body);
  assert.match(html, /This agent cannot start a new session from the picker\./);
  assert.match(html, /Start a new session in your agent\./);
});

test("input fixtures are not mutated", () => {
  const previousItems = Object.freeze([
    Object.freeze(item("skill:old", "helper", { tokens: 100 })),
  ]);
  const observedItems = Object.freeze([
    Object.freeze(item("skill:old", "helper", { loaded: true, tokens: 250 })),
  ]);
  const observation = Object.freeze({
    sessionId: "session-2",
    items: observedItems,
  });

  const result = reconcileRetainedSessionSizes({
    previousSessionId: "session-1",
    previousItems,
    request: "requested",
    observation,
    newSession: Object.freeze({ supported: true }),
  });

  assert.equal(result.activeAgain[0].previousTokens, 100);
  assert.equal(result.activeAgain[0].observedTokens, 250);
  assert.equal(previousItems[0].tokens, 100);
  assert.equal(observedItems[0].tokens, 250);
});
