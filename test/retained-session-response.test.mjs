import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  NEW_SESSION_ACTION,
  handleNewSessionResponse,
  respondToNewSessionForm,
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

const mixedState = (
  sessionId = "session-1",
  newSession = { supported: true },
) => ({
  snapshot: {
    sessionId,
    items: [
      item("alpha-skill", "skill", 120),
      item("beta-tool", "tool", 340),
      item("active-tool", "tool", 500, { loaded: true }),
      item("dropped-tool", "tool", 90, { definitionInContext: false }),
    ],
  },
  newSession,
});

class RetainedSkill {
  id = "alpha-skill";
  kind = "skill";
  name = "alpha-skill";
  tokens = 120;
  loaded = false;

  get inContext() {
    return true;
  }
}

test("a skill with an inContext getter qualifies for a new session", () => {
  const fresh = mixedState();
  fresh.snapshot.items = [new RetainedSkill()];
  const result = respondToNewSessionForm(confirmedForm(), fresh);

  assert.equal(result.outcome, "requested");
  assert.deepEqual(result.request.retained, [
    { id: "alpha-skill", kind: "skill", name: "alpha-skill", tokens: 120 },
  ]);
  assert.deepEqual(result.snapshot.items, [item("alpha-skill", "skill", 120)]);
  assert.match(renderNodes(result.view.body), /about 120 tokens/);
});

test("a tool whose definitionInContext getter returns false is excluded", () => {
  class DroppedTool {
    get definitionInContext() {
      return false;
    }
  }

  const fresh = mixedState();
  fresh.snapshot.items = [
    Object.assign(new DroppedTool(), item("dropped-tool", "tool", 90)),
  ];
  const result = respondToNewSessionForm(confirmedForm(), fresh);

  assert.equal(result.outcome, "nothing-retained");
  assert.equal(result.request, null);
  assert.equal(result.snapshot.items[0].definitionInContext, false);
});

test("turns a confirmed form into a caller request without erasing retained costs", () => {
  const fresh = mixedState();
  const snapshotBefore = structuredClone(fresh);
  const result = respondToNewSessionForm(confirmedForm(), fresh);

  assert.equal(result.outcome, "requested");
  assert.deepEqual(result.request, {
    action: NEW_SESSION_ACTION,
    previousSessionId: "session-1",
    retained: [
      { id: "beta-tool", kind: "tool", name: "beta-tool", tokens: 340 },
      { id: "alpha-skill", kind: "skill", name: "alpha-skill", tokens: 120 },
    ],
  });
  assert.deepEqual(result.retained, result.request.retained);
  assert.equal(result.snapshot.sessionId, "session-1");

  const html = renderNodes(result.view.body);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /tool: beta-tool/);
  assert.match(html, /about 340 tokens \(estimate\)/);
  assert.match(html, /skill: alpha-skill/);
  assert.match(html, /about 120 tokens \(estimate\)/);
  assert.doesNotMatch(html, /dropped-tool/);
  assert.doesNotMatch(html, /active-tool/);
  assert.match(html, /until a new session is confirmed/i);
  assert.deepEqual(fresh, snapshotBefore);
});

test("accepts confirmed form when action field is omitted", () => {
  const result = respondToNewSessionForm({ confirm: ["yes"] }, mixedState());
  assert.equal(result.outcome, "requested");
  assert.equal(result.request?.previousSessionId, "session-1");
});

test("both entry points reject an inherited unload action even with confirmation", async () => {
  class UnloadForm {
    get action() {
      return ["unload"];
    }

    get confirm() {
      return ["yes"];
    }
  }

  const form = new UnloadForm();
  const fresh = mixedState();
  let starts = 0;
  const response = respondToNewSessionForm(form, fresh);
  const transition = await handleNewSessionResponse(form, {
    readState: async () => fresh,
    startNewSession: async () => {
      starts += 1;
      return { status: "failed" };
    },
  });

  assert.deepEqual(
    [response.outcome, transition.outcome, starts],
    ["invalid-action", "invalid-action", 0],
  );
  assert.equal(response.request, null);
  assert.equal(transition.request, null);
  assert.equal(transition.requestSent, false);
});

test("confirmation length and value come from the same getter result", () => {
  let reads = 0;
  const form = {
    get action() {
      return [NEW_SESSION_ACTION];
    },
    get confirm() {
      reads += 1;
      return reads === 1 ? ["no"] : ["yes", "no"];
    },
  };

  const result = respondToNewSessionForm(form, mixedState());
  assert.equal(result.outcome, "missing-confirmation");
  assert.equal(result.request, null);
  assert.equal(reads, 1);
});

test("rejects wrong or repeated action values without clearing retained items", () => {
  for (const values of [
    { action: ["unload"], confirm: ["yes"] },
    { action: [NEW_SESSION_ACTION, NEW_SESSION_ACTION], confirm: ["yes"] },
    { action: [], confirm: ["yes"] },
  ]) {
    const result = respondToNewSessionForm(values, mixedState());
    assert.equal(result.outcome, "invalid-action");
    assert.equal(result.request, null);
    assert.equal(result.retained.length, 2);
    const html = renderNodes(result.view.body);
    assert.match(html, /about 340 tokens \(estimate\)/);
    assert.match(html, /about 120 tokens \(estimate\)/);
  }
});

test("missing or invalid confirmation keeps retained skill and tool costs visible", () => {
  for (const values of [
    {},
    { action: [NEW_SESSION_ACTION] },
    { action: [NEW_SESSION_ACTION], confirm: [] },
    { action: [NEW_SESSION_ACTION], confirm: ["no"] },
    { action: [NEW_SESSION_ACTION], confirm: ["yes", "yes"] },
    { action: [NEW_SESSION_ACTION], confirm: ["YES"] },
  ]) {
    const result = respondToNewSessionForm(values, mixedState());
    assert.equal(result.outcome, "missing-confirmation");
    assert.equal(result.request, null);
    assert.equal(result.retained.length, 2);
    assert.match(result.explanation, /confirmation is required/i);
    const html = renderNodes(result.view.body);
    assert.match(html, /Still in the conversation/);
    assert.match(html, /about 340 tokens \(estimate\)/);
    assert.match(html, /about 120 tokens \(estimate\)/);
  }
});

test("disappeared support returns current view with explanation and no button", () => {
  const result = respondToNewSessionForm(
    confirmedForm(),
    mixedState("session-1", {
      supported: false,
      reason: "This agent stopped supporting new sessions.",
    }),
  );

  assert.equal(result.outcome, "unsupported");
  assert.equal(result.request, null);
  assert.equal(result.retained.length, 2);
  assert.match(
    result.explanation,
    /This agent stopped supporting new sessions\./,
  );
  const html = renderNodes(result.view.body);
  assert.match(html, /This agent stopped supporting new sessions\./);
  assert.match(html, /Start a new session in your agent\./);
  assert.match(html, /about 340 tokens \(estimate\)/);
  assert.match(html, /about 120 tokens \(estimate\)/);
  assert.doesNotMatch(html, /<button/);
  assert.doesNotMatch(html, /name="action"/);
});

test("returns current view with explanation when nothing remains", () => {
  const result = respondToNewSessionForm(confirmedForm(), {
    snapshot: {
      sessionId: "session-1",
      items: [
        item("active-tool", "tool", 500, { loaded: true }),
        item("gone-skill", "skill", 100, { inContext: false }),
      ],
    },
    newSession: { supported: true },
  });

  assert.equal(result.outcome, "nothing-retained");
  assert.equal(result.request, null);
  assert.deepEqual(result.retained, []);
  assert.match(result.explanation, /no unloaded items remain/i);
  const html = renderNodes(result.view.body);
  assert.doesNotMatch(html, /Still in the conversation/);
  assert.doesNotMatch(html, /<button/);
});

test("mutating the returned request does not affect the result snapshot", () => {
  const result = respondToNewSessionForm(confirmedForm(), mixedState());
  assert.ok(result.request !== null);
  result.request.retained[0].tokens = 0;
  assert.equal(result.retained[0].tokens, 340);
  assert.equal(result.snapshot.items[1].tokens, 340);
});

test("simulated caller: failed handoff keeps old view and retained costs", async () => {
  let startCalls = 0;
  const deps = {
    readState: async () => mixedState(),
    startNewSession: async () => {
      startCalls += 1;
      return { status: "failed", reason: "Session handoff timed out." };
    },
  };

  const result = await handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(startCalls, 1);
  assert.equal(result.outcome, "failed");
  assert.equal(result.requestSent, true);
  assert.equal(result.snapshot.sessionId, "session-1");
  assert.equal(result.retained.length, 2);
  assert.match(result.explanation, /Session handoff timed out\./);
  const html = renderNodes(result.view.body);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /about 340 tokens \(estimate\)/);
  assert.match(html, /about 120 tokens \(estimate\)/);
});

test("simulated caller: rejected startNewSession promise keeps old view and retained costs", async () => {
  const deps = {
    readState: async () => mixedState(),
    startNewSession: async () => {
      throw new Error("transport down");
    },
  };

  const result = await handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(result.outcome, "failed");
  assert.equal(result.requestSent, true);
  assert.equal(result.snapshot.sessionId, "session-1");
  assert.equal(result.retained.length, 2);
  const html = renderNodes(result.view.body);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /about 340 tokens \(estimate\)/);
  assert.match(html, /about 120 tokens \(estimate\)/);
});

test("simulated caller: unsuccessful transition with same sessionId keeps old view", async () => {
  const deps = {
    readState: async () => mixedState("session-1"),
    startNewSession: async () => ({
      status: "started",
      snapshot: {
        sessionId: "session-1",
        items: [],
      },
    }),
  };

  const result = await handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(result.outcome, "not-transitioned");
  assert.equal(result.requestSent, true);
  assert.equal(result.snapshot.sessionId, "session-1");
  assert.equal(result.retained.length, 2);
  assert.match(result.explanation, /session did not change/i);
  const html = renderNodes(result.view.body);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /about 340 tokens \(estimate\)/);
  assert.match(html, /about 120 tokens \(estimate\)/);
});

for (const [description, previousId, sessionId] of [
  ["empty new ID", "session-1", ""],
  ["whitespace-only new ID", "session-1", " \t\n"],
  ["missing new ID", "session-1", undefined],
  ["blank previous ID", " ", "session-2"],
]) {
  test(
    description + " leaves the session change unverified and costs visible",
    async () => {
      const current = mixedState(previousId);
      const result = await handleNewSessionResponse(confirmedForm(), {
        readState: async () => current,
        startNewSession: async () => ({
          status: "started",
          snapshot: { sessionId, items: [] },
        }),
      });

      assert.equal(result.outcome, "not-transitioned");
      assert.equal(result.requestSent, true);
      assert.deepEqual(result.snapshot, current.snapshot);
      assert.deepEqual(result.retained, result.request.retained);
      assert.match(result.explanation, /could not verify.*session/i);
      const html = renderNodes(result.view.body);
      assert.ok(html.includes(result.explanation));
      assert.match(html, /skill: alpha-skill/);
      assert.match(html, /about 120 tokens \(estimate\)/);
      assert.match(html, /tool: beta-tool/);
      assert.match(html, /about 340 tokens \(estimate\)/);
    },
  );
}

test("simulated caller: genuinely fresh snapshot clears the retained section", async () => {
  const deps = {
    readState: async () => mixedState("session-1"),
    startNewSession: async (request) => {
      assert.equal(request.previousSessionId, "session-1");
      assert.equal(request.retained.length, 2);
      return {
        status: "started",
        snapshot: {
          sessionId: "session-2",
          items: [item("active-tool", "tool", 500, { loaded: true })],
        },
      };
    },
  };

  const result = await handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(result.outcome, "started");
  assert.equal(result.requestSent, true);
  assert.equal(result.snapshot.sessionId, "session-2");
  assert.deepEqual(result.retained, []);
  assert.match(result.explanation, /Started a new session/i);
  const html = renderNodes(result.view.body);
  assert.doesNotMatch(html, /Still in the conversation/);
  assert.doesNotMatch(html, /about 340 tokens/);
  assert.doesNotMatch(html, /about 120 tokens/);
  assert.doesNotMatch(html, /<button/);
});

test("simulated caller: fresh snapshot that still reports retained items keeps them marked", async () => {
  const deps = {
    readState: async () => mixedState("session-1"),
    startNewSession: async () => ({
      status: "started",
      snapshot: {
        sessionId: "session-2",
        items: [item("alpha-skill", "skill", 120)],
      },
    }),
  };

  const result = await handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(result.outcome, "started");
  assert.equal(result.snapshot.sessionId, "session-2");
  assert.equal(result.retained.length, 1);
  const html = renderNodes(result.view.body);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /skill: alpha-skill/);
  assert.match(html, /about 120 tokens \(estimate\)/);
});

test("a successful handoff keeps the cost of a skill with an inContext getter", async () => {
  const result = await handleNewSessionResponse(confirmedForm(), {
    readState: async () => mixedState(),
    startNewSession: async () => ({
      status: "started",
      snapshot: { sessionId: "session-2", items: [new RetainedSkill()] },
    }),
  });

  assert.equal(result.outcome, "started");
  assert.equal(result.snapshot.sessionId, "session-2");
  assert.deepEqual(result.retained, [
    { id: "alpha-skill", kind: "skill", name: "alpha-skill", tokens: 120 },
  ]);
  assert.match(result.explanation, /still count in the load score/i);
  const html = renderNodes(result.view.body);
  assert.match(html, /skill: alpha-skill/);
  assert.match(html, /about 120 tokens/);
});

test("a confirmed resubmission inside readState shares the original request", async () => {
  const form = confirmedForm();
  let resubmission;
  let readCalls = 0;
  let startCalls = 0;
  const deps = {
    readState: async () => {
      readCalls += 1;
      if (readCalls === 1) {
        resubmission = handleNewSessionResponse(form, deps);
      }
      return mixedState();
    },
    startNewSession: async () => {
      startCalls += 1;
      return {
        status: "started",
        snapshot: { sessionId: "session-2", items: [] },
      };
    },
  };

  const first = handleNewSessionResponse(form, deps);
  const result = await first;
  assert.equal(resubmission, first);
  assert.equal(readCalls, 1);
  assert.equal(startCalls, 1);
  assert.equal(result.outcome, "started");
});

test("repeated concurrent clicks coalesce onto one request and allow retry after failure", async () => {
  let readCalls = 0;
  let startCalls = 0;
  let release;
  let shouldFail = true;

  const deps = {
    readState: async () => {
      readCalls += 1;
      return mixedState("session-1");
    },
    startNewSession: async () => {
      startCalls += 1;
      if (shouldFail) {
        await new Promise((resolve) => {
          release = resolve;
        });
        return { status: "failed", reason: "Busy." };
      }
      return {
        status: "started",
        snapshot: { sessionId: "session-2", items: [] },
      };
    },
  };

  const first = handleNewSessionResponse(confirmedForm(), deps);
  const second = handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(first, second);

  // Allow readState microtask to finish and startNewSession to pause.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(readCalls, 1);
  assert.equal(startCalls, 1);

  release();
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult.outcome, "failed");
  assert.equal(secondResult.outcome, "failed");

  shouldFail = false;
  const retry = await handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(readCalls, 2);
  assert.equal(startCalls, 2);
  assert.equal(retry.outcome, "started");
  assert.equal(retry.snapshot.sessionId, "session-2");
  assert.deepEqual(retry.retained, []);
});

test("unconfirmed click does not start a session or block a confirmed click", async () => {
  let startCalls = 0;
  const deps = {
    readState: async () => mixedState("session-1"),
    startNewSession: async () => {
      startCalls += 1;
      return {
        status: "started",
        snapshot: { sessionId: "session-2", items: [] },
      };
    },
  };

  const unconfirmed = await handleNewSessionResponse(
    { action: [NEW_SESSION_ACTION], confirm: ["no"] },
    deps,
  );
  assert.equal(unconfirmed.outcome, "missing-confirmation");
  assert.equal(unconfirmed.requestSent, false);
  assert.equal(startCalls, 0);

  const confirmed = await handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(confirmed.outcome, "started");
  assert.equal(confirmed.requestSent, true);
  assert.equal(startCalls, 1);
});

for (const [field, invalidValue, expected] of [
  ["confirm", "no", "missing-confirmation"],
  ["action", "unload", "invalid-action"],
]) {
  test(`correcting ${field} on a reused form only starts the second submission`, async () => {
    const state = Promise.withResolvers();
    let startCalls = 0;
    const deps = {
      readState: () => state.promise,
      startNewSession: async () => {
        startCalls += 1;
        return {
          status: "started",
          snapshot: { sessionId: "session-2", items: [] },
        };
      },
    };

    const form = confirmedForm();
    const validValue = form[field][0];
    form[field][0] = invalidValue;
    const first = handleNewSessionResponse(form, deps);
    form[field][0] = validValue;
    const second = handleNewSessionResponse(form, deps);
    state.resolve(mixedState());

    const [original, corrected] = await Promise.all([first, second]);
    assert.equal(original.outcome, expected);
    assert.equal(original.requestSent, false);
    assert.equal(corrected.outcome, "started");
    assert.equal(startCalls, 1);
  });
}

test("editing a confirmed form during the state read leaves the shared request confirmed", async () => {
  const form = confirmedForm();
  const deps = {
    readState: async () => mixedState(),
    startNewSession: async () => ({
      status: "started",
      snapshot: { sessionId: "session-2", items: [] },
    }),
  };

  const first = handleNewSessionResponse(form, deps);
  form.confirm[0] = "no";
  form.action[0] = "unload";
  const second = handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(first, second);
  assert.equal((await first).outcome, "started");
});

test("simulated caller: a failed refresh leaves the displayed session and retained costs in place", async () => {
  let offline = false;
  let startCalls = 0;
  const deps = {
    readState: async () => {
      if (offline) throw new Error("state offline");
      return mixedState();
    },
    startNewSession: async () => {
      startCalls += 1;
      return {
        status: "started",
        snapshot: { sessionId: "session-2", items: [] },
      };
    },
  };

  const current = await handleNewSessionResponse({}, deps);
  assert.equal(current.outcome, "missing-confirmation");
  offline = true;
  const result = await handleNewSessionResponse(confirmedForm(), deps);
  assert.equal(result.outcome, "unavailable");
  assert.equal(result.requestSent, false);
  assert.equal(result.request, null);
  assert.equal(startCalls, 0);
  assert.match(result.explanation, /unavailable/i);
  assert.match(result.explanation, /not cleared/i);

  const { snapshot, view } = "view" in result ? result : current;
  assert.equal(snapshot.sessionId, "session-1");
  const html = renderNodes(view.body);
  assert.match(html, /skill: alpha-skill/);
  assert.match(html, /about 120 tokens \(estimate\)/);
  assert.match(html, /tool: beta-tool/);
  assert.match(html, /about 340 tokens \(estimate\)/);
  for (const field of ["snapshot", "view", "retained", "newSession"]) {
    assert.equal(Object.hasOwn(result, field), false, field);
  }
});
