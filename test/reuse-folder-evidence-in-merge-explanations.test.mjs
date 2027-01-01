import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainListingMergeWitnesses } from "../packages/core/src/merge-listing-witnesses.ts";

const item = (source, id, extra = {}) => ({
  source,
  name: "skill",
  listingUrl: `https://${source}.example/listings/${id}`,
  ...extra,
});

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

/** Straightforward reference calculation matching the original full-scan logic. */
function referenceExplain(listings, mergedListings) {
  if (mergedListings.length === 0) return [];
  const suppliedListings = new Set(listings);
  const results = [];
  for (const merged of mergedListings) {
    const members = merged.listings;
    const repoRoots = new Set();
    for (const listing of members) {
      if (suppliedListings.has(listing) && listing.repo !== undefined) {
        repoRoots.add(listing.repo.toLowerCase());
      }
    }
    const evidenceByMember = new Map();
    const neighbors = new Map();
    for (const listing of members) {
      evidenceByMember.set(listing, []);
      neighbors.set(listing, new Set());
    }
    const link = (left, right, kind) => {
      if (left === right) return;
      evidenceByMember.get(left).push({ listingUrl: right.listingUrl, kind });
      evidenceByMember.get(right).push({ listingUrl: left.listingUrl, kind });
      neighbors.get(left).add(right);
      neighbors.get(right).add(left);
    };
    for (let leftIndex = 0; leftIndex < members.length; leftIndex += 1) {
      const left = members[leftIndex];
      for (
        let rightIndex = leftIndex + 1;
        rightIndex < members.length;
        rightIndex += 1
      ) {
        const right = members[rightIndex];
        const sameRepo =
          left.repo !== undefined &&
          right.repo !== undefined &&
          left.repo.toLowerCase() === right.repo.toLowerCase();
        if (
          sameRepo &&
          left.path !== undefined &&
          right.path !== undefined &&
          left.path === right.path
        ) {
          link(left, right, "repository-folder");
          continue;
        }
        if (
          sameRepo &&
          left.refAndPath !== undefined &&
          right.refAndPath !== undefined &&
          left.refAndPath === right.refAndPath &&
          left.name === right.name
        ) {
          link(left, right, "repository-ref");
          continue;
        }
        if (sameRepo && left.name === right.name) {
          const refListing = left.refAndPath !== undefined ? left : right;
          const pathListing = refListing === left ? right : left;
          if (
            refListing.refAndPath !== undefined &&
            pathListing.path !== undefined
          ) {
            const suffixPaths = new Set(
              members.flatMap((candidate) =>
                candidate.repo?.toLowerCase() ===
                  refListing.repo.toLowerCase() &&
                candidate.name === refListing.name &&
                candidate.path !== undefined &&
                refListing.refAndPath
                  .split("/")
                  .some(
                    (_, start, parts) =>
                      start > 0 &&
                      parts.slice(start).join("/") === candidate.path,
                  )
                  ? [candidate.path]
                  : [],
              ),
            );
            const pathMatches =
              pathListing.path !== undefined &&
              suffixPaths.has(pathListing.path) &&
              suffixPaths.size === 1;
            const rootMatches =
              pathListing.path === "." &&
              members.some(
                (candidate) =>
                  candidate.repo?.toLowerCase() ===
                    refListing.repo.toLowerCase() &&
                  candidate.name === refListing.name &&
                  candidate.path === ".",
              ) &&
              (suffixPaths.size === 0 ||
                (suffixPaths.size === 1 && suffixPaths.has(".")));
            if (pathMatches || rootMatches) {
              link(left, right, "repository-ref");
              continue;
            }
          }
        }
        if (
          sameRepo &&
          left.name === right.name &&
          (left.path === undefined || right.path === undefined) &&
          (left.refAndPath === undefined || right.refAndPath === undefined)
        ) {
          link(left, right, "repository-name");
          continue;
        }
        const equalContent =
          left.contentHash !== undefined &&
          left.contentHash !== "" &&
          left.contentHash === right.contentHash;
        const repoLessContent =
          left.repo === undefined || right.repo === undefined;
        if (
          equalContent &&
          repoLessContent &&
          (repoRoots.size <= 1 ||
            (left.repo !== undefined && right.repo !== undefined))
        ) {
          link(left, right, "content-hash");
        }
      }
    }
    const anchors = members.filter(
      (listing) =>
        merged.origin !== null &&
        listing.repo?.toLowerCase() === merged.origin.repo &&
        (merged.origin.path === undefined ||
          listing.path === merged.origin.path),
    );
    const routes = new Map();
    const queue = [...anchors];
    for (const anchor of anchors) routes.set(anchor, []);
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const current = queue[cursor];
      for (const next of neighbors.get(current) ?? []) {
        if (routes.has(next)) continue;
        routes.set(next, [...routes.get(current), current.listingUrl]);
        queue.push(next);
      }
    }
    results.push({
      id: merged.id,
      name: merged.name,
      origin: merged.origin,
      witnesses: members.map((listing) => ({
        listing,
        evidence: (evidenceByMember.get(listing) ?? []).sort(
          (left, right) =>
            compare(left.listingUrl, right.listingUrl) ||
            compare(left.kind, right.kind),
        ),
        connectedThrough: routes.get(listing) ?? [],
      })),
    });
  }
  return results;
}

const evidenceKindsFor = (group, listing) => {
  const witness = group.witnesses.find((entry) => entry.listing === listing);
  assert.ok(witness);
  return witness.evidence;
};

test("keeps names shared across repositories separate for folder and ref evidence", () => {
  const repoAFolder = item("alpha", "a-folder", {
    name: "shared-skill",
    repo: "github.com/org-a/skills",
    path: "skills/shared",
  });
  const repoARef = item("beta", "a-ref", {
    name: "shared-skill",
    repo: "github.com/ORG-A/skills",
    refAndPath: "main/skills/shared",
  });
  const repoBFolder = item("gamma", "b-folder", {
    name: "shared-skill",
    repo: "github.com/org-b/skills",
    path: "skills/shared",
  });
  const repoBRef = item("delta", "b-ref", {
    name: "shared-skill",
    repo: "github.com/org-b/skills",
    refAndPath: "release/v1/skills/shared",
  });
  const repoBOtherName = item("epsilon", "b-other-name", {
    name: "different-name",
    repo: "github.com/org-b/skills",
    path: "skills/shared",
  });
  const listings = [
    repoAFolder,
    repoARef,
    repoBFolder,
    repoBRef,
    repoBOtherName,
  ];
  const merged = mergeListings(listings);
  const actual = explainListingMergeWitnesses(listings, merged);
  const expected = referenceExplain(listings, merged);
  assert.deepEqual(actual, expected);

  const groupA = actual.find((group) =>
    group.witnesses.some((w) => w.listing === repoAFolder),
  );
  const groupB = actual.find((group) =>
    group.witnesses.some((w) => w.listing === repoBFolder),
  );
  assert.ok(groupA);
  assert.ok(groupB);
  assert.notEqual(groupA, groupB);
  assert.deepEqual(evidenceKindsFor(groupA, repoARef), [
    { listingUrl: repoAFolder.listingUrl, kind: "repository-ref" },
  ]);
  assert.deepEqual(evidenceKindsFor(groupB, repoBRef), [
    { listingUrl: repoBFolder.listingUrl, kind: "repository-ref" },
  ]);
  assert.deepEqual(evidenceKindsFor(groupB, repoBOtherName), [
    { listingUrl: repoBFolder.listingUrl, kind: "repository-folder" },
  ]);
});

test("resolves branch names containing slashes and root fallback", () => {
  const folder = item("alpha", "folder", {
    name: "slash-skill",
    repo: "github.com/example/skills",
    path: "packages/slash-skill",
  });
  const slashRef = item("beta", "slash-ref", {
    name: "slash-skill",
    repo: "github.com/EXAMPLE/skills",
    refAndPath: "release/2026/01/packages/slash-skill",
  });
  const rootFolder = item("gamma", "root-folder", {
    name: "root-skill",
    repo: "github.com/example/root-repo",
    path: ".",
  });
  const rootSlashRef = item("delta", "root-ref", {
    name: "root-skill",
    repo: "github.com/example/root-repo",
    refAndPath: "feature/v2/branch",
  });
  const listings = [folder, slashRef, rootFolder, rootSlashRef];
  const merged = mergeListings(listings);
  const actual = explainListingMergeWitnesses(listings, merged);
  const expected = referenceExplain(listings, merged);
  assert.deepEqual(actual, expected);

  const slashGroup = actual.find((group) =>
    group.witnesses.some((w) => w.listing === folder),
  );
  const rootGroup = actual.find((group) =>
    group.witnesses.some((w) => w.listing === rootFolder),
  );
  assert.deepEqual(evidenceKindsFor(slashGroup, slashRef), [
    { listingUrl: folder.listingUrl, kind: "repository-ref" },
  ]);
  assert.deepEqual(evidenceKindsFor(rootGroup, rootSlashRef), [
    { listingUrl: rootFolder.listingUrl, kind: "repository-ref" },
  ]);
});

test("handles repeated copies of one path without breaking ref evidence", () => {
  const copy1 = item("alpha", "copy-1", {
    name: "dup",
    repo: "github.com/example/skills",
    path: "skills/dup",
  });
  const copy2 = item("beta", "copy-2", {
    name: "dup",
    repo: "github.com/EXAMPLE/skills",
    path: "skills/dup",
  });
  const copy3 = item("gamma", "copy-3", {
    name: "dup",
    repo: "github.com/example/skills",
    path: "skills/dup",
  });
  const ref = item("delta", "ref", {
    name: "dup",
    repo: "github.com/example/skills",
    refAndPath: "main/skills/dup",
  });
  const listings = [copy1, copy2, copy3, ref];
  const merged = mergeListings(listings);
  const actual = explainListingMergeWitnesses(listings, merged);
  const expected = referenceExplain(listings, merged);
  assert.deepEqual(actual, expected);

  const [group] = actual;
  assert.deepEqual(
    evidenceKindsFor(group, ref).map((entry) => entry.kind),
    ["repository-ref", "repository-ref", "repository-ref"],
  );
});

test("withholds ref evidence when two plausible suffixes exist", () => {
  const shortFolder = item("alpha", "short", {
    name: "ambig",
    repo: "github.com/example/skills",
    path: "skills/ambig",
  });
  const longFolder = item("beta", "long", {
    name: "ambig",
    repo: "github.com/example/skills",
    path: "v2/skills/ambig",
  });
  const ambigRef = item("gamma", "ambig-ref", {
    name: "ambig",
    repo: "github.com/example/skills",
    refAndPath: "main/v2/skills/ambig",
  });
  const rootFolder = item("delta", "root", {
    name: "ambig",
    repo: "github.com/example/skills",
    path: ".",
  });
  const syntheticGroup = {
    id: "synthetic-ambig",
    name: "ambig",
    origin: { repo: "github.com/example/skills", path: "skills/ambig" },
    foundOn: ["alpha", "beta", "gamma", "delta"],
    listings: [shortFolder, longFolder, ambigRef, rootFolder],
  };
  const listings = [shortFolder, longFolder, ambigRef, rootFolder];
  const actual = explainListingMergeWitnesses(listings, [syntheticGroup]);
  const expected = referenceExplain(listings, [syntheticGroup]);
  assert.deepEqual(actual, expected);

  const [group] = actual;
  assert.deepEqual(evidenceKindsFor(group, ambigRef), [
    { listingUrl: shortFolder.listingUrl, kind: "repository-name" },
    { listingUrl: longFolder.listingUrl, kind: "repository-name" },
    { listingUrl: rootFolder.listingUrl, kind: "repository-name" },
  ]);
});

test("preserves hidden-repository content-hash links and matches reference on small mixed groups", () => {
  const repoAFolder = item("alpha", "a-folder", {
    name: "mix",
    repo: "github.com/org-a/skills",
    path: "skills/mix",
    contentHash: "hash-mix",
  });
  const repoAOtherPath = item("beta", "a-other", {
    name: "mix",
    repo: "github.com/ORG-A/skills",
    path: "v2/skills/mix",
  });
  const repoARef = item("gamma", "a-ref", {
    name: "mix",
    repo: "github.com/org-a/skills",
    refAndPath: "main/v2/skills/mix",
  });
  const repoANoPath = item("delta", "a-nopath", {
    name: "mix",
    repo: "github.com/org-a/skills",
  });
  const hiddenRepo = item("epsilon", "hidden", {
    name: "mix",
    contentHash: "hash-mix",
  });
  const repoBRoot = item("zeta", "b-root", {
    name: "mix",
    repo: "github.com/org-b/skills",
    path: ".",
  });
  const repoBRef = item("eta", "b-ref", {
    name: "mix",
    repo: "github.com/org-b/skills",
    refAndPath: "feature/branch",
  });

  const listings = [
    repoAFolder,
    repoAOtherPath,
    repoARef,
    repoANoPath,
    hiddenRepo,
    repoBRoot,
    repoBRef,
  ];
  const syntheticMixed = {
    id: "mixed-group",
    name: "mix",
    origin: { repo: "github.com/org-a/skills", path: "skills/mix" },
    foundOn: ["alpha", "beta", "gamma", "delta", "epsilon"],
    listings: [repoAFolder, repoAOtherPath, repoARef, repoANoPath, hiddenRepo],
  };
  const syntheticB = {
    id: "b-group",
    name: "mix",
    origin: { repo: "github.com/org-b/skills", path: "." },
    foundOn: ["zeta", "eta"],
    listings: [repoBRoot, repoBRef],
  };
  const groups = [syntheticMixed, syntheticB];
  const actual = explainListingMergeWitnesses(listings, groups);
  const expected = referenceExplain(listings, groups);
  assert.deepEqual(actual, expected);

  const [mixedActual] = actual;
  assert.deepEqual(evidenceKindsFor(mixedActual, hiddenRepo), [
    { listingUrl: repoAFolder.listingUrl, kind: "content-hash" },
  ]);
  const hiddenWitness = mixedActual.witnesses.find(
    (w) => w.listing === hiddenRepo,
  );
  assert.deepEqual(hiddenWitness.connectedThrough, [repoAFolder.listingUrl]);

  const merged = mergeListings(listings);
  assert.deepEqual(
    explainListingMergeWitnesses(listings, merged),
    referenceExplain(listings, merged),
  );
});

test("avoids rescanning the full group for each reference and folder comparison", () => {
  const count = 120;
  const members = [];
  for (let i = 0; i < count; i += 1) {
    members.push(
      item("dir", `folder-${String(i).padStart(3, "0")}`, {
        name: `skill-${i % 10}`,
        repo: `github.com/org-${i % 5}/skills`,
        path: `packages/skill-${i % 10}`,
      }),
    );
  }
  for (let i = 0; i < count; i += 1) {
    members.push(
      item("refdir", `ref-${String(i).padStart(3, "0")}`, {
        name: `skill-${i % 10}`,
        repo: `github.com/org-${i % 5}/skills`,
        refAndPath: `release/branch-${i % 4}/packages/skill-${i % 10}`,
      }),
    );
  }

  let indexReads = 0;
  const proxiedMembers = new Proxy(members, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        indexReads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const group = {
    id: "large-group",
    name: "skill-0",
    origin: { repo: "github.com/org-0/skills", path: "packages/skill-0" },
    foundOn: ["dir", "refdir"],
    listings: proxiedMembers,
  };

  const [result] = explainListingMergeWitnesses(members, [group]);
  assert.equal(result.witnesses.length, members.length);

  // Without indexing, each matching ref/folder pair scans all `members.length`
  // entries, adding hundreds of thousands of array index reads.
  const pairwiseBudget = (members.length * (members.length - 1)) / 2;
  const maxExpectedReads = pairwiseBudget * 2 + members.length * 4;
  assert.ok(
    indexReads <= maxExpectedReads,
    `expected at most ${maxExpectedReads} index reads, got ${indexReads}`,
  );
});
