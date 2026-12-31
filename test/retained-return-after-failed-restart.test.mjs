import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import { findRetained } from "../packages/picker/src/retained-items.ts";
import { composeRetainedReturnAfterFailedRestart } from "../packages/picker/src/retained-return-after-failed-restart.ts";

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

test("unchanged state explains session did not change, keeps retained section, and offers new session", () => {
  const before = [retained("skill:a", 250, { name: "alpha" })];
  const snapshot = [sessionItem("skill:a", 250, { name: "alpha" })];

  const view = composeRetainedReturnAfterFailedRestart({
    before,
    outcome: {
      started: false,
      reason: "The agent refused the restart request.",
    },
    latestSnapshot: { ok: true, items: snapshot },
    newSession: { supported: true },
  });

  assert.equal(view.status, "refreshed");
  assert.equal(view.sessionChanged, false);
  assert.equal(view.refreshFailed, false);
  assert.equal(view.actionOffered, true);
  assert.equal(view.diff?.unchanged, true);
  assert.deepEqual(
    view.diff?.stayed.map((item) => item.id),
    ["skill:a"],
  );

  const html = renderNodes(view.body);
  assert.match(
    html,
    /The new session did not start\. Your session did not change\./,
  );
  assert.match(html, /The agent refused the restart request\./);
  assert.match(html, /No change in retained items since the previous check\./);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /Start a new session/);
  assert.match(html, /name="action" value="new-session"/);

  assert.match(
    view.announcement,
    /The new session did not start\. Your session did not change\./,
  );
  assert.match(view.announcement, /The agent refused the restart request\./);
  assert.match(
    view.announcement,
    /No change in retained items since the previous check\./,
  );
  assert.match(view.announcement, /Still in the conversation: skill alpha/);
});

const clearanceMessage =
  /No unloaded items remain in context|A new session is not needed/;

test("a missing item may still use context after a failed restart", () => {
  const view = composeRetainedReturnAfterFailedRestart({
    before: [retained("a", 120, { name: "Alpha" })],
    outcome: { started: false },
    latestSnapshot: { ok: true, items: [] },
    newSession: { supported: true },
  });

  assert.equal(view.diff.departed[0].reason, "unknown");
  assert.equal(view.actionOffered, false);
  for (const text of [renderNodes(view.body), view.announcement]) {
    assert.match(text, /skill Alpha/);
    assert.match(text, /unknown/i);
    assert.doesNotMatch(text, clearanceMessage);
  }
});

test("reloading the only retained item makes it active again", () => {
  const alpha = sessionItem("a", 120, { name: "Alpha" });
  const view = composeRetainedReturnAfterFailedRestart({
    before: findRetained([alpha]),
    outcome: { started: false },
    latestSnapshot: { ok: true, items: [{ ...alpha, loaded: true }] },
    newSession: { supported: true },
  });

  assert.equal(view.actionOffered, false);
  for (const text of [renderNodes(view.body), view.announcement]) {
    assert.match(text, /Reloaded: skill Alpha/);
    assert.match(text, /active again/);
    assert.doesNotMatch(text, clearanceMessage);
  }
});

test("clearance advice requires every previous item to have left context", () => {
  const alpha = sessionItem("a", 120, { name: "Alpha" });
  const beta = sessionItem("b", 80, { name: "Beta" });
  const released = { ...alpha, inContext: false };
  const options = {
    before: findRetained([alpha, beta]),
    outcome: { started: false },
    newSession: { supported: true },
  };
  const partial = composeRetainedReturnAfterFailedRestart({
    ...options,
    latestSnapshot: { ok: true, items: [released] },
  });
  for (const text of [renderNodes(partial.body), partial.announcement]) {
    assert.match(text, /Left context: skill Alpha/);
    assert.match(text, /unknown/i);
    assert.doesNotMatch(text, clearanceMessage);
  }

  const complete = composeRetainedReturnAfterFailedRestart({
    ...options,
    latestSnapshot: {
      ok: true,
      items: [released, { ...beta, inContext: false }],
    },
  });
  for (const text of [renderNodes(complete.body), complete.announcement]) {
    assert.match(
      text,
      /No unloaded items remain in context\. A new session is not needed to clear them\./,
    );
  }
});

test("a mix of releases and reloads removes the new-session action and distinguishes reasons", () => {
  const before = findRetained([
    sessionItem("skill:reloaded", 300, { name: "reloaded-skill" }),
    sessionItem("skill:released", 200, { name: "released-skill" }),
    sessionItem("tool:no-def", 150, {
      kind: "tool",
      name: "dropped-tool",
      definitionInContext: true,
    }),
  ]);
  const snapshot = [
    sessionItem("skill:reloaded", 300, {
      name: "reloaded-skill",
      loaded: true,
    }),
    sessionItem("skill:released", 200, {
      name: "released-skill",
      loaded: false,
      inContext: false,
    }),
    sessionItem("tool:no-def", 150, {
      kind: "tool",
      name: "dropped-tool",
      loaded: false,
      inContext: true,
      definitionInContext: false,
    }),
  ];

  const view = composeRetainedReturnAfterFailedRestart({
    before,
    outcome: { started: false },
    latestSnapshot: { ok: true, items: snapshot },
    newSession: { supported: true },
  });

  assert.equal(view.status, "refreshed");
  assert.equal(view.actionOffered, false);
  assert.equal(view.retained, null);
  assert.deepEqual(
    view.diff?.departed.map(({ item, reason }) => [item.id, reason]),
    [
      ["skill:reloaded", "reloaded"],
      ["skill:released", "left-context"],
      ["tool:no-def", "left-context"],
    ],
  );

  const html = renderNodes(view.body);
  assert.match(
    html,
    /The new session did not start\. Your session did not change\./,
  );
  assert.match(html, /Reloaded:.*skill reloaded-skill/);
  assert.match(html, /Left context:.*skill released-skill/);
  assert.match(html, /tool dropped-tool/);
  assert.doesNotMatch(html, clearanceMessage);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /name="action" value="new-session"/);

  assert.match(view.announcement, /Reloaded: skill reloaded-skill/);
  assert.doesNotMatch(view.announcement, clearanceMessage);
});

test("support withdrawn omits button and form while keeping retained items and reason", () => {
  const before = [retained("skill:keep", 180, { name: "keeper" })];
  const snapshot = [sessionItem("skill:keep", 180, { name: "keeper" })];

  const view = composeRetainedReturnAfterFailedRestart({
    before,
    outcome: { started: false, reason: "Restart was cancelled." },
    latestSnapshot: { ok: true, items: snapshot },
    newSession: {
      supported: false,
      reason: "This agent no longer supports starting a new session.",
    },
  });

  assert.equal(view.actionOffered, false);
  assert.notEqual(view.retained, null);

  const html = renderNodes(view.body);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /keeper/);
  assert.match(html, /This agent no longer supports starting a new session\./);
  assert.match(html, /Start a new session in your agent\./);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /name="action" value="new-session"/);
});

test("same-name replacement is distinguished strictly by stable ID", () => {
  const before = findRetained([
    sessionItem("skill:old-id", 300, { name: "helper" }),
    sessionItem("skill:stayed-id", 200, { name: "helper" }),
  ]);
  const snapshot = [
    sessionItem("skill:old-id", 300, {
      name: "helper",
      loaded: false,
      inContext: false,
    }),
    sessionItem("skill:stayed-id", 200, { name: "helper" }),
    sessionItem("skill:new-id", 400, { name: "helper" }),
  ];

  const view = composeRetainedReturnAfterFailedRestart({
    before,
    outcome: { started: false },
    latestSnapshot: { ok: true, items: snapshot },
    newSession: { supported: true },
  });

  assert.equal(view.actionOffered, true);
  assert.equal(view.diff?.unchanged, false);
  assert.deepEqual(
    view.diff?.added.map((item) => item.id),
    ["skill:new-id"],
  );
  assert.deepEqual(
    view.diff?.stayed.map((item) => item.id),
    ["skill:stayed-id"],
  );
  assert.deepEqual(
    view.diff?.departed.map(({ item, reason }) => [item.id, reason]),
    [["skill:old-id", "left-context"]],
  );

  const html = renderNodes(view.body);
  assert.match(html, /Newly retained:.*skill helper \(skill:new-id\)/);
  assert.match(html, /Already retained:.*skill helper \(skill:stayed-id\)/);
  assert.match(html, /Left context:.*skill helper \(skill:old-id\)/);
  assert.match(view.announcement, /skill helper \(skill:new-id\)/);
  assert.match(view.announcement, /skill helper \(skill:old-id\)/);
});

test("when refresh fails, prior information is labeled as old and no fake unchanged note appears", () => {
  const before = [retained("skill:prior", 420, { name: "prior-skill" })];

  const view = composeRetainedReturnAfterFailedRestart({
    before,
    outcome: { started: false, reason: "The restart timed out." },
    latestSnapshot: { ok: false, reason: "Snapshot timed out." },
    newSession: { supported: true },
  });

  assert.equal(view.status, "refresh-failed");
  assert.equal(view.refreshFailed, true);
  assert.equal(view.diff, null);
  assert.equal(view.beforeAfter, null);
  assert.equal(view.changeNote, null);
  assert.equal(view.actionOffered, true);

  const html = renderNodes(view.body);
  assert.match(
    html,
    /The new session did not start\. Your session did not change\./,
  );
  assert.match(html, /The restart timed out\./);
  assert.match(html, /Could not refresh the current session state\./);
  assert.match(html, /old information from before the request/i);
  assert.match(html, /Snapshot timed out\./);
  assert.match(
    html,
    /Old information: these retained items are from before the request\./,
  );
  assert.match(html, /prior-skill/);
  assert.doesNotMatch(
    html,
    /No change in retained items since the previous check\./,
  );

  assert.match(view.announcement, /old information from before the request/i);
  assert.match(view.announcement, /prior-skill/);
});

test("when refresh fails with empty prior list, no new-session action is offered", () => {
  const view = composeRetainedReturnAfterFailedRestart({
    before: [],
    outcome: { started: false },
    latestSnapshot: { ok: false },
    newSession: { supported: true },
  });

  assert.equal(view.status, "refresh-failed");
  assert.equal(view.actionOffered, false);
  assert.equal(view.retained, null);

  const html = renderNodes(view.body);
  assert.match(html, /Could not refresh the current session state\./);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
});

test("no action fires during rendering and page renders accessible live region", () => {
  const calls = [];
  const before = [retained("skill:a", 120, { name: "alpha" })];
  const snapshot = [sessionItem("skill:a", 120, { name: "alpha" })];
  const options = {
    before,
    outcome: { started: false },
    latestSnapshot: { ok: true, items: snapshot },
    newSession: { supported: true },
    onAction() {
      calls.push("action");
    },
  };
  const beforeClone = structuredClone(before);
  const snapshotClone = structuredClone(snapshot);

  const view = composeRetainedReturnAfterFailedRestart(options);
  const page = renderPage({
    title: "Return after failed restart",
    body: view.body,
    announcement: view.announcement,
  });

  assert.deepEqual(calls, []);
  assert.deepEqual(before, beforeClone);
  assert.deepEqual(snapshot, snapshotClone);
  assert.match(
    page,
    /<div id="announcement" aria-live="polite" aria-atomic="true">/,
  );
  assert.match(
    page,
    /The new session did not start\. Your session did not change\./,
  );
  assert.doesNotMatch(page, /\son[a-z]+=/i);
});

test("rejects a non-failed outcome and escapes hostile strings", () => {
  assert.throws(
    () =>
      composeRetainedReturnAfterFailedRestart({
        before: [],
        outcome: { started: true },
        latestSnapshot: { ok: true, items: [] },
        newSession: { supported: true },
      }),
    TypeError,
  );

  const hostile = `<img src=x onerror="alert(1)">`;
  const view = composeRetainedReturnAfterFailedRestart({
    before: [retained("id<1>", 10, { name: hostile })],
    outcome: { started: false, reason: `Fail: ${hostile}` },
    latestSnapshot: { ok: false, reason: `Refresh: ${hostile}` },
    newSession: { supported: false, reason: `No: ${hostile}` },
  });

  const page = renderPage({
    title: "Return",
    body: view.body,
    announcement: view.announcement,
  });
  assert.doesNotMatch(page, /<img\b/i);
  assert.doesNotMatch(page, /onerror="/i);
  assert.match(page, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
});
