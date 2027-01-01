import assert from "node:assert/strict";
import test from "node:test";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { checkReplayReaderIsolation } from "../packages/connectors/src/replay-reader-isolation.ts";

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function makeListing(canary, listingUrl, extra = {}) {
  return {
    source: "synthetic.example",
    name: `skill-${canary}`,
    listingUrl,
    description: `description-${canary}`,
    provider: `provider-${canary}`,
    repo: "github.com/example-org/sample-repo",
    path: `skills/${canary}`,
    refAndPath: `main:skills/${canary}`,
    sourceVersion: "1.0.0",
    contentHash:
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    scores: [{ label: "quality", value: 9, max: 10 }],
    official: { basis: `registry-${canary}` },
    tags: [`tag-${canary}`],
    categories: [`cat-${canary}`],
    ...extra,
  };
}

function makeSuccessBody(canary, results, extra = {}) {
  return {
    ok: true,
    results,
    more: true,
    total: { count: 42, exact: true },
    dropped: 1,
    ...extra,
    ...(canary ? {} : {}),
  };
}

function makeReplayFixture(entries) {
  return {
    exchanges: entries.map(({ owner, page, body, status = 200 }) => ({
      request: {
        method: "GET",
        url: `https://example.test/search?owner=${owner}&page=${page}&q=tool`,
        auth: "none",
      },
      response: { status, body },
    })),
  };
}

function createConnectorFromReplay(
  replay,
  { delays = {}, transformResult, freeze = false } = {},
) {
  return {
    source: "synthetic.example",
    async search(input) {
      const owner = input.owner ?? "";
      const page = input.page ?? 1;
      const delay = delays[`${owner}:${page}`] ?? 0;
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      const url = `https://example.test/search?owner=${owner}&page=${page}&q=${encodeURIComponent(input.text)}`;
      const response = await replay(url, {
        method: "GET",
        headers: {},
        redirect: "error",
      });
      const parsed = JSON.parse(await response.text());
      const result = transformResult
        ? transformResult(parsed, input)
        : deepClone(parsed);
      return freeze ? deepFreeze(result) : result;
    },
  };
}

const firstReq = {
  id: "owner-alpha-page-1",
  input: { text: "tool", owner: "alpha", page: 1 },
};
const secondReq = {
  id: "owner-beta-page-2",
  input: { text: "tool", owner: "beta", page: 2 },
};

test("independent replay connector passes in both completion orders", async () => {
  const fixture = makeReplayFixture([
    {
      owner: "alpha",
      page: 1,
      body: makeSuccessBody("alpha", [
        makeListing("SECRET-ALPHA-BODY", "https://example.test/a"),
      ]),
    },
    {
      owner: "beta",
      page: 2,
      body: makeSuccessBody("beta", [
        makeListing("SECRET-BETA-BODY", "https://example.test/b"),
      ]),
    },
  ]);

  const firstFaster = await checkReplayReaderIsolation({
    connector: createConnectorFromReplay(createReplayFetch(fixture), {
      delays: { "alpha:1": 0, "beta:2": 20 },
    }),
    first: firstReq,
    second: secondReq,
    mutated: "first",
  });
  assert.equal(firstFaster.ok, true);
  assert.deepEqual(firstFaster.completionOrder, ["first", "second"]);
  assert.equal(firstFaster.mutatedRequest, "first");
  assert.ok(firstFaster.mutatedFields > 0);
  assert.deepEqual(firstFaster.differences, []);

  const secondFaster = await checkReplayReaderIsolation({
    connector: createConnectorFromReplay(createReplayFetch(fixture), {
      delays: { "alpha:1": 20, "beta:2": 0 },
    }),
    first: firstReq,
    second: secondReq,
    mutated: "second",
  });
  assert.equal(secondFaster.ok, true);
  assert.deepEqual(secondFaster.completionOrder, ["second", "first"]);
  assert.equal(secondFaster.mutatedRequest, "second");
  assert.ok(secondFaster.mutatedFields > 0);
  assert.deepEqual(secondFaster.differences, []);
});

test("deliberately shared nested objects fail without printing fixture bodies", async () => {
  const canaryAlpha = "CANARY-BODY-ALPHA-99";
  const canaryBeta = "CANARY-BODY-BETA-88";
  const fixture = makeReplayFixture([
    {
      owner: "alpha",
      page: 1,
      body: makeSuccessBody("alpha", [
        makeListing(canaryAlpha, "https://example.test/item-a"),
      ]),
    },
    {
      owner: "beta",
      page: 2,
      body: makeSuccessBody("beta", [
        makeListing(canaryBeta, "https://example.test/item-b"),
      ]),
    },
  ]);

  const sharedScores = [{ label: "shared-score", value: 7, max: 10 }];
  const sharedOfficial = { basis: `shared-basis-${canaryAlpha}` };
  const sharedTags = [`shared-tag-${canaryAlpha}`];
  const sharedCategories = [`shared-cat-${canaryAlpha}`];
  const sharedTotal = { count: 99, exact: false };

  const connector = createConnectorFromReplay(createReplayFetch(fixture), {
    transformResult(parsed) {
      const row = parsed.results[0];
      row.scores = sharedScores;
      row.official = sharedOfficial;
      row.tags = sharedTags;
      row.categories = sharedCategories;
      parsed.total = sharedTotal;
      return parsed;
    },
  });

  const report = await checkReplayReaderIsolation({
    connector,
    first: firstReq,
    second: secondReq,
  });

  assert.equal(report.ok, false);
  const fields = new Set(report.differences.map((d) => d.field));
  assert.ok(fields.has("total.count"));
  assert.ok(fields.has("total.exact"));
  assert.ok(fields.has("results[0].scores.length"));
  assert.ok(fields.has("results[0].scores[0].label"));
  assert.ok(fields.has("results[0].scores[0].value"));
  assert.ok(fields.has("results[0].scores[0].max"));
  assert.ok(fields.has("results[0].official.basis"));
  assert.ok(fields.has("results[0].tags.length"));
  assert.ok(fields.has("results[0].tags[0]"));
  assert.ok(fields.has("results[0].categories.length"));
  assert.ok(fields.has("results[0].categories[0]"));

  const requestIds = new Set(report.differences.map((d) => d.requestId));
  assert.ok(requestIds.has(firstReq.id));
  assert.ok(requestIds.has(secondReq.id));

  // Verify no fixture bodies or canary strings leak into any message.
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(canaryAlpha), false);
  assert.equal(serialized.includes(canaryBeta), false);
  assert.equal(serialized.includes("shared-score"), false);
  assert.equal(serialized.includes("shared-basis"), false);
  assert.equal(serialized.includes("shared-tag"), false);
  assert.equal(serialized.includes("shared-cat"), false);
});

test("detects sharing on duplicate listing URLs by position", async () => {
  const dupUrl = "https://example.test/duplicate";
  const fixture = makeReplayFixture([
    {
      owner: "alpha",
      page: 1,
      body: makeSuccessBody("alpha", [
        makeListing("a-0", dupUrl),
        makeListing("a-1", dupUrl),
      ]),
    },
    {
      owner: "beta",
      page: 2,
      body: makeSuccessBody("beta", [
        makeListing("b-0", dupUrl),
        makeListing("b-1", dupUrl),
      ]),
    },
  ]);

  const sharedSecondScores = [{ label: "dup-score", value: 5, max: 10 }];
  const connector = createConnectorFromReplay(createReplayFetch(fixture), {
    transformResult(parsed) {
      parsed.results[1].scores = sharedSecondScores;
      return parsed;
    },
  });

  const report = await checkReplayReaderIsolation({
    connector,
    first: firstReq,
    second: secondReq,
  });

  assert.equal(report.ok, false);
  const peerDiffs = report.differences.filter((d) => d.target === "peer");
  assert.ok(peerDiffs.length > 0);
  assert.ok(peerDiffs.every((d) => d.field.startsWith("results[1].scores")));
  assert.equal(
    peerDiffs.some((d) => d.field.startsWith("results[0].")),
    false,
  );
  assert.equal(JSON.stringify(report).includes("dup-score"), false);
});

test("handles deeply frozen results and still catches partially frozen shared state", async () => {
  const fixture = makeReplayFixture([
    {
      owner: "alpha",
      page: 1,
      body: makeSuccessBody("alpha", [
        makeListing("frozen-a", "https://example.test/fa"),
      ]),
    },
    {
      owner: "beta",
      page: 2,
      body: makeSuccessBody("beta", [
        makeListing("frozen-b", "https://example.test/fb"),
      ]),
    },
  ]);

  const frozenReport = await checkReplayReaderIsolation({
    connector: createConnectorFromReplay(createReplayFetch(fixture), {
      freeze: true,
    }),
    first: firstReq,
    second: secondReq,
  });
  assert.equal(frozenReport.ok, true);
  assert.equal(frozenReport.mutatedFields, 0);
  assert.ok(frozenReport.frozenFields > 0);
  assert.deepEqual(frozenReport.differences, []);

  const sharedTags = ["mutable-tag"];
  const partialReport = await checkReplayReaderIsolation({
    connector: createConnectorFromReplay(createReplayFetch(fixture), {
      transformResult(parsed) {
        parsed.results[0].tags = sharedTags;
        Object.freeze(parsed.results[0]);
        Object.freeze(parsed);
        return parsed;
      },
    }),
    first: firstReq,
    second: secondReq,
  });
  assert.equal(partialReport.ok, false);
  assert.ok(partialReport.frozenFields > 0);
  assert.ok(partialReport.mutatedFields > 0);
  assert.ok(
    partialReport.differences.some((d) => d.field === "results[0].tags[0]"),
  );
});

test("handles empty pages for both independent and shared containers", async () => {
  const fixture = makeReplayFixture([
    {
      owner: "alpha",
      page: 1,
      body: {
        ok: true,
        results: [],
        more: false,
        total: { count: 0, exact: true },
        dropped: 0,
      },
    },
    {
      owner: "beta",
      page: 2,
      body: {
        ok: true,
        results: [],
        more: false,
        total: { count: 0, exact: true },
        dropped: 0,
      },
    },
  ]);

  const independentReport = await checkReplayReaderIsolation({
    connector: createConnectorFromReplay(createReplayFetch(fixture)),
    first: firstReq,
    second: secondReq,
  });
  assert.equal(independentReport.ok, true);
  assert.deepEqual(independentReport.differences, []);

  const sharedResults = [];
  const sharedTotal = { count: 0, exact: true };
  const sharedReport = await checkReplayReaderIsolation({
    connector: createConnectorFromReplay(createReplayFetch(fixture), {
      transformResult(parsed) {
        parsed.results = sharedResults;
        parsed.total = sharedTotal;
        return parsed;
      },
    }),
    first: firstReq,
    second: secondReq,
  });
  assert.equal(sharedReport.ok, false);
  const fields = new Set(sharedReport.differences.map((d) => d.field));
  assert.ok(fields.has("results.length"));
  assert.ok(fields.has("total.count"));
  assert.ok(fields.has("total.exact"));
});

test("handles a failed peer (returned failure and rejected promise)", async () => {
  const fixture = makeReplayFixture([
    {
      owner: "alpha",
      page: 1,
      body: makeSuccessBody("alpha", [
        makeListing("ok-alpha", "https://example.test/ok-a"),
      ]),
    },
    {
      owner: "beta",
      page: 2,
      status: 503,
      body: { ok: false, kind: "offline", message: "SECRET-ERROR-DETAIL" },
    },
  ]);

  const returnedFailureReport = await checkReplayReaderIsolation({
    connector: createConnectorFromReplay(createReplayFetch(fixture)),
    first: firstReq,
    second: secondReq,
    mutated: "first",
  });
  assert.equal(returnedFailureReport.ok, true);
  assert.deepEqual(returnedFailureReport.differences, []);

  const sharedFailureObj = {
    ok: false,
    kind: "offline",
    message: "SECRET-ERROR-DETAIL",
  };
  const sharedFailureReport = await checkReplayReaderIsolation({
    connector: createConnectorFromReplay(createReplayFetch(fixture), {
      transformResult(parsed) {
        return parsed.ok === false ? sharedFailureObj : parsed;
      },
    }),
    first: firstReq,
    second: secondReq,
    mutated: "second",
  });
  assert.equal(sharedFailureReport.ok, false);
  assert.ok(sharedFailureReport.differences.some((d) => d.field === "kind"));
  assert.ok(sharedFailureReport.differences.some((d) => d.field === "message"));
  assert.equal(
    JSON.stringify(sharedFailureReport).includes("SECRET-ERROR-DETAIL"),
    false,
  );

  const rejectedPeerConnector = {
    source: "synthetic.example",
    async search(input) {
      if (input.owner === "beta") {
        throw new Error("Synthetic peer outage");
      }
      const replay = createReplayFetch(fixture);
      const res = await replay(
        `https://example.test/search?owner=${input.owner}&page=${input.page}&q=${input.text}`,
        { method: "GET", headers: {}, redirect: "error" },
      );
      return JSON.parse(await res.text());
    },
  };
  const rejectedReport = await checkReplayReaderIsolation({
    connector: rejectedPeerConnector,
    first: firstReq,
    second: secondReq,
  });
  assert.equal(rejectedReport.ok, true);
  assert.deepEqual(rejectedReport.differences, []);
});

test("detects overlapping settlement overwrite before caller mutation", async () => {
  const fixture = makeReplayFixture([
    {
      owner: "alpha",
      page: 1,
      body: makeSuccessBody("alpha", [
        makeListing("early", "https://example.test/early"),
      ]),
    },
    {
      owner: "beta",
      page: 2,
      body: makeSuccessBody("beta", [
        makeListing("late", "https://example.test/late"),
      ]),
    },
  ]);

  const shared = makeSuccessBody("shared", [
    makeListing("initial", "https://example.test/initial"),
  ]);
  const connector = createConnectorFromReplay(createReplayFetch(fixture), {
    delays: { "alpha:1": 0, "beta:2": 15 },
    transformResult(parsed, input) {
      shared.results[0].name = `overwritten-${input.owner}`;
      return shared;
    },
  });

  const report = await checkReplayReaderIsolation({
    connector,
    first: firstReq,
    second: secondReq,
  });
  assert.equal(report.ok, false);
  assert.ok(
    report.differences.some(
      (d) => d.phase === "after-settle" && d.field === "results[0].name",
    ),
  );
  assert.equal(JSON.stringify(report).includes("overwritten-beta"), false);
});

test("supports separate sequential freshConnector and rethrows UnexpectedRequestError", async () => {
  const fixture = makeReplayFixture([
    {
      owner: "alpha",
      page: 1,
      body: makeSuccessBody("alpha", [
        makeListing("seq-a", "https://example.test/sa"),
      ]),
    },
    {
      owner: "beta",
      page: 2,
      body: makeSuccessBody("beta", [
        makeListing("seq-b", "https://example.test/sb"),
      ]),
    },
  ]);

  const mainReplay = createReplayFetch(fixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const freshReplay = createReplayFetch(fixture, {
    mode: "sequential",
    trackCompletion: true,
  });

  const report = await checkReplayReaderIsolation({
    connector: createConnectorFromReplay(mainReplay),
    freshConnector: createConnectorFromReplay(freshReplay),
    first: firstReq,
    second: secondReq,
  });
  assert.equal(report.ok, true);
  mainReplay.assertComplete();
  freshReplay.assertComplete();

  const unexpectedConnector = {
    source: "synthetic.example",
    async search() {
      throw new UnexpectedRequestError(
        "No saved exchange matches this request.",
      );
    },
  };
  await assert.rejects(
    checkReplayReaderIsolation({
      connector: unexpectedConnector,
      first: firstReq,
      second: secondReq,
    }),
    UnexpectedRequestError,
  );
});

test("rejects invalid options and non-distinct owner or page inputs", async () => {
  const dummy = {
    source: "synthetic.example",
    async search() {
      return { ok: true, results: [], more: false, dropped: 0 };
    },
  };

  await assert.rejects(
    checkReplayReaderIsolation({
      connector: dummy,
      first: { id: "a", input: { text: "tool", owner: "same", page: 1 } },
      second: { id: "b", input: { text: "tool", owner: "same", page: 2 } },
    }),
    RangeError,
  );
  await assert.rejects(
    checkReplayReaderIsolation({
      connector: dummy,
      first: { id: "a", input: { text: "tool", owner: "alpha", page: 1 } },
      second: { id: "b", input: { text: "tool", owner: "beta", page: 1 } },
    }),
    RangeError,
  );
  await assert.rejects(
    checkReplayReaderIsolation({
      connector: dummy,
      first: { id: "a", input: { text: "tool", page: 1 } },
      second: { id: "b", input: { text: "tool", owner: "beta", page: 2 } },
    }),
    RangeError,
  );
  await assert.rejects(
    checkReplayReaderIsolation({
      connector: dummy,
      first: { id: "same", input: { text: "tool", owner: "alpha", page: 1 } },
      second: { id: "same", input: { text: "tool", owner: "beta", page: 2 } },
    }),
    RangeError,
  );
  await assert.rejects(
    checkReplayReaderIsolation({
      connector: dummy,
      first: firstReq,
      second: secondReq,
      mutated: "third",
    }),
    RangeError,
  );
});
