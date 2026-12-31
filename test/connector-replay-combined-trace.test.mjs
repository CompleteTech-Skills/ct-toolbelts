import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayCombinedTrace } from "../packages/core/src/connector-replay-combined-trace.ts";

const listing = (name, source = "catalog") => ({
  source,
  name,
  listingUrl: `https://items.example.test/${name.toLowerCase()}`,
  scores: [],
});
const success = (results, options = {}) => ({
  ok: true,
  results,
  more: false,
  dropped: 0,
  ...options,
});
const failure = (kind = "offline") => ({
  ok: false,
  kind,
  message: "synthetic failure",
});

test("compares listing identities and multiplicities when counts match", () => {
  const result = compareConnectorReplayCombinedTrace(
    [success([listing("Alpha"), listing("Alpha"), listing("Beta")])],
    [success([listing("Alpha"), listing("Beta"), listing("Beta")])],
  );

  assert.deepEqual(result, {
    equal: false,
    difference: { request: 1, fields: ["listings"] },
  });
});

test("compares dropped count even when accepted rows are unchanged", () => {
  const result = compareConnectorReplayCombinedTrace(
    [success([listing("Alpha")], { dropped: 2 })],
    [success([listing("Alpha")], { dropped: 1 })],
  );

  assert.deepEqual(result, {
    equal: false,
    difference: { request: 1, fields: ["dropped"] },
  });
});

test("preserves unknown totals and compares reported total exactness", () => {
  assert.deepEqual(
    compareConnectorReplayCombinedTrace(
      [success([], { total: undefined })],
      [success([], { total: { count: 0, exact: false } })],
    ),
    { equal: false, difference: { request: 1, fields: ["total"] } },
  );

  assert.deepEqual(
    compareConnectorReplayCombinedTrace(
      [success([], { total: { count: 4, exact: true } })],
      [success([], { total: { count: 4, exact: false } })],
    ),
    { equal: false, difference: { request: 1, fields: ["total"] } },
  );
});

test("distinguishes an empty success from failure and finds later recovery divergence", () => {
  const result = compareConnectorReplayCombinedTrace(
    [failure(), success([listing("Recovered")])],
    [success([]), success([listing("Recovered")], { more: true })],
  );

  assert.deepEqual(result, {
    equal: false,
    difference: { request: 1, fields: ["outcome"] },
  });

  const recovered = compareConnectorReplayCombinedTrace(
    [failure(), success([listing("Recovered")])],
    [failure(), success([listing("Different")])],
  );
  assert.deepEqual(recovered, {
    equal: false,
    difference: { request: 2, fields: ["listings"] },
  });
});

test("compares continuation and reports the first divergent request", () => {
  const result = compareConnectorReplayCombinedTrace(
    [success([listing("Alpha")]), success([listing("Beta")])],
    [success([listing("Alpha")], { more: true }), success([listing("Other")])],
  );

  assert.deepEqual(result, {
    equal: false,
    difference: { request: 1, fields: ["more"] },
  });
});
