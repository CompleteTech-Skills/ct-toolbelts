import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayMetadataOnlyDifferences } from "../packages/core/src/replay-metadata-only-differences.ts";

const listing = (name, options = {}) => ({
  source: options.source ?? "synthetic-catalog",
  name,
  listingUrl:
    options.listingUrl ?? `https://items.example.test/${name.toLowerCase()}`,
  scores: [],
  ...options,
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

test("matching replays have no metadata-only difference", () => {
  assert.deepEqual(
    compareConnectorReplayMetadataOnlyDifferences(
      [
        success([
          listing("Alpha", {
            provider: "Studio",
            sourceVersion: "v1",
            description: "Alpha tool",
          }),
        ]),
      ],
      [
        success([
          listing("Alpha", {
            provider: "Studio",
            sourceVersion: "v1",
            description: "Alpha tool",
          }),
        ]),
      ],
    ),
    { equal: true },
  );
});

test("reports metadata changes on a structurally matching request without values", () => {
  const fields = [
    ["provider", { provider: "Studio A" }, { provider: "Studio B" }],
    ["sourceVersion", { sourceVersion: "v1" }, { sourceVersion: "v2" }],
    [
      "description",
      { description: "First synthetic text" },
      { description: "Second synthetic text" },
    ],
  ];
  for (const [field, before, after] of fields) {
    const result = compareConnectorReplayMetadataOnlyDifferences(
      [success([listing("Alpha", before)])],
      [success([listing("Alpha", after)])],
    );
    assert.deepEqual(result, {
      equal: false,
      difference: { request: 1, position: 1, field },
    });
    assert.equal(JSON.stringify(result).includes("Studio"), false);
    assert.equal(JSON.stringify(result).includes("synthetic text"), false);
  }
});

test("preserves duplicate multiplicity so reordering is not a change of association", () => {
  const first = listing("Duplicate", {
    provider: "Studio A",
    sourceVersion: "v1",
  });
  const second = listing("Duplicate", {
    provider: "Studio B",
    sourceVersion: "v2",
  });
  assert.deepEqual(
    compareConnectorReplayMetadataOnlyDifferences(
      [success([first, second])],
      [success([second, first])],
    ),
    { equal: true },
  );
  assert.deepEqual(
    compareConnectorReplayMetadataOnlyDifferences(
      [success([first, second])],
      [success([first, { ...second, provider: "Studio C" }])],
    ),
    {
      equal: false,
      difference: { request: 1, position: 2, field: "provider" },
    },
  );
  assert.deepEqual(
    compareConnectorReplayMetadataOnlyDifferences(
      [success([first, second])],
      [
        success([
          { ...first, sourceVersion: "v2" },
          { ...second, sourceVersion: "v1" },
        ]),
      ],
    ),
    {
      equal: false,
      difference: { request: 1, position: 1, field: "sourceVersion" },
    },
  );
});

test("finds a later page after an earlier structurally matching page", () => {
  const result = compareConnectorReplayMetadataOnlyDifferences(
    [
      success([listing("Alpha")], { more: true }),
      success([listing("Beta", { sourceVersion: "v1" })]),
    ],
    [
      success([listing("Alpha")], { more: true }),
      success([listing("Beta", { sourceVersion: "v2" })]),
    ],
  );
  assert.deepEqual(result, {
    equal: false,
    difference: { request: 2, position: 1, field: "sourceVersion" },
  });
});

test("reports an earlier structural failure and does not report later metadata", () => {
  const result = compareConnectorReplayMetadataOnlyDifferences(
    [failure(), success([listing("Beta", { description: "Before" })])],
    [
      failure("bad-response"),
      success([listing("Beta", { description: "After" })]),
    ],
  );
  assert.deepEqual(result, {
    equal: false,
    structural: { request: 1, fields: ["failure-kind"] },
  });
});

test("reports a request-count mismatch after all shared requests", () => {
  assert.deepEqual(
    compareConnectorReplayMetadataOnlyDifferences(
      [success([listing("Alpha")])],
      [success([listing("Alpha")]), failure()],
    ),
    {
      equal: false,
      structural: { request: 2, fields: ["request-count"] },
    },
  );
});
