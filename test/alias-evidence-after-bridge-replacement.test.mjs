import assert from "node:assert/strict";
import test from "node:test";
import { describeAliasListingPairs } from "../packages/core/src/merge-alias-listing-pairs.ts";
import { explainListingMergeWitnesses } from "../packages/core/src/merge-listing-witnesses.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const REPO = "github.com/example-org/skills";
const PATH = "skills/renamed-auditor";
const HASH = "sha256:renamed-auditor-content";

const listings = {
  origin: {
    source: "alpha",
    name: "old-auditor",
    listingUrl: "https://alpha.example/old-auditor",
    repo: REPO,
    path: PATH,
    contentHash: HASH,
  },
  contentBridge: {
    source: "beta",
    name: "renamed-auditor",
    listingUrl: "https://beta.example/renamed-auditor",
    contentHash: HASH,
  },
  alias: {
    source: "gamma",
    name: "renamed-auditor",
    listingUrl: "https://gamma.example/renamed-auditor",
    contentHash: HASH,
  },
  sameNameOtherSkill: {
    source: "gamma",
    name: "renamed-auditor",
    listingUrl: "https://gamma.example/renamed-auditor-copy",
    repo: REPO,
    path: "skills/other-auditor",
    contentHash: "sha256:other-auditor-content",
  },
};

function analyze(rows) {
  const merged = mergeListings(rows);
  return {
    merged,
    pairs: merged.map(describeAliasListingPairs),
    witnesses: explainListingMergeWitnesses(rows, merged),
  };
}

function groupContaining(state, listing) {
  const group = state.merged.find((entry) => entry.listings.includes(listing));
  assert.ok(group, `missing merged group for ${listing.source}`);
  return group;
}

function witnessFor(state, listing) {
  const explanation = state.witnesses.find((entry) =>
    entry.witnesses.some((witness) => witness.listing === listing),
  );
  assert.ok(explanation, `missing witness group for ${listing.source}`);
  const witness = explanation.witnesses.find(
    (entry) => entry.listing === listing,
  );
  assert.ok(witness);
  return witness;
}

test("alias listing pairs stay stable as the evidence bridge is replaced", () => {
  const initialRows = [
    listings.origin,
    listings.contentBridge,
    listings.alias,
    listings.sameNameOtherSkill,
  ];
  const replacement = {
    source: listings.contentBridge.source,
    name: listings.contentBridge.name,
    listingUrl: listings.contentBridge.listingUrl,
    repo: REPO,
    path: PATH,
  };
  const replacedRows = [
    listings.origin,
    replacement,
    listings.alias,
    listings.sameNameOtherSkill,
  ];

  const initial = analyze(initialRows);
  const replaced = analyze(replacedRows);
  const initialGroup = groupContaining(initial, listings.origin);
  const replacedGroup = groupContaining(replaced, listings.origin);

  assert.equal(initial.merged.length, 2);
  assert.equal(replaced.merged.length, 2);
  assert.deepEqual(initialGroup.origin, { repo: REPO, path: PATH });
  assert.deepEqual(replacedGroup.origin, { repo: REPO, path: PATH });
  assert.deepEqual(initialGroup.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(replacedGroup.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(
    groupContaining(initial, listings.sameNameOtherSkill).listings,
    [listings.sameNameOtherSkill],
  );
  assert.deepEqual(
    groupContaining(replaced, listings.sameNameOtherSkill).listings,
    [listings.sameNameOtherSkill],
  );

  const initialPairs = initial.pairs.find(
    (entry) => entry.id === initialGroup.id,
  );
  const replacedPairs = replaced.pairs.find(
    (entry) => entry.id === replacedGroup.id,
  );
  assert.ok(initialPairs);
  assert.ok(replacedPairs);
  assert.deepEqual(
    {
      name: replacedPairs.name,
      origin: replacedPairs.origin,
      foundOn: replacedPairs.foundOn,
      names: replacedPairs.names,
    },
    {
      name: initialPairs.name,
      origin: initialPairs.origin,
      foundOn: initialPairs.foundOn,
      names: initialPairs.names,
    },
  );
  assert.deepEqual(
    replacedPairs.names.map(({ name, listingPairs }) => ({
      name,
      listingPairs,
    })),
    [
      {
        name: "old-auditor",
        listingPairs: [
          {
            source: "alpha",
            listingUrl: listings.origin.listingUrl,
            count: 1,
          },
        ],
      },
      {
        name: "renamed-auditor",
        listingPairs: [
          {
            source: "beta",
            listingUrl: listings.contentBridge.listingUrl,
            count: 1,
          },
          {
            source: "gamma",
            listingUrl: listings.alias.listingUrl,
            count: 1,
          },
        ],
      },
    ],
  );

  const oldBridgeWitness = witnessFor(initial, listings.contentBridge);
  assert.deepEqual(oldBridgeWitness.evidence, [
    { listingUrl: listings.origin.listingUrl, kind: "content-hash" },
    { listingUrl: listings.alias.listingUrl, kind: "content-hash" },
  ]);
  assert.deepEqual(oldBridgeWitness.connectedThrough, [
    listings.origin.listingUrl,
  ]);

  const newBridgeWitness = witnessFor(replaced, replacement);
  assert.deepEqual(newBridgeWitness.evidence, [
    { listingUrl: listings.origin.listingUrl, kind: "repository-folder" },
  ]);
  assert.deepEqual(newBridgeWitness.connectedThrough, []);
  assert.deepEqual(witnessFor(replaced, listings.alias).evidence, [
    { listingUrl: listings.origin.listingUrl, kind: "content-hash" },
  ]);
  for (const listing of replacedGroup.listings) {
    assert.ok(
      replaced.witnesses
        .flatMap((entry) => entry.witnesses)
        .some((witness) => witness.listing === listing),
    );
    for (const witness of replaced.witnesses.flatMap(
      (entry) => entry.witnesses,
    )) {
      if (witness.listing !== listing) continue;
      assert.ok(
        witness.evidence.every((edge) =>
          replacedGroup.listings.some(
            (member) => member.listingUrl === edge.listingUrl,
          ),
        ),
      );
      assert.ok(
        witness.connectedThrough.every((url) =>
          replacedGroup.listings.some((member) => member.listingUrl === url),
        ),
      );
    }
  }

  const reversed = analyze([...replacedRows].reverse());
  assert.deepEqual(reversed.merged, replaced.merged);
  assert.deepEqual(reversed.pairs, replaced.pairs);
  assert.deepEqual(reversed.witnesses, replaced.witnesses);

  const noBridgeRows = [
    listings.origin,
    { ...listings.contentBridge },
    listings.alias,
    listings.sameNameOtherSkill,
  ];
  delete noBridgeRows[1].contentHash;
  const withoutBridge = analyze(noBridgeRows);
  assert.equal(withoutBridge.merged.length, 3);
  assert.deepEqual(groupContaining(withoutBridge, noBridgeRows[1]).listings, [
    noBridgeRows[1],
  ]);
  assert.deepEqual(groupContaining(withoutBridge, listings.origin).foundOn, [
    "alpha",
    "gamma",
  ]);
  assert.deepEqual(witnessFor(withoutBridge, noBridgeRows[1]).evidence, []);
});
