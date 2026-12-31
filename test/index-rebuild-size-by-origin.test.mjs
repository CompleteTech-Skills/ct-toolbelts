import assert from "node:assert/strict";
import test from "node:test";
import { measureIndexRebuildSizeByOrigin } from "../packages/core/src/index-rebuild-size-by-origin.ts";

function entry(id, options = {}) {
  return {
    id,
    name: options.name ?? id,
    description: options.description ?? "synthetic searchable entry",
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["fixture"], origin: "stated" },
    private: options.private ?? false,
    mayBeSaved: options.mayBeSaved ?? true,
  };
}

test("measures 10,000 deterministic entries by complete persisted scope", async () => {
  const shared = entry("skill:shared", { name: "café 🛰" });
  const inventories = [
    {
      scope: "public",
      entries: [
        ...Array.from({ length: 4_999 }, (_, i) => entry(`skill:p-${i}`)),
        shared,
        entry("skill:public-only", { name: "東京" }),
        entry("skill:ephemeral", { mayBeSaved: false }),
      ],
    },
    {
      scope: "personal",
      entries: [
        ...Array.from({ length: 4_998 }, (_, i) => entry(`skill:q-${i}`)),
        { ...shared, description: "same ID supplied personally" },
        entry("skill:personal-only"),
        entry("skill:personal-only"),
        entry("skill:personal-ephemeral", { mayBeSaved: false }),
      ],
    },
  ];

  const report = await measureIndexRebuildSizeByOrigin(inventories);

  assert.equal(report.scopes.length, 2);
  assert.deepEqual(
    report.scopes.map(
      ({ scope, uniqueSearchEntriesLost, entriesStillSuppliedElsewhere }) => ({
        scope,
        uniqueSearchEntriesLost,
        entriesStillSuppliedElsewhere,
      }),
    ),
    [
      {
        scope: "public",
        uniqueSearchEntriesLost: 5_000,
        entriesStillSuppliedElsewhere: 1,
      },
      {
        scope: "personal",
        uniqueSearchEntriesLost: 4_999,
        entriesStillSuppliedElsewhere: 1,
      },
    ],
  );
  assert.ok(report.fullBytes > 0);
  assert.ok(report.scopes.every((item) => item.bytesWithoutScope > 0));
  assert.equal(
    report.scopes.find(({ scope }) => scope === "public")
      .bytesWithoutScopeDifference,
    report.fullBytes -
      report.scopes.find(({ scope }) => scope === "public").bytesWithoutScope,
  );
  assert.equal(
    report.scopes.find(({ scope }) => scope === "personal")
      .bytesWithoutScopeDifference,
    report.fullBytes -
      report.scopes.find(({ scope }) => scope === "personal").bytesWithoutScope,
  );
});

test("returns zero full bytes for an empty set of persisted records", async () => {
  const report = await measureIndexRebuildSizeByOrigin([
    {
      scope: "memory-only",
      entries: [entry("skill:private", { mayBeSaved: false })],
    },
  ]);
  assert.equal(
    report.fullBytes,
    Buffer.byteLength('{"version":1,"records":[]}', "utf8"),
  );
  assert.deepEqual(report.scopes[0], {
    scope: "memory-only",
    bytesWithoutScope: report.fullBytes,
    bytesWithoutScopeDifference: 0,
    uniqueSearchEntriesLost: 0,
    entriesStillSuppliedElsewhere: 0,
  });
});
