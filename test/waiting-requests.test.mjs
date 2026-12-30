import test from "node:test";
import assert from "node:assert/strict";
import {
  agentWaitingMessage,
  createWaitingRequests,
} from "../packages/core/src/waiting-requests.ts";

function makeClock(start = "2026-12-30T10:00:00.000Z") {
  let time = Date.parse(start);
  return {
    now: () => new Date(time),
    advanceMs(ms) {
      time += ms;
    },
  };
}

function makeIds(prefix = "req") {
  let count = 0;
  return () => `${prefix}-${++count}`;
}

const baseInput = {
  kind: "approval",
  itemId: "skill:writer",
  itemName: "Writer Skill",
  version: "1.0.0",
  operation: "load",
  reason: "Needs approval before loading",
};

test("unanswered request is never approved, even much later", () => {
  const clock = makeClock();
  const requests = createWaitingRequests({ now: clock.now, newId: makeIds() });

  const added = requests.add(baseInput);
  assert.equal(added.status, "waiting");
  assert.equal(added.answeredAt, null);
  assert.equal(added.askedAt, "2026-12-30T10:00:00.000Z");

  // Advance by 10 years
  clock.advanceMs(10 * 365 * 24 * 60 * 60 * 1000);

  const [listed] = requests.list();
  assert.equal(listed.status, "waiting");
  assert.equal(listed.answeredAt, null);

  assert.equal(
    requests.take(added.id, {
      kind: baseInput.kind,
      itemId: baseInput.itemId,
      version: baseInput.version,
      operation: baseInput.operation,
    }),
    false,
  );
});

test("agent cannot approve or refuse a request and leaves it waiting", () => {
  const clock = makeClock();
  const requests = createWaitingRequests({ now: clock.now, newId: makeIds() });
  const added = requests.add(baseInput);

  assert.deepEqual(requests.answer(added.id, "yes", "agent"), {
    status: "refused",
  });
  assert.deepEqual(requests.answer(added.id, "no", "agent"), {
    status: "refused",
  });

  const [afterAgent] = requests.list();
  assert.equal(afterAgent.status, "waiting");
  assert.equal(afterAgent.answeredAt, null);
  assert.equal(
    requests.take(added.id, {
      kind: baseInput.kind,
      itemId: baseInput.itemId,
      version: baseInput.version,
      operation: baseInput.operation,
    }),
    false,
  );
});

test("non-yes/no answers from a person do not approve or consume the request", () => {
  const clock = makeClock();
  const requests = createWaitingRequests({ now: clock.now, newId: makeIds() });
  const added = requests.add(baseInput);

  for (const invalidAnswer of [
    "",
    " ",
    "YES",
    "yes ",
    "approved",
    null,
    undefined,
  ]) {
    assert.deepEqual(requests.answer(added.id, invalidAnswer, "person"), {
      status: "refused",
    });
  }

  const [stillWaiting] = requests.list();
  assert.equal(stillWaiting.status, "waiting");
  assert.equal(stillWaiting.answeredAt, null);
  assert.equal(
    requests.take(added.id, {
      kind: baseInput.kind,
      itemId: baseInput.itemId,
      version: baseInput.version,
      operation: baseInput.operation,
    }),
    false,
  );
});

test("late yes by person still approves a waiting request", () => {
  const clock = makeClock();
  const requests = createWaitingRequests({ now: clock.now, newId: makeIds() });
  const added = requests.add(baseInput);

  clock.advanceMs(7 * 24 * 60 * 60 * 1000);
  const res = requests.answer(added.id, "yes", "person");
  assert.deepEqual(res, { status: "answered" });
  assert.equal(Object.isFrozen(res), true);

  const [approved] = requests.list();
  assert.equal(approved.status, "approved");
  assert.equal(approved.answeredAt, "2027-01-06T10:00:00.000Z");
});

test("unknown request id returns not-found", () => {
  const clock = makeClock();
  const requests = createWaitingRequests({ now: clock.now, newId: makeIds() });

  assert.deepEqual(requests.answer("missing", "yes", "person"), {
    status: "not-found",
  });
});

test("a request is answered only once; a second answer is refused and changes nothing", () => {
  const clock = makeClock();
  const requests = createWaitingRequests({ now: clock.now, newId: makeIds() });
  const first = requests.add(baseInput);
  const second = requests.add({ ...baseInput, itemId: "skill:other" });

  assert.deepEqual(requests.answer(first.id, "yes", "person"), {
    status: "answered",
  });
  const firstAnsweredAt = requests
    .list()
    .find((r) => r.id === first.id).answeredAt;

  clock.advanceMs(5000);
  assert.deepEqual(requests.answer(first.id, "no", "person"), {
    status: "refused",
  });
  assert.deepEqual(requests.answer(first.id, "yes", "person"), {
    status: "refused",
  });
  const firstAfter = requests.list().find((r) => r.id === first.id);
  assert.equal(firstAfter.status, "approved");
  assert.equal(firstAfter.answeredAt, firstAnsweredAt);

  assert.deepEqual(requests.answer(second.id, "no", "person"), {
    status: "answered",
  });
  const secondAnsweredAt = requests
    .list()
    .find((r) => r.id === second.id).answeredAt;

  clock.advanceMs(5000);
  assert.deepEqual(requests.answer(second.id, "yes", "person"), {
    status: "refused",
  });
  const secondAfter = requests.list().find((r) => r.id === second.id);
  assert.equal(secondAfter.status, "refused");
  assert.equal(secondAfter.answeredAt, secondAnsweredAt);
});

test("take checks kind, itemId, version and operation and leaves mismatches untouched", () => {
  const clock = makeClock();
  const requests = createWaitingRequests({ now: clock.now, newId: makeIds() });
  const added = requests.add(baseInput);
  requests.answer(added.id, "yes", "person");

  const match = {
    kind: baseInput.kind,
    itemId: baseInput.itemId,
    version: baseInput.version,
    operation: baseInput.operation,
  };

  assert.equal(requests.take(added.id, { ...match, kind: "score" }), false);
  assert.equal(
    requests.take(added.id, { ...match, itemId: "skill:other" }),
    false,
  );
  assert.equal(requests.take(added.id, { ...match, version: "2.0.0" }), false);
  assert.equal(
    requests.take(added.id, { ...match, operation: "download" }),
    false,
  );
  assert.equal(requests.take("unknown", match), false);

  // Still available for the exact match after failed attempts
  assert.equal(requests.take(added.id, match), true);
  // Second take fails
  assert.equal(requests.take(added.id, match), false);
});

test("take returns false for a refused request", () => {
  const clock = makeClock();
  const requests = createWaitingRequests({ now: clock.now, newId: makeIds() });
  const added = requests.add(baseInput);
  requests.answer(added.id, "no", "person");

  assert.equal(
    requests.take(added.id, {
      kind: baseInput.kind,
      itemId: baseInput.itemId,
      version: baseInput.version,
      operation: baseInput.operation,
    }),
    false,
  );
});

test("duplicate add while waiting returns the existing request; after refusal it asks again", () => {
  const clock = makeClock();
  let idCalls = 0;
  const requests = createWaitingRequests({
    now: clock.now,
    newId: () => `req-${++idCalls}`,
  });

  const first = requests.add(baseInput);
  const dup = requests.add({
    ...baseInput,
    itemName: "Renamed Writer",
    reason: "Different reason",
  });
  assert.equal(dup.id, first.id);
  assert.equal(idCalls, 1);
  assert.equal(requests.list().length, 1);

  // Different version or operation creates a separate waiting request
  const diffVersion = requests.add({ ...baseInput, version: "1.0.1" });
  assert.notEqual(diffVersion.id, first.id);
  const diffOp = requests.add({ ...baseInput, operation: "download" });
  assert.notEqual(diffOp.id, first.id);
  const diffKind = requests.add({ ...baseInput, kind: "flagged" });
  assert.notEqual(diffKind.id, first.id);

  // After refusal, adding the same tuple creates a new request
  assert.deepEqual(requests.answer(first.id, "no", "person"), {
    status: "answered",
  });
  const afterRefusal = requests.add(baseInput);
  assert.notEqual(afterRefusal.id, first.id);
  assert.equal(afterRefusal.status, "waiting");
});

test("snapshot round trip keeps only waiting requests and never persists approvals", () => {
  const clock = makeClock();
  const requests = createWaitingRequests({ now: clock.now, newId: makeIds() });

  const waiting = requests.add(baseInput);
  const approved = requests.add({ ...baseInput, itemId: "skill:approved" });
  const refused = requests.add({ ...baseInput, itemId: "skill:refused" });

  requests.answer(approved.id, "yes", "person");
  requests.answer(refused.id, "no", "person");

  const snap = requests.snapshot();
  assert.equal(snap.format, 1);
  assert.equal(snap.requests.length, 1);
  assert.equal(snap.requests[0].id, waiting.id);
  assert.equal(snap.requests[0].status, "waiting");
  assert.equal(Object.isFrozen(snap), true);
  assert.equal(Object.isFrozen(snap.requests), true);
  assert.equal(Object.isFrozen(snap.requests[0]), true);

  // Round trip through JSON into a new instance
  const saved = JSON.parse(JSON.stringify(snap));
  const restored = createWaitingRequests({
    now: clock.now,
    newId: () => waiting.id,
    saved,
  });

  // Mutating original saved object must not affect restored state
  saved.requests[0].itemName = "Tampered";
  assert.deepEqual(restored.list(), [waiting]);

  // Reusing a restored id must throw
  assert.throws(
    () => restored.add({ ...baseInput, itemId: "skill:new" }),
    /id/i,
  );
});

test("tampered or malformed snapshot throws TypeError", () => {
  const clock = makeClock();
  const validEntry = {
    ...baseInput,
    id: "req-1",
    askedAt: "2026-12-30T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
  };

  const badSnapshots = [
    null,
    "not-an-object",
    [],
    { format: 2, requests: [] },
    { format: 1, requests: "not-an-array" },
    { format: 1, requests: [], extra: true },
    { format: 1, requests: [null] },
    { format: 1, requests: [{ ...validEntry, status: "approved" }] },
    { format: 1, requests: [{ ...validEntry, status: "refused" }] },
    { format: 1, requests: [{ ...validEntry, status: "pending" }] },
    {
      format: 1,
      requests: [{ ...validEntry, answeredAt: "2026-12-30T10:01:00.000Z" }],
    },
    { format: 1, requests: [{ ...validEntry, kind: "unknown" }] },
    { format: 1, requests: [{ ...validEntry, operation: "unload" }] },
    { format: 1, requests: [{ ...validEntry, itemId: "   " }] },
    { format: 1, requests: [{ ...validEntry, itemName: "" }] },
    { format: 1, requests: [{ ...validEntry, version: "" }] },
    { format: 1, requests: [{ ...validEntry, reason: " " }] },
    { format: 1, requests: [{ ...validEntry, id: "" }] },
    { format: 1, requests: [{ ...validEntry, askedAt: "not-a-date" }] },
    { format: 1, requests: [{ ...validEntry, extra: 1 }] },
    { format: 1, requests: [validEntry, { ...validEntry, itemId: "other" }] },
    {
      format: 1,
      requests: [validEntry, { ...validEntry, id: "req-2" }],
    },
  ];

  for (const saved of badSnapshots) {
    assert.throws(
      () => createWaitingRequests({ now: clock.now, newId: makeIds(), saved }),
      TypeError,
    );
  }
});

test("blank fields, unknown kinds, unknown operations, and reused ids throw", () => {
  const clock = makeClock();
  const requests = createWaitingRequests({ now: clock.now, newId: makeIds() });

  const badInputs = [
    { ...baseInput, kind: "other" },
    { ...baseInput, operation: "unload" },
    { ...baseInput, itemId: "" },
    { ...baseInput, itemId: "   " },
    { ...baseInput, itemName: "\t\n" },
    { ...baseInput, version: "" },
    { ...baseInput, reason: "   " },
    null,
    [],
  ];

  for (const input of badInputs) {
    assert.throws(() => requests.add(input), TypeError);
  }

  const reused = createWaitingRequests({
    now: clock.now,
    newId: () => "same-id",
  });
  reused.add(baseInput);
  assert.throws(
    () => reused.add({ ...baseInput, itemId: "skill:second" }),
    /id/i,
  );
});

test("returned objects are frozen copies", () => {
  const clock = makeClock();
  const requests = createWaitingRequests({ now: clock.now, newId: makeIds() });

  const mutableInput = { ...baseInput };
  const added = requests.add(mutableInput);
  mutableInput.itemName = "Changed";

  assert.equal(Object.isFrozen(added), true);
  assert.equal(added.itemName, "Writer Skill");

  const list = requests.list();
  assert.equal(Object.isFrozen(list), true);
  assert.equal(Object.isFrozen(list[0]), true);
  assert.notEqual(list[0], added);
  assert.equal(list[0].itemName, "Writer Skill");
});

test("agentWaitingMessage states required facts and strips control and bidi characters", () => {
  const request = {
    ...baseInput,
    itemName: "Evil\x00\n\r\t\u202eName\u2066!\u2069\u200e\u200f",
    id: "req-1",
    askedAt: "2026-12-30T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
  };

  const message = agentWaitingMessage(request);
  assert.ok(message.includes("EvilName!"));
  assert.doesNotMatch(
    message,
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/u,
  );
  assert.match(message, /waiting for the user/i);
  assert.match(message, /not loaded/i);
  assert.match(message, /do not treat it as approved/i);
  assert.match(message, /carry on with other work/i);
});
