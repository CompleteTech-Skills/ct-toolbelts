import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  NEW_SESSION_ACTION,
  handleNewSessionResponse,
} from "../packages/picker/src/retained-session-response.ts";

const item = (id, kind, tokens, overrides = {}) => ({
  id,
  kind,
  name: id,
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

const confirmedForm = () => ({
  action: [NEW_SESSION_ACTION],
  confirm: ["yes"],
});

const mixedState = (sessionId = "session-1") => ({
  snapshot: {
    sessionId,
    items: [
      item("alpha-skill", "skill", 120),
      item("beta-tool", "tool", 340),
      item("active-tool", "tool", 500, { loaded: true }),
      item("dropped-tool", "tool", 90, { definitionInContext: false }),
    ],
  },
  newSession: { supported: true },
});

function findEstimateElement(nodes, pattern) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (
      node.children.some(
        (child) => typeof child === "string" && pattern.test(child),
      )
    ) {
      return node;
    }
    const nested = findEstimateElement(node.children, pattern);
    if (nested !== null) return nested;
  }
  return null;
}

function assertNotFrozenGraph(object, label) {
  assert.equal(Object.isFrozen(object), false, `${label} should not be frozen`);
}

function attemptMutations(result, estimatePattern) {
  assert.throws(() => {
    result.retained[0].tokens = 0;
  }, TypeError);
  assert.throws(() => {
    result.retained[0].name = "tampered";
  }, TypeError);
  assert.throws(() => {
    result.retained.push(item("extra", "tool", 999));
  }, TypeError);

  assert.throws(() => {
    result.snapshot.sessionId = "tampered-session";
  }, TypeError);
  assert.throws(() => {
    result.snapshot.items[0].tokens = 0;
  }, TypeError);

  assert.throws(() => {
    result.request.previousSessionId = "tampered-previous";
  }, TypeError);
  assert.throws(() => {
    result.request.retained[0].tokens = 0;
  }, TypeError);
  assert.throws(() => {
    result.request.retained.length = 0;
  }, TypeError);

  assert.throws(() => {
    result.newSession.supported = false;
  }, TypeError);

  assert.throws(() => {
    result.view.title = "tampered title";
  }, TypeError);
  assert.throws(() => {
    result.view.body.length = 0;
  }, TypeError);

  const estimateNode = findEstimateElement(result.view.body, estimatePattern);
  assert.ok(estimateNode !== null, "expected visible estimate element");
  assert.throws(() => {
    estimateNode.children[0] = "about 0 tokens (estimate)";
  }, TypeError);
  assert.throws(() => {
    estimateNode.children.push("injected");
  }, TypeError);
  assert.throws(() => {
    estimateNode.attrs.role = "alert";
  }, TypeError);
}

function mutateStarterInput(request) {
  request.action = "unload";
  request.previousSessionId = "starter-reused-session";
  request.retained[0].name = "starter-reused-name";
  request.retained[0].tokens = 1;
  request.retained.push(item("starter-extra", "skill", 777));
}

test("joined readers stay isolated on failure and a retry reads fresh facts", async () => {
  const firstForm = confirmedForm();
  const secondForm = confirmedForm();
  let fresh = mixedState("session-1");
  let readCalls = 0;
  let startCalls = 0;
  let pendingStart;
  let capturedRequest;
  let starterResponse;

  const deps = {
    readState: async () => {
      readCalls += 1;
      return fresh;
    },
    startNewSession: async (request) => {
      startCalls += 1;
      if (startCalls === 1) {
        capturedRequest = request;
        mutateStarterInput(request);
        await pendingStart.promise;
        starterResponse = {
          status: "failed",
          reason: "Session handoff timed out.",
        };
        return starterResponse;
      }
      return {
        status: "started",
        snapshot: {
          sessionId: "session-2",
          items: [item("active-tool", "tool", 500, { loaded: true })],
        },
      };
    },
  };

  pendingStart = Promise.withResolvers();
  const first = handleNewSessionResponse(firstForm, deps);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(readCalls, 1);
  assert.equal(startCalls, 1);

  const second = handleNewSessionResponse(secondForm, deps);
  assert.equal(first, second);

  pendingStart.resolve();
  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.equal(firstResult, secondResult);
  assert.equal(firstResult.outcome, "failed");
  assertNotFrozenGraph(firstForm, "firstForm");
  assertNotFrozenGraph(firstForm.confirm, "firstForm.confirm");
  assertNotFrozenGraph(deps, "deps");
  assertNotFrozenGraph(fresh, "fresh");
  assertNotFrozenGraph(fresh.snapshot, "fresh.snapshot");
  assertNotFrozenGraph(fresh.snapshot.items, "fresh.snapshot.items");
  assertNotFrozenGraph(fresh.snapshot.items[0], "fresh.snapshot.items[0]");
  assertNotFrozenGraph(fresh.newSession, "fresh.newSession");
  assertNotFrozenGraph(capturedRequest, "starter request copy");
  assertNotFrozenGraph(starterResponse, "starterResponse");

  attemptMutations(firstResult, /about 340 tokens \(estimate\)/);

  assert.equal(secondResult.requestSent, true);
  assert.equal(secondResult.request.action, NEW_SESSION_ACTION);
  assert.equal(secondResult.request.previousSessionId, "session-1");
  assert.deepEqual(secondResult.request.retained, [
    { id: "beta-tool", kind: "tool", name: "beta-tool", tokens: 340 },
    { id: "alpha-skill", kind: "skill", name: "alpha-skill", tokens: 120 },
  ]);
  assert.equal(secondResult.snapshot.sessionId, "session-1");
  assert.deepEqual(secondResult.retained, secondResult.request.retained);
  assert.match(secondResult.explanation, /Session handoff timed out\./);
  assert.match(
    secondResult.explanation,
    /Retained items still use context and count in the load score\./,
  );
  const html = renderNodes(secondResult.view.body);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /tool: beta-tool/);
  assert.match(html, /about 340 tokens \(estimate\)/);
  assert.match(html, /skill: alpha-skill/);
  assert.match(html, /about 120 tokens \(estimate\)/);
  assert.match(html, /Session handoff timed out\./);

  // Retry reads fresh facts and succeeds.
  fresh = mixedState("session-1-refreshed");
  const retry = await handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(readCalls, 2);
  assert.equal(startCalls, 2);
  assert.equal(retry.outcome, "started");
  assert.equal(retry.request.previousSessionId, "session-1-refreshed");
  assert.equal(retry.snapshot.sessionId, "session-2");
  assert.deepEqual(retry.retained, []);
});

test("joined readers stay isolated on unchanged session and a retry reads fresh facts", async () => {
  let fresh = mixedState("session-1");
  let readCalls = 0;
  let startCalls = 0;
  let pendingStart;
  let starterResponse;

  const deps = {
    readState: async () => {
      readCalls += 1;
      return fresh;
    },
    startNewSession: async (request) => {
      startCalls += 1;
      if (startCalls === 1) {
        mutateStarterInput(request);
        await pendingStart.promise;
        starterResponse = {
          status: "started",
          snapshot: { sessionId: "session-1", items: [] },
        };
        return starterResponse;
      }
      return {
        status: "started",
        snapshot: { sessionId: "session-2", items: [] },
      };
    },
  };

  pendingStart = Promise.withResolvers();
  const first = handleNewSessionResponse(confirmedForm(), deps);
  await new Promise((resolve) => setImmediate(resolve));
  const second = handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(first, second);
  assert.equal(readCalls, 1);
  assert.equal(startCalls, 1);

  pendingStart.resolve();
  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.equal(firstResult.outcome, "not-transitioned");
  assertNotFrozenGraph(starterResponse, "starterResponse");
  assertNotFrozenGraph(starterResponse.snapshot, "starterResponse.snapshot");
  assertNotFrozenGraph(
    starterResponse.snapshot.items,
    "starterResponse.snapshot.items",
  );

  attemptMutations(firstResult, /about 340 tokens \(estimate\)/);

  assert.equal(secondResult.requestSent, true);
  assert.equal(secondResult.request.action, NEW_SESSION_ACTION);
  assert.equal(secondResult.request.previousSessionId, "session-1");
  assert.equal(secondResult.snapshot.sessionId, "session-1");
  assert.equal(secondResult.retained.length, 2);
  assert.deepEqual(secondResult.retained, [
    { id: "beta-tool", kind: "tool", name: "beta-tool", tokens: 340 },
    { id: "alpha-skill", kind: "skill", name: "alpha-skill", tokens: 120 },
  ]);
  assert.match(secondResult.explanation, /The session did not change\./);
  const html = renderNodes(secondResult.view.body);
  assert.match(html, /The session did not change\./);
  assert.match(html, /tool: beta-tool/);
  assert.match(html, /about 340 tokens \(estimate\)/);
  assert.match(html, /skill: alpha-skill/);
  assert.match(html, /about 120 tokens \(estimate\)/);

  fresh = {
    snapshot: {
      sessionId: "session-1-rechecked",
      items: [item("alpha-skill", "skill", 120)],
    },
    newSession: { supported: true },
  };
  const retry = await handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(readCalls, 2);
  assert.equal(startCalls, 2);
  assert.equal(retry.outcome, "started");
  assert.equal(retry.request.previousSessionId, "session-1-rechecked");
  assert.deepEqual(retry.request.retained, [
    { id: "alpha-skill", kind: "skill", name: "alpha-skill", tokens: 120 },
  ]);
  assert.equal(retry.snapshot.sessionId, "session-2");
  assert.deepEqual(retry.retained, []);
});

test("joined readers stay isolated on partial clearance and a retry reads fresh facts", async () => {
  let fresh = mixedState("session-1");
  let readCalls = 0;
  let startCalls = 0;
  let pendingStart;
  let starterResponse;

  const deps = {
    readState: async () => {
      readCalls += 1;
      return fresh;
    },
    startNewSession: async (request) => {
      startCalls += 1;
      mutateStarterInput(request);
      await pendingStart.promise;
      starterResponse = {
        status: "started",
        snapshot: {
          sessionId: "session-2",
          items: [item("alpha-skill", "skill", 120)],
        },
      };
      return starterResponse;
    },
  };

  pendingStart = Promise.withResolvers();
  const first = handleNewSessionResponse(confirmedForm(), deps);
  await new Promise((resolve) => setImmediate(resolve));
  const second = handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(first, second);
  assert.equal(readCalls, 1);
  assert.equal(startCalls, 1);

  pendingStart.resolve();
  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.equal(firstResult.outcome, "started");
  assertNotFrozenGraph(starterResponse, "starterResponse");
  assertNotFrozenGraph(starterResponse.snapshot, "starterResponse.snapshot");
  assertNotFrozenGraph(
    starterResponse.snapshot.items,
    "starterResponse.snapshot.items",
  );
  assertNotFrozenGraph(
    starterResponse.snapshot.items[0],
    "starterResponse.snapshot.items[0]",
  );

  attemptMutations(firstResult, /about 120 tokens \(estimate\)/);

  assert.equal(secondResult.requestSent, true);
  assert.equal(secondResult.request.action, NEW_SESSION_ACTION);
  assert.equal(secondResult.request.previousSessionId, "session-1");
  assert.equal(secondResult.request.retained.length, 2);
  assert.equal(secondResult.snapshot.sessionId, "session-2");
  assert.deepEqual(secondResult.retained, [
    { id: "alpha-skill", kind: "skill", name: "alpha-skill", tokens: 120 },
  ]);
  assert.match(
    secondResult.explanation,
    /Started a new session, but unloaded items are still reported in context and still count in the load score\./,
  );
  const html = renderNodes(secondResult.view.body);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /skill: alpha-skill/);
  assert.match(html, /about 120 tokens \(estimate\)/);
  assert.doesNotMatch(html, /beta-tool/);

  // Later retry observes the fresh cleared session and does not start again.
  fresh = {
    snapshot: {
      sessionId: "session-2",
      items: [item("active-tool", "tool", 500, { loaded: true })],
    },
    newSession: { supported: true },
  };
  const retry = await handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(readCalls, 2);
  assert.equal(startCalls, 1);
  assert.equal(retry.outcome, "nothing-retained");
  assert.equal(retry.requestSent, false);
  assert.equal(retry.snapshot.sessionId, "session-2");
  assert.deepEqual(retry.retained, []);
});

test("rejected starter promise keeps joined readers isolated", async () => {
  let startCalls = 0;
  let pendingStart;
  const deps = {
    readState: async () => mixedState("session-1"),
    startNewSession: async (request) => {
      startCalls += 1;
      mutateStarterInput(request);
      await pendingStart.promise;
      throw new Error("transport down");
    },
  };

  pendingStart = Promise.withResolvers();
  const first = handleNewSessionResponse(confirmedForm(), deps);
  await new Promise((resolve) => setImmediate(resolve));
  const second = handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(first, second);
  assert.equal(startCalls, 1);

  pendingStart.resolve();
  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.equal(firstResult.outcome, "failed");
  attemptMutations(firstResult, /about 340 tokens \(estimate\)/);

  assert.equal(secondResult.request.previousSessionId, "session-1");
  assert.equal(secondResult.request.action, NEW_SESSION_ACTION);
  assert.deepEqual(secondResult.retained, [
    { id: "beta-tool", kind: "tool", name: "beta-tool", tokens: 340 },
    { id: "alpha-skill", kind: "skill", name: "alpha-skill", tokens: 120 },
  ]);
  assert.match(secondResult.explanation, /Could not start a new session\./);
  const html = renderNodes(secondResult.view.body);
  assert.match(html, /about 340 tokens \(estimate\)/);
  assert.match(html, /about 120 tokens \(estimate\)/);
});
