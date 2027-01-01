import assert from "node:assert/strict";
import test from "node:test";
import { formatBeltMatchExplanation } from "../packages/core/src/belt-match-explanation.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";

function match(source, id, name, matched, missing = []) {
  return {
    candidate: {
      source,
      entry: { id, name },
    },
    covers: missing.length === 0,
    matched,
    missing,
  };
}

function discovery({
  matches = [],
  next = "offer-belt",
  unreadable = [],
  publicData,
}) {
  return {
    matches,
    next,
    message: "search message is intentionally not used",
    publicUnavailable: publicData.status === "unavailable",
    publicData,
    unreadable,
    localPages: 1,
  };
}

test("explains full and partial matches in result order with distinct origins", () => {
  const result = formatBeltMatchExplanation(
    discovery({
      matches: [
        match("saved", "belt:saved", "Billing Desk", [
          "audit invoices",
          "export reports",
        ]),
        match(
          "imported",
          "belt:imported",
          "Billing Desk",
          ["audit invoices"],
          ["export reports"],
        ),
      ],
      publicData: {
        status: "saved",
        fetchedAt: "2026-12-30T10:00:00.000Z",
        skipped: 0,
        entryCount: 2,
      },
    }),
  );

  assert.deepEqual(result.offers, [
    'Saved belt "Billing Desk" covers the job; matched: audit invoices, export reports.',
    'Imported belt "Billing Desk" is a partial match; matched: audit invoices; missing: export reports.',
  ]);
  assert.equal(
    result.availabilityNote,
    "Public belt data: saved (last fetched 2026-12-30T10:00:00.000Z); unreadable personal belt records: 0.",
  );
});

test("shows an ordinary public starter belt when the personal library is empty", () => {
  return discoverBelts({
    needs: ["scaffold a project"],
    library: {
      async list() {
        return { entries: [], unreadable: [] };
      },
    },
    publicIndex: {
      async get() {
        return {
          from: "download",
          fetchedAt: "2026-12-30T12:00:00.000Z",
          skipped: 0,
          entries: [
            {
              id: "belt:starter",
              name: "Starter",
              kind: { value: "belt", origin: "stated" },
              tasks: {
                value: [{ verb: "scaffold", object: "a project" }],
                origin: "stated",
              },
              sources: {
                value: ["https://example.test/starter"],
                origin: "stated",
              },
              private: false,
              mayBeSaved: true,
            },
          ],
        };
      },
    },
  }).then((found) => {
    const result = formatBeltMatchExplanation(found);

    assert.deepEqual(result.offers, [
      'Public belt "Starter" covers the job; matched: scaffold a project.',
    ]);
    assert.match(result.availabilityNote, /download/);
  });
});

test("reports stale public data and unreadable personal records separately", () => {
  const result = formatBeltMatchExplanation(
    discovery({
      matches: [match("saved", "belt:local", "Local", ["review invoices"])],
      unreadable: [
        { kind: "library", name: "/private/path/one" },
        { kind: "record", name: "broken", reason: "bad record" },
      ],
      publicData: {
        status: "stale",
        fetchedAt: "2026-12-29T12:00:00.000Z",
        skipped: 1,
        entryCount: 4,
      },
    }),
  );

  assert.match(result.availabilityNote, /stale/);
  assert.match(result.availabilityNote, /unreadable personal belt records: 2/);
  assert.doesNotMatch(result.availabilityNote, /private|path\/one/);
});

test("identifies single items as the next step during a complete outage", () => {
  const result = formatBeltMatchExplanation(
    discovery({
      matches: [],
      next: "single-items",
      unreadable: [{ kind: "library", name: "/private/library" }],
      publicData: { status: "unavailable", reason: "failed at /private/cache" },
    }),
  );

  assert.deepEqual(result.offers, [
    "No matching belts; continue with single items.",
  ]);
  assert.equal(
    result.availabilityNote,
    "Public belt data: unavailable; unreadable personal belt records: 1.",
  );
  assert.doesNotMatch(result.availabilityNote, /private|cache/);
});
