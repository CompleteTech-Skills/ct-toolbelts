import assert from "node:assert/strict";
import test from "node:test";
import { composePendingRequestWaitReview } from "../packages/picker/src/pending-wait-across-clock-change.ts";

function request(id, version, askedAt, operation = "download") {
  return {
    kind: "approval",
    itemId: `skill:${id}`,
    itemName: id,
    version,
    operation,
    reason: "Needs review",
    id,
    askedAt,
    status: "waiting",
    answeredAt: null,
  };
}

test("an earlier return clock preserves waiting and presents the recorded time", async (t) => {
  const pending = request("future-on-return", "1.0.0", "2027-01-01T12:00:00Z");
  const before = Object.freeze([Object.freeze({ ...pending })]);
  const review = composePendingRequestWaitReview(
    before,
    "2027-01-01T11:00:00Z",
    pending.id,
  );

  await t.test("queue and detail use the recorded timestamp", () => {
    assert.equal(review.queue[0].waitText, "Requested at 2027-01-01T12:00:00Z");
    assert.equal(review.detail.waitText, review.queue[0].waitText);
    assert.equal(review.detail.request.id, pending.id);
  });
  await t.test("the read-only snapshot remains unanswered", () => {
    assert.deepEqual(before[0], pending);
    assert.equal(before[0].status, "waiting");
    assert.equal(before[0].answeredAt, null);
  });
});

test("equivalent offset instants have the same elapsed wording", () => {
  const review = composePendingRequestWaitReview(
    [
      request("offset", "1.0.0", "2027-01-01T13:00:00+01:00"),
      request("utc", "1.0.0", "2027-01-01T12:00:00Z"),
    ],
    "2027-01-01T12:05:00Z",
    "offset",
  );

  assert.equal(review.queue[0].request.id, "offset");
  assert.equal(review.queue[1].request.id, "utc");
  assert.equal(review.queue[0].waitText, "Waiting 5 minutes");
  assert.equal(review.queue[1].waitText, review.queue[0].waitText);
  assert.equal(review.detail.request.id, "offset");
  assert.equal(review.detail.waitText, review.queue[0].waitText);
});

test("a long offline interval remains pending and reports elapsed duration", () => {
  const pending = request("offline", "3.0.0", "2026-12-01T00:00:00Z", "load");
  const review = composePendingRequestWaitReview(
    [pending],
    "2027-01-01T00:00:00Z",
    pending.id,
  );

  assert.equal(review.queue[0].waitText, "Waiting 31 days");
  assert.equal(review.detail.waitText, "Waiting 31 days");
  assert.equal(review.queue[0].request.status, "waiting");
});

test("queue order does not detach selection from the request identity", () => {
  const insertionOrder = [
    request("later", "2.0.0", "2027-01-01T12:02:00Z"),
    request("earlier", "1.0.0", "2027-01-01T12:01:00Z"),
  ];
  const review = composePendingRequestWaitReview(
    insertionOrder,
    "2027-01-01T12:03:00Z",
    "later",
  );

  assert.deepEqual(
    review.queue.map(({ request: entry }) => entry.id),
    ["earlier", "later"],
  );
  assert.equal(review.detail.request.id, "later");
  assert.equal(review.detail.request.version, "2.0.0");
});

test("same-instant versions stay distinct and clock catch-up updates both views equally", () => {
  const requests = [
    request("version-b", "2.0.0", "2027-01-01T12:00:00Z"),
    request("version-a", "1.0.0", "2027-01-01T13:00:00+01:00"),
  ];
  const earlier = composePendingRequestWaitReview(
    requests,
    "2027-01-01T11:59:00Z",
    "version-b",
  );
  assert.deepEqual(
    earlier.queue.map(({ request: entry }) => [entry.id, entry.version]),
    [
      ["version-a", "1.0.0"],
      ["version-b", "2.0.0"],
    ],
  );
  assert.equal(earlier.detail.request.id, "version-b");
  assert.match(earlier.detail.waitText, /^Requested at /);

  const caughtUp = composePendingRequestWaitReview(
    requests,
    "2027-01-01T12:10:00Z",
    "version-b",
  );
  assert.equal(caughtUp.detail.waitText, "Waiting 10 minutes");
  assert.equal(caughtUp.queue[0].waitText, caughtUp.detail.waitText);
  assert.equal(caughtUp.queue[1].waitText, caughtUp.detail.waitText);
  assert.deepEqual(
    requests.map(({ id, version, status, answeredAt }) => [
      id,
      version,
      status,
      answeredAt,
    ]),
    [
      ["version-b", "2.0.0", "waiting", null],
      ["version-a", "1.0.0", "waiting", null],
    ],
  );
});

test("zoneless and invalid dates never depend on the local time zone", () => {
  const originalTz = process.env.TZ;
  try {
    for (const zone of ["UTC", "America/New_York", "Europe/Paris"]) {
      process.env.TZ = zone;
      const askedAt = "2027-01-01T12:00:00.000Z";
      const reference = composePendingRequestWaitReview(
        [request("valid", "1", askedAt)],
        "2027-01-01T12:05:00",
        "valid",
      );
      assert.equal(reference.detail.waitText, `Requested at ${askedAt}`);

      const review = composePendingRequestWaitReview(
        [
          request("a-local", "1", "2027-01-01T11:00:00"),
          request("b-invalid", "1", "2027-02-29T00:00:00Z"),
          request("z-valid", "1", askedAt),
        ],
        "2027-01-01T12:05:00+00:00",
        "a-local",
      );
      assert.deepEqual(
        review.queue.map((entry) => entry.request.id),
        ["z-valid", "a-local", "b-invalid"],
      );
      assert.equal(review.queue[0].waitText, "Waiting 5 minutes");
      assert.equal(review.detail.waitText, "Requested at 2027-01-01T11:00:00");
      assert.equal(
        review.queue[2].waitText,
        "Requested at 2027-02-29T00:00:00Z",
      );
    }
  } finally {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  }
});
