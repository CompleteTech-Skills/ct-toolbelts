import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainListingMergeWitnesses } from "../packages/core/src/merge-listing-witnesses.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";

const COMMIT = "c".repeat(40);
const REPO = "github.com/example-org/skills";
const HASH = "sha256:shared-skill-content";

const listings = {
  first: {
    source: "skillsmp",
    name: "audit-skill",
    listingUrl: "https://catalog.example/shared",
    repo: REPO,
    path: "skills/audit-skill",
    contentHash: HASH,
  },
  repeatedAddress: {
    source: "skills.sh",
    name: "audit-skill",
    listingUrl: "https://catalog.example/shared",
    repo: REPO,
    path: "skills/audit-skill",
  },
  contentOnly: {
    source: "agentskill.sh",
    name: "audit-skill",
    listingUrl: "https://agentskill.example/audit-skill",
    contentHash: HASH,
  },
  namesake: {
    source: "directory",
    name: "audit-skill",
    listingUrl: "https://directory.example/other-audit-skill",
    repo: REPO,
    path: "examples/audit-skill",
    contentHash: HASH,
  },
};

function analyze(input) {
  const merged = mergeListings(input);
  return {
    merged,
    witnesses: explainListingMergeWitnesses(input, merged),
  };
}

function witnessFor(explanation, listing) {
  const result = explanation.find((group) =>
    group.witnesses.some((witness) => witness.listing === listing),
  );
  assert.ok(result, `missing explanation for ${listing.source}`);
  const witness = result.witnesses.find((entry) => entry.listing === listing);
  assert.ok(witness);
  return { result, witness };
}

test("listing witnesses account for converted discovery sites as origins become ambiguous", async (t) => {
  await t.test(
    "three sites, including a repeated address and content-only evidence",
    () => {
      const input = [
        listings.first,
        listings.repeatedAddress,
        listings.contentOnly,
      ];
      const { merged, witnesses } = analyze(input);
      assert.equal(merged.length, 1);

      const group = merged[0];
      assert.deepEqual(group.foundOn, [
        "agentskill.sh",
        "skills.sh",
        "skillsmp",
      ]);
      const converted = mergeOriginToBeltDiscovery(group, COMMIT);
      assert.equal(converted.status, "converted");
      assert.equal(converted.item.commit, COMMIT);
      assert.deepEqual(converted.item.found_on, group.foundOn);

      const first = witnessFor(witnesses, listings.first).witness;
      const repeated = witnessFor(witnesses, listings.repeatedAddress).witness;
      const content = witnessFor(witnesses, listings.contentOnly).witness;
      assert.deepEqual(first.evidence, [
        { listingUrl: listings.contentOnly.listingUrl, kind: "content-hash" },
        {
          listingUrl: listings.repeatedAddress.listingUrl,
          kind: "repository-folder",
        },
      ]);
      assert.deepEqual(repeated.evidence, [
        { listingUrl: listings.first.listingUrl, kind: "repository-folder" },
      ]);
      assert.deepEqual(content.evidence, [
        { listingUrl: listings.first.listingUrl, kind: "content-hash" },
      ]);
      assert.deepEqual(content.connectedThrough, [listings.first.listingUrl]);
    },
  );

  await t.test(
    "a same-name folder and a second content origin keep ambiguity explicit",
    () => {
      const input = [
        listings.first,
        listings.repeatedAddress,
        listings.contentOnly,
        listings.namesake,
      ];
      const { merged, witnesses } = analyze(input);
      assert.equal(merged.length, 3);

      const primary = merged.find((group) =>
        group.listings.includes(listings.first),
      );
      const namesake = merged.find((group) =>
        group.listings.includes(listings.namesake),
      );
      const unresolved = merged.find((group) =>
        group.listings.includes(listings.contentOnly),
      );
      assert.ok(primary);
      assert.ok(namesake);
      assert.ok(unresolved);
      assert.deepEqual(
        primary.listings.map((listing) => listing.source),
        ["skills.sh", "skillsmp"],
      );
      assert.deepEqual(namesake.listings, [listings.namesake]);
      assert.deepEqual(unresolved.listings, [listings.contentOnly]);

      for (const [group, path] of [
        [primary, "skills/audit-skill"],
        [namesake, "examples/audit-skill"],
      ]) {
        const converted = mergeOriginToBeltDiscovery(group, COMMIT);
        assert.equal(converted.status, "converted");
        assert.equal(converted.item.commit, COMMIT);
        assert.equal(converted.item.path, path);
        assert.deepEqual(converted.item.found_on, group.foundOn);
      }
      assert.deepEqual(mergeOriginToBeltDiscovery(unresolved, COMMIT), {
        status: "unresolved",
        reason: "no-original-repository",
        foundOn: ["agentskill.sh"],
      });

      const primaryRepeated = witnessFor(
        witnesses,
        listings.repeatedAddress,
      ).witness;
      assert.deepEqual(primaryRepeated.evidence, [
        { listingUrl: listings.first.listingUrl, kind: "repository-folder" },
      ]);
      const content = witnessFor(witnesses, listings.contentOnly).witness;
      assert.deepEqual(content.evidence, []);
      assert.deepEqual(content.connectedThrough, []);
      const nameWitness = witnessFor(witnesses, listings.namesake).witness;
      assert.deepEqual(nameWitness.evidence, []);
      assert.deepEqual(nameWitness.connectedThrough, []);
    },
  );

  await t.test(
    "shuffling preserves groups, evidence, and converted items",
    () => {
      const input = [
        listings.first,
        listings.repeatedAddress,
        listings.contentOnly,
        listings.namesake,
      ];
      const shuffled = [
        listings.namesake,
        listings.contentOnly,
        listings.first,
        listings.repeatedAddress,
      ];
      const baseline = analyze(input);
      const reordered = analyze(shuffled);
      assert.deepEqual(
        reordered.merged.map((group) => [
          group.name,
          group.origin,
          group.foundOn,
          group.listings.map((listing) => listing.listingUrl),
        ]),
        baseline.merged.map((group) => [
          group.name,
          group.origin,
          group.foundOn,
          group.listings.map((listing) => listing.listingUrl),
        ]),
      );
      for (const listing of shuffled) {
        const expected = witnessFor(baseline.witnesses, listing).witness;
        const actual = witnessFor(reordered.witnesses, listing).witness;
        assert.deepEqual(actual.evidence, expected.evidence);
        assert.deepEqual(actual.connectedThrough, expected.connectedThrough);
      }
      for (const group of reordered.merged) {
        const result = mergeOriginToBeltDiscovery(group, COMMIT);
        if (result.status === "converted")
          assert.equal(result.item.commit, COMMIT);
        else {
          const matchingBaseline = baseline.merged.find(
            (entry) => entry.id === group.id,
          );
          assert.ok(matchingBaseline);
          assert.deepEqual(
            result,
            mergeOriginToBeltDiscovery(matchingBaseline, COMMIT),
          );
        }
      }
    },
  );

  await t.test(
    "removing the repeated-address site retains the content witness and exact commit",
    () => {
      const input = [listings.first, listings.contentOnly];
      const { merged, witnesses } = analyze(input);
      assert.equal(merged.length, 1);
      const [group] = merged;
      const converted = mergeOriginToBeltDiscovery(group, COMMIT);
      assert.equal(converted.status, "converted");
      assert.equal(converted.item.commit, COMMIT);
      assert.deepEqual(converted.item.found_on, ["agentskill.sh", "skillsmp"]);
      const content = witnessFor(witnesses, listings.contentOnly).witness;
      assert.deepEqual(content.evidence, [
        { listingUrl: listings.first.listingUrl, kind: "content-hash" },
      ]);
      assert.deepEqual(content.connectedThrough, [listings.first.listingUrl]);
    },
  );
});
