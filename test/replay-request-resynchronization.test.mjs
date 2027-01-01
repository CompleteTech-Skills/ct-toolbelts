import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseReplayRequestResynchronization } from "../packages/connectors/src/replay-request-resynchronization.ts";

const request = (page, options = {}) => {
  const url = new URL("https://catalog.example.test/search");
  url.searchParams.set("q", options.query ?? "widgets");
  url.searchParams.set("page", String(page));
  if (options.owner !== undefined) url.searchParams.set("owner", options.owner);
  return url.href;
};

const trace = (requests, options = {}) => ({
  source: options.source ?? "catalog",
  query: options.query ?? "widgets",
  requests: requests.map((url) => ({ url })),
});

test("finds resynchronization after an inserted retry", () => {
  const report = diagnoseReplayRequestResynchronization(
    trace([request(1), request(2), request(3)]),
    trace([request(1), request(2), request(2), request(3)]),
  );

  assert.deepEqual(report, {
    comparable: true,
    source: "catalog",
    query: "widgets",
    difference: {
      kind: "inserted-retry",
      leftPosition: 3,
      rightPosition: 3,
      fields: [],
    },
    resynchronizedAt: { leftPosition: 3, rightPosition: 4 },
    ambiguous: true,
  });
});

test("finds where a skipped page resynchronizes and names changed fields", () => {
  const skipped = diagnoseReplayRequestResynchronization(
    trace([request(1), request(2), request(3), request(4)]),
    trace([request(1), request(3), request(4)]),
  );
  assert.equal(skipped.difference.kind, "missing-request");
  assert.deepEqual(skipped.resynchronizedAt, {
    leftPosition: 3,
    rightPosition: 2,
  });

  const changed = diagnoseReplayRequestResynchronization(
    trace([request(1), request(2), request(3)]),
    trace([request(1), request(2, { owner: "other" }), request(3)]),
  );
  assert.deepEqual(changed.difference, {
    kind: "changed-request",
    leftPosition: 2,
    rightPosition: 2,
    fields: ["owner"],
  });
  assert.deepEqual(changed.resynchronizedAt, {
    leftPosition: 3,
    rightPosition: 3,
  });
});

test("marks repeated identical requests as ambiguous", () => {
  const report = diagnoseReplayRequestResynchronization(
    trace([request(1), request(1), request(2)]),
    trace([request(1), request(2)]),
  );
  assert.equal(report.ambiguous, true);
  assert.deepEqual(report.resynchronizedAt, {
    leftPosition: 3,
    rightPosition: 2,
  });
});

test("does not count skip order as a distinct alignment", () => {
  const report = diagnoseReplayRequestResynchronization(
    trace([request(1), request(2), request(3)]),
    trace([request(1), request(4), request(3)]),
  );
  assert.equal(report.ambiguous, false);
  assert.deepEqual(report.resynchronizedAt, {
    leftPosition: 3,
    rightPosition: 3,
  });
});

test("recognizes multiple retries in either trace", () => {
  const ordinary = trace([request(1), request(2), request(3)]);
  const retried = trace([
    request(1),
    request(2),
    request(2),
    request(2),
    request(3),
  ]);
  assert.equal(
    diagnoseReplayRequestResynchronization(ordinary, retried).difference.kind,
    "inserted-retry",
  );
  assert.equal(
    diagnoseReplayRequestResynchronization(retried, ordinary).difference.kind,
    "missing-retry",
  );
});

test("distinguishes an absent query from an explicit empty query", () => {
  const absent = trace(["https://catalog.example.test/search"]);
  const empty = trace(["https://catalog.example.test/search?q="]);
  assert.deepEqual(
    diagnoseReplayRequestResynchronization(absent, empty).difference,
    {
      kind: "changed-request",
      leftPosition: 1,
      rightPosition: 1,
      fields: ["query"],
    },
  );
});

test("keeps changed fields when unmatched spans differ in length", () => {
  const shorter = trace([request(1), request(2), request(3)]);
  const longer = trace([request(1), request(4), request(5), request(3)]);
  const report = diagnoseReplayRequestResynchronization(shorter, longer);
  assert.deepEqual(report.difference, {
    kind: "changed-request",
    leftPosition: 2,
    rightPosition: 2,
    fields: ["page"],
  });
  assert.deepEqual(
    diagnoseReplayRequestResynchronization(longer, shorter).difference.fields,
    ["page"],
  );
});

test("keeps source, query, and owner-filter boundaries independent", () => {
  assert.equal(
    diagnoseReplayRequestResynchronization(
      trace([request(1)], { source: "alpha" }),
      trace([request(1)], { source: "beta" }),
    ).comparable,
    false,
  );
  assert.equal(
    diagnoseReplayRequestResynchronization(
      trace([request(1)], { query: "widgets" }),
      trace([request(1)], { query: "gadgets" }),
    ).comparable,
    false,
  );

  const ownerRuns = diagnoseReplayRequestResynchronization(
    trace([request(1, { owner: "one" }), request(2, { owner: "one" })]),
    trace([request(1, { owner: "two" }), request(2, { owner: "two" })]),
  );
  assert.deepEqual(ownerRuns.difference, {
    kind: "changed-request",
    leftPosition: 1,
    rightPosition: 1,
    fields: ["owner"],
  });
  assert.equal(ownerRuns.resynchronizedAt, null);
});

test("matching traces report no difference", () => {
  assert.deepEqual(
    diagnoseReplayRequestResynchronization(
      trace([request(1), request(2)]),
      trace([request(1), request(2)]),
    ),
    {
      comparable: true,
      source: "catalog",
      query: "widgets",
      difference: null,
      resynchronizedAt: null,
      ambiguous: false,
    },
  );
});

test("distinguishes inserted and missing requests before a match and at the end", () => {
  for (const [shorter, longer, resynchronizedAt] of [
    [[1, 3], [1, 2, 3], { leftPosition: 2, rightPosition: 3 }],
    [[1], [1, 2], null],
    [[], [2], null],
  ]) {
    const a = trace(shorter.map(request));
    const b = trace(longer.map(request));
    const inserted = diagnoseReplayRequestResynchronization(a, b);
    const missing = diagnoseReplayRequestResynchronization(b, a);
    assert.equal(inserted.difference.kind, "inserted-request");
    assert.equal(missing.difference.kind, "missing-request");
    assert.deepEqual(inserted.resynchronizedAt, resynchronizedAt);
    assert.deepEqual(
      missing.resynchronizedAt,
      resynchronizedAt === null
        ? null
        : {
            leftPosition: resynchronizedAt.rightPosition,
            rightPosition: resynchronizedAt.leftPosition,
          },
    );
  }
});

test("compares explicit query values against absence in both directions", () => {
  const absent = trace(["https://catalog.example.test/search"]);
  for (const url of [
    "https://catalog.example.test/search?q=",
    "https://catalog.example.test/search?q=x",
  ]) {
    const present = trace([url]);
    for (const [left, right] of [
      [absent, present],
      [present, absent],
    ]) {
      assert.deepEqual(
        diagnoseReplayRequestResynchronization(left, right).difference.fields,
        ["query"],
      );
    }
  }
});

test("compares remaining parameters for changes, alignment, and retries", () => {
  const url = (params) => `https://catalog.example.test/search?${params}`;
  for (const [left, right] of [
    ["cursor=a", "cursor=b"],
    ["sortBy=stars", "sortBy=recent"],
    ["recursive=1", ""],
    ["tag=a&tag=b", "tag=b&tag=a"],
    ["q=x&query=one", "q=x&query=two"],
  ]) {
    const report = diagnoseReplayRequestResynchronization(
      trace([url(left)]),
      trace([url(right)]),
    );
    assert.deepEqual(report.difference.fields, ["other"]);
    assert.equal(report.resynchronizedAt, null);
  }
  const a = url("cursor=a");
  const b = url("cursor=b");
  const c = url("cursor=c");
  const changed = diagnoseReplayRequestResynchronization(
    trace([a, b, c]),
    trace([a, a, c]),
  );
  assert.deepEqual(changed.difference.fields, ["other"]);
  assert.deepEqual(changed.resynchronizedAt, {
    leftPosition: 3,
    rightPosition: 3,
  });
  const inserted = diagnoseReplayRequestResynchronization(
    trace([a, c]),
    trace([a, b, c]),
  );
  assert.equal(inserted.difference.kind, "inserted-request");
  assert.equal(
    diagnoseReplayRequestResynchronization(
      trace([url("z=1&a=2&z=3")]),
      trace([url("z=1&z=3&a=2")]),
    ).difference,
    null,
  );
});
