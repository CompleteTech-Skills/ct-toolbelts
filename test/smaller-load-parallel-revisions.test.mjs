import assert from "node:assert/strict";
import test from "node:test";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";

const context = { totalContext: 100_000, alreadyLoaded: [] };
const beltId = "belt:parallel";

const revisions = {
  alpha: {
    belt: { id: beltId, name: "Parallel Belt", version: "1.0.0" },
    requested: [
      { id: "shared", name: "Alpha Shared", kind: "tool", tokens: 29_800 },
      { id: "alpha-only", name: "Alpha Only", kind: "skill", tokens: 8_000 },
      { id: "common", name: "Alpha Common", kind: "tool", tokens: 2_000 },
    ],
    keep: ["alpha-only", "common"],
    heavy: "shared",
    leftOut: ["shared"],
  },
  beta: {
    belt: { id: beltId, name: "Parallel Belt", version: "2.0.0" },
    requested: [
      { id: "shared", name: "Beta Shared", kind: "tool", tokens: 4_000 },
      { id: "beta-only", name: "Beta Only", kind: "skill", tokens: 29_800 },
      { id: "common", name: "Beta Common", kind: "tool", tokens: 1_000 },
    ],
    keep: ["shared", "common"],
    heavy: "beta-only",
    leftOut: ["beta-only"],
  },
};

function makeQueue(prefix) {
  let id = 0;
  return createWaitingRequests({
    now: () => new Date("2026-12-30T10:00:00.000Z"),
    newId: () => `${prefix}-${++id}`,
  });
}

function startWaiting(revision, queue) {
  const result = planWaitingLoadRetry({
    requested: revision.requested,
    context,
    belt: revision.belt,
    waitingRequests: queue,
  });
  assert.equal(result.plan.status, "waiting");
  assert.equal(result.plan.limit, 75);
  assert.equal(result.plan.score.level, "strong-warning");
  assert.deepEqual(
    result.plan.bySize.map(({ id, tokens }) => [id, tokens]),
    [...revision.requested]
      .sort((a, b) => b.tokens - a.tokens || a.id.localeCompare(b.id))
      .map(({ id, tokens }) => [id, tokens]),
  );
  assert.equal(result.waitingRequest.status, "waiting");
  assert.equal(result.waitingRequest.answeredAt, null);
  return result.waitingRequest;
}

function retry(revision, queue, pendingRequest, chosenIds) {
  return planWaitingLoadRetry({
    requested: revision.requested,
    context,
    belt: revision.belt,
    waitingRequests: queue,
    pendingRequestId: pendingRequest.id,
    chosenIds,
  });
}

for (const order of [
  ["alpha", "beta"],
  ["beta", "alpha"],
]) {
  test(`parallel waiting revisions remain isolated (${order.join(" then ")})`, () => {
    const queue = makeQueue(order.join("-"));
    const pending = new Map();

    for (const name of order) {
      pending.set(name, startWaiting(revisions[name], queue));
    }

    const firstName = order[0];
    const secondName = order[1];
    const firstRequest = pending.get(firstName);
    const secondRequest = pending.get(secondName);

    const second = revisions[secondName];
    const mismatched = retry(second, queue, firstRequest, second.keep);
    assert.equal(mismatched.plan.status, "refused");
    assert.equal(mismatched.waitingRequest, null);
    assert.deepEqual(
      queue
        .list()
        .map(({ id, status, answeredAt }) => ({ id, status, answeredAt })),
      [firstRequest, secondRequest].map(({ id }) => ({
        id,
        status: "waiting",
        answeredAt: null,
      })),
    );

    for (const name of order) {
      const revision = revisions[name];
      const stillStrong = retry(revision, queue, pending.get(name), [
        revision.heavy,
      ]);
      assert.equal(stillStrong.plan.status, "waiting");
      assert.equal(stillStrong.plan.limit, 75);
      assert.equal(stillStrong.plan.score.display, "75");
      assert.deepEqual(
        stillStrong.plan.bySize.map((item) => item.id),
        [revision.heavy],
      );
      assert.equal(stillStrong.waitingRequest.id, pending.get(name).id);
    }

    for (const name of [secondName, firstName]) {
      const revision = revisions[name];
      const smaller = retry(revision, queue, pending.get(name), revision.keep);
      assert.equal(smaller.plan.status, "go-ahead");
      assert.ok(smaller.plan.score.rawScore < 75);
      assert.deepEqual(
        smaller.plan.items.map((item) => item.id),
        revision.keep,
      );
      assert.deepEqual(
        smaller.plan.leftOut.map((item) => [item.id, item.name, item.tokens]),
        revision.leftOut.map((id) => {
          const item = revision.requested.find((entry) => entry.id === id);
          return [item.id, item.name, item.tokens];
        }),
      );
      assert.match(
        smaller.whatWasLeftOut,
        new RegExp(
          revision.requested.find((item) => item.id === revision.leftOut[0])
            .name,
        ),
      );
      assert.equal(smaller.waitingRequest.id, pending.get(name).id);
    }

    const saved = queue.snapshot();
    const reopened = createWaitingRequests({
      now: () => new Date("2026-12-31T10:00:00.000Z"),
      newId: () => "unexpected-new-request",
      saved,
    });
    assert.deepEqual(reopened.list(), queue.list());

    for (const name of order.toReversed()) {
      const revision = revisions[name];
      const smaller = retry(
        revision,
        reopened,
        pending.get(name),
        revision.keep,
      );
      assert.equal(smaller.plan.status, "go-ahead");
      assert.deepEqual(
        smaller.plan.leftOut.map((item) => item.id),
        revision.leftOut,
      );
      assert.equal(smaller.waitingRequest.id, pending.get(name).id);
    }

    assert.deepEqual(
      reopened.list().map(({ id, itemId, version, status, answeredAt }) => ({
        id,
        itemId,
        version,
        status,
        answeredAt,
      })),
      order.map((name) => ({
        id: pending.get(name).id,
        itemId: revisions[name].belt.id,
        version: revisions[name].belt.version,
        status: "waiting",
        answeredAt: null,
      })),
    );
  });
}
