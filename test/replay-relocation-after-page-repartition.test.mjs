import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import {
  checkPageAccounting,
  classifyPageOutcome,
} from "../packages/connectors/src/connector-page-accounting-kit.ts";
import { compareConnectorReplayListingRelocation } from "../packages/connectors/src/connector-replay-listing-relocation.ts";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";

const SEARCH_ENDPOINT = "https://catalog.example.test/search";
const SOURCE = "fake-catalog";
const MOVER_URL = "https://items.example.test/mover";
const META_URL = "https://items.example.test/meta";
const SHARED_URL = "https://items.example.test/shared";
const ANCHOR_URL = "https://items.example.test/anchor";

function searchUrl(text, limit, page) {
  const url = new URL(SEARCH_ENDPOINT);
  url.searchParams.set("q", text);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("page", String(page));
  return url.href;
}

function makeListing(name, listingUrl, overrides = {}) {
  return {
    source: SOURCE,
    name,
    listingUrl,
    scores: [{ label: "fit", value: 0.9, max: 1 }],
    ...overrides,
  };
}

function makeExchange(text, limit, page, status, body) {
  return {
    request: {
      method: "GET",
      url: searchUrl(text, limit, page),
      auth: "none",
    },
    response: { status, body },
  };
}

function createFakeConnector(fetchFn) {
  return {
    source: SOURCE,
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const url = searchUrl(input.text, input.limit, input.page);
      const response = await requestJson(fetchFn, url, {
        now: () => 1_800_000_000_000,
      });
      if (!response.ok) return response;
      const body = response.body;
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray(body.items) ||
        typeof body.more !== "boolean" ||
        !Number.isSafeInteger(body.dropped) ||
        body.dropped < 0
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "The source returned an invalid response.",
        };
      }
      const results = [];
      let rejected = 0;
      for (const item of body.items) {
        const checked = checkListing(item);
        if (checked === null) rejected += 1;
        else results.push(checked);
      }
      return {
        ok: true,
        results,
        more: body.more,
        dropped: body.dropped + rejected,
        ...(body.total === undefined ? {} : { total: body.total }),
      };
    },
  };
}

function assembleObservedPages(pages) {
  const firstFailure = pages.find((page) => !page.ok);
  if (firstFailure !== undefined) {
    return firstFailure;
  }
  const results = pages.flatMap((page) => page.results);
  const dropped = pages.reduce((sum, page) => sum + page.dropped, 0);
  const last = pages[pages.length - 1];
  return {
    ok: true,
    results,
    more: last ? last.more : false,
    dropped,
    ...(last?.total === undefined ? {} : { total: last.total }),
  };
}

function buildExpectedPositionsByUrl(pages) {
  const positions = new Map();
  let offset = 0;
  for (const page of pages) {
    for (let i = 0; i < page.length; i += 1) {
      const url = page[i].listingUrl;
      const list = positions.get(url) ?? [];
      list.push(offset + i + 1);
      positions.set(url, list);
    }
    offset += page.length;
  }
  return positions;
}

function buildFixtures({ failMiddlePage = false } = {}) {
  const mover = makeListing("Mover", MOVER_URL);
  const anchor = makeListing("Anchor", ANCHOR_URL);
  const sharedAlpha = makeListing("Shared Alpha", SHARED_URL, {
    path: "skills/shared-alpha",
  });
  const sharedBeta = makeListing("Shared Beta", SHARED_URL, {
    path: "skills/shared-beta",
  });
  const sharedGamma = makeListing("Shared Gamma", SHARED_URL, {
    path: "skills/shared-gamma",
  });
  const metaBefore = makeListing("Meta Item", META_URL, {
    provider: "studio-one",
    tags: ["search"],
  });
  const metaAfter = makeListing("Meta Item", META_URL, {
    tags: ["search", "offline"],
    sourceVersion: "2.0.0",
  });
  const total = { count: 6, exact: true };

  // Sequence A: page boundaries [2, 2, 2]
  const sequenceAPages = [
    [mover, sharedAlpha],
    [metaBefore, sharedBeta],
    [sharedGamma, anchor],
  ];
  const sequenceA = {
    exchanges: [
      makeExchange("atlas", 2, 1, 200, {
        items: sequenceAPages[0],
        more: true,
        dropped: 0,
        total,
      }),
      makeExchange("atlas", 2, 2, 200, {
        items: sequenceAPages[1],
        more: true,
        dropped: 0,
        total,
      }),
      makeExchange("atlas", 2, 3, 200, {
        items: sequenceAPages[2],
        more: false,
        dropped: 0,
        total,
      }),
    ],
  };

  // Sequence B: repartitioned boundaries [1, 3, 2]
  // - Mover shifts from page 1 (pos 1) to page 2 (pos 4)
  // - Meta Item loses provider, changes tags, adds sourceVersion (pos 3 -> 2)
  // - Shared URL appears once per page in both sequences
  const sequenceBPages = [
    [sharedAlpha],
    [metaAfter, sharedBeta, mover],
    [sharedGamma, anchor],
  ];
  const sequenceB = {
    exchanges: [
      makeExchange("atlas", 3, 1, 200, {
        items: sequenceBPages[0],
        more: true,
        dropped: 0,
        total,
      }),
      failMiddlePage
        ? makeExchange("atlas", 3, 2, 503, {})
        : makeExchange("atlas", 3, 2, 200, {
            items: sequenceBPages[1],
            more: true,
            dropped: 0,
            total,
          }),
      makeExchange("atlas", 3, 3, 200, {
        items: sequenceBPages[2],
        more: false,
        dropped: 0,
        total,
      }),
    ],
  };

  return { sequenceA, sequenceAPages, sequenceB, sequenceBPages, total };
}

test("repartitioned replay sequences reconcile relocation positions and ambiguity groups with request ledger and page accounting", async () => {
  const { sequenceA, sequenceAPages, sequenceB, sequenceBPages, total } =
    buildFixtures();

  const runSequence = async (saved, pages, limit) => {
    const ledger = createConnectorReplayRequestLedger(saved);
    const observed = [];
    const baseConnector = createFakeConnector(ledger.fetch);
    const recordingConnector = {
      source: baseConnector.source,
      async search(input) {
        const result = await baseConnector.search(input);
        observed.push(result);
        return result;
      },
    };
    const cases = pages.map((rows, index) => ({
      id: `page-${index + 1}`,
      input: { text: "atlas", limit, page: index + 1 },
      expected: {
        outcome: "listings",
        names: rows.map((row) => row.name),
        dropped: 0,
        more: index < pages.length - 1,
        total,
      },
    }));
    const accounting = await checkPageAccounting(recordingConnector, cases);
    return { ledgerComparison: ledger.compare(), accounting, observed };
  };

  const runA = await runSequence(sequenceA, sequenceAPages, 2);
  const runB = await runSequence(sequenceB, sequenceBPages, 3);

  assert.deepEqual(runA.ledgerComparison, { equal: true });
  assert.deepEqual(runB.ledgerComparison, { equal: true });

  assert.equal(runA.accounting.ok, true);
  assert.equal(runA.accounting.passed, 3);
  assert.equal(runA.accounting.failed, 0);
  assert.deepEqual(
    runA.accounting.cases.map((entry) => entry.outcome),
    ["listings", "listings", "listings"],
  );

  assert.equal(runB.accounting.ok, true);
  assert.equal(runB.accounting.passed, 3);
  assert.equal(runB.accounting.failed, 0);
  assert.deepEqual(
    runB.accounting.cases.map((entry) => entry.outcome),
    ["listings", "listings", "listings"],
  );

  // Repeated listing URL appears once on every observed page in both sequences.
  for (const run of [runA, runB]) {
    assert.equal(run.observed.length, 3);
    for (const page of run.observed) {
      assert.equal(page.ok, true);
      const sharedOnPage = page.results.filter(
        (item) => item.listingUrl === SHARED_URL,
      );
      assert.equal(sharedOnPage.length, 1);
    }
  }

  const assembledA = assembleObservedPages(runA.observed);
  const assembledB = assembleObservedPages(runB.observed);
  assert.equal(assembledA.ok, true);
  assert.equal(assembledB.ok, true);

  const relocation = compareConnectorReplayListingRelocation(
    assembledA,
    assembledB,
  );
  assert.deepEqual(relocation, {
    comparable: true,
    exactOrder: false,
    reordered: true,
    matched: [
      {
        source: SOURCE,
        listingUrl: MOVER_URL,
        previousPosition: 1,
        nextPosition: 4,
        moved: true,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
      {
        source: SOURCE,
        listingUrl: META_URL,
        previousPosition: 3,
        nextPosition: 2,
        moved: true,
        changedFields: ["provider", "sourceVersion", "tags"],
        lostFields: ["provider"],
        addedFields: ["sourceVersion"],
      },
      {
        source: SOURCE,
        listingUrl: ANCHOR_URL,
        previousPosition: 6,
        nextPosition: 6,
        moved: false,
        changedFields: [],
        lostFields: [],
        addedFields: [],
      },
    ],
    arrivals: [],
    departures: [],
    ambiguous: [
      {
        source: SOURCE,
        listingUrl: SHARED_URL,
        previousPositions: [2, 4, 5],
        nextPositions: [1, 3, 5],
      },
    ],
    pageMetadataChanged: [],
  });

  // Reconcile reported positions and ambiguity groups against observed page order.
  const positionsA = buildExpectedPositionsByUrl(
    runA.observed.map((page) => page.results),
  );
  const positionsB = buildExpectedPositionsByUrl(
    runB.observed.map((page) => page.results),
  );
  for (const entry of relocation.matched) {
    assert.deepEqual(positionsA.get(entry.listingUrl), [
      entry.previousPosition,
    ]);
    assert.deepEqual(positionsB.get(entry.listingUrl), [entry.nextPosition]);
  }
  for (const group of relocation.ambiguous) {
    assert.deepEqual(positionsA.get(group.listingUrl), group.previousPositions);
    assert.deepEqual(positionsB.get(group.listingUrl), group.nextPositions);
  }
});

test("failing the middle page prevents reporting incomplete replay evidence as a successful empty replacement", async () => {
  const { sequenceA, sequenceAPages, sequenceB, sequenceBPages, total } =
    buildFixtures({ failMiddlePage: true });

  const ledgerA = createConnectorReplayRequestLedger(sequenceA);
  const connectorA = createFakeConnector(ledgerA.fetch);
  const observedA = [];
  for (let i = 0; i < sequenceAPages.length; i += 1) {
    observedA.push(
      await connectorA.search({ text: "atlas", limit: 2, page: i + 1 }),
    );
  }
  assert.deepEqual(ledgerA.compare(), { equal: true });

  const ledgerB = createConnectorReplayRequestLedger(sequenceB);
  const baseConnectorB = createFakeConnector(ledgerB.fetch);
  const observedB = [];
  const recordingConnectorB = {
    source: baseConnectorB.source,
    async search(input) {
      const result = await baseConnectorB.search(input);
      observedB.push(result);
      return result;
    },
  };

  // Expecting the failed middle page to look like a successful empty replacement must fail.
  const emptyReplacementCases = [
    {
      id: "page-1",
      input: { text: "atlas", limit: 3, page: 1 },
      expected: {
        outcome: "listings",
        names: sequenceBPages[0].map((row) => row.name),
        dropped: 0,
        more: true,
        total,
      },
    },
    {
      id: "page-2",
      input: { text: "atlas", limit: 3, page: 2 },
      expected: {
        outcome: "empty",
        names: [],
        dropped: 0,
        more: true,
        total,
      },
    },
    {
      id: "page-3",
      input: { text: "atlas", limit: 3, page: 3 },
      expected: {
        outcome: "listings",
        names: sequenceBPages[2].map((row) => row.name),
        dropped: 0,
        more: false,
        total,
      },
    },
  ];
  const wrongAccounting = await checkPageAccounting(
    recordingConnectorB,
    emptyReplacementCases,
  );
  assert.deepEqual(ledgerB.compare(), { equal: true });
  assert.equal(wrongAccounting.ok, false);
  assert.equal(wrongAccounting.passed, 2);
  assert.equal(wrongAccounting.failed, 1);
  assert.deepEqual(
    wrongAccounting.cases.map((entry) => entry.outcome),
    ["listings", "failure", "listings"],
  );
  assert.deepEqual(
    wrongAccounting.differences.map((diff) => [
      diff.caseId,
      diff.field,
      diff.expected,
      diff.actual,
    ]),
    [
      ["page-2", "outcome", "empty", "failure"],
      ["page-2", "ok", true, false],
    ],
  );

  // Page 2 classifies as failure, never empty.
  assert.equal(classifyPageOutcome(observedB[0]), "listings");
  assert.equal(classifyPageOutcome(observedB[1]), "failure");
  assert.equal(classifyPageOutcome(observedB[2]), "listings");
  assert.equal(observedB[1].ok, false);
  assert.equal(observedB[1].kind, "offline");

  // Direct page-level and assembled relocation comparisons refuse failed evidence.
  const assembledA = assembleObservedPages(observedA);
  const assembledB = assembleObservedPages(observedB);
  assert.equal(assembledA.ok, true);
  assert.equal(assembledB.ok, false);
  assert.deepEqual(
    compareConnectorReplayListingRelocation(observedA[1], observedB[1]),
    {
      comparable: false,
      reason: "failed-result",
      previousOk: true,
      nextOk: false,
    },
  );
  assert.deepEqual(
    compareConnectorReplayListingRelocation(assembledA, assembledB),
    {
      comparable: false,
      reason: "failed-result",
      previousOk: true,
      nextOk: false,
    },
  );

  // Accurate page accounting explicitly records page 2 as an offline failure.
  const ledgerBVerify = createConnectorReplayRequestLedger(sequenceB);
  const accurateAccounting = await checkPageAccounting(
    createFakeConnector(ledgerBVerify.fetch),
    [
      emptyReplacementCases[0],
      {
        id: "page-2",
        input: { text: "atlas", limit: 3, page: 2 },
        expected: { ok: false, outcome: "failure", failureKind: "offline" },
      },
      emptyReplacementCases[2],
    ],
  );
  assert.deepEqual(ledgerBVerify.compare(), { equal: true });
  assert.equal(accurateAccounting.ok, true);
  assert.equal(accurateAccounting.passed, 3);
  assert.equal(accurateAccounting.failed, 0);
});
