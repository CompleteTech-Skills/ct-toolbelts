import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const PRIMARY_REPO = "github.com/example-org/skills";
const PRIMARY_REPO_MIXED = "github.com/Example-Org/Skills";
const PRIMARY_PATH = "skills/shared-skill";
const SECOND_REPO = "github.com/example-org/mirror-skills";
const SECOND_PATH = "templates/shared-skill";
const OTHER_REPO = "github.com/example-org/other-skills";
const OTHER_PATH = "skills/elsewhere";

const SHARED_HASH = "sha256:synthetic-shared-content";
const OTHER_HASH = "sha256:synthetic-other-content";

const URLS = {
  alpha: "https://alpha.example.test/skills/shared-skill",
  beta: "https://beta.example.test/skills/shared-skill",
  gamma: "https://gamma.example.test/skills/shared-skill",
  second: "https://second.example.test/skills/shared-skill",
  extraHidden: "https://mirror.example.test/skills/shared-skill",
  other: "https://other.example.test/skills/shared-skill",
};

function makeListing(source, listingUrl, overrides = {}) {
  return {
    source,
    name: "shared-skill",
    listingUrl,
    ...overrides,
  };
}

function initialSnapshot() {
  return [
    makeListing("alpha", URLS.alpha, {
      repo: PRIMARY_REPO,
      path: PRIMARY_PATH,
      contentHash: SHARED_HASH,
    }),
    makeListing("beta", URLS.beta, {
      repo: PRIMARY_REPO_MIXED,
      path: PRIMARY_PATH,
      contentHash: SHARED_HASH,
    }),
    makeListing("gamma", URLS.gamma, {
      repo: PRIMARY_REPO,
      path: PRIMARY_PATH,
      contentHash: SHARED_HASH,
    }),
    makeListing("other", URLS.other, {
      repo: OTHER_REPO,
      path: OTHER_PATH,
      contentHash: OTHER_HASH,
    }),
  ];
}

function retractOrigin(snapshot, targetUrl, overrides = {}) {
  return snapshot.map((item) => {
    if (item.listingUrl !== targetUrl) return { ...item };
    const next = {
      source: item.source,
      name: item.name,
      listingUrl: item.listingUrl,
      contentHash: item.contentHash,
      ...overrides,
    };
    return next;
  });
}

function restoreOrigin(snapshot, targetUrl, repo = PRIMARY_REPO) {
  return snapshot.map((item) =>
    item.listingUrl === targetUrl
      ? {
          source: item.source,
          name: item.name,
          listingUrl: item.listingUrl,
          repo,
          path: PRIMARY_PATH,
          contentHash: item.contentHash,
        }
      : { ...item },
  );
}

function addSecondFolder(snapshot, repo = SECOND_REPO, path = SECOND_PATH) {
  return [
    ...snapshot.map((item) => ({ ...item })),
    makeListing("second", URLS.second, {
      repo,
      path,
      contentHash: SHARED_HASH,
    }),
  ];
}

function removeUrl(snapshot, targetUrl) {
  return snapshot
    .filter((item) => item.listingUrl !== targetUrl)
    .map((item) => ({ ...item }));
}

function permutations(values) {
  if (values.length <= 1) return [values];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (rest) => [value, ...rest],
    ),
  );
}

function groupForUrl(groups, url) {
  const matches = groups.filter((group) =>
    group.listings.some((item) => item.listingUrl === url),
  );
  assert.equal(matches.length, 1, `exactly one group must contain ${url}`);
  return matches[0];
}

function membershipView(groups) {
  return groups
    .map((group) => ({
      members: group.listings.map((item) => item.listingUrl).sort(),
      foundOn: [...group.foundOn],
      origin: group.origin === null ? null : { ...group.origin },
    }))
    .sort((left, right) =>
      left.members.join("\0").localeCompare(right.members.join("\0")),
    );
}

function assertExactAccounting(input, groups) {
  const expectedUrls = input.map((item) => item.listingUrl).sort();
  const actualUrls = groups.flatMap((group) =>
    group.listings.map((item) => item.listingUrl),
  );
  assert.equal(
    new Set(expectedUrls).size,
    input.length,
    "snapshot listing URLs must be unique",
  );
  assert.equal(
    actualUrls.length,
    input.length,
    "merged output must account for every input listing",
  );
  assert.equal(
    new Set(actualUrls).size,
    input.length,
    "no input listing may appear more than once",
  );
  assert.deepEqual([...actualUrls].sort(), expectedUrls);
}

function assertOrderInvariance(snapshot, expectedGroups) {
  const expectedView = membershipView(expectedGroups);
  for (const ordered of permutations(snapshot)) {
    const before = structuredClone(ordered);
    const merged = mergeListings(ordered);
    assert.deepEqual(ordered, before, "mergeListings must not mutate inputs");
    assertExactAccounting(ordered, merged);
    assert.deepEqual(membershipView(merged), expectedView);
    assert.deepEqual(merged, expectedGroups);
  }
}

function assertPageOrderInvariance(snapshot, pageSize, expectedGroups) {
  const pages = [];
  for (let index = 0; index < snapshot.length; index += pageSize) {
    pages.push(snapshot.slice(index, index + pageSize));
  }
  const expectedView = membershipView(expectedGroups);
  for (const pageOrder of permutations(pages)) {
    const flattened = pageOrder.flat();
    const merged = mergeListings(flattened);
    assertExactAccounting(flattened, merged);
    assert.deepEqual(membershipView(merged), expectedView);
    assert.deepEqual(merged, expectedGroups);
  }
}

test("origin retraction across ambiguous interval and restoration matches fresh merge", () => {
  const s1Initial = initialSnapshot();
  const m1 = mergeListings(s1Initial);
  assertExactAccounting(s1Initial, m1);
  assertOrderInvariance(s1Initial, m1);
  assert.equal(m1.length, 2);

  const m1Primary = groupForUrl(m1, URLS.alpha);
  assert.deepEqual(m1Primary.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(m1Primary.origin, {
    repo: PRIMARY_REPO,
    path: PRIMARY_PATH,
  });
  assert.deepEqual(resolveMergedSkillOrigin(m1Primary), {
    status: "resolved",
    repo: PRIMARY_REPO,
    path: PRIMARY_PATH,
    foundOn: ["alpha", "beta", "gamma"],
  });
  const m1Other = groupForUrl(m1, URLS.other);
  assert.deepEqual(m1Other.foundOn, ["other"]);
  assert.deepEqual(m1Other.origin, {
    repo: OTHER_REPO,
    path: OTHER_PATH,
  });

  // Retract gamma's repository; unique contentHash still matches the confirmed folder.
  const s2Retracted = retractOrigin(s1Initial, URLS.gamma);
  const m2 = mergeListings(s2Retracted);
  assertExactAccounting(s2Retracted, m2);
  assertOrderInvariance(s2Retracted, m2);
  assertPageOrderInvariance(s2Retracted, 2, m2);
  assert.equal(m2.length, 2);

  const m2Primary = groupForUrl(m2, URLS.alpha);
  assert.equal(m2Primary, groupForUrl(m2, URLS.gamma));
  assert.deepEqual(m2Primary.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(m2Primary.origin, {
    repo: PRIMARY_REPO,
    path: PRIMARY_PATH,
  });
  assert.deepEqual(resolveMergedSkillOrigin(m2Primary), {
    status: "resolved",
    repo: PRIMARY_REPO,
    path: PRIMARY_PATH,
    foundOn: ["alpha", "beta", "gamma"],
  });
  assert.deepEqual(groupForUrl(m2, URLS.other).foundOn, ["other"]);

  // Introduce a second confirmed folder with identical content during retraction.
  const s3Ambiguous = addSecondFolder(s2Retracted);
  const m3 = mergeListings(s3Ambiguous);
  assertExactAccounting(s3Ambiguous, m3);
  assertOrderInvariance(s3Ambiguous, m3);
  assertPageOrderInvariance(s3Ambiguous, 2, m3);
  assert.equal(m3.length, 4);

  const m3Primary = groupForUrl(m3, URLS.alpha);
  const m3Second = groupForUrl(m3, URLS.second);
  const m3Gamma = groupForUrl(m3, URLS.gamma);
  const m3Other = groupForUrl(m3, URLS.other);
  assert.equal(m3Primary, groupForUrl(m3, URLS.beta));
  assert.notEqual(m3Primary.id, m3Second.id);
  assert.notEqual(m3Primary.id, m3Gamma.id);
  assert.notEqual(m3Second.id, m3Gamma.id);
  assert.deepEqual(m3Primary.foundOn, ["alpha", "beta"]);
  assert.deepEqual(m3Primary.origin, {
    repo: PRIMARY_REPO,
    path: PRIMARY_PATH,
  });
  assert.deepEqual(m3Second.foundOn, ["second"]);
  assert.deepEqual(m3Second.origin, {
    repo: SECOND_REPO,
    path: SECOND_PATH,
  });
  assert.deepEqual(m3Gamma.foundOn, ["gamma"]);
  assert.equal(m3Gamma.origin, null);
  assert.deepEqual(resolveMergedSkillOrigin(m3Gamma), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["gamma"],
  });
  assert.deepEqual(m3Other.foundOn, ["other"]);
  assert.deepEqual(m3Other.origin, {
    repo: OTHER_REPO,
    path: OTHER_PATH,
  });

  // Remove ambiguity while gamma still lacks its repository.
  const s4Unambiguous = removeUrl(s3Ambiguous, URLS.second);
  const m4 = mergeListings(s4Unambiguous);
  assertExactAccounting(s4Unambiguous, m4);
  assertOrderInvariance(s4Unambiguous, m4);
  assert.equal(m4.length, 2);
  const m4Primary = groupForUrl(m4, URLS.alpha);
  assert.equal(m4Primary, groupForUrl(m4, URLS.gamma));
  assert.deepEqual(m4Primary.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(m4Primary.origin, {
    repo: PRIMARY_REPO,
    path: PRIMARY_PATH,
  });

  // Restore gamma's repository and compare against a fresh merge of the final snapshot.
  const s5Restored = restoreOrigin(s4Unambiguous, URLS.gamma);
  const m5 = mergeListings(s5Restored);
  const freshFinal = mergeListings(initialSnapshot());
  assertExactAccounting(s5Restored, m5);
  assertOrderInvariance(s5Restored, m5);
  assert.deepEqual(m5, freshFinal);
  assert.deepEqual(membershipView(m5), membershipView(m1));
});

test("retracting each of the three sites yields consistent ambiguity and restoration", () => {
  const base = initialSnapshot();
  const baseMerged = mergeListings(base);
  const siteUrls = [URLS.alpha, URLS.beta, URLS.gamma];
  const siteNames = new Map([
    [URLS.alpha, "alpha"],
    [URLS.beta, "beta"],
    [URLS.gamma, "gamma"],
  ]);

  for (const targetUrl of siteUrls) {
    const remainingNames = siteUrls
      .filter((url) => url !== targetUrl)
      .map((url) => siteNames.get(url))
      .sort();
    const retractedName = siteNames.get(targetUrl);

    // Test both a second path in the same repo and a second distinct repo.
    for (const [secondRepo, secondPath] of [
      [PRIMARY_REPO, SECOND_PATH],
      [SECOND_REPO, PRIMARY_PATH],
    ]) {
      const retracted = retractOrigin(base, targetUrl);
      const ambiguous = addSecondFolder(retracted, secondRepo, secondPath);
      const mergedAmbiguous = mergeListings(ambiguous);
      assertExactAccounting(ambiguous, mergedAmbiguous);
      assertOrderInvariance(ambiguous, mergedAmbiguous);
      assert.equal(mergedAmbiguous.length, 4);

      const primaryGroup = groupForUrl(
        mergedAmbiguous,
        siteUrls.find((url) => url !== targetUrl),
      );
      const retractedGroup = groupForUrl(mergedAmbiguous, targetUrl);
      const secondGroup = groupForUrl(mergedAmbiguous, URLS.second);
      const otherGroup = groupForUrl(mergedAmbiguous, URLS.other);

      assert.deepEqual(primaryGroup.foundOn, remainingNames);
      assert.deepEqual(primaryGroup.origin, {
        repo: PRIMARY_REPO,
        path: PRIMARY_PATH,
      });
      assert.deepEqual(secondGroup.foundOn, ["second"]);
      assert.deepEqual(secondGroup.origin, {
        repo: secondRepo,
        path: secondPath,
      });
      assert.deepEqual(retractedGroup.foundOn, [retractedName]);
      assert.equal(retractedGroup.origin, null);
      assert.deepEqual(otherGroup.foundOn, ["other"]);

      // Restoring origin while the second confirmed folder still exists rejoins
      // the primary folder directly by repo+path without touching the second folder.
      const restoredWhileAmbiguous = restoreOrigin(
        ambiguous,
        targetUrl,
        targetUrl === URLS.beta ? PRIMARY_REPO_MIXED : PRIMARY_REPO,
      );
      const mergedRestoredAmbiguous = mergeListings(restoredWhileAmbiguous);
      assertExactAccounting(restoredWhileAmbiguous, mergedRestoredAmbiguous);
      assertOrderInvariance(restoredWhileAmbiguous, mergedRestoredAmbiguous);
      assert.equal(mergedRestoredAmbiguous.length, 3);
      assert.deepEqual(
        groupForUrl(mergedRestoredAmbiguous, targetUrl).foundOn,
        ["alpha", "beta", "gamma"],
      );
      assert.deepEqual(groupForUrl(mergedRestoredAmbiguous, targetUrl).origin, {
        repo: PRIMARY_REPO,
        path: PRIMARY_PATH,
      });
      assert.deepEqual(
        groupForUrl(mergedRestoredAmbiguous, URLS.second).foundOn,
        ["second"],
      );

      // Removing the second folder after restoration matches the initial fresh merge.
      const finalSnapshot = removeUrl(restoredWhileAmbiguous, URLS.second);
      const finalMerged = mergeListings(finalSnapshot);
      assertExactAccounting(finalSnapshot, finalMerged);
      assert.deepEqual(finalMerged, baseMerged);
    }
  }
});

test("repo-less path is ignored for origin and multiple repo-less listings stay separate under ambiguity", () => {
  const base = initialSnapshot();
  const retractedWithStalePath = retractOrigin(base, URLS.gamma, {
    path: "bundled/stale-copy",
  });
  const mergedUnique = mergeListings(retractedWithStalePath);
  assertExactAccounting(retractedWithStalePath, mergedUnique);
  assertOrderInvariance(retractedWithStalePath, mergedUnique);
  assert.equal(mergedUnique.length, 2);

  const uniqueGroup = groupForUrl(mergedUnique, URLS.gamma);
  assert.deepEqual(uniqueGroup.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(uniqueGroup.origin, {
    repo: PRIMARY_REPO,
    path: PRIMARY_PATH,
  });
  assert.equal(
    uniqueGroup.listings.find((item) => item.listingUrl === URLS.gamma).path,
    "bundled/stale-copy",
  );

  // Add a second repo-less listing with the same hash and a second confirmed folder.
  const ambiguousTwoHidden = [
    ...addSecondFolder(retractedWithStalePath),
    makeListing("mirror", URLS.extraHidden, {
      contentHash: SHARED_HASH,
    }),
  ];
  const mergedAmbiguous = mergeListings(ambiguousTwoHidden);
  assertExactAccounting(ambiguousTwoHidden, mergedAmbiguous);
  assert.equal(mergedAmbiguous.length, 5);
  assertPageOrderInvariance(ambiguousTwoHidden, 2, mergedAmbiguous);

  const gammaGroup = groupForUrl(mergedAmbiguous, URLS.gamma);
  const mirrorGroup = groupForUrl(mergedAmbiguous, URLS.extraHidden);
  assert.notEqual(gammaGroup.id, mirrorGroup.id);
  assert.deepEqual(gammaGroup.foundOn, ["gamma"]);
  assert.equal(gammaGroup.origin, null);
  assert.deepEqual(mirrorGroup.foundOn, ["mirror"]);
  assert.equal(mirrorGroup.origin, null);

  // Remove the second confirmed folder; both repo-less listings join the unique folder.
  const resolvedTwoHidden = removeUrl(ambiguousTwoHidden, URLS.second);
  const mergedResolved = mergeListings(resolvedTwoHidden);
  assertExactAccounting(resolvedTwoHidden, mergedResolved);
  assert.equal(mergedResolved.length, 2);
  assertPageOrderInvariance(resolvedTwoHidden, 2, mergedResolved);
  assert.deepEqual(groupForUrl(mergedResolved, URLS.gamma).foundOn, [
    "alpha",
    "beta",
    "gamma",
    "mirror",
  ]);
  assert.deepEqual(groupForUrl(mergedResolved, URLS.gamma).origin, {
    repo: PRIMARY_REPO,
    path: PRIMARY_PATH,
  });
});
