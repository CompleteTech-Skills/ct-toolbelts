import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const makeListing = (source, name, listingUrl, overrides = {}) => ({
  source,
  name,
  listingUrl,
  ...overrides,
});

function groupUrls(group) {
  return new Set(group.listings.map((item) => item.listingUrl));
}

function projectByUrls(results, expectedUrls) {
  const target = new Set(expectedUrls);
  return results
    .filter((group) => {
      const urls = groupUrls(group);
      for (const url of urls) {
        if (target.has(url)) return true;
      }
      return false;
    })
    .map((group) => ({
      origin: group.origin,
      foundOn: [...group.foundOn].sort(),
      name: group.name,
      listingsByUrl: new Map(
        group.listings.map((item) => [
          item.listingUrl,
          {
            source: item.source,
            name: item.name,
            listingUrl: item.listingUrl,
            repo: item.repo,
            path: item.path,
            contentHash: item.contentHash,
          },
        ]),
      ),
    }));
}

function assertProjectedEquals(actualGroups, expectedGroups, label) {
  assert.equal(actualGroups.length, expectedGroups.length, `${label}: count`);
  const actualByUrlKey = new Map(
    actualGroups.map((group) => [
      [...group.listingsByUrl.keys()].sort().join("\n"),
      group,
    ]),
  );
  const expectedByUrlKey = new Map(
    expectedGroups.map((group) => [
      [...group.listingsByUrl.keys()].sort().join("\n"),
      group,
    ]),
  );
  assert.deepEqual(
    [...actualByUrlKey.keys()].sort(),
    [...expectedByUrlKey.keys()].sort(),
    `${label}: url sets`,
  );
  for (const [key, expected] of expectedByUrlKey) {
    const actual = actualByUrlKey.get(key);
    assert.ok(actual, `${label}: missing group for ${key}`);
    assert.deepEqual(actual.origin, expected.origin, `${label}: origin`);
    assert.deepEqual(actual.foundOn, expected.foundOn, `${label}: foundOn`);
    assert.equal(actual.name, expected.name, `${label}: name`);
    assert.deepEqual(
      [...actual.listingsByUrl.entries()].sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0,
      ),
      [...expected.listingsByUrl.entries()].sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0,
      ),
      `${label}: preserved listings`,
    );
  }
}

function findGroupByListingUrl(results, url) {
  const match = results.find((group) =>
    group.listings.some((item) => item.listingUrl === url),
  );
  assert.ok(match, `expected a merged group containing ${url}`);
  return match;
}

function findListingByUrl(group, url) {
  const match = group.listings.find((item) => item.listingUrl === url);
  assert.ok(match, `expected listing ${url} in group`);
  return match;
}

function buildScenario() {
  const templateHash = "sha256:synthetic-template-shared-0001";
  const uniqueHash = "sha256:synthetic-unique-origin-0002";
  const sameNameDifferentHash = "sha256:synthetic-same-name-0003";

  // Group 1: two distinct folders sharing a template hash plus a hidden listing.
  const templateGroup = [
    makeListing(
      "alpha-index",
      "shared-guide",
      "https://alpha.example.test/skills/shared-guide-a",
      {
        repo: "github.com/example-org/templates",
        path: "skills/template-alpha",
        contentHash: templateHash,
      },
    ),
    makeListing(
      "beta-index",
      "shared-guide",
      "https://beta.example.test/skills/shared-guide-b",
      {
        repo: "github.com/example-org/templates",
        path: "skills/template-beta",
        contentHash: templateHash,
      },
    ),
    makeListing(
      "gamma-mirror",
      "shared-guide",
      "https://gamma.example.test/skills/shared-guide-hidden",
      {
        path: "bundled/shared-guide",
        contentHash: templateHash,
      },
    ),
  ];

  // Group 2: a uniquely attributable hidden origin.
  const uniqueOrigin = makeListing(
    "delta-registry",
    "unique-helper",
    "https://delta.example.test/skills/unique-helper",
    {
      repo: "github.com/example-org/helpers",
      path: "skills/unique-helper",
      contentHash: uniqueHash,
    },
  );
  const uniqueHidden = makeListing(
    "epsilon-catalog",
    "unique-helper",
    "https://epsilon.example.test/skills/unique-helper-hidden",
    {
      path: "vendor/unique-helper",
      contentHash: uniqueHash,
    },
  );
  const uniqueGroup = [uniqueOrigin, uniqueHidden];

  // Group 3: a third folder with the same display name as the template group.
  const sameNameGroup = [
    makeListing(
      "zeta-directory",
      "shared-guide",
      "https://zeta.example.test/skills/shared-guide-other",
      {
        repo: "github.com/example-org/other-guides",
        path: "skills/third-shared-guide",
        contentHash: sameNameDifferentHash,
      },
    ),
  ];

  // Group 4: a listing with neither path nor content evidence.
  const bareGroup = [
    makeListing(
      "eta-archive",
      "shared-guide",
      "https://eta.example.test/skills/shared-guide-bare",
    ),
  ];

  // Second possible origin to introduce/remove for only the unique group.
  const competingUniqueOrigin = makeListing(
    "theta-registry",
    "unique-helper",
    "https://theta.example.test/skills/unique-helper-fork",
    {
      repo: "github.com/example-org/helpers-alt",
      path: "skills/unique-helper-copy",
      contentHash: uniqueHash,
    },
  );

  return {
    templateGroup,
    uniqueGroup,
    uniqueOrigin,
    uniqueHidden,
    sameNameGroup,
    bareGroup,
    competingUniqueOrigin,
    groups: [
      ["template", templateGroup],
      ["unique", uniqueGroup],
      ["same-name", sameNameGroup],
      ["bare", bareGroup],
    ],
  };
}

test("ambiguous content evidence affects only listings sharing that content", () => {
  const scenario = buildScenario();
  const combinedInput = scenario.groups.flatMap(([, items]) => items);
  const combined = mergeListings(combinedInput);
  const reversed = mergeListings([...combinedInput].reverse());

  for (const [label, items] of scenario.groups) {
    const urls = items.map((item) => item.listingUrl);
    const alone = projectByUrls(mergeListings(items), urls);
    const projected = projectByUrls(combined, urls);
    const projectedReversed = projectByUrls(reversed, urls);
    assertProjectedEquals(projected, alone, `combined vs alone (${label})`);
    assertProjectedEquals(
      projectedReversed,
      alone,
      `reversed vs alone (${label})`,
    );
  }

  // Verify ambiguous template group stays split into three distinct groups
  // with preserved URLs, source attribution and original folders.
  const templateA = findGroupByListingUrl(
    combined,
    "https://alpha.example.test/skills/shared-guide-a",
  );
  const templateB = findGroupByListingUrl(
    combined,
    "https://beta.example.test/skills/shared-guide-b",
  );
  const templateHidden = findGroupByListingUrl(
    combined,
    "https://gamma.example.test/skills/shared-guide-hidden",
  );
  assert.notEqual(templateA.id, templateB.id);
  assert.notEqual(templateA.id, templateHidden.id);
  assert.notEqual(templateB.id, templateHidden.id);
  assert.deepEqual(templateA.origin, {
    repo: "github.com/example-org/templates",
    path: "skills/template-alpha",
  });
  assert.deepEqual(templateB.origin, {
    repo: "github.com/example-org/templates",
    path: "skills/template-beta",
  });
  assert.equal(templateHidden.origin, null);
  assert.equal(
    findListingByUrl(
      templateHidden,
      "https://gamma.example.test/skills/shared-guide-hidden",
    ).path,
    "bundled/shared-guide",
  );

  // Verify uniquely attributable hidden origin merges cleanly and keeps its
  // own source attribution, listing URL, and original folder.
  const mergedUnique = findGroupByListingUrl(
    combined,
    scenario.uniqueHidden.listingUrl,
  );
  assert.equal(
    mergedUnique.id,
    findGroupByListingUrl(combined, scenario.uniqueOrigin.listingUrl).id,
  );
  assert.deepEqual(mergedUnique.origin, {
    repo: "github.com/example-org/helpers",
    path: "skills/unique-helper",
  });
  assert.deepEqual(mergedUnique.foundOn, ["delta-registry", "epsilon-catalog"]);
  const preservedHidden = findListingByUrl(
    mergedUnique,
    scenario.uniqueHidden.listingUrl,
  );
  assert.equal(preservedHidden.source, "epsilon-catalog");
  assert.equal(preservedHidden.path, "vendor/unique-helper");

  // Verify third folder with same display name and bare listing stay separate.
  const sameNameResult = findGroupByListingUrl(
    combined,
    "https://zeta.example.test/skills/shared-guide-other",
  );
  assert.deepEqual(sameNameResult.origin, {
    repo: "github.com/example-org/other-guides",
    path: "skills/third-shared-guide",
  });
  assert.deepEqual(sameNameResult.foundOn, ["zeta-directory"]);

  const bareResult = findGroupByListingUrl(
    combined,
    "https://eta.example.test/skills/shared-guide-bare",
  );
  assert.equal(bareResult.origin, null);
  assert.deepEqual(bareResult.foundOn, ["eta-archive"]);
  assert.equal(
    findListingByUrl(
      bareResult,
      "https://eta.example.test/skills/shared-guide-bare",
    ).path,
    undefined,
  );
});

test("introducing and removing a second origin changes only that content group", () => {
  const scenario = buildScenario();
  const baseInput = scenario.groups.flatMap(([, items]) => items);
  const withSecondOriginInput = [...baseInput, scenario.competingUniqueOrigin];
  const uniqueWithSecond = [
    ...scenario.uniqueGroup,
    scenario.competingUniqueOrigin,
  ];

  const before = mergeListings(baseInput);
  const ambiguous = mergeListings(withSecondOriginInput);
  const ambiguousReversed = mergeListings([...withSecondOriginInput].reverse());
  const afterRemoval = mergeListings(baseInput);

  // Every unaffected group matches its standalone run and the baseline.
  for (const [label, items] of scenario.groups) {
    if (label === "unique") continue;
    const urls = items.map((item) => item.listingUrl);
    const alone = projectByUrls(mergeListings(items), urls);
    assertProjectedEquals(
      projectByUrls(ambiguous, urls),
      alone,
      `with second origin vs alone (${label})`,
    );
    assertProjectedEquals(
      projectByUrls(ambiguousReversed, urls),
      alone,
      `with second origin reversed vs alone (${label})`,
    );
    assertProjectedEquals(
      projectByUrls(ambiguous, urls),
      projectByUrls(before, urls),
      `with second origin vs before (${label})`,
    );
  }

  // The affected group matches its own standalone run with the second origin
  // and keeps all three listings distinct with preserved fields.
  const uniqueUrls = uniqueWithSecond.map((item) => item.listingUrl);
  const uniqueAlone = projectByUrls(
    mergeListings(uniqueWithSecond),
    uniqueUrls,
  );
  assertProjectedEquals(
    projectByUrls(ambiguous, uniqueUrls),
    uniqueAlone,
    "unique group with second origin vs alone",
  );
  assertProjectedEquals(
    projectByUrls(ambiguousReversed, uniqueUrls),
    uniqueAlone,
    "unique group with second origin reversed vs alone",
  );
  assert.equal(projectByUrls(ambiguous, uniqueUrls).length, 3);

  const splitHidden = findGroupByListingUrl(
    ambiguous,
    scenario.uniqueHidden.listingUrl,
  );
  const splitFirst = findGroupByListingUrl(
    ambiguous,
    scenario.uniqueOrigin.listingUrl,
  );
  const splitSecond = findGroupByListingUrl(
    ambiguous,
    scenario.competingUniqueOrigin.listingUrl,
  );
  assert.notEqual(splitHidden.id, splitFirst.id);
  assert.notEqual(splitHidden.id, splitSecond.id);
  assert.notEqual(splitFirst.id, splitSecond.id);
  assert.equal(splitHidden.origin, null);
  assert.deepEqual(splitHidden.foundOn, ["epsilon-catalog"]);
  assert.equal(
    findListingByUrl(splitHidden, scenario.uniqueHidden.listingUrl).path,
    "vendor/unique-helper",
  );
  assert.deepEqual(splitFirst.origin, {
    repo: "github.com/example-org/helpers",
    path: "skills/unique-helper",
  });
  assert.deepEqual(splitSecond.origin, {
    repo: "github.com/example-org/helpers-alt",
    path: "skills/unique-helper-copy",
  });

  // Removing the second origin restores every group to match its standalone
  // run and the original combined result.
  for (const [label, items] of scenario.groups) {
    const urls = items.map((item) => item.listingUrl);
    const alone = projectByUrls(mergeListings(items), urls);
    assertProjectedEquals(
      projectByUrls(afterRemoval, urls),
      alone,
      `after removal vs alone (${label})`,
    );
    assertProjectedEquals(
      projectByUrls(afterRemoval, urls),
      projectByUrls(before, urls),
      `after removal vs before (${label})`,
    );
  }
});
