import assert from "node:assert/strict";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const hash = (character) => character.repeat(64);

const raw = (source, overrides = {}) => ({
  source,
  name: "shared-skill",
  listingUrl: `https://${source}.example/skill`,
  scores: [],
  ...overrides,
});

const validate = (records) =>
  records.map((record) => {
    const checked = checkListing(record);
    assert.ok(checked, `expected ${record.source} to pass listing validation`);
    return checked;
  });

const describe = (groups) =>
  groups
    .map(({ origin, foundOn, listings }) => ({
      origin,
      foundOn,
      sources: listings.map(({ source }) => source),
    }))
    .sort((left, right) => left.sources[0].localeCompare(right.sources[0]));

test("validated optional fields resolve consistently across later batches", () => {
  const firstBatch = validate([
    raw("complete", {
      repo: "github.com/example/skills",
      path: "folder-one",
      contentHash: hash("a"),
    }),
    raw("missing-folder", { repo: "github.com/example/skills" }),
    raw("discarded-repo", {
      repo: "github.com/-invalid/skills",
      path: "discarded/folder",
      contentHash: hash("b"),
    }),
    raw("content-origin", {
      repo: "github.com/example/other-skills",
      path: "content-folder",
      contentHash: hash("c"),
    }),
    raw("repo-less-match", { contentHash: hash("c") }),
  ]);
  const laterBatch = validate([
    raw("second-folder", {
      repo: "github.com/example/skills",
      path: "folder-two",
    }),
  ]);

  const beforeSecondFolder = mergeListings(firstBatch);
  const accumulated = beforeSecondFolder.flatMap(({ listings }) => listings);
  const incremental = mergeListings([...accumulated, ...laterBatch]);
  const combined = mergeListings([...firstBatch, ...laterBatch]);

  assert.deepEqual(describe(incremental), describe(combined));
  assert.deepEqual(
    describe(incremental).filter(({ sources }) =>
      sources.some((source) =>
        ["complete", "missing-folder", "second-folder"].includes(source),
      ),
    ),
    [
      {
        origin: { repo: "github.com/example/skills", path: "folder-one" },
        foundOn: ["complete"],
        sources: ["complete"],
      },
      {
        origin: { repo: "github.com/example/skills" },
        foundOn: ["missing-folder"],
        sources: ["missing-folder"],
      },
      {
        origin: { repo: "github.com/example/skills", path: "folder-two" },
        foundOn: ["second-folder"],
        sources: ["second-folder"],
      },
    ],
  );
  assert.equal(
    beforeSecondFolder.find(({ foundOn }) => foundOn.includes("missing-folder"))
      ?.origin?.path,
    "folder-one",
  );

  const discarded = incremental.find(({ foundOn }) =>
    foundOn.includes("discarded-repo"),
  );
  assert.equal(discarded?.origin, null);
  assert.equal(discarded?.listings[0]?.repo, undefined);
  assert.equal(discarded?.listings[0]?.path, "discarded/folder");

  const contentMatch = incremental.find(({ foundOn }) =>
    foundOn.includes("repo-less-match"),
  );
  assert.deepEqual(contentMatch?.origin, {
    repo: "github.com/example/other-skills",
    path: "content-folder",
  });
  assert.deepEqual(contentMatch?.foundOn, [
    "content-origin",
    "repo-less-match",
  ]);

  assert.deepEqual(
    incremental
      .flatMap(({ listings }) => listings.map(({ source }) => source))
      .sort(),
    [
      "complete",
      "content-origin",
      "discarded-repo",
      "missing-folder",
      "repo-less-match",
      "second-folder",
    ],
  );
});
