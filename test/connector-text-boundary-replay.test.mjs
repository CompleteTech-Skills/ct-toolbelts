import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const endpoint = "https://catalog.example.test/search?q=thread";
const supplementary = "🧵";

function candidate(name, description) {
  return {
    source: "synthetic-catalog",
    name,
    listingUrl: "https://items.example.test/sparse-thread",
    description,
    provider: "München 東京",
    repo: "github.com/example-org/thread-skills",
    path: "skills/thread",
    sourceVersion: "v2.1",
    scores: [{ label: "quality", value: 8.5, max: 10 }],
    official: { basis: "maintainer list" },
    tags: ["café", "🧵"],
    categories: ["documentation"],
  };
}

test("checkListing keeps the longest complete UTF-16 bounded prefix", () => {
  for (const [field, maximum] of [
    ["name", 200],
    ["description", 2000],
  ]) {
    const exactAscii = "a".repeat(maximum);
    const multilingual = "漢字 café — 東京";
    const cases = [
      [exactAscii, exactAscii],
      [`${"a".repeat(maximum)}x`, exactAscii],
      [supplementary.repeat(maximum / 2), supplementary.repeat(maximum / 2)],
      [`${"a".repeat(maximum - 1)}${supplementary}`, "a".repeat(maximum - 1)],
      [
        supplementary.repeat(maximum / 2 + 1),
        supplementary.repeat(maximum / 2),
      ],
      [multilingual, multilingual],
    ];

    for (const [input, expected] of cases) {
      const values = candidate("valid name", "valid description");
      values[field] = input;
      const checked = checkListing(values);
      assert.ok(checked, `${field} validates`);
      assert.equal(checked[field], expected, `${field} boundary`);
      assert.ok(
        !checked[field].includes("\uFFFD"),
        `${field} has no replacement character`,
      );
      assert.equal(
        checkListing(checked)?.[field],
        expected,
        `${field} repeated validation`,
      );
    }
  }
});

test("saved response replay keeps clipped listing text and metadata stable", async () => {
  const raw = candidate(
    `${"n".repeat(199)}${supplementary}tail`,
    `${"d".repeat(1999)}${supplementary}tail`,
  );
  const saved = {
    source: "synthetic-catalog",
    exchanges: [
      {
        request: { method: "GET", url: endpoint, auth: "none" },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: { results: [raw] },
        },
      },
    ],
  };
  const replay = createReplayFetch(saved);
  const response = await requestJson(replay, endpoint, { now: () => 0 });
  assert.equal(response.ok, true);
  if (!response.ok) return;
  const listing = checkListing(response.body.results[0]);
  assert.ok(listing);
  assert.equal(listing.name, "n".repeat(199));
  assert.equal(listing.description, "d".repeat(1999));

  const roundTripped = JSON.parse(JSON.stringify(listing));
  assert.deepEqual(checkListing(roundTripped), listing);
  assert.deepEqual(roundTripped.scores, [
    { label: "quality", value: 8.5, max: 10 },
  ]);
  assert.equal(roundTripped.source, "synthetic-catalog");
  assert.equal(roundTripped.provider, "München 東京");
  assert.equal(roundTripped.repo, "github.com/example-org/thread-skills");
  assert.equal(roundTripped.path, "skills/thread");
  assert.equal(roundTripped.sourceVersion, "v2.1");
  assert.deepEqual(roundTripped.official, { basis: "maintainer list" });
  assert.deepEqual(roundTripped.tags, ["café", "🧵"]);
  assert.deepEqual(roundTripped.categories, ["documentation"]);
});
