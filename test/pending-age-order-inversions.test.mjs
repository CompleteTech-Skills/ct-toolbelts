import assert from "node:assert/strict";
import test from "node:test";
import { composePendingAgeOrderInversions } from "../packages/picker/src/pending-age-order-inversions.ts";

function request(id, askedAt, operation = "download", overrides = {}) {
  return {
    kind: "approval",
    itemId: `skill:${id}`,
    itemName: "Repeated label",
    version: "1.0.0",
    operation,
    reason: "Needs review",
    id,
    askedAt,
    status: "waiting",
    answeredAt: null,
    ...overrides,
  };
}

test("reopened queue preserves order and explains timestamp inversions in reading order", async (t) => {
  const queue = [
    request("first", "2027-01-01T12:05:00Z", "download"),
    request("same-time", "2027-01-01T12:00:00Z", "load"),
    request("backwards", "2027-01-01T11:55:00Z", "download"),
    request("unknown", "not a timestamp", "load"),
  ];
  const review = composePendingAgeOrderInversions(
    queue,
    "2027-01-01T12:10:00Z",
    "backwards",
  );

  await t.test(
    "keeps operation interleaving, repeated labels, and selected identity",
    () => {
      assert.deepEqual(
        review.queue.map((entry) => [
          entry.request.id,
          entry.request.operation,
        ]),
        [
          ["first", "download"],
          ["same-time", "load"],
          ["backwards", "download"],
          ["unknown", "load"],
        ],
      );
      assert.equal(review.detail.request.id, "backwards");
      assert.deepEqual(
        review.detail.earlierEntries.map((entry) => entry.relation),
        ["newer timestamp", "newer timestamp"],
      );
      assert.match(
        review.detail.earlierEntries[0].text,
        /Repeated label \(first\).*later request time/,
      );
    },
  );

  await t.test(
    "distinguishes equal and unavailable ages without claiming a cause",
    () => {
      assert.deepEqual(
        review.queue[2].earlierEntries.map((entry) => entry.relation),
        ["newer timestamp", "newer timestamp"],
      );
      assert.deepEqual(
        review.queue[3].earlierEntries.map((entry) => entry.relation),
        [
          "timestamp unavailable",
          "timestamp unavailable",
          "timestamp unavailable",
        ],
      );
      assert.match(
        review.queue[3].earlierEntries[0].text,
        /cannot be compared/,
      );
      assert.doesNotMatch(
        review.queue[2].earlierEntries[0].text,
        /clock reset/i,
      );
      const equal = composePendingAgeOrderInversions(
        [
          request("a", "2027-01-01T12:00:00Z"),
          request("b", "2027-01-01T13:00:00+01:00"),
        ],
        "2027-01-01T12:10:00Z",
        "b",
      );
      assert.equal(equal.detail.earlierEntries[0].relation, "same timestamp");
    },
  );

  await t.test(
    "selected disappearance is reported and does not mutate queue state",
    () => {
      const before = structuredClone(queue);
      const disappeared = composePendingAgeOrderInversions(
        queue.slice(0, 3),
        "2027-01-01T12:10:00Z",
        "unknown",
      );
      assert.equal(disappeared.detail, null);
      assert.match(disappeared.announcement, /no longer waiting/);
      assert.deepEqual(queue, before);
      assert.equal(
        queue.every(
          (entry) => entry.status === "waiting" && entry.answeredAt === null,
        ),
        true,
      );
    },
  );

  assert.deepEqual(
    review.queue
      .flatMap((entry) => [
        entry.request.id,
        entry.waitText,
        ...entry.earlierEntries.map((earlier) => earlier.text),
      ])
      .slice(0, 6),
    [
      "first",
      "Waiting 5 minutes",
      "same-time",
      "Waiting 10 minutes",
      "Earlier queue entry Repeated label (first) has a later request time. The timestamps do not explain the queue order.",
      "backwards",
    ],
  );
  assert.equal(Object.isFrozen(review.queue), true);
  assert.equal(Object.isFrozen(review.queue[2].earlierEntries), true);
});

test("invalid or timezone-free timestamps have no composed age", () => {
  const review = composePendingAgeOrderInversions(
    [
      request("leap-day", "2027-02-29T00:00:00Z"),
      request("april-day", "2027-04-31T00:00:00Z"),
      request("no-zone", "2027-01-01T12:00:00"),
    ],
    "2027-03-01T00:05:00Z",
    null,
  );

  for (const entry of review.queue) {
    assert.equal(entry.elapsedMs, null, entry.request.id);
    assert.equal(entry.timeStatus, "unavailable", entry.request.id);
    assert.match(entry.waitText, /^Requested at /, entry.request.id);
  }
});
