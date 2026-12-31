import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_ROW_ENCODING_FIXTURE,
  assertConnectorReplayRowEncoding,
  checkConnectorReplayRowEncoding,
} from "../packages/connectors/src/connector-replay-row-encoding.ts";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";

const endpoint = "https://catalog.example.test/search";
const queryParameter = "query";
const owner = "sample-owner";

const parsedDefault = JSON.parse(DEFAULT_ROW_ENCODING_FIXTURE);
const expectedFullResults = parsedDefault.items;
const expectedBasePage = {
  results: expectedFullResults,
  dropped: 0,
  more: true,
  total: { count: 5, exact: true },
};

const hasLoneSurrogate = (text) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
    text,
  );

function deterministicMapperFactory(fetch, behavior = {}) {
  return {
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const url = new URL(endpoint);
      url.searchParams.set(queryParameter, input.text);
      if (input.owner !== undefined) url.searchParams.set("owner", input.owner);
      url.searchParams.set("page", String(input.page));
      const response = await requestJson(fetch, url.href, { now: () => 0 });
      if (!response.ok) return response;

      if (behavior.failWholeResponse) {
        return {
          ok: false,
          kind: "bad-response",
          message: "Malformed Unicode in response.",
        };
      }

      const body = response.body;
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray(body.items)
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "Invalid synthetic response.",
        };
      }

      const results = [];
      let dropped = 0;

      for (const rawItem of body.items) {
        const listing = checkListing(rawItem);
        if (listing === null) {
          dropped += 1;
          continue;
        }
        const desc = listing.description;
        if (
          behavior.dropRowWithLoneSurrogate &&
          desc &&
          hasLoneSurrogate(desc)
        ) {
          dropped += 1;
          continue;
        }
        if (
          behavior.stripOptionalDescription &&
          desc &&
          hasLoneSurrogate(desc)
        ) {
          delete listing.description;
        }
        if (behavior.corruptSupplementary && desc && hasLoneSurrogate(desc)) {
          listing.description = desc.replace("\u{1F680}", "?");
        }
        results.push(listing);
      }

      if (behavior.reverseOrder) results.reverse();

      const total =
        behavior.wrongTotal && body.total
          ? { count: body.total.count + 1, exact: !body.total.exact }
          : body.total;

      return {
        ok: true,
        results,
        more: behavior.wrongMore ? !body.more : body.more,
        ...(total === undefined ? {} : { total }),
        dropped: behavior.wrongDroppedCount ? dropped + 2 : dropped,
      };
    },
  };
}

test("default JSON text fixture preserves escaped unpaired surrogate beside valid supplementary characters", () => {
  assert.match(DEFAULT_ROW_ENCODING_FIXTURE, /\\uD800/);
  assert.match(DEFAULT_ROW_ENCODING_FIXTURE, /\\uD83D\\uDE80/);
  assert.match(DEFAULT_ROW_ENCODING_FIXTURE, /\\uD842\\uDFB7/);
  assert.match(DEFAULT_ROW_ENCODING_FIXTURE, /日本語/);
  assert.match(DEFAULT_ROW_ENCODING_FIXTURE, /أداة بحث/);
  assert.ok(hasLoneSurrogate(parsedDefault.items[1].description));
  assert.ok(parsedDefault.items[1].description.includes("\u{1F680}"));
  assert.ok(parsedDefault.items[1].description.includes("\u{20BB7}"));
});

test("matches a deterministic mapper that retains multilingual rows and metadata", async () => {
  const report = await assertConnectorReplayRowEncoding(
    (fetch) => deterministicMapperFactory(fetch),
    {
      endpoint,
      queryParameter,
      owner,
      expected: expectedBasePage,
    },
  );
  assert.deepEqual(report, {
    ok: true,
    outcome: "matched",
    checkedRows: 2,
    expectedDropped: 0,
    actualDropped: 0,
    failureKind: null,
    disagreements: [],
  });
});

test("distinguishes losing an optional field from dropping a row and allows callers to expect it", async () => {
  const mismatch = await checkConnectorReplayRowEncoding(
    (fetch) =>
      deterministicMapperFactory(fetch, { stripOptionalDescription: true }),
    {
      endpoint,
      queryParameter,
      owner,
      expected: expectedBasePage,
    },
  );
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.outcome, "lost-optional-field");
  assert.deepEqual(
    mismatch.disagreements.map(({ row, field, kind }) => ({
      row,
      field,
      kind,
    })),
    [{ row: 2, field: "description", kind: "lost-optional-field" }],
  );

  const rowWithoutDescription = { ...expectedFullResults[1] };
  delete rowWithoutDescription.description;
  const accepted = await assertConnectorReplayRowEncoding(
    (fetch) =>
      deterministicMapperFactory(fetch, { stripOptionalDescription: true }),
    {
      endpoint,
      queryParameter,
      owner,
      expected: {
        ...expectedBasePage,
        results: [expectedFullResults[0], rowWithoutDescription],
      },
    },
  );
  assert.equal(accepted.outcome, "matched");
});

test("distinguishes dropping a row and allows callers to specify expected dropped count", async () => {
  const mismatch = await checkConnectorReplayRowEncoding(
    (fetch) =>
      deterministicMapperFactory(fetch, { dropRowWithLoneSurrogate: true }),
    {
      endpoint,
      queryParameter,
      owner,
      expected: expectedBasePage,
    },
  );
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.outcome, "dropped-row");
  assert.equal(mismatch.actualDropped, 1);
  assert.deepEqual(
    mismatch.disagreements.map(({ row, field, kind }) => ({
      row,
      field,
      kind,
    })),
    [
      { row: null, field: "dropped", kind: "metadata-mismatch" },
      { row: 2, field: "$row", kind: "dropped-row" },
    ],
  );

  const accepted = await assertConnectorReplayRowEncoding(
    (fetch) =>
      deterministicMapperFactory(fetch, { dropRowWithLoneSurrogate: true }),
    {
      endpoint,
      queryParameter,
      owner,
      expected: {
        ...expectedBasePage,
        results: [expectedFullResults[0]],
        dropped: 1,
      },
    },
  );
  assert.equal(accepted.outcome, "matched");
  assert.equal(accepted.expectedDropped, 1);
  assert.equal(accepted.actualDropped, 1);
});

test("distinguishes losing the entire response without dumping body text", async () => {
  const report = await checkConnectorReplayRowEncoding(
    (fetch) => deterministicMapperFactory(fetch, { failWholeResponse: true }),
    {
      endpoint,
      queryParameter,
      owner,
      expected: expectedBasePage,
    },
  );
  assert.equal(report.ok, false);
  assert.equal(report.outcome, "lost-response");
  assert.equal(report.failureKind, "bad-response");
  assert.equal(report.actualDropped, null);
  assert.deepEqual(
    report.disagreements.map(({ row, field, kind }) => ({
      row,
      field,
      kind,
    })),
    [{ row: null, field: "$response", kind: "lost-response" }],
  );

  let caught;
  try {
    await assertConnectorReplayRowEncoding(
      (fetch) => deterministicMapperFactory(fetch, { failWholeResponse: true }),
      {
        endpoint,
        queryParameter,
        owner,
        expected: expectedBasePage,
      },
    );
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error);
  assert.match(caught.message, /lost-response/);
  assert.doesNotMatch(caught.message, /Outil multilingue/);
  assert.doesNotMatch(caught.message, /Surrogate Check/);
});

test("reports row order, pagination metadata, and field value disagreements without dumping bodies", async () => {
  const reordered = await checkConnectorReplayRowEncoding(
    (fetch) => deterministicMapperFactory(fetch, { reverseOrder: true }),
    { endpoint, queryParameter, owner, expected: expectedBasePage },
  );
  assert.equal(reordered.ok, false);
  assert.equal(reordered.outcome, "mismatch");
  assert.deepEqual(
    reordered.disagreements.map(({ row, field, kind }) => ({
      row,
      field,
      kind,
    })),
    [
      { row: 1, field: "$row", kind: "order-mismatch" },
      { row: 2, field: "$row", kind: "order-mismatch" },
    ],
  );

  const badMeta = await checkConnectorReplayRowEncoding(
    (fetch) =>
      deterministicMapperFactory(fetch, {
        wrongMore: true,
        wrongTotal: true,
        wrongDroppedCount: true,
      }),
    { endpoint, queryParameter, owner, expected: expectedBasePage },
  );
  assert.equal(badMeta.ok, false);
  assert.equal(badMeta.outcome, "mismatch");
  assert.deepEqual(
    badMeta.disagreements.map(({ row, field, kind }) => ({
      row,
      field,
      kind,
    })),
    [
      { row: null, field: "more", kind: "metadata-mismatch" },
      { row: null, field: "total.count", kind: "metadata-mismatch" },
      { row: null, field: "total.exact", kind: "metadata-mismatch" },
      { row: null, field: "dropped", kind: "metadata-mismatch" },
    ],
  );

  const badField = await checkConnectorReplayRowEncoding(
    (fetch) =>
      deterministicMapperFactory(fetch, { corruptSupplementary: true }),
    { endpoint, queryParameter, owner, expected: expectedBasePage },
  );
  assert.equal(badField.ok, false);
  assert.equal(badField.outcome, "mismatch");
  assert.deepEqual(
    badField.disagreements.map(({ row, field, kind }) => ({
      row,
      field,
      kind,
    })),
    [{ row: 2, field: "description", kind: "value-mismatch" }],
  );
  const serialized = JSON.stringify(badField);
  assert.doesNotMatch(serialized, /Outil multilingue/);
  assert.doesNotMatch(serialized, /beside unpaired/);
});

test("supports caller-supplied raw JSON text fixture with escaped unpaired low surrogate", async () => {
  const customRawText =
    '{"items":[{"source":"synthetic-catalog","name":"Low \\uDC00 𠮷","listingUrl":"https://items.example.test/low-1","scores":[]}],"more":false}';
  const expected = {
    results: JSON.parse(customRawText).items,
    dropped: 0,
    more: false,
  };
  const report = await assertConnectorReplayRowEncoding(
    (fetch) => deterministicMapperFactory(fetch),
    {
      endpoint,
      queryParameter,
      rawText: customRawText,
      expected,
    },
  );
  assert.equal(report.ok, true);
  assert.equal(report.outcome, "matched");
});

test("rejects invalid helper options", async () => {
  await assert.rejects(
    checkConnectorReplayRowEncoding(null, {
      endpoint,
      expected: expectedBasePage,
    }),
    TypeError,
  );
  await assert.rejects(
    checkConnectorReplayRowEncoding(
      (fetch) => deterministicMapperFactory(fetch),
      { endpoint: "not-a-url", expected: expectedBasePage },
    ),
    RangeError,
  );
  await assert.rejects(
    checkConnectorReplayRowEncoding(
      (fetch) => deterministicMapperFactory(fetch),
      {
        endpoint,
        expected: { results: [], dropped: -1, more: false },
      },
    ),
    TypeError,
  );
});
