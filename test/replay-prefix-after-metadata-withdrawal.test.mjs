import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayCombinedTrace } from "../packages/core/src/connector-replay-combined-trace.ts";
import { compareReplayPageSizeFailureCut } from "../packages/core/src/replay-page-size-failure-cut.ts";

const endpoint = "https://catalog.example.test/search";
const requestUrl = (limit, page) => {
  const url = new URL(endpoint);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("page", String(page));
  return url.href;
};

const listing = (name, listingUrl, options = {}) => ({
  source: options.source ?? "synthetic-catalog",
  name,
  listingUrl,
  ...(options.tags === undefined ? {} : { tags: options.tags }),
  ...(options.categories === undefined
    ? {}
    : { categories: options.categories }),
  ...(options.sourceVersion === undefined
    ? {}
    : { sourceVersion: options.sourceVersion }),
  scores: options.scores ?? [{ label: "match", value: 1 }],
});

const okExchange = (limit, page, items, more) => ({
  request: { method: "GET", url: requestUrl(limit, page), auth: "none" },
  response: { status: 200, body: { items, more, dropped: 0 } },
});

const offlineExchange = (limit, page) => ({
  request: { method: "GET", url: requestUrl(limit, page), auth: "none" },
  response: { status: 503, body: { error: "offline" }, headers: {} },
});

const recording = (fixtureSet, exchanges) => ({ fixtureSet, exchanges });

function factory(fetch) {
  return {
    async search({ limit, page }) {
      const response = await fetch(requestUrl(limit, page), {
        method: "GET",
        headers: {},
        redirect: "error",
      });
      if (response.status >= 500) {
        return {
          ok: false,
          kind: "offline",
          message: "Source unavailable.",
        };
      }
      if (response.status !== 200) {
        return {
          ok: false,
          kind: "bad-response",
          message: "Unexpected status.",
        };
      }
      const body = JSON.parse(await response.text());
      return {
        ok: true,
        results: body.items,
        more: body.more,
        dropped: body.dropped ?? 0,
      };
    },
  };
}

const compare = (first, second, firstLimit, secondLimit) =>
  compareReplayPageSizeFailureCut({
    factory,
    firstRecording: first,
    secondRecording: second,
    input: { text: "metadata withdrawal" },
    firstLimit,
    secondLimit,
  });

const repeatedName = "Alpha Guide";
const repeatedUrl = "https://items.example.test/alpha-guide";
const otherName = "Beta Check";
const otherUrl = "https://items.example.test/beta-check";

const metadataCases = [
  {
    field: "tags",
    metadata: { tags: ["lint", "audit"] },
  },
  {
    field: "categories",
    metadata: { categories: ["testing"] },
  },
  {
    field: "sourceVersion",
    metadata: { sourceVersion: "2.1.0" },
  },
];

test("uneven successful pages with repeated names and addresses align on prefix before one-sided offline cutoff", async () => {
  const sharedA = listing(repeatedName, repeatedUrl);
  const sharedB = listing(repeatedName, repeatedUrl, {
    tags: ["lint"],
    categories: ["testing"],
    sourceVersion: "1.0.0",
  });
  const sharedC = listing(otherName, otherUrl);
  const extraD = listing(repeatedName, repeatedUrl);
  const extraE = listing(repeatedName, repeatedUrl, {
    tags: ["docs"],
    sourceVersion: "1.1.0",
  });
  const extraF = listing(otherName, otherUrl);

  const failingFirst = recording("fixture-withdrawal-baseline", [
    okExchange(3, 1, [sharedA, sharedB], true),
    okExchange(3, 2, [], true),
    okExchange(3, 3, [sharedC], true),
    offlineExchange(3, 4),
  ]);
  const completedSecond = recording("fixture-withdrawal-baseline", [
    okExchange(2, 1, [sharedA], true),
    okExchange(2, 2, [sharedB, sharedC, extraD], true),
    okExchange(2, 3, [extraE, extraF], false),
  ]);

  const result = await compare(failingFirst, completedSecond, 3, 2);

  assert.equal(result.status, "prefix-match");
  assert.equal(result.bothCompleted, false);
  assert.equal(result.hasFailure, true);
  assert.equal(result.prefixMatches, true);
  assert.equal(result.orderOrAssociationMismatch, false);
  assert.equal(result.commonPrefixCount, 3);
  assert.equal(result.difference, null);
  assert.deepEqual(result.commonPrefix, [
    {
      index: 1,
      source: "synthetic-catalog",
      name: repeatedName,
      listingUrl: repeatedUrl,
      first: { page: 1, row: 1 },
      second: { page: 1, row: 1 },
    },
    {
      index: 2,
      source: "synthetic-catalog",
      name: repeatedName,
      listingUrl: repeatedUrl,
      first: { page: 1, row: 2 },
      second: { page: 2, row: 1 },
    },
    {
      index: 3,
      source: "synthetic-catalog",
      name: otherName,
      listingUrl: otherUrl,
      first: { page: 3, row: 1 },
      second: { page: 2, row: 2 },
    },
  ]);

  assert.deepEqual(result.firstExtra, []);
  assert.deepEqual(
    result.secondExtra.map((entry) => ({
      index: entry.index,
      location: entry.location,
      listingUrl: entry.listing.listingUrl,
    })),
    [
      { index: 4, location: { page: 2, row: 3 }, listingUrl: repeatedUrl },
      { index: 5, location: { page: 3, row: 1 }, listingUrl: repeatedUrl },
      { index: 6, location: { page: 3, row: 2 }, listingUrl: otherUrl },
    ],
  );
  assert.deepEqual(result.first.terminal, {
    kind: "failure",
    page: 4,
    failureKind: "offline",
    message: "Source unavailable.",
  });
  assert.deepEqual(result.second.terminal, { kind: "completed" });
  assert.deepEqual(result.first.remainingExchangePositions, []);
  assert.deepEqual(result.second.remainingExchangePositions, []);
  assert.deepEqual(
    result.combinedTrace,
    compareConnectorReplayCombinedTrace(
      result.first.trace,
      result.second.trace,
    ),
  );
  assert.deepEqual(result.combinedTrace, {
    equal: false,
    difference: { request: 1, fields: ["listings"] },
  });
});

test("detects earliest changed occurrence when tag, category, or sourceVersion moves before the offline cutoff", async () => {
  for (const { field, metadata } of metadataCases) {
    const plain = listing(repeatedName, repeatedUrl);
    const withMetadata = listing(repeatedName, repeatedUrl, metadata);

    // Side 1 fails offline after delivering 3 occurrences; metadata moved from occurrence 2 to occurrence 3.
    const failingFirst = recording(`fixture-before-cutoff-${field}`, [
      okExchange(3, 1, [plain, plain], true),
      okExchange(3, 2, [], true),
      okExchange(3, 3, [withMetadata], true),
      offlineExchange(3, 4),
    ]);
    // Side 2 completes with 6 occurrences; occurrence 2 keeps the optional metadata.
    const completedSecond = recording(`fixture-before-cutoff-${field}`, [
      okExchange(2, 1, [plain], true),
      okExchange(2, 2, [withMetadata, plain, plain], true),
      okExchange(2, 3, [plain, listing(otherName, otherUrl)], false),
    ]);

    const result = await compare(failingFirst, completedSecond, 3, 2);

    assert.equal(result.status, "diverged", field);
    assert.equal(result.bothCompleted, false, field);
    assert.equal(result.hasFailure, true, field);
    assert.equal(result.prefixMatches, false, field);
    assert.equal(result.orderOrAssociationMismatch, true, field);
    assert.equal(result.commonPrefixCount, 1, field);
    assert.deepEqual(
      result.commonPrefix,
      [
        {
          index: 1,
          source: "synthetic-catalog",
          name: repeatedName,
          listingUrl: repeatedUrl,
          first: { page: 1, row: 1 },
          second: { page: 1, row: 1 },
        },
      ],
      field,
    );
    assert.deepEqual(
      result.difference,
      {
        index: 2,
        field,
        first: { page: 1, row: 2 },
        second: { page: 2, row: 1 },
      },
      field,
    );
    assert.deepEqual(result.firstExtra, [], field);
    assert.deepEqual(result.secondExtra, [], field);
    assert.deepEqual(
      result.first.terminal,
      {
        kind: "failure",
        page: 4,
        failureKind: "offline",
        message: "Source unavailable.",
      },
      field,
    );
    assert.deepEqual(result.second.terminal, { kind: "completed" }, field);
    assert.deepEqual(
      result.combinedTrace,
      compareConnectorReplayCombinedTrace(
        result.first.trace,
        result.second.trace,
      ),
      field,
    );
    assert.deepEqual(
      result.combinedTrace,
      {
        equal: false,
        difference: { request: 1, fields: ["listings"] },
      },
      field,
    );

    // Reverse side order to verify the offline cutoff is handled symmetrically on the second side.
    const reversed = await compare(completedSecond, failingFirst, 2, 3);
    assert.equal(reversed.status, "diverged", `${field} reversed`);
    assert.deepEqual(
      reversed.difference,
      {
        index: 2,
        field,
        first: { page: 2, row: 1 },
        second: { page: 1, row: 2 },
      },
      `${field} reversed`,
    );
    assert.deepEqual(
      reversed.first.terminal,
      { kind: "completed" },
      `${field} reversed`,
    );
    assert.deepEqual(
      reversed.second.terminal,
      {
        kind: "failure",
        page: 4,
        failureKind: "offline",
        message: "Source unavailable.",
      },
      `${field} reversed`,
    );
  }
});

test("keeps prefix-match and missing post-cutoff evidence when optional metadata moves after the offline cutoff", async () => {
  for (const { field, metadata } of metadataCases) {
    const plain = listing(repeatedName, repeatedUrl);
    const withMetadata = listing(repeatedName, repeatedUrl, metadata);
    const tail = listing(otherName, otherUrl);

    // Side 1 fails offline after 3 matching occurrences; cannot observe post-cutoff occurrences 4 and 5.
    const failingFirst = recording(`fixture-after-cutoff-${field}`, [
      okExchange(3, 1, [plain, plain], true),
      okExchange(3, 2, [plain], true),
      offlineExchange(3, 3),
    ]);
    // Side 2 completes with metadata moved from occurrence 4 to occurrence 5 (both beyond the cutoff).
    const completedSecond = recording(`fixture-after-cutoff-${field}`, [
      okExchange(2, 1, [plain], true),
      okExchange(2, 2, [plain, plain, plain], true),
      okExchange(2, 3, [withMetadata, tail], false),
    ]);

    const result = await compare(failingFirst, completedSecond, 3, 2);

    assert.equal(result.status, "prefix-match", field);
    assert.equal(result.bothCompleted, false, field);
    assert.equal(result.hasFailure, true, field);
    assert.equal(result.prefixMatches, true, field);
    assert.equal(result.orderOrAssociationMismatch, false, field);
    assert.equal(result.commonPrefixCount, 3, field);
    assert.equal(result.difference, null, field);
    assert.deepEqual(
      result.commonPrefix,
      [
        {
          index: 1,
          source: "synthetic-catalog",
          name: repeatedName,
          listingUrl: repeatedUrl,
          first: { page: 1, row: 1 },
          second: { page: 1, row: 1 },
        },
        {
          index: 2,
          source: "synthetic-catalog",
          name: repeatedName,
          listingUrl: repeatedUrl,
          first: { page: 1, row: 2 },
          second: { page: 2, row: 1 },
        },
        {
          index: 3,
          source: "synthetic-catalog",
          name: repeatedName,
          listingUrl: repeatedUrl,
          first: { page: 2, row: 1 },
          second: { page: 2, row: 2 },
        },
      ],
      field,
    );
    assert.deepEqual(result.firstExtra, [], field);
    assert.deepEqual(
      result.secondExtra.map((entry) => ({
        index: entry.index,
        location: entry.location,
        hasField: Object.hasOwn(entry.listing, field),
      })),
      [
        { index: 4, location: { page: 2, row: 3 }, hasField: false },
        { index: 5, location: { page: 3, row: 1 }, hasField: true },
        { index: 6, location: { page: 3, row: 2 }, hasField: false },
      ],
      field,
    );
    assert.deepEqual(
      result.first.terminal,
      {
        kind: "failure",
        page: 3,
        failureKind: "offline",
        message: "Source unavailable.",
      },
      field,
    );
    assert.deepEqual(result.second.terminal, { kind: "completed" }, field);
    assert.deepEqual(
      result.combinedTrace,
      compareConnectorReplayCombinedTrace(
        result.first.trace,
        result.second.trace,
      ),
      field,
    );
    assert.deepEqual(
      result.combinedTrace,
      {
        equal: false,
        difference: { request: 1, fields: ["listings"] },
      },
      field,
    );
  }
});

test("combined trace misses metadata withdrawal on an equal-count page while failure cut locates the exact row", async () => {
  const plain = listing(repeatedName, repeatedUrl);
  const withVersion = listing(repeatedName, repeatedUrl, {
    sourceVersion: "3.0.0",
  });
  const tail = listing(otherName, otherUrl);

  // Request 1 delivers the same [source, listingUrl] count on both sides, but sourceVersion disappears on row 1.
  const failingFirst = recording("fixture-combined-trace-contrast", [
    okExchange(2, 1, [plain, withVersion], true),
    okExchange(2, 2, [plain], true),
    offlineExchange(2, 3),
  ]);
  const completedSecond = recording("fixture-combined-trace-contrast", [
    okExchange(3, 1, [withVersion, plain], true),
    okExchange(3, 2, [plain, tail], false),
  ]);

  const result = await compare(failingFirst, completedSecond, 2, 3);

  assert.equal(result.status, "diverged");
  assert.equal(result.commonPrefixCount, 0);
  assert.deepEqual(result.difference, {
    index: 1,
    field: "sourceVersion",
    first: { page: 1, row: 1 },
    second: { page: 1, row: 1 },
  });
  assert.deepEqual(result.first.terminal, {
    kind: "failure",
    page: 3,
    failureKind: "offline",
    message: "Source unavailable.",
  });
  assert.deepEqual(result.second.terminal, { kind: "completed" });
  // Combined trace ignores sourceVersion on request 1 and only reports request 2's count and more-flag mismatch.
  assert.deepEqual(
    result.combinedTrace,
    compareConnectorReplayCombinedTrace(
      result.first.trace,
      result.second.trace,
    ),
  );
  assert.deepEqual(result.combinedTrace, {
    equal: false,
    difference: { request: 2, fields: ["listings", "more"] },
  });
});
