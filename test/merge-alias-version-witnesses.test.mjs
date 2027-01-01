import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainListingMergeWitnesses } from "../packages/core/src/merge-listing-witnesses.ts";
import { describeAlternateNameProvenance } from "../packages/core/src/merge-alternate-name-provenance.ts";
import { describeMergedListingVersions } from "../packages/core/src/merged-listing-version-disclosure.ts";

const repository = "github.com/example/skills";
const skillPath = "skills/renamed-auditor";
const contentHash = "sha256:renamed-auditor-content";

const input = [
  {
    source: "alpha",
    name: "old-auditor",
    sourceVersion: "1.0.0",
    listingUrl: "https://alpha.example/old-auditor",
    repo: repository,
    path: skillPath,
    contentHash,
  },
  {
    source: "beta",
    name: "renamed-auditor",
    sourceVersion: "2.0.0",
    listingUrl: "https://beta.example/renamed-auditor",
    repo: repository,
    path: skillPath,
    contentHash,
  },
  {
    source: "gamma",
    name: "renamed-auditor",
    sourceVersion: "3.0.0",
    listingUrl: "https://gamma.example/renamed-auditor",
    contentHash,
  },
  {
    source: "delta",
    name: "renamed-auditor",
    sourceVersion: "9.0.0",
    listingUrl: "https://delta.example/renamed-auditor-copy",
    repo: repository,
    path: "skills/other-auditor",
    contentHash: "sha256:different-auditor-content",
  },
];

function describe(inputListings) {
  const merged = mergeListings(inputListings);
  return {
    merged,
    witnesses: explainListingMergeWitnesses(inputListings, merged),
    names: merged.map((listing) => describeAlternateNameProvenance(listing)),
    versions: merged.map((listing) => describeMergedListingVersions(listing)),
  };
}

function recordsForGroup(group) {
  return input.filter((listing) => group.listings.includes(listing));
}

function assertVersionsTraceToRecords(disclosure, records) {
  for (const version of disclosure.versions) {
    const matching = records.filter(
      (listing) => listing.sourceVersion === version.sourceVersion,
    );
    assert.ok(matching.length > 0);
    assert.deepEqual(
      version.sources,
      [...new Set(matching.map((listing) => listing.source))].sort(),
    );
    assert.equal(version.listingCount, matching.length);
    assert.equal(version.siteCount, version.sources.length);
  }
  assert.deepEqual(
    disclosure.omittedSources,
    [
      ...new Set(
        records
          .filter((listing) => listing.sourceVersion === undefined)
          .map((listing) => listing.source),
      ),
    ].sort(),
  );
}

test("traces a renamed skill's names and revisions to their contributing listings", () => {
  const result = describe(input);
  assert.equal(result.merged.length, 2);

  const renamed = result.merged.find((group) =>
    group.foundOn.includes("alpha"),
  );
  const control = result.merged.find((group) =>
    group.foundOn.includes("delta"),
  );
  assert.ok(renamed);
  assert.ok(control);
  assert.equal(renamed.listings.length, 3);
  assert.deepEqual(renamed.origin, { repo: repository, path: skillPath });
  assert.deepEqual(renamed.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(control.foundOn, ["delta"]);
  assert.deepEqual(control.origin, {
    repo: repository,
    path: "skills/other-auditor",
  });

  const witness = result.witnesses.find((item) => item.id === renamed.id);
  assert.ok(witness);
  const hiddenWitness = witness.witnesses.find(
    (item) => item.listing.source === "gamma",
  );
  assert.ok(hiddenWitness);
  assert.deepEqual(hiddenWitness.evidence, [
    { listingUrl: "https://alpha.example/old-auditor", kind: "content-hash" },
    {
      listingUrl: "https://beta.example/renamed-auditor",
      kind: "content-hash",
    },
  ]);
  assert.deepEqual(hiddenWitness.connectedThrough, [
    "https://alpha.example/old-auditor",
  ]);

  const names = result.names.find((item) => item.id === renamed.id);
  assert.ok(names);
  assert.deepEqual(
    names.names.map(({ name, sources, listingUrls }) => ({
      name,
      sources,
      listingUrls,
    })),
    [
      {
        name: "old-auditor",
        sources: ["alpha"],
        listingUrls: ["https://alpha.example/old-auditor"],
      },
      {
        name: "renamed-auditor",
        sources: ["beta", "gamma"],
        listingUrls: [
          "https://beta.example/renamed-auditor",
          "https://gamma.example/renamed-auditor",
        ],
      },
    ],
  );
  assert.equal(
    names.names.find((item) => item.name === "old-auditor").isCanonical,
    true,
  );

  const versions = result.versions.find((item) => item.id === renamed.id);
  assert.ok(versions);
  assert.deepEqual(versions.versions, [
    {
      sourceVersion: "1.0.0",
      sources: ["alpha"],
      siteCount: 1,
      listingCount: 1,
    },
    {
      sourceVersion: "2.0.0",
      sources: ["beta"],
      siteCount: 1,
      listingCount: 1,
    },
    {
      sourceVersion: "3.0.0",
      sources: ["gamma"],
      siteCount: 1,
      listingCount: 1,
    },
  ]);
  assertVersionsTraceToRecords(versions, recordsForGroup(renamed));
  assertVersionsTraceToRecords(
    result.versions.find((item) => item.id === control.id),
    recordsForGroup(control),
  );
});

test("dropping only the old alias preserves the remaining origin and sites", () => {
  const remainingInput = input.filter((listing) => listing.source !== "alpha");
  const result = describe(remainingInput);
  assert.equal(result.merged.length, 2);

  const renamed = result.merged.find((group) =>
    group.foundOn.includes("gamma"),
  );
  const control = result.merged.find((group) =>
    group.foundOn.includes("delta"),
  );
  assert.ok(renamed);
  assert.ok(control);
  assert.deepEqual(renamed.origin, { repo: repository, path: skillPath });
  assert.deepEqual(renamed.foundOn, ["beta", "gamma"]);
  assert.deepEqual(
    renamed.listings.map((listing) => listing.listingUrl),
    remainingInput
      .filter(
        (listing) => listing.source === "beta" || listing.source === "gamma",
      )
      .map((listing) => listing.listingUrl)
      .sort(),
  );
  assert.deepEqual(control.foundOn, ["delta"]);

  const names = result.names.find((item) => item.id === renamed.id);
  assert.ok(names);
  assert.deepEqual(
    names.names.map((item) => item.name),
    ["renamed-auditor"],
  );
  assert.deepEqual(names.foundOn, ["beta", "gamma"]);
  const versions = result.versions.find((item) => item.id === renamed.id);
  assert.ok(versions);
  assert.deepEqual(
    versions.versions.map(({ sourceVersion, sources }) => [
      sourceVersion,
      sources,
    ]),
    [
      ["2.0.0", ["beta"]],
      ["3.0.0", ["gamma"]],
    ],
  );
  assertVersionsTraceToRecords(versions, renamed.listings);

  const witness = result.witnesses.find((item) => item.id === renamed.id);
  assert.ok(witness);
  assert.ok(
    witness.witnesses
      .find((item) => item.listing.source === "gamma")
      .evidence.some((item) => item.kind === "content-hash"),
  );
});
