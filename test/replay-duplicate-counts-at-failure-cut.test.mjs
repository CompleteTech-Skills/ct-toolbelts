import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayListingMultiplicity } from "../packages/core/src/connector-replay-listing-multiplicity.ts";
import { compareReplayPageSizeFailureCut } from "../packages/core/src/replay-page-size-failure-cut.ts";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";

const endpoint = "https://synthetic.example.test/search";
const fixtureSet = "replay-duplicate-counts-at-failure-cut-v1";
const sharedUrl = "https://items.synthetic.example.test/shared-entry";

const requestUrl = (input) => {
  const url = new URL(endpoint);
  url.searchParams.set("q", input.text);
  url.searchParams.set("limit", String(input.limit));
  url.searchParams.set("page", String(input.page));
  return url.href;
};

const makeListing = (name, overrides = {}) => ({
  source: "synthetic.example",
  name,
  listingUrl:
    overrides.listingUrl ??
    `https://items.synthetic.example.test/${name.toLowerCase()}`,
  scores: [{ label: "relevance", value: 4, max: 10 }],
  tags: ["local"],
  sourceVersion: "1.0.0",
  ...overrides,
});

const lead = makeListing("Alpha", {
  provider: "team-a",
  scores: [{ label: "relevance", value: 9, max: 10 }],
});

const repeatedOriginal = makeListing("Shared", {
  listingUrl: sharedUrl,
  provider: "team-shared",
  description: "Original metadata entry",
  sourceVersion: "1.0.0",
  scores: [{ label: "relevance", value: 4, max: 10 }],
  tags: ["local", "original"],
});

const correctedVariant = makeListing("Shared", {
  listingUrl: sharedUrl,
  provider: "team-shared",
  description: "Corrected metadata entry",
  sourceVersion: "1.1.0",
  scores: [{ label: "relevance", value: 8, max: 10 }],
  tags: ["local", "corrected"],
});

const trailingUndelivered = makeListing("Omega", {
  provider: "team-z",
  scores: [{ label: "relevance", value: 2, max: 10 }],
});

const fullSequence = [
  lead,
  repeatedOriginal,
  repeatedOriginal,
  correctedVariant,
  repeatedOriginal,
  trailingUndelivered,
];

const exchange = (text, limit, page, status, body, headers = {}) => ({
  request: {
    method: "GET",
    url: requestUrl({ text, limit, page }),
    auth: "none",
  },
  response: { status, body, headers },
});

const okExchange = (text, limit, page, items, more, extra = {}) =>
  exchange(text, limit, page, 200, { items, more, ...extra });

const recording = (exchanges) => ({ fixtureSet, exchanges });

const okResult = (results, dropped = 0) => ({
  ok: true,
  results,
  more: false,
  dropped,
});

const collectDeliveredRows = (trace) => {
  const rows = [];
  let dropped = 0;
  for (const step of trace) {
    if (step.ok) {
      rows.push(...step.results);
      dropped += step.dropped;
    }
  }
  return { rows, dropped };
};

const terminalToResult = (terminal) => {
  if (terminal.kind === "failure") {
    return {
      ok: false,
      kind: terminal.failureKind,
      message: terminal.message,
      ...(terminal.retryAt === undefined ? {} : { retryAt: terminal.retryAt }),
    };
  }
  throw new Error(`Expected failure terminal, got ${terminal.kind}`);
};

const createConnectorFactory = (nowMs = 1_800_000_000_000) => {
  return (fetch) => ({
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const response = await requestJson(fetch, requestUrl(input), {
        now: () => nowMs,
      });
      if (!response.ok) return response;

      const body = response.body;
      if (
        typeof body === "object" &&
        body !== null &&
        body.localFailure === "not-installed"
      ) {
        return {
          ok: false,
          kind: "not-installed",
          message: "Synthetic connector is not installed.",
        };
      }
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray(body.items) ||
        typeof body.hasMore !== "boolean"
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "Synthetic response shape is invalid.",
        };
      }

      const results = [];
      let dropped = typeof body.dropped === "number" ? body.dropped : 0;
      for (const item of body.items) {
        const normalized = checkListing(item);
        if (normalized) results.push(normalized);
        else dropped += 1;
      }
      return {
        ok: true,
        results,
        more: body.hasMore,
        dropped,
      };
    },
  });
};

const failureCases = [
  {
    kind: "offline",
    makeExchange: (text, limit, page) =>
      exchange(text, limit, page, 503, { error: "offline" }),
    message: "The source could not be reached.",
  },
  {
    kind: "limit-reached",
    makeExchange: (text, limit, page) =>
      exchange(
        text,
        limit,
        page,
        429,
        { error: "rate-limited" },
        { "retry-after": "10" },
      ),
    message: "The source rate limit was reached.",
    retryAt: 1_800_000_010_000,
  },
  {
    kind: "sign-in-needed",
    makeExchange: (text, limit, page) =>
      exchange(text, limit, page, 401, { error: "auth-required" }),
    message: "The source requires sign-in.",
  },
  {
    kind: "bad-response",
    makeExchange: (text, limit, page) =>
      exchange(text, limit, page, 200, { items: "not-an-array" }),
    message: "Synthetic response shape is invalid.",
  },
  {
    kind: "not-installed",
    makeExchange: (text, limit, page) =>
      exchange(text, limit, page, 200, { localFailure: "not-installed" }),
    message: "Synthetic connector is not installed.",
  },
];

test("repeated listings split across failure cuts preserve exact counts and keep corrected URL rows distinct for every failure kind", async () => {
  const query = "split repeat cut";

  for (const failure of failureCases) {
    // limit 2 delivers [lead, repeatedOriginal], then fails on page 2.
    const firstRecording = recording([
      okExchange(query, 2, 1, fullSequence.slice(0, 2), true, {
        hasMore: true,
      }),
      failure.makeExchange(query, 2, 2),
    ]);
    // limit 3 delivers [lead, repeatedOriginal, repeatedOriginal] on page 1,
    // [correctedVariant, repeatedOriginal] on page 2, then fails before trailingUndelivered.
    const secondRecording = recording([
      okExchange(query, 3, 1, fullSequence.slice(0, 3), true, {
        hasMore: true,
      }),
      okExchange(query, 3, 2, fullSequence.slice(3, 5), true, {
        hasMore: true,
      }),
      exchange(query, 3, 3, 503, { error: "tail-outage" }),
    ]);

    const cut = await compareReplayPageSizeFailureCut({
      factory: createConnectorFactory(),
      firstRecording,
      secondRecording,
      input: { text: query },
      firstLimit: 2,
      secondLimit: 3,
    });

    assert.equal(cut.status, "prefix-match", failure.kind);
    assert.equal(cut.bothCompleted, false, failure.kind);
    assert.equal(cut.hasFailure, true, failure.kind);
    assert.equal(cut.prefixMatches, true, failure.kind);
    assert.equal(cut.orderOrAssociationMismatch, false, failure.kind);
    assert.equal(cut.commonPrefixCount, 2, failure.kind);
    assert.equal(cut.difference, null, failure.kind);
    assert.deepEqual(cut.first.remainingExchangePositions, [], failure.kind);
    assert.deepEqual(cut.second.remainingExchangePositions, [], failure.kind);
    assert.deepEqual(
      cut.first.terminal,
      {
        kind: "failure",
        page: 2,
        failureKind: failure.kind,
        message: failure.message,
        ...(failure.retryAt === undefined ? {} : { retryAt: failure.retryAt }),
      },
      failure.kind,
    );
    assert.deepEqual(
      cut.second.terminal,
      {
        kind: "failure",
        page: 3,
        failureKind: "offline",
        message: "The source could not be reached.",
      },
      failure.kind,
    );

    const firstDelivered = collectDeliveredRows(cut.first.trace);
    const secondDelivered = collectDeliveredRows(cut.second.trace);
    const firstPrefixRows = firstDelivered.rows.slice(0, cut.commonPrefixCount);
    const secondPrefixRows = secondDelivered.rows.slice(
      0,
      cut.commonPrefixCount,
    );

    const prefixComparison = compareConnectorReplayListingMultiplicity(
      okResult(firstPrefixRows, firstDelivered.dropped),
      okResult(secondPrefixRows, secondDelivered.dropped),
    );
    assert.equal(prefixComparison.comparable, true, failure.kind);
    assert.equal(prefixComparison.matches, true, failure.kind);
    assert.equal(prefixComparison.multisetMatches, true, failure.kind);
    assert.equal(prefixComparison.orderMatches, true, failure.kind);
    assert.equal(prefixComparison.totals.expectedRows, 2, failure.kind);
    assert.equal(prefixComparison.totals.actualRows, 2, failure.kind);
    const prefixSharedGroup = prefixComparison.groups.find(
      (g) => g.listingUrl === sharedUrl,
    );
    assert.ok(prefixSharedGroup, failure.kind);
    assert.equal(prefixSharedGroup.expectedCount, 1, failure.kind);
    assert.equal(prefixSharedGroup.actualCount, 1, failure.kind);
    assert.equal(prefixSharedGroup.variants.length, 1, failure.kind);

    // First delivered suffix is empty; comparing against expected suffix flags missing repeats and corrected row.
    const firstSuffixRows = cut.firstExtra.map((entry) => entry.listing);
    assert.deepEqual(firstSuffixRows, [], failure.kind);
    const firstSuffixVsExpectedEmpty =
      compareConnectorReplayListingMultiplicity(
        okResult([]),
        okResult(firstSuffixRows),
      );
    assert.equal(firstSuffixVsExpectedEmpty.matches, true, failure.kind);
    assert.equal(firstSuffixVsExpectedEmpty.totals.actualRows, 0, failure.kind);

    const firstSuffixVsRemainder = compareConnectorReplayListingMultiplicity(
      okResult(fullSequence.slice(2)),
      okResult(firstSuffixRows),
    );
    assert.equal(firstSuffixVsRemainder.matches, false, failure.kind);
    assert.equal(firstSuffixVsRemainder.totals.missingCount, 4, failure.kind);
    const firstRemainderShared = firstSuffixVsRemainder.groups.find(
      (g) => g.listingUrl === sharedUrl,
    );
    assert.ok(firstRemainderShared, failure.kind);
    assert.equal(firstRemainderShared.expectedCount, 3, failure.kind);
    assert.equal(firstRemainderShared.actualCount, 0, failure.kind);
    assert.equal(firstRemainderShared.variants.length, 2, failure.kind);

    // Second delivered suffix holds [repeatedOriginal, correctedVariant, repeatedOriginal].
    const secondSuffixRows = cut.secondExtra.map((entry) => entry.listing);
    const secondSuffixComparison = compareConnectorReplayListingMultiplicity(
      okResult([repeatedOriginal, correctedVariant, repeatedOriginal]),
      okResult(secondSuffixRows),
    );
    assert.equal(secondSuffixComparison.comparable, true, failure.kind);
    assert.equal(secondSuffixComparison.matches, true, failure.kind);
    assert.equal(secondSuffixComparison.multisetMatches, true, failure.kind);
    assert.equal(secondSuffixComparison.orderMatches, true, failure.kind);
    assert.equal(secondSuffixComparison.groups.length, 1, failure.kind);
    const suffixGroup = secondSuffixComparison.groups[0];
    assert.equal(suffixGroup.listingUrl, sharedUrl, failure.kind);
    assert.equal(suffixGroup.expectedCount, 3, failure.kind);
    assert.equal(suffixGroup.actualCount, 3, failure.kind);
    assert.equal(suffixGroup.variants.length, 2, failure.kind);
    const originalVariant = suffixGroup.variants.find(
      (v) => v.row.sourceVersion === "1.0.0",
    );
    const updatedVariant = suffixGroup.variants.find(
      (v) => v.row.sourceVersion === "1.1.0",
    );
    assert.ok(originalVariant, failure.kind);
    assert.ok(updatedVariant, failure.kind);
    assert.equal(originalVariant.expectedCount, 2, failure.kind);
    assert.equal(originalVariant.actualCount, 2, failure.kind);
    assert.equal(updatedVariant.expectedCount, 1, failure.kind);
    assert.equal(updatedVariant.actualCount, 1, failure.kind);

    // Undelivered trailing row is never reported as a successful result.
    const secondSuffixVsFullTail = compareConnectorReplayListingMultiplicity(
      okResult(fullSequence.slice(2)),
      okResult(secondSuffixRows),
    );
    assert.equal(secondSuffixVsFullTail.matches, false, failure.kind);
    assert.equal(secondSuffixVsFullTail.missing.length, 1, failure.kind);
    assert.equal(
      secondSuffixVsFullTail.missing[0].row.name,
      trailingUndelivered.name,
      failure.kind,
    );
    assert.equal(secondSuffixVsFullTail.missing[0].count, 1, failure.kind);
    assert.ok(
      !firstDelivered.rows.some((r) => r.name === trailingUndelivered.name),
      failure.kind,
    );
    assert.ok(
      !secondDelivered.rows.some((r) => r.name === trailingUndelivered.name),
      failure.kind,
    );

    // Terminal failure is never comparable to an ok suffix result.
    const failureVsOk = compareConnectorReplayListingMultiplicity(
      okResult(secondSuffixRows),
      terminalToResult(cut.first.terminal),
    );
    assert.equal(failureVsOk.comparable, false, failure.kind);
    assert.equal(failureVsOk.matches, false, failure.kind);
    assert.equal(failureVsOk.actual.outcome, "failure", failure.kind);
    assert.equal(failureVsOk.actual.failureKind, failure.kind, failure.kind);
  }
});

test("boundary cut where corrected row appears only in first suffix distinguishes it from repeated original", async () => {
  const query = "corrected row in first suffix";

  // limit 2 completes page 1 [lead, repeatedOriginal] and page 2 [repeatedOriginal, correctedVariant], then fails.
  const firstRecording = recording([
    okExchange(query, 2, 1, fullSequence.slice(0, 2), true, { hasMore: true }),
    okExchange(query, 2, 2, fullSequence.slice(2, 4), true, { hasMore: true }),
    exchange(query, 2, 3, 429, { error: "limit" }, { "retry-after": "5" }),
  ]);
  // limit 3 completes page 1 [lead, repeatedOriginal, repeatedOriginal], then fails.
  const secondRecording = recording([
    okExchange(query, 3, 1, fullSequence.slice(0, 3), true, { hasMore: true }),
    exchange(query, 3, 2, 503, { error: "offline" }),
  ]);

  const cut = await compareReplayPageSizeFailureCut({
    factory: createConnectorFactory(),
    firstRecording,
    secondRecording,
    input: { text: query },
    firstLimit: 2,
    secondLimit: 3,
  });

  assert.equal(cut.status, "prefix-match");
  assert.equal(cut.commonPrefixCount, 3);
  assert.equal(cut.firstExtra.length, 1);
  assert.equal(cut.secondExtra.length, 0);

  const prefixComparison = compareConnectorReplayListingMultiplicity(
    okResult(collectDeliveredRows(cut.first.trace).rows.slice(0, 3)),
    okResult(collectDeliveredRows(cut.second.trace).rows.slice(0, 3)),
  );
  assert.equal(prefixComparison.matches, true);
  assert.equal(prefixComparison.orderMatches, true);
  const prefixShared = prefixComparison.groups.find(
    (g) => g.listingUrl === sharedUrl,
  );
  assert.ok(prefixShared);
  assert.equal(prefixShared.expectedCount, 2);
  assert.equal(prefixShared.actualCount, 2);
  assert.equal(prefixShared.variants.length, 1);

  const firstSuffixVsOriginal = compareConnectorReplayListingMultiplicity(
    okResult([repeatedOriginal]),
    okResult(cut.firstExtra.map((entry) => entry.listing)),
  );
  assert.equal(firstSuffixVsOriginal.comparable, true);
  assert.equal(firstSuffixVsOriginal.matches, false);
  assert.equal(firstSuffixVsOriginal.multisetMatches, false);
  assert.equal(firstSuffixVsOriginal.groups.length, 1);
  assert.equal(firstSuffixVsOriginal.groups[0].variants.length, 2);
  assert.equal(firstSuffixVsOriginal.missing.length, 1);
  assert.equal(firstSuffixVsOriginal.missing[0].row.sourceVersion, "1.0.0");
  assert.equal(firstSuffixVsOriginal.extra.length, 1);
  assert.equal(firstSuffixVsOriginal.extra[0].row.sourceVersion, "1.1.0");

  const secondSuffixComparison = compareConnectorReplayListingMultiplicity(
    okResult([]),
    okResult(cut.secondExtra.map((entry) => entry.listing)),
  );
  assert.equal(secondSuffixComparison.matches, true);
  assert.equal(secondSuffixComparison.totals.actualRows, 0);
});

test("dropped count differences on the shared prefix are reported without losing duplicate counts", async () => {
  const query = "dropped count check";

  const firstRecording = recording([
    okExchange(query, 2, 1, fullSequence.slice(0, 2), true, {
      hasMore: true,
      dropped: 0,
    }),
    exchange(query, 2, 2, 503, { error: "offline" }),
  ]);
  const secondRecording = recording([
    okExchange(query, 3, 1, fullSequence.slice(0, 3), true, {
      hasMore: true,
      dropped: 2,
    }),
    exchange(query, 3, 2, 503, { error: "offline" }),
  ]);

  const cut = await compareReplayPageSizeFailureCut({
    factory: createConnectorFactory(),
    firstRecording,
    secondRecording,
    input: { text: query },
    firstLimit: 2,
    secondLimit: 3,
  });

  assert.equal(cut.status, "prefix-match");
  assert.equal(cut.commonPrefixCount, 2);

  const firstDelivered = collectDeliveredRows(cut.first.trace);
  const secondDelivered = collectDeliveredRows(cut.second.trace);
  const prefixComparison = compareConnectorReplayListingMultiplicity(
    okResult(firstDelivered.rows.slice(0, 2), firstDelivered.dropped),
    okResult(secondDelivered.rows.slice(0, 2), secondDelivered.dropped),
  );
  assert.equal(prefixComparison.comparable, true);
  assert.equal(prefixComparison.multisetMatches, true);
  assert.equal(prefixComparison.orderMatches, true);
  assert.equal(prefixComparison.droppedMatches, false);
  assert.equal(prefixComparison.matches, false);
  assert.deepEqual(prefixComparison.droppedDifference, {
    expected: 0,
    actual: 2,
    delta: 2,
  });
});

test("final successful control completes both page sizes with exact duplicate and variant counts", async () => {
  const query = "complete control";

  const firstRecording = recording([
    okExchange(query, 2, 1, fullSequence.slice(0, 2), true, { hasMore: true }),
    okExchange(query, 2, 2, fullSequence.slice(2, 4), true, { hasMore: true }),
    okExchange(query, 2, 3, fullSequence.slice(4, 6), false, {
      hasMore: false,
    }),
  ]);
  const secondRecording = recording([
    okExchange(query, 3, 1, fullSequence.slice(0, 3), true, { hasMore: true }),
    okExchange(query, 3, 2, fullSequence.slice(3, 6), false, {
      hasMore: false,
    }),
  ]);

  const cut = await compareReplayPageSizeFailureCut({
    factory: createConnectorFactory(),
    firstRecording,
    secondRecording,
    input: { text: query },
    firstLimit: 2,
    secondLimit: 3,
  });

  assert.equal(cut.status, "complete-equal");
  assert.equal(cut.bothCompleted, true);
  assert.equal(cut.hasFailure, false);
  assert.equal(cut.prefixMatches, true);
  assert.equal(cut.orderOrAssociationMismatch, false);
  assert.equal(cut.commonPrefixCount, 6);
  assert.equal(cut.difference, null);
  assert.deepEqual(cut.firstExtra, []);
  assert.deepEqual(cut.secondExtra, []);
  assert.deepEqual(cut.first.terminal, { kind: "completed" });
  assert.deepEqual(cut.second.terminal, { kind: "completed" });
  assert.deepEqual(cut.first.remainingExchangePositions, []);
  assert.deepEqual(cut.second.remainingExchangePositions, []);

  const firstDelivered = collectDeliveredRows(cut.first.trace);
  const secondDelivered = collectDeliveredRows(cut.second.trace);
  const fullComparison = compareConnectorReplayListingMultiplicity(
    okResult(firstDelivered.rows, firstDelivered.dropped),
    okResult(secondDelivered.rows, secondDelivered.dropped),
  );
  assert.equal(fullComparison.comparable, true);
  assert.equal(fullComparison.matches, true);
  assert.equal(fullComparison.multisetMatches, true);
  assert.equal(fullComparison.orderMatches, true);
  assert.equal(fullComparison.droppedMatches, true);
  assert.equal(fullComparison.totals.expectedRows, 6);
  assert.equal(fullComparison.totals.actualRows, 6);

  const sharedGroup = fullComparison.groups.find(
    (g) => g.listingUrl === sharedUrl,
  );
  assert.ok(sharedGroup);
  assert.equal(sharedGroup.expectedCount, 4);
  assert.equal(sharedGroup.actualCount, 4);
  assert.equal(sharedGroup.variants.length, 2);
  const originalVariant = sharedGroup.variants.find(
    (v) => v.row.sourceVersion === "1.0.0",
  );
  const updatedVariant = sharedGroup.variants.find(
    (v) => v.row.sourceVersion === "1.1.0",
  );
  assert.ok(originalVariant);
  assert.ok(updatedVariant);
  assert.equal(originalVariant.expectedCount, 3);
  assert.equal(originalVariant.actualCount, 3);
  assert.equal(updatedVariant.expectedCount, 1);
  assert.equal(updatedVariant.actualCount, 1);

  assert.equal(
    compareConnectorReplayListingMultiplicity(
      okResult([]),
      okResult(cut.firstExtra.map((e) => e.listing)),
    ).matches,
    true,
  );
  assert.equal(
    compareConnectorReplayListingMultiplicity(
      okResult([]),
      okResult(cut.secondExtra.map((e) => e.listing)),
    ).matches,
    true,
  );
});
