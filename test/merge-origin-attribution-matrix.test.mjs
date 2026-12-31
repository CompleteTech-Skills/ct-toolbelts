import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { listingAttributionRows } from "../packages/core/src/listing-attribution-rows.ts";

const listing = (source, name, overrides = {}) => ({
  source,
  name,
  listingUrl: `https://${source}.example/${name}`,
  ...overrides,
});

const input = [
  listing("alpha", "audit", {
    repo: "github.com/example/skills",
    path: "skills/audit",
    contentHash: "sha256:folder-a",
    listingUrl: "https://alpha.example/audit?page=1",
  }),
  listing("alpha", "audit mirror", {
    repo: "github.com/example/skills",
    path: "skills/audit",
    contentHash: "sha256:folder-a",
    listingUrl: "https://alpha.example/audit?page=2",
  }),
  listing("beta", "audit fork", {
    repo: "github.com/example/skills",
    path: "skills/audit-fork",
    contentHash: "sha256:folder-a",
    listingUrl: "https://beta.example/audit-fork",
  }),
  listing("delta", "content copy", { contentHash: "sha256:folder-a" }),
  listing("gamma", "unindexed audit"),
];

test("shows each original listing's coordinates, content match, or unresolved origin", () => {
  const rows = listingAttributionRows(mergeListings(input));

  assert.equal(rows.length, 4);
  const alphaFolder = rows.find((row) =>
    row.observations.some((observation) =>
      observation.listingUrl.includes("page=1"),
    ),
  );
  const betaFolder = rows.find((row) =>
    row.observations.some((observation) => observation.source === "beta"),
  );
  const contentOnly = rows.find((row) =>
    row.observations.some((observation) => observation.source === "delta"),
  );
  const nameOnly = rows.find((row) =>
    row.observations.some((observation) => observation.source === "gamma"),
  );

  assert.deepEqual(alphaFolder.origin, {
    status: "resolved",
    repo: "github.com/example/skills",
    path: "skills/audit",
    foundOn: ["alpha"],
  });
  assert.deepEqual(alphaFolder.observations, [
    {
      source: "alpha",
      listingUrl: "https://alpha.example/audit?page=1",
      attribution: "repository-and-path",
      repo: "github.com/example/skills",
      path: "skills/audit",
    },
    {
      source: "alpha",
      listingUrl: "https://alpha.example/audit?page=2",
      attribution: "repository-and-path",
      repo: "github.com/example/skills",
      path: "skills/audit",
    },
  ]);
  assert.deepEqual(betaFolder.origin, {
    status: "resolved",
    repo: "github.com/example/skills",
    path: "skills/audit-fork",
    foundOn: ["beta"],
  });
  assert.deepEqual(contentOnly.origin, {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["delta"],
  });
  assert.deepEqual(contentOnly.observations, [
    {
      source: "delta",
      listingUrl: "https://delta.example/content copy",
      attribution: "matching-content",
    },
  ]);
  assert.deepEqual(nameOnly.origin, {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["gamma"],
  });
  assert.deepEqual(nameOnly.observations, [
    {
      source: "gamma",
      listingUrl: "https://gamma.example/unindexed audit",
      attribution: "unresolved",
    },
  ]);
});

test("keeps hidden listings repository-free when content matches one origin", () => {
  const inputs = [
    listing("known", "skill", {
      repo: "github.com/example/skills",
      path: "skills/skill",
      contentHash: "sha256:known",
    }),
    listing("hidden", "renamed", { contentHash: "sha256:known" }),
  ];
  const rows = listingAttributionRows(mergeListings(inputs));
  const hidden = rows
    .flatMap((row) => row.observations)
    .find((item) => item.source === "hidden");

  assert.deepEqual(hidden, {
    source: "hidden",
    listingUrl: "https://hidden.example/renamed",
    attribution: "matching-content",
  });
  assert.equal("repo" in hidden, false);
  assert.equal("path" in hidden, false);
});

test("returns stable rows under input permutation", () => {
  const expected = listingAttributionRows(mergeListings(input));
  assert.deepEqual(
    listingAttributionRows(mergeListings([...input].reverse())),
    expected,
  );
});
