import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { NEW_SESSION_ACTION } from "../packages/picker/src/retained-session-response.ts";
import { retainedSessionOfferPage } from "../packages/picker/src/retained-session-offer-page.ts";

const item = (id, name, overrides = {}) => ({
  id,
  kind: "skill",
  name,
  tokens: 100,
  loaded: false,
  inContext: true,
  ...overrides,
});
const values = { action: [NEW_SESSION_ACTION], confirm: ["yes"] };
const state = (items) => ({
  snapshot: { sessionId: "session-1", items },
  newSession: { supported: true },
});

test("shows namesake identities and excludes a hidden tool definition", async () => {
  const result = await retainedSessionOfferPage({
    ...state([
      item("skill-a", "helper"),
      item("skill-b", "helper", { tokens: 80 }),
      item("tool-hidden", "hidden", {
        kind: "tool",
        definitionInContext: false,
      }),
    ]),
  });
  const html = renderNodes(result.view.body);
  assert.equal(result.outcome, "not-requested");
  assert.match(html, /helper \(1 of 2\)/);
  assert.match(html, /helper \(2 of 2\)/);
  assert.doesNotMatch(html, /tool-hidden/);
  assert.match(html, /Start a new session/);
});

test("explicit start request reports only observed partial clearance", async () => {
  let request;
  const result = await retainedSessionOfferPage({
    ...state([item("gone", "old"), item("stays", "still")]),
    values,
    startNewSession: async (received) => {
      request = received;
      return { sessionId: "session-2", items: [item("stays", "still")] };
    },
  });
  assert.equal(request.previousSessionId, "session-1");
  assert.deepEqual(
    request.retained.map(({ id }) => id),
    ["gone", "stays"],
  );
  assert.equal(result.outcome, "observed");
  assert.deepEqual(
    result.retained.map(({ id }) => id),
    ["stays"],
  );
  assert.match(renderNodes(result.view.body), /Confirmed absent: skill old/);
  assert.match(renderNodes(result.view.body), /Still in the conversation/);
  assert.match(result.view.announcement, /Confirmed absent: skill old/);
  assert.doesNotMatch(
    result.view.announcement,
    /Confirmed absent: skill still/,
  );
});

test("failure and missing new observation preserve the original retained state", async () => {
  const original = [item("old", "old")];
  const failed = await retainedSessionOfferPage({
    ...state(original),
    values,
    startNewSession: async () => {
      throw new Error("simulated failure");
    },
  });
  assert.equal(failed.outcome, "failed");
  assert.deepEqual(
    failed.retained.map(({ id }) => id),
    ["old"],
  );
  assert.match(renderNodes(failed.view.body), /about 100 tokens/);

  const unobserved = await retainedSessionOfferPage({
    ...state(original),
    values,
    startNewSession: async () => null,
  });
  assert.equal(unobserved.outcome, "unobserved");
  assert.deepEqual(
    unobserved.retained.map(({ id }) => id),
    ["old"],
  );
  assert.match(
    renderNodes(unobserved.view.body),
    /retained items may still be in context/,
  );
  assert.match(renderNodes(unobserved.view.body), /about 100 tokens/);
});

test("a failed attempt can be retried successfully", async () => {
  let attempts = 0;
  const callback = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("temporary");
    return { sessionId: "session-2", items: [] };
  };
  const options = {
    ...state([item("old", "old")]),
    values,
    startNewSession: callback,
  };
  assert.equal((await retainedSessionOfferPage(options)).outcome, "failed");
  const succeeded = await retainedSessionOfferPage(options);
  assert.equal(succeeded.outcome, "observed");
  assert.deepEqual(succeeded.retained, []);
  assert.equal(attempts, 2);
});

test("duplicate concurrent submissions share one callback", async () => {
  let calls = 0;
  let release;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  const options = {
    ...state([item("old", "old")]),
    values,
    startNewSession: async () => {
      calls += 1;
      await wait;
      return { sessionId: "session-2", items: [] };
    },
  };
  const first = retainedSessionOfferPage(options);
  const second = retainedSessionOfferPage(options);
  assert.equal(calls, 1);
  release();
  assert.strictEqual(await first, await second);
  assert.equal(calls, 1);
});

test("unsupported session shows manual instructions and never calls a callback", async () => {
  let calls = 0;
  const result = await retainedSessionOfferPage({
    snapshot: { sessionId: "session-1", items: [item("old", "old")] },
    newSession: { supported: false, reason: "This session is unsupported." },
    values,
    startNewSession: async () => {
      calls += 1;
      return null;
    },
  });
  assert.equal(result.outcome, "unsupported");
  assert.equal(calls, 0);
  assert.match(
    renderNodes(result.view.body),
    /Start a new session in your agent/,
  );
});
