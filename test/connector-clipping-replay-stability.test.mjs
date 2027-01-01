import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const SEARCH_URL = "https://catalog.example.test/search?q=clipping";
const SAVED_URL = "https://catalog.example.test/saved?q=clipping";
const SPOOL = "\u{1F9F5}"; // 🧵 (2 UTF-16 code units)
const COMPASS = "\u{1F9ED}"; // 🧭 (2 UTF-16 code units)

const hasLoneSurrogate = (text) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
    text,
  );

function makeCandidate(overrides = {}) {
  return {
    source: "synthetic-catalog",
    name: "valid name",
    listingUrl: "https://items.example.test/listing-1",
    description: "valid description",
    provider: "Synthetic Provider",
    repo: "github.com/example-org/clipping-skills",
    path: "skills/clipping",
    sourceVersion: "v1.2.3",
    scores: [
      { label: "quality", value: 8.5, max: 10 },
      { label: "tier", value: "gold" },
    ],
    official: { basis: "maintainer list" },
    tags: ["offline", SPOOL],
    categories: ["testing"],
    ...overrides,
  };
}

function validatePage(rows) {
  const accepted = [];
  let dropped = 0;
  for (const row of rows) {
    const listing = checkListing(row);
    if (listing === null) {
      dropped += 1;
      continue;
    }
    accepted.push(listing);
  }
  return { accepted, dropped };
}

test("checkListing keeps clipped name and description stable across passes for boundary whitespace and non-BMP characters", async (t) => {
  for (const [field, limit] of [
    ["name", 200],
    ["description", 2000],
  ]) {
    await t.test(`${field} (${limit} UTF-16 units)`, () => {
      const internal = "alpha   beta\u00A0gamma";
      const pad = (n) => "x".repeat(n);

      const cases = [
        {
          label: "boundary ends with a single ASCII space",
          input: `${internal} ${pad(limit - internal.length - 2)} tail`,
          expected: `${internal} ${pad(limit - internal.length - 2)}`,
        },
        {
          label: "boundary ends with several ASCII spaces",
          input: `${internal} ${pad(limit - internal.length - 6)}     tail`,
          expected: `${internal} ${pad(limit - internal.length - 6)}`,
        },
        {
          label: "boundary ends with mixed Unicode whitespace",
          input: `${internal} ${pad(limit - internal.length - 6)} \u00A0\u2003\u3000 tail`,
          expected: `${internal} ${pad(limit - internal.length - 6)}`,
        },
        {
          label: "boundary ends with an exact non-BMP character",
          input: `${internal} ${pad(limit - internal.length - 3)}${SPOOL} tail`,
          expected: `${internal} ${pad(limit - internal.length - 3)}${SPOOL}`,
        },
        {
          label: "boundary splits a non-BMP character",
          input: `${internal} ${pad(limit - internal.length - 2)}${SPOOL}tail`,
          expected: `${internal} ${pad(limit - internal.length - 2)}`,
        },
        {
          label: "single space immediately precedes a split non-BMP character",
          input: `${internal} ${pad(limit - internal.length - 3)} ${SPOOL}tail`,
          expected: `${internal} ${pad(limit - internal.length - 3)}`,
        },
        {
          label:
            "several whitespace characters precede a split non-BMP character",
          input: `${internal} ${pad(limit - internal.length - 6)} \u00A0\u2003 ${COMPASS}tail`,
          expected: `${internal} ${pad(limit - internal.length - 6)}`,
        },
        {
          label:
            "complete non-BMP character followed by trailing spaces at the boundary",
          input: `${internal} ${pad(limit - internal.length - 6)}${SPOOL}   tail`,
          expected: `${internal} ${pad(limit - internal.length - 6)}${SPOOL}`,
        },
        {
          label: "exact UTF-16 limit with leading and trailing input spaces",
          input: `   ${internal} ${pad(limit - internal.length - 1)}   `,
          expected: `${internal} ${pad(limit - internal.length - 1)}`,
        },
        {
          label: "exact UTF-16 limit filled with non-BMP pairs",
          input: SPOOL.repeat(limit / 2),
          expected: SPOOL.repeat(limit / 2),
        },
        {
          label: "non-BMP pair followed by space and split non-BMP pair",
          input: `${SPOOL.repeat(limit / 2 - 1)} ${COMPASS}tail`,
          expected: SPOOL.repeat(limit / 2 - 1),
        },
        {
          label:
            "single leading character followed by spaces spanning the full boundary",
          input: `a${" ".repeat(limit)}tail`,
          expected: "a",
        },
      ];

      for (const { label, input, expected } of cases) {
        const candidate = makeCandidate({ [field]: input });
        const firstPass = checkListing(candidate);
        assert.ok(firstPass, `${field}: ${label} should be accepted`);
        assert.equal(firstPass[field], expected, `${field}: ${label}`);
        assert.ok(
          firstPass[field].length <= limit,
          `${field}: ${label} stays within ${limit} UTF-16 code units`,
        );
        assert.equal(
          hasLoneSurrogate(firstPass[field]),
          false,
          `${field}: ${label} has no lone surrogates`,
        );
        assert.equal(
          firstPass[field].includes("\uFFFD"),
          false,
          `${field}: ${label} has no replacement character`,
        );
        assert.equal(
          firstPass[field],
          firstPass[field].trim(),
          `${field}: ${label} has no leading or trailing whitespace`,
        );

        const secondDirect = checkListing(firstPass);
        assert.deepEqual(
          secondDirect,
          firstPass,
          `${field}: ${label} stays identical on direct second pass`,
        );

        const replayedJson = JSON.parse(JSON.stringify(firstPass));
        const secondAfterJson = checkListing(replayedJson);
        assert.deepEqual(
          secondAfterJson,
          firstPass,
          `${field}: ${label} stays identical after JSON round-trip`,
        );
      }
    });
  }
});

test("checkListing keeps exact 200 and 2000 limits and preserves refusal behavior", () => {
  const exactName = `a   b${"c".repeat(195)}`;
  const exactDescription = `lead   mid\u00A0part${"d".repeat(1985)}`;
  assert.equal(exactName.length, 200);
  assert.equal(exactDescription.length, 2000);

  const exact = checkListing(
    makeCandidate({ name: exactName, description: exactDescription }),
  );
  assert.ok(exact);
  assert.equal(exact.name, exactName);
  assert.equal(exact.description, exactDescription);
  assert.deepEqual(checkListing(JSON.parse(JSON.stringify(exact))), exact);

  const refusedInputs = [
    makeCandidate({ name: "     " }),
    makeCandidate({ name: " \u0000\u200F\u202E " }),
    makeCandidate({ listingUrl: "http://items.example.test/insecure" }),
    makeCandidate({ scores: "not-an-array" }),
  ];
  for (const invalid of refusedInputs) {
    assert.equal(checkListing(invalid), null);
  }
});

test("JSON replay keeps names, descriptions, neighboring scores, and accepted row counts stable across passes", async () => {
  const row1NameExpected = `first   row ${"n".repeat(187)}`;
  const row1DescExpected = `keep   internal\u00A0spaces ${"d".repeat(1972)}`;
  const row2NameExpected = `second   row ${"m".repeat(184)}`;
  const row2DescExpected = `exact   pair ${"e".repeat(1985)}${SPOOL}`;
  const row4NameExpected = `fourth  row ${"k".repeat(183)}${COMPASS}`;
  const row4DescExpected = `split   after spaces ${"f".repeat(1974)}`;

  const rawRows = [
    makeCandidate({
      name: `${row1NameExpected} trailing`,
      listingUrl: "https://items.example.test/row-1",
      description: `${row1DescExpected}   \u00A0\u2003tail`,
      scores: [
        { label: "quality", value: 9.4, max: 10 },
        { label: "popularity", value: "high" },
      ],
    }),
    makeCandidate({
      name: `${row2NameExpected}  ${SPOOL}tail`,
      listingUrl: "https://items.example.test/row-2",
      description: `${row2DescExpected}   tail`,
      scores: [{ label: "downloads", value: 420 }],
      tags: ["boundary", SPOOL],
    }),
    makeCandidate({
      name: "  \u0000  ",
      listingUrl: "https://items.example.test/dropped-blank-name",
      description: `${"z".repeat(2005)}`,
      scores: [{ label: "ignored", value: 1, max: 5 }],
    }),
    makeCandidate({
      name: `${row4NameExpected}   tail`,
      listingUrl: "https://items.example.test/row-4",
      description: `${row4DescExpected}  \u3000 ${COMPASS}tail`,
      scores: [
        { label: "rank", value: 1, max: 5 },
        { label: "freshness", value: 99, max: 100 },
      ],
    }),
    makeCandidate({
      name: "dropped-bad-url",
      listingUrl: "http://items.example.test/dropped-http",
      description: "should be dropped",
      scores: [{ label: "rank", value: 2, max: 5 }],
    }),
  ];

  const firstSavedFixture = {
    source: "synthetic-catalog",
    exchanges: [
      {
        request: { method: "GET", url: SEARCH_URL, auth: "none" },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: { results: rawRows },
        },
      },
    ],
  };

  const pass1Fetch = createReplayFetch(firstSavedFixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const pass1Response = await requestJson(pass1Fetch, SEARCH_URL, {
    now: () => 0,
  });
  assert.equal(pass1Response.ok, true);
  if (!pass1Response.ok) return;
  pass1Fetch.assertComplete?.();

  const pass1 = validatePage(pass1Response.body.results);
  assert.equal(pass1.accepted.length, 3);
  assert.equal(pass1.dropped, 2);

  assert.equal(pass1.accepted[0].name, row1NameExpected);
  assert.equal(pass1.accepted[0].description, row1DescExpected);
  assert.deepEqual(pass1.accepted[0].scores, [
    { label: "quality", value: 9.4, max: 10 },
    { label: "popularity", value: "high" },
  ]);

  assert.equal(pass1.accepted[1].name, row2NameExpected);
  assert.equal(pass1.accepted[1].description, row2DescExpected);
  assert.equal(pass1.accepted[1].description.length, 2000);
  assert.deepEqual(pass1.accepted[1].scores, [
    { label: "downloads", value: 420 },
  ]);

  assert.equal(pass1.accepted[2].name, row4NameExpected);
  assert.equal(pass1.accepted[2].description, row4DescExpected);
  assert.deepEqual(pass1.accepted[2].scores, [
    { label: "rank", value: 1, max: 5 },
    { label: "freshness", value: 99, max: 100 },
  ]);

  // Save the validated listings into a second JSON replay fixture and re-check them.
  const secondSavedFixture = {
    source: "synthetic-catalog",
    exchanges: [
      {
        request: { method: "GET", url: SAVED_URL, auth: "none" },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: { results: JSON.parse(JSON.stringify(pass1.accepted)) },
        },
      },
    ],
  };

  const pass2Fetch = createReplayFetch(secondSavedFixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const pass2Response = await requestJson(pass2Fetch, SAVED_URL, {
    now: () => 0,
  });
  assert.equal(pass2Response.ok, true);
  if (!pass2Response.ok) return;
  pass2Fetch.assertComplete?.();

  const pass2 = validatePage(pass2Response.body.results);
  assert.equal(pass2.accepted.length, pass1.accepted.length);
  assert.equal(pass2.dropped, 0);
  assert.deepEqual(pass2.accepted, pass1.accepted);

  for (let i = 0; i < pass1.accepted.length; i += 1) {
    assert.equal(pass2.accepted[i].name, pass1.accepted[i].name);
    assert.equal(pass2.accepted[i].description, pass1.accepted[i].description);
    assert.deepEqual(pass2.accepted[i].scores, pass1.accepted[i].scores);
    assert.equal(hasLoneSurrogate(pass2.accepted[i].name), false);
    assert.equal(hasLoneSurrogate(pass2.accepted[i].description), false);
  }

  // Replaying the original raw fixture again yields identical accepted/dropped counts and rows.
  const repeatRawFetch = createReplayFetch(firstSavedFixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const repeatRawResponse = await requestJson(repeatRawFetch, SEARCH_URL, {
    now: () => 0,
  });
  assert.equal(repeatRawResponse.ok, true);
  if (!repeatRawResponse.ok) return;
  repeatRawFetch.assertComplete?.();

  const repeatRaw = validatePage(repeatRawResponse.body.results);
  assert.equal(repeatRaw.accepted.length, pass1.accepted.length);
  assert.equal(repeatRaw.dropped, pass1.dropped);
  assert.deepEqual(repeatRaw.accepted, pass1.accepted);
});
