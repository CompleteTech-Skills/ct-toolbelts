import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { collectAlternateNameProvenance } from "../packages/core/src/merge-alternate-name-provenance.ts";

const repo = "github.com/example-org/shared-skills";
const contentHash = "sha256:equal-content-in-two-folders";

function listing(source, name, folder, overrides = {}) {
  const listingUrl = `https://${source}.example/${folder}/${encodeURIComponent(name)}`;
  return {
    source,
    name,
    listingUrl,
    contentHash,
    ...overrides,
  };
}

function reportFor(merged, listingUrl) {
  const result = merged.find((item) =>
    item.listings.some((entry) => entry.listingUrl === listingUrl),
  );
  assert.ok(result, `missing merged result for ${listingUrl}`);
  return result;
}

function assertReport(result, origin, expected) {
  assert.deepEqual(result.origin, origin);
  const orderedExpected = [...expected].sort(
    (left, right) =>
      left.source.localeCompare(right.source) ||
      left.name.localeCompare(right.name) ||
      left.listingUrl.localeCompare(right.listingUrl),
  );
  assert.equal(result.name, orderedExpected[0].name);
  assert.deepEqual(
    result.listings.map(({ source, name, listingUrl }) => ({
      source,
      name,
      listingUrl,
    })),
    orderedExpected,
  );
  const [provenance] = collectAlternateNameProvenance([result]);
  assert.deepEqual(provenance.origin, origin);
  assert.deepEqual(
    provenance.names.map(({ name, sources, listingCount, listingUrls }) => ({
      name,
      sources,
      listingCount,
      listingUrls,
    })),
    [...expected]
      .reduce((groups, item) => {
        let group = groups.find((entry) => entry.name === item.name);
        if (group === undefined) {
          group = {
            name: item.name,
            sources: [],
            listingCount: 0,
            listingUrls: [],
          };
          groups.push(group);
        }
        group.sources.push(item.source);
        group.listingCount += 1;
        group.listingUrls.push(item.listingUrl);
        return groups;
      }, [])
      .map((group) => ({
        ...group,
        sources: [...new Set(group.sources)].sort(),
        listingUrls: [...new Set(group.listingUrls)].sort(),
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
  );
}

test("correcting an anonymous content match moves every alias occurrence to its folder", () => {
  const folderA = [
    listing("site-a", "zeta audit", "folder-a", {
      repo,
      path: "skills/folder-a",
    }),
    listing("site-shared", "shared audit", "a-folder", {
      repo,
      path: "skills/folder-a",
    }),
    listing("site-c", "folder a checker", "folder-a", {
      repo,
      path: "skills/folder-a",
    }),
  ];
  const folderB = [
    listing("site-d", "beta audit", "folder-b", {
      repo,
      path: "skills/folder-b",
    }),
    listing("site-shared", "shared audit", "b-folder", {
      repo,
      path: "skills/folder-b",
    }),
    listing("site-e", "folder b checker", "folder-b", {
      repo,
      path: "skills/folder-b",
    }),
  ];
  const anonymous = listing("site-anon", "unresolved auditor", "only-content");

  const unresolvedSnapshot = mergeListings([...folderA, ...folderB, anonymous]);
  const unresolvedCopy = structuredClone(unresolvedSnapshot);
  const unresolvedAnonymous = reportFor(
    unresolvedSnapshot,
    anonymous.listingUrl,
  );
  assertReport(unresolvedAnonymous, null, [
    {
      source: "site-anon",
      name: "unresolved auditor",
      listingUrl: anonymous.listingUrl,
    },
  ]);
  assert.equal(unresolvedSnapshot.length, 3);

  const identifiedA = {
    ...anonymous,
    repo,
    path: "skills/folder-a",
  };
  const folderASnapshot = mergeListings([...folderA, ...folderB, identifiedA]);
  const folderAAnonymous = reportFor(folderASnapshot, anonymous.listingUrl);
  assertReport(folderAAnonymous, { repo, path: "skills/folder-a" }, [
    {
      source: "site-a",
      name: "zeta audit",
      listingUrl: folderA[0].listingUrl,
    },
    {
      source: "site-shared",
      name: "shared audit",
      listingUrl: folderA[1].listingUrl,
    },
    {
      source: "site-c",
      name: "folder a checker",
      listingUrl: folderA[2].listingUrl,
    },
    {
      source: "site-anon",
      name: "unresolved auditor",
      listingUrl: anonymous.listingUrl,
    },
  ]);
  assert.equal(folderASnapshot.length, 2);
  assertReport(
    reportFor(folderASnapshot, folderB[0].listingUrl),
    {
      repo,
      path: "skills/folder-b",
    },
    [
      {
        source: "site-d",
        name: "beta audit",
        listingUrl: folderB[0].listingUrl,
      },
      {
        source: "site-shared",
        name: "shared audit",
        listingUrl: folderB[1].listingUrl,
      },
      {
        source: "site-e",
        name: "folder b checker",
        listingUrl: folderB[2].listingUrl,
      },
    ],
  );

  const correctedB = {
    ...identifiedA,
    path: "skills/folder-b",
  };
  const folderBSnapshot = mergeListings([...folderA, ...folderB, correctedB]);
  const folderBAnonymous = reportFor(folderBSnapshot, anonymous.listingUrl);
  assertReport(folderBAnonymous, { repo, path: "skills/folder-b" }, [
    {
      source: "site-anon",
      name: "unresolved auditor",
      listingUrl: anonymous.listingUrl,
    },
    {
      source: "site-d",
      name: "beta audit",
      listingUrl: folderB[0].listingUrl,
    },
    {
      source: "site-shared",
      name: "shared audit",
      listingUrl: folderB[1].listingUrl,
    },
    {
      source: "site-e",
      name: "folder b checker",
      listingUrl: folderB[2].listingUrl,
    },
  ]);
  assert.equal(folderBSnapshot.length, 2);
  assertReport(
    reportFor(folderBSnapshot, folderA[0].listingUrl),
    {
      repo,
      path: "skills/folder-a",
    },
    [
      {
        source: "site-a",
        name: "zeta audit",
        listingUrl: folderA[0].listingUrl,
      },
      {
        source: "site-shared",
        name: "shared audit",
        listingUrl: folderA[1].listingUrl,
      },
      {
        source: "site-c",
        name: "folder a checker",
        listingUrl: folderA[2].listingUrl,
      },
    ],
  );

  assert.deepEqual(unresolvedSnapshot, unresolvedCopy);
  assert.equal(
    reportFor(unresolvedSnapshot, anonymous.listingUrl).origin,
    null,
  );
  assert.deepEqual(unresolvedAnonymous.listings, [anonymous]);
  assert.deepEqual(
    reportFor(folderASnapshot, anonymous.listingUrl).listings.map(
      (item) => item.listingUrl,
    ),
    [folderA[0], folderA[1], folderA[2], identifiedA]
      .map((item) => item.listingUrl)
      .sort(),
  );
  assert.deepEqual(
    reportFor(folderBSnapshot, anonymous.listingUrl).listings.map(
      (item) => item.listingUrl,
    ),
    [correctedB, folderB[0], folderB[1], folderB[2]]
      .map((item) => item.listingUrl)
      .sort(),
  );
});
