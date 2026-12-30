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
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const makeListing = (name, source = "synthetic.example", extra = {}) => ({
  source,
  name,
  listingUrl: `https://example.com/skills/${encodeURIComponent(name)}`,
  scores: [{ label: "rank", value: 1 }],
  ...extra,
});

function createSyntheticConnector(responses, source = "synthetic.example") {
  let index = 0;
  return {
    source,
    async search() {
      const next = responses[index];
      index += 1;
      if (typeof next === "function") return next();
      return next;
    },
  };
}

function createFixtureBackedConnector(fixture) {
  const replay = createReplayFetch(fixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const connector = {
    source: "fixture.example",
    async search(input, signal) {
      const url = `https://example.com/search?q=${encodeURIComponent(input.text)}&page=${input.page ?? 1}`;
      const response = await requestJson(replay, url, {
        signal,
        now: () => 1_700_000_000_000,
      });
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
  return { connector, replay };
}

test("classifyPageOutcome distinguishes listings, all-dropped, empty, and failure", () => {
  assert.equal(
    classifyPageOutcome({
      ok: true,
      results: [makeListing("alpha")],
      dropped: 0,
      more: false,
    }),
    "listings",
  );
  assert.equal(
    classifyPageOutcome({
      ok: true,
      results: [makeListing("alpha")],
      dropped: 2,
      more: true,
    }),
    "listings",
  );
  assert.equal(
    classifyPageOutcome({
      ok: true,
      results: [],
      dropped: 3,
      more: true,
    }),
    "all-dropped",
  );
  assert.equal(
    classifyPageOutcome({
      ok: true,
      results: [],
      dropped: 0,
      more: false,
    }),
    "empty",
  );
  assert.equal(
    classifyPageOutcome({
      ok: false,
      kind: "bad-response",
      message: "upstream failure",
    }),
    "failure",
  );
});

test("fixture-backed connector passes partial drop, clean next page, all-dropped page, empty final page, and failure", async () => {
  const secretToken = "SECRET-BODY-MARKER-DO-NOT-PRINT";
  const { connector, replay } = createFixtureBackedConnector({
    exchanges: [
      {
        request: {
          method: "GET",
          url: "https://example.com/search?q=pdf&page=1",
          auth: "none",
        },
        response: {
          status: 200,
          body: {
            items: [
              makeListing("alpha", "fixture.example", {
                description: secretToken,
              }),
              { name: "invalid-no-url" },
              makeListing("beta", "fixture.example"),
            ],
            more: true,
            total: { count: 4, exact: false },
          },
        },
      },
      {
        request: {
          method: "GET",
          url: "https://example.com/search?q=pdf&page=2",
          auth: "none",
        },
        response: {
          status: 200,
          body: {
            items: [makeListing("gamma", "fixture.example")],
            more: true,
            total: { count: 4, exact: true },
          },
        },
      },
      {
        request: {
          method: "GET",
          url: "https://example.com/search?q=pdf&page=3",
          auth: "none",
        },
        response: {
          status: 200,
          body: {
            items: [{ bad: 1 }, { bad: 2 }],
            more: true,
          },
        },
      },
      {
        request: {
          method: "GET",
          url: "https://example.com/search?q=pdf&page=4",
          auth: "none",
        },
        response: {
          status: 200,
          body: {
            items: [],
            more: false,
            total: { count: 4, exact: true },
          },
        },
      },
      {
        request: {
          method: "GET",
          url: "https://example.com/search?q=broken&page=1",
          auth: "none",
        },
        response: {
          status: 503,
          body: { detail: secretToken },
        },
      },
    ],
  });

  const report = await assertPageAccounting(connector, [
    {
      id: "page-1-partial",
      input: { text: "pdf", page: 1 },
      expected: {
        outcome: "listings",
        names: ["alpha", "beta"],
        dropped: 1,
        more: true,
        total: { count: 4, exact: false },
      },
    },
    {
      id: "page-2-clean-after-partial",
      input: { text: "pdf", page: 2 },
      expected: {
        outcome: "listings",
        names: ["gamma"],
        dropped: 0,
        more: true,
        total: { count: 4, exact: true },
      },
    },
    {
      id: "page-3-all-dropped",
      input: { text: "pdf", page: 3 },
      expected: {
        outcome: "all-dropped",
        names: [],
        dropped: 2,
        more: true,
        total: null,
      },
    },
    {
      id: "page-4-empty-final",
      input: { text: "pdf", page: 4 },
      expected: {
        outcome: "empty",
        names: [],
        dropped: 0,
        more: false,
        total: { count: 4, exact: true },
      },
    },
    {
      id: "page-5-failure",
      input: { text: "broken", page: 1 },
      expected: {
        ok: false,
        outcome: "failure",
        failureKind: "offline",
      },
    },
  ]);

  assert.equal(report.ok, true);
  assert.equal(report.checked, 5);
  assert.equal(report.passed, 5);
  assert.equal(report.failed, 0);
  assert.deepEqual(report.differences, []);
  assert.doesNotThrow(() => replay.assertComplete());
  assert.doesNotMatch(formatPageAccountingReport(report), /SECRET-BODY/);
});

test("reports incorrect totals, lost metadata, and clean page after partial page without printing bodies", async () => {
  const secretBody = "SENSITIVE_UPSTREAM_RESPONSE_BODY_991";
  const connector = createSyntheticConnector([
    {
      ok: true,
      results: [
        makeListing("alpha", "synthetic.example", { description: secretBody }),
      ],
      dropped: 1,
      more: true,
      total: { count: 99, exact: false },
    },
    {
      ok: true,
      results: [
        makeListing("beta", "synthetic.example", { description: secretBody }),
      ],
      dropped: 0,
      more: true,
      // total metadata lost
    },
    {
      ok: true,
      results: [
        makeListing("gamma", "synthetic.example", { description: secretBody }),
      ],
      dropped: 0,
      more: false,
      total: { count: 3, exact: true },
    },
  ]);

  const report = await checkPageAccounting(connector, [
    {
      id: "wrong-total",
      input: { text: "docs", page: 1 },
      expected: {
        names: ["alpha"],
        dropped: 1,
        more: true,
        total: { count: 3, exact: true },
      },
    },
    {
      id: "lost-metadata",
      input: { text: "docs", page: 2 },
      expected: {
        names: ["beta"],
        dropped: 0,
        more: true,
        total: { count: 3, exact: true },
      },
    },
    {
      id: "clean-after-partial",
      input: { text: "docs", page: 3 },
      expected: {
        names: ["gamma"],
        dropped: 0,
        more: false,
        total: { count: 3, exact: true },
      },
    },
  ]);

  assert.equal(report.ok, false);
  assert.equal(report.checked, 3);
  assert.equal(report.passed, 1);
  assert.equal(report.failed, 2);
  assert.equal(report.cases[2].ok, true);

  assert.deepEqual(
    report.differences.map((d) => [d.caseId, d.caseIndex, d.field]),
    [
      ["wrong-total", 0, "total.count"],
      ["wrong-total", 0, "total.exact"],
      ["lost-metadata", 1, "total"],
    ],
  );

  const formatted = formatPageAccountingReport(report);
  assert.match(formatted, /\[0\] wrong-total field "total\.count"/);
  assert.match(formatted, /\[0\] wrong-total field "total\.exact"/);
  assert.match(formatted, /\[1\] lost-metadata field "total"/);
  assert.doesNotMatch(formatted, /SENSITIVE_UPSTREAM_RESPONSE_BODY_991/);
  assert.doesNotMatch(
    JSON.stringify(report),
    /SENSITIVE_UPSTREAM_RESPONSE_BODY_991/,
  );
});

test("distinguishes all-dropped page from failure and empty final page", async () => {
  const secretFailure = "SECRET_FAILURE_MESSAGE_42";
  const connector = createSyntheticConnector([
    {
      ok: false,
      kind: "bad-response",
      message: secretFailure,
    },
    {
      ok: true,
      results: [],
      dropped: 0,
      more: false,
    },
    {
      ok: true,
      results: [],
      dropped: 2,
      more: true,
    },
  ]);

  let caught;
  try {
    await assertPageAccounting(connector, [
      {
        id: "expected-all-dropped-got-failure",
        input: { text: "a", page: 1 },
        expected: {
          outcome: "all-dropped",
          names: [],
          dropped: 2,
          more: true,
        },
      },
      {
        id: "expected-all-dropped-got-empty",
        input: { text: "a", page: 2 },
        expected: {
          outcome: "all-dropped",
          names: [],
          dropped: 1,
          more: true,
        },
      },
      {
        id: "expected-empty-got-all-dropped",
        input: { text: "a", page: 3 },
        expected: {
          outcome: "empty",
          names: [],
          dropped: 0,
          more: false,
        },
      },
    ]);
  } catch (error) {
    caught = error;
  }

  assert.ok(caught instanceof PageAccountingError);
  assert.equal(caught.report.failed, 3);
  assert.deepEqual(
    caught.report.cases.map((c) => [c.caseId, c.outcome]),
    [
      ["expected-all-dropped-got-failure", "failure"],
      ["expected-all-dropped-got-empty", "empty"],
      ["expected-empty-got-all-dropped", "all-dropped"],
    ],
  );
  assert.deepEqual(
    caught.report.differences
      .filter((d) => d.field === "outcome")
      .map((d) => [d.caseId, d.expected, d.actual]),
    [
      ["expected-all-dropped-got-failure", "all-dropped", "failure"],
      ["expected-all-dropped-got-empty", "all-dropped", "empty"],
      ["expected-empty-got-all-dropped", "empty", "all-dropped"],
    ],
  );
  assert.doesNotMatch(caught.message, /SECRET_FAILURE_MESSAGE_42/);
});

test("rethrows UnexpectedRequestError and sanitizes other thrown errors", async () => {
  const unexpectedConnector = createSyntheticConnector([
    () => {
      throw new UnexpectedRequestError(
        "No saved exchange matches this request.",
      );
    },
  ]);
  await assert.rejects(
    checkPageAccounting(unexpectedConnector, [
      {
        id: "unexpected",
        input: { text: "x", page: 1 },
        expected: { names: [], dropped: 0, more: false },
      },
    ]),
    UnexpectedRequestError,
  );

  const throwingConnector = createSyntheticConnector([
    () => {
      throw new Error("SECRET_THROWN_BODY_77");
    },
  ]);
  const report = await checkPageAccounting(throwingConnector, [
    {
      id: "thrown",
      input: { text: "x", page: 1 },
      expected: { names: [], dropped: 0, more: false },
    },
  ]);
  assert.equal(report.ok, false);
  assert.equal(report.cases[0].outcome, "error");
  assert.doesNotMatch(
    formatPageAccountingReport(report),
    /SECRET_THROWN_BODY_77/,
  );
});

test("reports unexpected total metadata when total is expected to be absent (null)", async () => {
  const connector = createSyntheticConnector([
    {
      ok: true,
      results: [makeListing("only")],
      dropped: 0,
      more: false,
      total: { count: 1, exact: true },
    },
  ]);
  const report = await checkPageAccounting(connector, [
    {
      id: "unexpected-total",
      input: { text: "x", page: 1 },
      expected: {
        names: ["only"],
        dropped: 0,
        more: false,
        total: null,
      },
    },
  ]);
  assert.equal(report.ok, false);
  assert.deepEqual(
    report.differences.map((d) => [d.field, d.expected, d.actual]),
    [["total", undefined, { count: 1, exact: true }]],
  );
});

test("does not expose malformed accounting values in reports or errors", async () => {
  const secret = "BODY_LIKE_VALUE_MUST_NOT_BE_PRINTED_381";
  const response = {
    ok: true,
    results: [],
    dropped: secret,
    more: secret,
    total: { count: secret, exact: true },
  };
  const entry = {
    id: "malformed-accounting-values",
    input: { text: "x" },
    expected: {
      names: [],
      dropped: 0,
      more: false,
      total: { count: 1, exact: true },
    },
  };

  const report = await checkPageAccounting(
    createSyntheticConnector([response]),
    [entry],
  );
  const formatted = formatPageAccountingReport(report);
  assert.doesNotMatch(formatted, new RegExp(secret));
  assert.doesNotMatch(JSON.stringify(report), new RegExp(secret));
  assert.deepEqual(
    report.differences
      .filter((difference) =>
        ["dropped", "more", "total.count"].includes(difference.field),
      )
      .map((difference) => [difference.field, difference.actual]),
    [
      ["dropped", "string"],
      ["more", "string"],
      ["total.count", "string"],
    ],
  );

  await assert.rejects(
    assertPageAccounting(createSyntheticConnector([response]), [entry]),
    (error) => {
      assert.ok(error instanceof PageAccountingError);
      assert.doesNotMatch(error.message, new RegExp(secret));
      assert.doesNotMatch(JSON.stringify(error.report), new RegExp(secret));
      return true;
    },
  );
});

test("rejects invalid connector and inconsistent case definitions", async () => {
  const connector = createSyntheticConnector([]);
  await assert.rejects(
    checkPageAccounting({}, [
      {
        id: "c1",
        input: { text: "x" },
        expected: { names: [], dropped: 0, more: false },
      },
    ]),
    TypeError,
  );
  await assert.rejects(checkPageAccounting(connector, []), RangeError);
  await assert.rejects(
    checkPageAccounting(connector, [
      {
        id: "dup",
        input: { text: "x" },
        expected: { names: [], dropped: 0, more: false },
      },
      {
        id: "dup",
        input: { text: "x" },
        expected: { names: [], dropped: 0, more: false },
      },
    ]),
    RangeError,
  );
  await assert.rejects(
    checkPageAccounting(connector, [
      {
        id: "bad-outcome",
        input: { text: "x" },
        expected: {
          outcome: "all-dropped",
          names: [],
          dropped: 0,
          more: false,
        },
      },
    ]),
    RangeError,
  );
  await assert.rejects(
    checkPageAccounting(connector, [
      {
        id: "bad-dropped",
        input: { text: "x" },
        expected: { names: [], dropped: -1, more: false },
      },
    ]),
    RangeError,
  );
});
