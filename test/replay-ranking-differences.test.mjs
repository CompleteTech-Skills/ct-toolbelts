import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayCombinedTrace } from "../packages/core/src/connector-replay-combined-trace.ts";
import { compareReplayRankingDifferences } from "../packages/core/src/replay-ranking-differences.ts";

const listing = (name, source = "catalog", options = {}) => ({
  source,
  name,
  listingUrl: `https://items.example.test/${name.toLowerCase()}`,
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

test("detects swapped neighbors across the top-five cutoff as a pure reorder while combined trace stays order-insensitive", () => {
  const first = [
    success([
      listing("One"),
      listing("Two"),
      listing("Three"),
      listing("Four"),
      listing("Five", "catalog", { description: "secret-desc-five" }),
      listing("Six", "catalog", { description: "secret-desc-six" }),
    ]),
  ];
  const second = [
    success([
      listing("One"),
      listing("Two"),
      listing("Three"),
      listing("Four"),
      listing("Six", "catalog", { description: "different-desc-six" }),
      listing("Five", "catalog", { description: "different-desc-five" }),
    ]),
  ];

  // Existing order-insensitive contract remains intact.
  assert.deepEqual(compareConnectorReplayCombinedTrace(first, second), {
    equal: true,
  });

  const ranking = compareReplayRankingDifferences(first, second);
  assert.deepEqual(ranking, {
    equal: false,
    comparablePages: 1,
    skippedPages: 0,
    difference: {
      kind: "reorder",
      page: 1,
      position: 5,
      first: {
        source: "catalog",
        name: "Five",
        listingUrl: "https://items.example.test/five",
      },
      second: {
        source: "catalog",
        name: "Six",
        listingUrl: "https://items.example.test/six",
      },
      firstPosition: 6,
      secondPosition: 6,
    },
  });

  const serialized = JSON.stringify(ranking);
  assert.equal(serialized.includes("description"), false);
  assert.equal(serialized.includes("secret-desc"), false);
  assert.equal(serialized.includes("different-desc"), false);
});

test("preserves repeated occurrences of the same source and listing URL", () => {
  const reordered = compareReplayRankingDifferences(
    [success([listing("Alpha"), listing("Alpha"), listing("Beta")])],
    [success([listing("Alpha"), listing("Beta"), listing("Alpha")])],
  );
  assert.deepEqual(reordered, {
    equal: false,
    comparablePages: 1,
    skippedPages: 0,
    difference: {
      kind: "reorder",
      page: 1,
      position: 2,
      first: {
        source: "catalog",
        name: "Alpha",
        listingUrl: "https://items.example.test/alpha",
      },
      second: {
        source: "catalog",
        name: "Beta",
        listingUrl: "https://items.example.test/beta",
      },
      firstPosition: 3,
      secondPosition: 3,
    },
  });

  const membership = compareReplayRankingDifferences(
    [success([listing("Alpha"), listing("Alpha"), listing("Beta")])],
    [success([listing("Alpha"), listing("Beta"), listing("Beta")])],
  );
  assert.deepEqual(membership, {
    equal: false,
    comparablePages: 1,
    skippedPages: 0,
    difference: {
      kind: "membership",
      page: 1,
      position: 2,
      first: {
        source: "catalog",
        name: "Alpha",
        listingUrl: "https://items.example.test/alpha",
      },
      second: {
        source: "catalog",
        name: "Beta",
        listingUrl: "https://items.example.test/beta",
      },
      firstPosition: 3,
      secondPosition: null,
    },
  });
});

test("distinguishes identical names from different sources", () => {
  const sharedUrl = "https://shared.example.test/item";
  const fromAlpha = listing("SameName", "alpha", {
    listingUrl: sharedUrl,
    description: "alpha description",
  });
  const fromBeta = listing("SameName", "beta", {
    listingUrl: sharedUrl,
    description: "beta description",
  });

  const result = compareReplayRankingDifferences(
    [success([fromAlpha, fromBeta])],
    [success([fromBeta, fromAlpha])],
  );

  assert.deepEqual(result, {
    equal: false,
    comparablePages: 1,
    skippedPages: 0,
    difference: {
      kind: "reorder",
      page: 1,
      position: 1,
      first: {
        source: "alpha",
        name: "SameName",
        listingUrl: sharedUrl,
      },
      second: {
        source: "beta",
        name: "SameName",
        listingUrl: sharedUrl,
      },
      firstPosition: 2,
      secondPosition: 2,
    },
  });
});

test("reports membership change when page lengths differ after a shared prefix", () => {
  const result = compareReplayRankingDifferences(
    [success([listing("Alpha"), listing("Beta")])],
    [success([listing("Alpha"), listing("Beta"), listing("Gamma")])],
  );

  assert.deepEqual(result, {
    equal: false,
    comparablePages: 1,
    skippedPages: 0,
    difference: {
      kind: "membership",
      page: 1,
      position: 3,
      first: null,
      second: {
        source: "catalog",
        name: "Gamma",
        listingUrl: "https://items.example.test/gamma",
      },
      firstPosition: null,
      secondPosition: null,
    },
  });
});

test("reports extra successful pages after the shared trace prefix", () => {
  assert.deepEqual(
    compareReplayRankingDifferences([success([listing("A")])], []),
    {
      equal: false,
      comparablePages: 0,
      skippedPages: 0,
      difference: {
        kind: "membership",
        page: 1,
        position: 1,
        first: {
          source: "catalog",
          name: "A",
          listingUrl: "https://items.example.test/a",
        },
        second: null,
        firstPosition: null,
        secondPosition: null,
      },
    },
  );

  assert.deepEqual(
    compareReplayRankingDifferences(
      [success([listing("A")])],
      [success([listing("A")]), success([listing("B")])],
    ),
    {
      equal: false,
      comparablePages: 1,
      skippedPages: 0,
      difference: {
        kind: "membership",
        page: 2,
        position: 1,
        first: null,
        second: {
          source: "catalog",
          name: "B",
          listingUrl: "https://items.example.test/b",
        },
        firstPosition: null,
        secondPosition: null,
      },
    },
  );

  assert.deepEqual(
    compareReplayRankingDifferences(
      [success([listing("A")]), failure(), success([listing("B")])],
      [success([listing("A")])],
    ),
    {
      equal: false,
      comparablePages: 1,
      skippedPages: 0,
      difference: {
        kind: "membership",
        page: 3,
        position: 1,
        first: {
          source: "catalog",
          name: "B",
          listingUrl: "https://items.example.test/b",
        },
        second: null,
        firstPosition: null,
        secondPosition: null,
      },
    },
  );
});

test("skips failed requests and compares empty and later successful pages", () => {
  const first = [
    success([]),
    failure("offline"),
    success([listing("Keep")]),
    failure("limit-reached"),
    success([listing("First"), listing("Second")]),
  ];
  const second = [
    success([]),
    success([listing("Unpaired")]),
    success([listing("Keep")]),
    failure("bad-response"),
    success([listing("Second"), listing("First")]),
  ];

  assert.deepEqual(compareReplayRankingDifferences(first, second), {
    equal: false,
    comparablePages: 3,
    skippedPages: 2,
    difference: {
      kind: "reorder",
      page: 5,
      position: 1,
      first: {
        source: "catalog",
        name: "First",
        listingUrl: "https://items.example.test/first",
      },
      second: {
        source: "catalog",
        name: "Second",
        listingUrl: "https://items.example.test/second",
      },
      firstPosition: 2,
      secondPosition: 2,
    },
  });
});

test("reports equal when all corresponding successful pages match in order including empty traces", () => {
  assert.deepEqual(compareReplayRankingDifferences([], []), {
    equal: true,
    comparablePages: 0,
    skippedPages: 0,
  });

  assert.deepEqual(
    compareReplayRankingDifferences(
      [success([]), failure("offline"), success([listing("Alpha")])],
      [success([]), failure("offline"), success([listing("Alpha")])],
    ),
    {
      equal: true,
      comparablePages: 2,
      skippedPages: 1,
    },
  );
});

test("ignores description-only changes when ranking order is unchanged", () => {
  const result = compareReplayRankingDifferences(
    [success([listing("Alpha", "catalog", { description: "old text" })])],
    [success([listing("Alpha", "catalog", { description: "new text" })])],
  );

  assert.deepEqual(result, {
    equal: true,
    comparablePages: 1,
    skippedPages: 0,
  });
});

test("rejects malformed traces or invalid listing entries", () => {
  assert.throws(() => compareReplayRankingDifferences(null, []), TypeError);
  assert.throws(
    () =>
      compareReplayRankingDifferences(
        [
          {
            ok: true,
            results: [{ name: "missing-source" }],
            more: false,
            dropped: 0,
          },
        ],
        [success([])],
      ),
    TypeError,
  );
});
