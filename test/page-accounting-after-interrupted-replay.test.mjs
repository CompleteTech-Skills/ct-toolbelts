import assert from "node:assert/strict";
import test from "node:test";
import {
  UnexpectedRequestError,
  checkListing,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import {
  PageAccountingError,
  assertPageAccounting,
  checkPageAccounting,
  classifyPageOutcome,
  formatPageAccountingReport,
} from "../packages/connectors/src/connector-page-accounting-kit.ts";
import { createReplayInterruptionFixture } from "../packages/connectors/src/connector-replay-interruption-contract.ts";

const endpoint = "https://catalog.example.test/search";
const sourceName = "synthetic.example";

function searchUrl(input) {
  const url = new URL(endpoint);
  url.searchParams.set("q", input.text);
  if (input.owner !== undefined) url.searchParams.set("owner", input.owner);
  url.searchParams.set("page", String(input.page ?? 1));
  return url.href;
}

function makeListing(name, extra = {}) {
  return {
    source: sourceName,
    name,
    listingUrl: `https://items.example.test/skills/${encodeURIComponent(name)}`,
    scores: [{ label: "rank", value: 1 }],
    ...extra,
  };
}

function pagePayload(items, more, total) {
  return {
    items,
    more,
    ...(total === undefined ? {} : { total }),
  };
}

function createFixtureConnector(searchWithFixture) {
  return {
    source: sourceName,
    async search(input, signal) {
      const response = await requestJson(
        (url, init) => searchWithFixture(input, url, init),
        searchUrl(input),
        {
          signal,
          now: () => 1_800_000_000_000,
        },
      );
      if (!response.ok) return response;
      const body = response.body;
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray(body.items) ||
        typeof body.more !== "boolean"
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "The source returned an invalid response.",
        };
      }
      const results = [];
      let dropped = 0;
      for (const item of body.items) {
        const listing = checkListing(item);
        if (listing === null) dropped += 1;
        else results.push(listing);
      }
      return {
        ok: true,
        results,
        dropped,
        more: body.more,
        ...(body.total === undefined ? {} : { total: body.total }),
      };
    },
  };
}

function createSequenceFixtures(query, pagePayloads) {
  return pagePayloads.map((entry) =>
    createReplayInterruptionFixture({
      url: searchUrl({ text: query, page: entry.page }),
      status: 200,
      body: entry.body,
      ...(entry.pause === undefined ? {} : { pause: entry.pause }),
    }),
  );
}

function controlSequence(query) {
  return [
    {
      page: 1,
      body: pagePayload(
        [makeListing("alpha"), { name: "missing-url" }, makeListing("beta")],
        true,
        { count: 5, exact: true },
      ),
    },
    {
      page: 2,
      body: pagePayload([makeListing("gamma")], true, {
        count: 5,
        exact: true,
      }),
    },
    {
      page: 3,
      body: pagePayload([{ bad: 1 }, { bad: 2 }], true),
    },
    {
      page: 4,
      body: pagePayload([], false, { count: 5, exact: true }),
    },
  ].map((entry) => ({
    ...entry,
    url: searchUrl({ text: query, page: entry.page }),
  }));
}

function expectedControlCases(query) {
  return [
    {
      id: "page-1-partial",
      input: { text: query, page: 1 },
      expected: {
        outcome: "listings",
        names: ["alpha", "beta"],
        dropped: 1,
        more: true,
        total: { count: 5, exact: true },
      },
    },
    {
      id: "page-2-recovered",
      input: { text: query, page: 2 },
      expected: {
        outcome: "listings",
        names: ["gamma"],
        dropped: 0,
        more: true,
        total: { count: 5, exact: true },
      },
    },
    {
      id: "page-3-all-dropped",
      input: { text: query, page: 3 },
      expected: {
        outcome: "all-dropped",
        names: [],
        dropped: 2,
        more: true,
        total: null,
      },
    },
    {
      id: "page-4-empty",
      input: { text: query, page: 4 },
      expected: {
        outcome: "empty",
        names: [],
        dropped: 0,
        more: false,
        total: { count: 5, exact: true },
      },
    },
  ];
}

function stripRunFields(report) {
  return report.cases.map((entry) => ({
    caseId: entry.caseId,
    outcome: entry.outcome,
    ok: entry.ok,
    differences: entry.differences,
  }));
}

for (const pause of ["before-response", "during-body"]) {
  test(`interrupted ${pause} continuation contributes no names, drops, or totals and fresh replay matches uninterrupted control`, async (t) => {
    const query = "docs";
    const pages = controlSequence(query);

    const completedPage1 = createReplayInterruptionFixture({
      url: pages[0].url,
      status: 200,
      body: pages[0].body,
    });
    const interruptedPage2 = createReplayInterruptionFixture({
      url: pages[1].url,
      pause,
      status: 200,
      body: pagePayload(
        [makeListing("should-not-leak"), { invalid: true }],
        true,
        { count: 99, exact: true },
      ),
    });
    const replayFixtures = createSequenceFixtures(query, pages);
    const controlFixtures = createSequenceFixtures(query, pages);

    t.after(() => {
      completedPage1.release();
      interruptedPage2.release();
      for (const fixture of replayFixtures) fixture.release();
      for (const fixture of controlFixtures) fixture.release();
    });

    // Step 1: complete page 1 through the accounting kit.
    const firstPageConnector = createFixtureConnector((_input, url, init) =>
      completedPage1.fetch(url, init),
    );
    const firstPageReport = await assertPageAccounting(firstPageConnector, [
      expectedControlCases(query)[0],
    ]);
    assert.equal(firstPageReport.ok, true);
    assert.equal(firstPageReport.passed, 1);

    // Step 2: start continuation page 2 and abort at the deterministic gate.
    const controller = new AbortController();
    let markBodyReadStarted;
    const bodyReadStarted = new Promise((resolve) => {
      markBodyReadStarted = resolve;
    });
    const interruptedConnector = createFixtureConnector(
      async (_input, url, init) => {
        const response = await interruptedPage2.fetch(url, init);
        if (pause !== "during-body") return response;
        return {
          status: response.status,
          headers: response.headers,
          text: () => {
            markBodyReadStarted();
            return response.text();
          },
        };
      },
    );

    const pendingPage2 = interruptedConnector.search(
      { text: query, page: 2 },
      controller.signal,
    );
    assert.deepEqual(interruptedPage2.requestsStarted, [pages[1].url]);
    assert.deepEqual(interruptedPage2.requestsSettled, []);
    if (pause === "during-body") await bodyReadStarted;
    controller.abort(new Error(`synthetic abort ${pause}`));

    const interruptedResult = await pendingPage2;
    assert.deepEqual(interruptedResult, {
      ok: false,
      kind: "offline",
      message: "The source could not be reached.",
    });
    assert.equal(classifyPageOutcome(interruptedResult), "failure");
    assert.equal("results" in interruptedResult, false);
    assert.equal("dropped" in interruptedResult, false);
    assert.equal("more" in interruptedResult, false);
    assert.equal("total" in interruptedResult, false);
    assert.deepEqual(interruptedPage2.requestsSettled, [
      { url: pages[1].url, outcome: "aborted" },
    ]);

    // Check failure classification via the page accounting kit without borrowing
    // anything from completed page 1.
    const interruptedAccounting = await assertPageAccounting(
      {
        source: sourceName,
        async search() {
          return interruptedResult;
        },
      },
      [
        {
          id: "page-2-interrupted",
          input: { text: query, page: 2 },
          expected: {
            ok: false,
            outcome: "failure",
            failureKind: "offline",
          },
        },
      ],
    );
    assert.equal(interruptedAccounting.ok, true);
    assert.equal(interruptedAccounting.cases[0].outcome, "failure");

    // Releasing the interrupted gate after abort must not mutate settlement.
    interruptedPage2.release();
    assert.deepEqual(interruptedPage2.requestsSettled, [
      { url: pages[1].url, outcome: "aborted" },
    ]);

    // Step 3: fresh independent replay of the same query across all pages.
    let replayIndex = 0;
    const replayConnector = createFixtureConnector((input, url, init) => {
      const fixture = replayFixtures[replayIndex];
      assert.ok(fixture, `unexpected replay request for page ${input.page}`);
      replayIndex += 1;
      return fixture.fetch(url, init);
    });
    const replayReport = await assertPageAccounting(
      replayConnector,
      expectedControlCases(query),
    );

    // Step 4: uninterrupted control run for comparison (includes all-dropped and empty pages).
    let controlIndex = 0;
    const controlConnector = createFixtureConnector((input, url, init) => {
      const fixture = controlFixtures[controlIndex];
      assert.ok(fixture, `unexpected control request for page ${input.page}`);
      controlIndex += 1;
      return fixture.fetch(url, init);
    });
    const controlReport = await assertPageAccounting(
      controlConnector,
      expectedControlCases(query),
    );

    assert.equal(replayReport.ok, true);
    assert.equal(controlReport.ok, true);
    assert.deepEqual(
      stripRunFields(replayReport),
      stripRunFields(controlReport),
    );
    assert.deepEqual(
      replayReport.cases.map((entry) => entry.outcome),
      ["listings", "listings", "all-dropped", "empty"],
    );

    // Verify request consumption and settlement for every fixture.
    assert.deepEqual(completedPage1.requestsStarted, [pages[0].url]);
    assert.deepEqual(completedPage1.requestsSettled, [
      { url: pages[0].url, outcome: "completed" },
    ]);
    assert.deepEqual(interruptedPage2.requestsStarted, [pages[1].url]);
    assert.deepEqual(interruptedPage2.requestsSettled, [
      { url: pages[1].url, outcome: "aborted" },
    ]);
    for (let i = 0; i < pages.length; i += 1) {
      assert.deepEqual(replayFixtures[i].requestsStarted, [pages[i].url]);
      assert.deepEqual(replayFixtures[i].requestsSettled, [
        { url: pages[i].url, outcome: "completed" },
      ]);
      assert.deepEqual(controlFixtures[i].requestsStarted, [pages[i].url]);
      assert.deepEqual(controlFixtures[i].requestsSettled, [
        { url: pages[i].url, outcome: "completed" },
      ]);
    }
  });
}

test("accounting rejects borrowed completed-page fields and distinguishes interruption from all-dropped or empty", async () => {
  const borrowedFromPage1 = {
    ok: true,
    results: [makeListing("alpha"), makeListing("beta")],
    dropped: 1,
    more: true,
    total: { count: 5, exact: true },
  };
  const interrupted = {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  };

  const borrowedReport = await checkPageAccounting(
    {
      source: sourceName,
      async search() {
        return borrowedFromPage1;
      },
    },
    [
      {
        id: "borrowed-page-instead-of-failure",
        input: { text: "docs", page: 2 },
        expected: {
          ok: false,
          outcome: "failure",
          failureKind: "offline",
        },
      },
    ],
  );

  assert.equal(borrowedReport.ok, false);
  assert.deepEqual(
    borrowedReport.differences.map((d) => [d.field, d.expected, d.actual]),
    [
      ["outcome", "failure", "listings"],
      ["ok", false, true],
    ],
  );

  let caught;
  try {
    await assertPageAccounting(
      {
        source: sourceName,
        async search() {
          return interrupted;
        },
      },
      [
        {
          id: "expected-all-dropped-got-interrupted",
          input: { text: "docs", page: 2 },
          expected: {
            outcome: "all-dropped",
            names: [],
            dropped: 2,
            more: true,
          },
        },
        {
          id: "expected-empty-got-interrupted",
          input: { text: "docs", page: 3 },
          expected: {
            outcome: "empty",
            names: [],
            dropped: 0,
            more: false,
          },
        },
      ],
    );
  } catch (error) {
    caught = error;
  }

  assert.ok(caught instanceof PageAccountingError);
  assert.equal(caught.report.failed, 2);
  assert.deepEqual(
    caught.report.differences
      .filter((d) => d.field === "outcome")
      .map((d) => [d.caseId, d.expected, d.actual]),
    [
      ["expected-all-dropped-got-interrupted", "all-dropped", "failure"],
      ["expected-empty-got-interrupted", "empty", "failure"],
    ],
  );
  assert.match(
    formatPageAccountingReport(caught.report),
    /expected "all-dropped", actual "failure"/,
  );
});

test("unexpected request during accounting replay remains an UnexpectedRequestError", async (t) => {
  const fixture = createReplayInterruptionFixture({
    url: searchUrl({ text: "docs", page: 1 }),
    pause: "before-response",
    status: 200,
    body: pagePayload([makeListing("alpha")], false, { count: 1, exact: true }),
  });
  t.after(() => fixture.release());

  const connector = createFixtureConnector((_input, url, init) =>
    fixture.fetch(url, init),
  );
  await assert.rejects(
    checkPageAccounting(connector, [
      {
        id: "wrong-page-request",
        input: { text: "docs", page: 2 },
        expected: {
          outcome: "listings",
          names: ["alpha"],
          dropped: 0,
          more: false,
          total: { count: 1, exact: true },
        },
      },
    ]),
    UnexpectedRequestError,
  );
  assert.deepEqual(fixture.requestsStarted, []);
  assert.deepEqual(fixture.requestsSettled, []);
});
