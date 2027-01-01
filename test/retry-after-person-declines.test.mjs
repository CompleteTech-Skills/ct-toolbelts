import assert from "node:assert/strict";
import test from "node:test";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { returningUserOmissionsSection } from "../packages/picker/src/returning-user-omissions.ts";

const belt = { id: "belt:editor", name: "Editor", version: "1.0.0" };
const draft = { id: "draft", name: "Draft", kind: "tool", tokens: 29_760 };
const glossary = { id: "terms", name: "Glossary", kind: "skill", tokens: 240 };
const fullLoad = {
  belt,
  requested: [glossary, draft],
  context: { totalContext: 100_000, alreadyLoaded: [] },
};

function restore(snapshot) {
  return createWaitingRequests({
    saved: JSON.parse(JSON.stringify(snapshot)),
    now: () => new Date("2027-01-02T10:00:00.000Z"),
    newId: () => assert.fail("A retry must not create a request"),
  });
}

function prepareThenDecline() {
  let time = "2027-01-01T10:00:00.000Z";
  let nextId = 0;
  const queue = createWaitingRequests({
    now: () => new Date(time),
    newId: () => `request-${++nextId}`,
  });
  const other = planWaitingLoadRetry({
    ...fullLoad,
    belt: { ...belt, id: "belt:proofreader", name: "Proofreader" },
    waitingRequests: queue,
  }).waitingRequest;
  assert.equal(other.itemId, "belt:proofreader");
  assert.equal(other.status, "waiting");
  assert.equal(other.answeredAt, null);

  const full = planWaitingLoadRetry({ ...fullLoad, waitingRequests: queue });
  assert.equal(full.plan.status, "waiting");
  assert.equal(full.plan.score.level, "strong-warning");
  assert.equal(full.plan.score.display, "76");
  assert.equal(full.plan.limit, 75);
  assert.deepEqual(full.plan.bySize, [draft, glossary]);
  assert.match(full.plan.agentMessage, /Do not confirm it for the user/);
  const original = full.waitingRequest;
  assert.deepEqual(original, {
    id: "request-2",
    kind: "score",
    operation: "load",
    itemId: belt.id,
    itemName: belt.name,
    version: belt.version,
    reason: full.plan.agentMessage,
    status: "waiting",
    askedAt: time,
    answeredAt: null,
  });

  // Capture the choice and its request ID before the person answers.
  const proposal = {
    ...fullLoad,
    pendingRequestId: original.id,
    chosenIds: [draft.id],
  };
  const pending = queue.snapshot();
  assert.deepEqual(pending.requests, [other, original]);

  time = "2027-01-01T10:05:00.000Z";
  assert.deepEqual(queue.answer(original.id, "no", "person"), {
    status: "answered",
  });
  const declined = { ...original, status: "refused", answeredAt: time };
  assert.deepEqual(queue.list(), [other, declined]);
  assert.deepEqual(queue.snapshot(), { format: 1, requests: [other] });
  time = "2027-01-01T10:10:00.000Z";
  return { queue, proposal, original, other, declined, pending };
}

function retry(t, queue, proposal) {
  const before = queue.list();
  const saved = queue.snapshot();
  const writes = ["add", "answer", "take"].map((name) =>
    t.mock.method(queue, name),
  );
  const result = planWaitingLoadRetry({ ...proposal, waitingRequests: queue });
  for (const method of writes) {
    assert.equal(method.mock.callCount(), 0);
    method.mock.restore();
  }
  assert.deepEqual(queue.list(), before);
  assert.deepEqual(queue.snapshot(), saved);
  return result;
}

function assertRefused(result, current) {
  assert.deepEqual(result.plan, {
    status: "refused",
    reason: "The pending score request does not match this belt version.",
  });
  assert.equal(result.waitingRequest, null);
  assert.equal(result.whatWasLeftOut, "");
  assert.equal(returningUserOmissionsSection(result, current, belt), null);
}

function assertFits(result, current) {
  assert.equal(result.plan.status, "go-ahead");
  assert.equal(result.plan.score.display, "74.9");
  assert.equal(result.plan.score.level, "slow-down");
  assert.deepEqual(result.plan.items, [draft]);
  assert.deepEqual(result.waitingRequest, current);
  const reason = "Left out because the full load scored 76 (limit 75).";
  assert.deepEqual(
    result.plan.leftOut.map(({ id, reason }) => ({ id, reason })),
    [{ id: glossary.id, reason }],
  );
  assert.deepEqual(result.whatWasLeftOut.split(/\r?\n/), [
    "Items left out so the load could go ahead (score 74.9, limit 75):",
    `- Glossary (240 tokens): ${reason}`,
    "You can still load them.",
  ]);
  const section = returningUserOmissionsSection(result, current, belt);
  assert.ok(section);
  const html = renderNodes([section]);
  assert.match(html, /Smaller load went ahead with score 74\.9/);
  assert.ok(html.includes(`Glossary (240 tokens): ${reason}`));
  assert.match(html, /original request is still waiting/);
  assert.doesNotMatch(html, /Draft|Proofreader/);
}

test("a smaller proposal only goes ahead in the unanswered copy of the queue", (t) => {
  const { queue, proposal, original, other, declined, pending } =
    prepareThenDecline();
  const late = retry(t, queue, proposal);
  assertRefused(late, declined);
  assert.equal(returningUserOmissionsSection(late, original, belt), null);

  const restored = restore(queue.snapshot());
  assert.deepEqual(restored.list(), [other]);
  assertRefused(retry(t, restored, proposal), null);

  const control = restore(pending);
  const smaller = retry(t, control, proposal);
  assertFits(smaller, original);
  assert.deepEqual(control.list(), [other, original]);
  assert.deepEqual(control.snapshot(), pending);
  assert.equal(returningUserOmissionsSection(smaller, declined, belt), null);
  assert.equal(returningUserOmissionsSection(smaller, null, belt), null);
});

test("a new request for the same version cannot inherit the declined proposal", (t) => {
  const { queue, proposal, original, other, declined, pending } =
    prepareThenDecline();
  const fresh = planWaitingLoadRetry({ ...fullLoad, waitingRequests: queue });
  assert.equal(fresh.plan.status, "waiting");
  const replacement = fresh.waitingRequest;
  assert.notEqual(replacement.id, original.id);
  assert.deepEqual(replacement, {
    ...original,
    id: "request-3",
    askedAt: "2027-01-01T10:10:00.000Z",
  });
  assert.deepEqual(queue.list(), [other, declined, replacement]);
  assert.deepEqual(queue.snapshot().requests, [other, replacement]);

  const previous = retry(t, restore(pending), proposal);
  assertFits(previous, original);
  assert.equal(
    returningUserOmissionsSection(previous, replacement, belt),
    null,
  );
  const restored = restore(queue.snapshot());
  assert.deepEqual(restored.list(), [other, replacement]);
  for (const current of [queue, restored]) {
    assertRefused(retry(t, current, proposal), replacement);
    const renewed = { ...proposal, pendingRequestId: replacement.id };
    assertFits(retry(t, current, renewed), replacement);
  }
});
