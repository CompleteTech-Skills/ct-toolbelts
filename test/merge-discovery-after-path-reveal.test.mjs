import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";

const COMMIT = "a".repeat(40);
const REPO = "github.com/example-org/skills";
const PATH_A = "skills/folder-a";
const PATH_B = "skills/folder-b";
const HASH_INITIAL = "sha256:synthetic-shared-content";
const HASH_UPDATED = "sha256:synthetic-updated-content";
const HASH_UNRELATED = "sha256:synthetic-unrelated-content";
const HASH_NAMESAKE = "sha256:synthetic-namesake-content";

const URLS = {
  alpha: "https://alpha.example.test/skills/audit",
  beta: "https://beta.example.test/skills/audit",
  catalog: "https://catalog.example.test/skills/audit",
  mirror: "https://mirror.example.test/skills/audit-alias",
  namesake: "https://namesake.example.test/skills/audit",
};

function listing(source, name, listingUrl, overrides = {}) {
  return {
    source,
    name,
    listingUrl,
    ...overrides,
  };
}

function groupForUrl(groups, url) {
  const matches = groups.filter((group) =>
    group.listings.some((item) => item.listingUrl === url),
  );
  assert.equal(matches.length, 1, `expected one group for ${url}`);
  return matches[0];
}

function assertAccounting(input, groups) {
  const expectedUrls = input.map((item) => item.listingUrl).sort();
  const actualUrls = groups
    .flatMap((group) => group.listings.map((item) => item.listingUrl))
    .sort();
  assert.equal(new Set(expectedUrls).size, input.length);
  assert.deepEqual(actualUrls, expectedUrls);
}

function assertOrderIndependent(input, expectedGroups) {
  assert.deepEqual(mergeListings([...input].reverse()), expectedGroups);
}

function assertConvertedBelt(result, expected) {
  assert.deepEqual(result, {
    status: "converted",
    item: expected,
  });
  const yaml = [
    "format_version: 1",
    "name: discovered",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    `    name: ${result.item.name}`,
    `    repo: ${result.item.repo}`,
    `    path: ${result.item.path}`,
    `    commit: ${result.item.commit}`,
    `    found_on: [${result.item.found_on.join(", ")}]`,
  ].join("\n");
  const parsed = readBelt(yaml, "discovered");
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.deepEqual(parsed.belt.items, [result.item]);
}

function stageFixtures(
  catalogOverrides,
  extraListings = [],
  betaOverrides = {},
) {
  return [
    listing("alpha", "audit", URLS.alpha, {
      repo: REPO,
      path: PATH_A,
      contentHash: HASH_INITIAL,
    }),
    listing("beta", "audit", URLS.beta, {
      repo: REPO,
      path: PATH_B,
      contentHash: HASH_INITIAL,
      ...betaOverrides,
    }),
    listing("catalog", "audit", URLS.catalog, {
      contentHash: HASH_INITIAL,
      ...catalogOverrides,
    }),
    ...extraListings,
  ];
}

test("attributes a hidden-origin listing as repo, exact path, and content change arrive", () => {
  // Stage 1: hidden origin with content shared by two same-name folders stays ambiguous.
  const hiddenInput = stageFixtures({});
  const hiddenMerged = mergeListings(hiddenInput);
  assertAccounting(hiddenInput, hiddenMerged);
  assertOrderIndependent(hiddenInput, hiddenMerged);
  assert.equal(hiddenMerged.length, 3);

  assertConvertedBelt(
    mergeOriginToBeltDiscovery(groupForUrl(hiddenMerged, URLS.alpha), COMMIT),
    {
      kind: "skill",
      name: "audit",
      repo: REPO,
      path: PATH_A,
      commit: COMMIT,
      found_on: ["alpha"],
    },
  );
  assertConvertedBelt(
    mergeOriginToBeltDiscovery(groupForUrl(hiddenMerged, URLS.beta), COMMIT),
    {
      kind: "skill",
      name: "audit",
      repo: REPO,
      path: PATH_B,
      commit: COMMIT,
      found_on: ["beta"],
    },
  );
  assert.deepEqual(
    mergeOriginToBeltDiscovery(groupForUrl(hiddenMerged, URLS.catalog), COMMIT),
    {
      status: "unresolved",
      reason: "no-original-repository",
      foundOn: ["catalog"],
    },
  );

  // Stage 2: repository disclosed without path still cannot resolve to either folder.
  const repoOnlyInput = stageFixtures({ repo: REPO });
  const repoOnlyMerged = mergeListings(repoOnlyInput);
  assertAccounting(repoOnlyInput, repoOnlyMerged);
  assertOrderIndependent(repoOnlyInput, repoOnlyMerged);
  assert.equal(repoOnlyMerged.length, 3);

  assertConvertedBelt(
    mergeOriginToBeltDiscovery(groupForUrl(repoOnlyMerged, URLS.alpha), COMMIT),
    {
      kind: "skill",
      name: "audit",
      repo: REPO,
      path: PATH_A,
      commit: COMMIT,
      found_on: ["alpha"],
    },
  );
  assertConvertedBelt(
    mergeOriginToBeltDiscovery(groupForUrl(repoOnlyMerged, URLS.beta), COMMIT),
    {
      kind: "skill",
      name: "audit",
      repo: REPO,
      path: PATH_B,
      commit: COMMIT,
      found_on: ["beta"],
    },
  );
  assert.deepEqual(
    mergeOriginToBeltDiscovery(
      groupForUrl(repoOnlyMerged, URLS.catalog),
      COMMIT,
    ),
    {
      status: "unresolved",
      reason: "no-explicit-folder",
      foundOn: ["catalog"],
    },
  );

  // Stage 3: exact path disclosure attributes catalog only to folder-a.
  const exactPathInput = stageFixtures({ repo: REPO, path: PATH_A });
  const exactPathMerged = mergeListings(exactPathInput);
  assertAccounting(exactPathInput, exactPathMerged);
  assertOrderIndependent(exactPathInput, exactPathMerged);
  assert.equal(exactPathMerged.length, 2);

  const exactGroupA = groupForUrl(exactPathMerged, URLS.alpha);
  assert.equal(exactGroupA, groupForUrl(exactPathMerged, URLS.catalog));
  assertConvertedBelt(mergeOriginToBeltDiscovery(exactGroupA, COMMIT), {
    kind: "skill",
    name: "audit",
    repo: REPO,
    path: PATH_A,
    commit: COMMIT,
    found_on: ["alpha", "catalog"],
  });
  assertConvertedBelt(
    mergeOriginToBeltDiscovery(groupForUrl(exactPathMerged, URLS.beta), COMMIT),
    {
      kind: "skill",
      name: "audit",
      repo: REPO,
      path: PATH_B,
      commit: COMMIT,
      found_on: ["beta"],
    },
  );

  // Stage 4: content change at that exact path keeps catalog attributed to folder-a.
  const updatedContentInput = stageFixtures({
    repo: REPO,
    path: PATH_A,
    contentHash: HASH_UPDATED,
  });
  const updatedContentMerged = mergeListings(updatedContentInput);
  assertAccounting(updatedContentInput, updatedContentMerged);
  assertOrderIndependent(updatedContentInput, updatedContentMerged);
  assert.equal(updatedContentMerged.length, 2);

  const updatedGroupA = groupForUrl(updatedContentMerged, URLS.alpha);
  assert.equal(updatedGroupA, groupForUrl(updatedContentMerged, URLS.catalog));
  assertConvertedBelt(mergeOriginToBeltDiscovery(updatedGroupA, COMMIT), {
    kind: "skill",
    name: "audit",
    repo: REPO,
    path: PATH_A,
    commit: COMMIT,
    found_on: ["alpha", "catalog"],
  });
  assertConvertedBelt(
    mergeOriginToBeltDiscovery(
      groupForUrl(updatedContentMerged, URLS.beta),
      COMMIT,
    ),
    {
      kind: "skill",
      name: "audit",
      repo: REPO,
      path: PATH_B,
      commit: COMMIT,
      found_on: ["beta"],
    },
  );
});

test("repeats progressive disclosure with an alternate-name third site in both input orders", () => {
  const mirrorListing = listing("mirror", "audit-alias", URLS.mirror, {
    repo: REPO,
    path: PATH_A,
    contentHash: HASH_INITIAL,
  });

  const stages = [
    {
      label: "hidden origin",
      catalog: {},
      expectedA: ["alpha", "mirror"],
      expectedB: ["beta"],
      catalogExpected: {
        status: "unresolved",
        reason: "no-original-repository",
        foundOn: ["catalog"],
      },
      expectedCount: 3,
    },
    {
      label: "repo disclosed without path",
      catalog: { repo: REPO },
      expectedA: ["alpha", "mirror"],
      expectedB: ["beta"],
      catalogExpected: {
        status: "unresolved",
        reason: "no-explicit-folder",
        foundOn: ["catalog"],
      },
      expectedCount: 3,
    },
    {
      label: "exact path disclosed",
      catalog: { repo: REPO, path: PATH_A },
      expectedA: ["alpha", "catalog", "mirror"],
      expectedB: ["beta"],
      catalogExpected: null,
      expectedCount: 2,
    },
    {
      label: "content changed at exact path",
      catalog: { repo: REPO, path: PATH_A, contentHash: HASH_UPDATED },
      expectedA: ["alpha", "catalog", "mirror"],
      expectedB: ["beta"],
      catalogExpected: null,
      expectedCount: 2,
    },
  ];

  for (const stage of stages) {
    const forwardInput = stageFixtures(stage.catalog, [mirrorListing]);
    const reversedInput = [...forwardInput].reverse();
    const forwardMerged = mergeListings(forwardInput);
    const reversedMerged = mergeListings(reversedInput);

    assertAccounting(forwardInput, forwardMerged);
    assert.deepEqual(reversedMerged, forwardMerged, stage.label);
    assert.equal(forwardMerged.length, stage.expectedCount, stage.label);

    const groupA = groupForUrl(forwardMerged, URLS.alpha);
    assert.equal(groupA, groupForUrl(forwardMerged, URLS.mirror), stage.label);
    const groupB = groupForUrl(forwardMerged, URLS.beta);

    assertConvertedBelt(mergeOriginToBeltDiscovery(groupA, COMMIT), {
      kind: "skill",
      name: "audit",
      repo: REPO,
      path: PATH_A,
      commit: COMMIT,
      found_on: stage.expectedA,
    });
    assertConvertedBelt(mergeOriginToBeltDiscovery(groupB, COMMIT), {
      kind: "skill",
      name: "audit",
      repo: REPO,
      path: PATH_B,
      commit: COMMIT,
      found_on: stage.expectedB,
    });

    if (stage.catalogExpected === null) {
      assert.equal(
        groupA,
        groupForUrl(forwardMerged, URLS.catalog),
        stage.label,
      );
      assert.notEqual(
        groupB.id,
        groupForUrl(forwardMerged, URLS.catalog).id,
        stage.label,
      );
    } else {
      assert.deepEqual(
        mergeOriginToBeltDiscovery(
          groupForUrl(forwardMerged, URLS.catalog),
          COMMIT,
        ),
        stage.catalogExpected,
        stage.label,
      );
    }
  }
});

test("never migrates a site to a namesake by display name or after exact path reveal", () => {
  // Unrelated same-name listing with distinct content stays isolated.
  const unrelatedNamesake = listing("namesake", "audit", URLS.namesake, {
    contentHash: HASH_NAMESAKE,
  });
  const pathlessInput = stageFixtures(
    { repo: REPO, contentHash: HASH_UNRELATED },
    [unrelatedNamesake],
  );
  const pathlessMerged = mergeListings(pathlessInput);
  assertAccounting(pathlessInput, pathlessMerged);
  assertOrderIndependent(pathlessInput, pathlessMerged);
  assert.equal(pathlessMerged.length, 4);

  assert.deepEqual(
    mergeOriginToBeltDiscovery(
      groupForUrl(pathlessMerged, URLS.catalog),
      COMMIT,
    ),
    {
      status: "unresolved",
      reason: "no-explicit-folder",
      foundOn: ["catalog"],
    },
  );
  assert.deepEqual(
    mergeOriginToBeltDiscovery(
      groupForUrl(pathlessMerged, URLS.namesake),
      COMMIT,
    ),
    {
      status: "unresolved",
      reason: "no-original-repository",
      foundOn: ["namesake"],
    },
  );
  assert.deepEqual(groupForUrl(pathlessMerged, URLS.alpha).foundOn, ["alpha"]);
  assert.deepEqual(groupForUrl(pathlessMerged, URLS.beta).foundOn, ["beta"]);

  // Once exact path is disclosed, even matching the namesake folder's content cannot migrate it.
  const contentMatchesBetaInput = stageFixtures(
    { repo: REPO, path: PATH_A, contentHash: HASH_UPDATED },
    [unrelatedNamesake],
    { contentHash: HASH_UPDATED },
  );
  const contentMatchesBetaMerged = mergeListings(contentMatchesBetaInput);
  assertAccounting(contentMatchesBetaInput, contentMatchesBetaMerged);
  assertOrderIndependent(contentMatchesBetaInput, contentMatchesBetaMerged);
  assert.equal(contentMatchesBetaMerged.length, 3);

  const groupA = groupForUrl(contentMatchesBetaMerged, URLS.alpha);
  const groupB = groupForUrl(contentMatchesBetaMerged, URLS.beta);
  assert.equal(groupA, groupForUrl(contentMatchesBetaMerged, URLS.catalog));
  assert.notEqual(
    groupB.id,
    groupForUrl(contentMatchesBetaMerged, URLS.catalog).id,
  );
  assertConvertedBelt(mergeOriginToBeltDiscovery(groupA, COMMIT), {
    kind: "skill",
    name: "audit",
    repo: REPO,
    path: PATH_A,
    commit: COMMIT,
    found_on: ["alpha", "catalog"],
  });
  assertConvertedBelt(mergeOriginToBeltDiscovery(groupB, COMMIT), {
    kind: "skill",
    name: "audit",
    repo: REPO,
    path: PATH_B,
    commit: COMMIT,
    found_on: ["beta"],
  });
  assert.deepEqual(
    mergeOriginToBeltDiscovery(
      groupForUrl(contentMatchesBetaMerged, URLS.namesake),
      COMMIT,
    ),
    {
      status: "unresolved",
      reason: "no-original-repository",
      foundOn: ["namesake"],
    },
  );
});
