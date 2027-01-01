import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const name = "audit";
const web = { repo: "github.com/example-org/web-checks", path: "skills/audit" };
const docs = { repo: "github.com/example-org/doc-checks", path: "tools/audit" };
const webContent = { contentHash: "a".repeat(64) };
const docsContent = { contentHash: "b".repeat(64) };
const fullWeb = { ...web, ...webContent };
const fullDocs = { ...docs, ...docsContent };

function checkSnapshot(label, evidence, membership) {
  const bySite = {};
  for (const [source, fields] of Object.entries(evidence)) {
    bySite[source] = {
      source,
      name,
      listingUrl: `https://${source}.example.test/skills/${name}`,
      scores: [],
      ...fields,
    };
  }

  // Each site has one fixed listing, so the table specifies every retained row.
  const expected = membership.map(([origin, foundOn]) => ({
    name,
    origin,
    foundOn,
    listings: foundOn.map((site) => bySite[site]),
  }));
  const input = Object.values(bySite);
  const merged = mergeListings(structuredClone(input));
  assert.deepEqual(
    merged.map(({ id, ...group }) => group),
    expected,
    label,
  );
  assert.deepEqual(
    mergeListings(structuredClone(input).reverse()),
    merged,
    `${label} with reversed input`,
  );
}

test("same-named skills follow current locations and content as sites trade origins", () => {
  checkSnapshot(
    "atlas and birch each identify one folder",
    { atlas: fullWeb, birch: fullDocs, cedar: webContent, dune: docsContent },
    [
      [web, ["atlas", "cedar"]],
      [docs, ["birch", "dune"]],
    ],
  );

  checkSnapshot(
    "atlas hides the web origin but both web listings still match by content",
    {
      atlas: webContent,
      birch: fullDocs,
      cedar: webContent,
      dune: docsContent,
    },
    [
      [null, ["atlas", "cedar"]],
      [docs, ["birch", "dune"]],
    ],
  );

  checkSnapshot(
    "atlas has only a name and belongs to neither known folder",
    { atlas: {}, birch: fullDocs, cedar: fullWeb, dune: docsContent },
    [
      [null, ["atlas"]],
      [docs, ["birch", "dune"]],
      [web, ["cedar"]],
    ],
  );

  checkSnapshot(
    "cedar and dune supply the locations and atlas regains its content match",
    { atlas: webContent, birch: docsContent, cedar: fullWeb, dune: fullDocs },
    [
      [web, ["atlas", "cedar"]],
      [docs, ["birch", "dune"]],
    ],
  );

  checkSnapshot(
    "cedar and dune exchange folders at their existing URLs",
    { atlas: webContent, birch: docsContent, cedar: fullDocs, dune: fullWeb },
    [
      [web, ["atlas", "dune"]],
      [docs, ["birch", "cedar"]],
    ],
  );
});
