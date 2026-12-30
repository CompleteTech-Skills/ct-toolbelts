import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";

const COMMIT = "a".repeat(40);
const REPO = "github.com/example-org/skills";

function listing(source, name, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${encodeURIComponent(name)}`,
    ...overrides,
  };
}

function roundTrip(merged, commit = COMMIT) {
  const converted = mergeOriginToBeltDiscovery(merged, commit);
  assert.equal(converted.status, "converted");
  const yaml = [
    "format_version: 1",
    "name: discovered",
    "version: 1.0.0",
    "items:",
    `  - kind: skill`,
    `    name: ${converted.item.name}`,
    `    repo: ${converted.item.repo}`,
    `    path: ${converted.item.path}`,
    `    commit: ${converted.item.commit}`,
    `    found_on: [${converted.item.found_on.join(", ")}]`,
  ].join("\n");
  const parsed = readBelt(yaml, "discovered");
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.deepEqual(parsed.belt.items, [converted.item]);
  return converted.item;
}

test("round-trips three sites and repeated pages with distinct sorted sources", () => {
  const repeated = listing("skills.sh", "audit", {
    repo: REPO,
    path: "skills/audit",
    listingUrl: "https://skills.sh/audit?page=2",
  });
  const merged = mergeListings([
    listing("skillsmp", "audit", { repo: REPO, path: "skills/audit" }),
    repeated,
    { ...repeated, listingUrl: "https://skills.sh/audit?page=3" },
    listing("agentskill.sh", "audit", { repo: REPO, path: "skills/audit" }),
  ])[0];
  assert.deepEqual(roundTrip(merged).found_on, [
    "agentskill.sh",
    "skills.sh",
    "skillsmp",
  ]);
});

test("converts same-name folders separately", () => {
  const merged = mergeListings([
    listing("alpha", "same", { repo: REPO, path: "one" }),
    listing("beta", "same", { repo: REPO, path: "two" }),
  ]);
  assert.equal(merged.length, 2);
  assert.deepEqual(
    merged.map((entry) => roundTrip(entry).path),
    ["one", "two"],
  );
});

test("uses resolved origin for a hidden-origin match", () => {
  const merged = mergeListings([
    listing("visible", "hidden-match", {
      repo: REPO,
      path: "skills/hidden-match",
      contentHash: "sha256:shared",
    }),
    listing("hidden", "hidden-match", {
      contentHash: "sha256:shared",
    }),
  ])[0];
  assert.deepEqual(roundTrip(merged), {
    kind: "skill",
    name: "hidden-match",
    repo: REPO,
    path: "skills/hidden-match",
    commit: COMMIT,
    found_on: ["hidden", "visible"],
  });
});

test("reports unresolved origins without producing an item", () => {
  const ambiguous = {
    id: "merged-ambiguous",
    name: "same",
    origin: null,
    foundOn: ["alpha", "beta"],
    listings: [
      listing("alpha", "same", { repo: REPO, path: "one" }),
      listing("beta", "same", {
        repo: "github.com/other/skills",
        path: "one",
      }),
    ],
  };
  const result = mergeOriginToBeltDiscovery(ambiguous, COMMIT);
  assert.deepEqual(result, {
    status: "unresolved",
    reason: "multiple-repositories",
    foundOn: ["alpha", "beta"],
  });
});

test("reports source identifiers that cannot fit belt metadata", () => {
  const invalidName = mergeListings([
    listing("Bad_Source", "skill", { repo: REPO, path: "skill" }),
  ])[0];
  assert.deepEqual(mergeOriginToBeltDiscovery(invalidName, COMMIT), {
    status: "unrepresentable-source",
    source: "Bad_Source",
  });

  const tooMany = mergeListings(
    ["a", "b", "c", "d", "e", "f"].map((source) =>
      listing(source, "skill", { repo: REPO, path: "skill" }),
    ),
  )[0];
  assert.deepEqual(mergeOriginToBeltDiscovery(tooMany, COMMIT), {
    status: "too-many-sources",
    count: 6,
    limit: 5,
  });
});
