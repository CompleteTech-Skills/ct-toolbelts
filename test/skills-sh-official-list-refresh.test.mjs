import test from "node:test";
import assert from "node:assert/strict";
import { createSkillsShConnector } from "../packages/connectors/src/skills-sh.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const OFFICIAL_BASIS = "skills.sh official list";
const SCORE_LABEL = "skills.sh installs";

const RAW_RESULTS = [
  {
    name: "pdf-tool",
    source: "Example-Org/Primary-Skills@pdf-tool",
    installs: 1200,
  },
  {
    name: "lint-helper",
    source: "example-org/Sibling-Tools@lint-helper",
    installs: 340,
  },
  {
    name: "other-util",
    source: "Other-Org/Helper@other-util",
    installs: 55,
  },
  {
    name: "org-docs",
    source: "DOCS.EXAMPLE-ORG.TEST",
    installs: 19,
  },
];

function createReplayHarness() {
  const calls = [];
  const fakeSearch = async (query, opts) => {
    calls.push({ query, opts });
    return RAW_RESULTS.map((item) => ({ ...item }));
  };
  const makeConnector = (official) =>
    createSkillsShConnector({
      official,
      loadSearch: async () => fakeSearch,
    });
  return { calls, makeConnector };
}

const byName = (results) => new Map(results.map((item) => [item.name, item]));

function createSecondaryListings() {
  return [
    {
      source: "catalog-two",
      name: "pdf-tool",
      listingUrl: "https://catalog.example/pdf-tool",
      repo: "github.com/EXAMPLE-ORG/PRIMARY-SKILLS",
      path: "skills/pdf-tool",
    },
    {
      source: "catalog-two",
      name: "lint-helper",
      listingUrl: "https://catalog.example/lint-helper",
      repo: "github.com/example-org/sibling-tools",
      path: "skills/lint-helper",
    },
    {
      source: "catalog-two",
      name: "org-docs",
      listingUrl: "https://catalog.example/org-docs",
    },
  ];
}

test("replays the same fake search results under owner-wide, repository-only, and empty official lists", async () => {
  const { calls, makeConnector } = createReplayHarness();

  const ownerWide = makeConnector({
    owners: ["  EXAMPLE-ORG  "],
    repos: [],
  });
  const repoOnly = makeConnector({
    owners: [],
    repos: ["  GITHUB.COM/Example-Org/PRIMARY-SKILLS  "],
  });
  const emptyList = makeConnector({ owners: [], repos: [] });
  const omittedList = makeConnector(undefined);

  const ownerRes = await ownerWide.search({ text: "tool", limit: 10 });
  const ownerSnapshot = structuredClone(ownerRes);

  const repoRes = await repoOnly.search({ text: "tool", limit: 10 });
  const emptyRes = await emptyList.search({ text: "tool", limit: 10 });
  const omittedRes = await omittedList.search({ text: "tool", limit: 10 });

  for (const res of [ownerRes, repoRes, emptyRes, omittedRes]) {
    assert.equal(res.ok, true);
    assert.equal(res.dropped, 0);
    assert.equal(res.more, false);
    assert.equal(res.results.length, 4);
    for (const item of res.results) {
      assert.equal(Object.hasOwn(item, "description"), false);
      assert.equal(Object.hasOwn(item, "path"), false);
      assert.equal(Object.hasOwn(item, "commit"), false);
    }
  }

  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.deepEqual(call, { query: "tool", opts: { limit: 10 } });
  }

  const ownerMap = byName(ownerRes.results);
  const repoMap = byName(repoRes.results);
  const emptyMap = byName(emptyRes.results);
  const omittedMap = byName(omittedRes.results);

  // Owner-wide marks both sibling repos and leaves unrelated/domain unmarked.
  assert.deepEqual(ownerMap.get("pdf-tool").official, {
    basis: OFFICIAL_BASIS,
  });
  assert.deepEqual(ownerMap.get("lint-helper").official, {
    basis: OFFICIAL_BASIS,
  });
  assert.equal(Object.hasOwn(ownerMap.get("other-util"), "official"), false);
  assert.equal(Object.hasOwn(ownerMap.get("org-docs"), "official"), false);

  // Narrowing to repository-only keeps primary-skills and removes sibling-tools without changing installs.
  assert.deepEqual(repoMap.get("pdf-tool").official, { basis: OFFICIAL_BASIS });
  assert.equal(Object.hasOwn(repoMap.get("lint-helper"), "official"), false);
  assert.deepEqual(repoMap.get("lint-helper").scores, [
    { label: SCORE_LABEL, value: 340 },
  ]);
  assert.equal(
    repoMap.get("lint-helper").repo,
    "github.com/example-org/sibling-tools",
  );
  assert.equal(
    repoMap.get("lint-helper").listingUrl,
    ownerMap.get("lint-helper").listingUrl,
  );
  assert.equal(Object.hasOwn(repoMap.get("other-util"), "official"), false);
  assert.equal(Object.hasOwn(repoMap.get("org-docs"), "official"), false);

  // Empty and omitted lists produce identical unmarked results with unchanged installs.
  assert.deepEqual(emptyRes, omittedRes);
  for (const item of emptyRes.results) {
    assert.equal(Object.hasOwn(item, "official"), false);
  }
  for (const name of ["pdf-tool", "lint-helper", "other-util", "org-docs"]) {
    assert.deepEqual(ownerMap.get(name).scores, repoMap.get(name).scores);
    assert.deepEqual(repoMap.get(name).scores, emptyMap.get(name).scores);
    assert.deepEqual(emptyMap.get(name).scores, omittedMap.get(name).scores);
  }

  // Previous results keep their original evidence unchanged.
  assert.deepEqual(ownerRes, ownerSnapshot);
});

test("mutating the supplied official list does not alter prior results or existing connector snapshot", async () => {
  const { makeConnector } = createReplayHarness();
  const mutableOfficial = {
    owners: ["Example-Org"],
    repos: [],
  };

  const originalConnector = makeConnector(mutableOfficial);
  const before = await originalConnector.search({ text: "tool", limit: 10 });
  const beforeClone = structuredClone(before);

  mutableOfficial.owners.length = 0;
  mutableOfficial.repos.push("other-org/helper");

  const sameConnectorAfter = await originalConnector.search({
    text: "tool",
    limit: 10,
  });
  assert.deepEqual(sameConnectorAfter, beforeClone);
  assert.deepEqual(before, beforeClone);

  const refreshedConnector = makeConnector(mutableOfficial);
  const after = await refreshedConnector.search({ text: "tool", limit: 10 });
  const afterMap = byName(after.results);

  assert.equal(Object.hasOwn(afterMap.get("pdf-tool"), "official"), false);
  assert.equal(Object.hasOwn(afterMap.get("lint-helper"), "official"), false);
  assert.deepEqual(afterMap.get("other-util").official, {
    basis: OFFICIAL_BASIS,
  });
  assert.equal(Object.hasOwn(afterMap.get("org-docs"), "official"), false);

  // Earlier results still carry the owner-wide evidence.
  assert.deepEqual(byName(before.results).get("pdf-tool").official, {
    basis: OFFICIAL_BASIS,
  });
  assert.deepEqual(byName(before.results).get("lint-helper").official, {
    basis: OFFICIAL_BASIS,
  });
});

test("traces official basis through mergeListings without copying it to an unmarked second source", async () => {
  const { makeConnector } = createReplayHarness();
  const secondary = createSecondaryListings();

  const ownerRes = await makeConnector({
    owners: ["example-org"],
    repos: [],
  }).search({ text: "tool", limit: 10 });
  const repoRes = await makeConnector({
    owners: [],
    repos: ["example-org/primary-skills"],
  }).search({ text: "tool", limit: 10 });
  const emptyRes = await makeConnector({ owners: [], repos: [] }).search({
    text: "tool",
    limit: 10,
  });

  const ownerMerged = mergeListings([...ownerRes.results, ...secondary]);
  const ownerMergedReverse = mergeListings([...secondary, ...ownerRes.results]);
  assert.deepEqual(ownerMerged, ownerMergedReverse);
  const ownerMergedSnapshot = structuredClone(ownerMerged);

  const repoMerged = mergeListings([...repoRes.results, ...secondary]);
  const repoMergedReverse = mergeListings([...secondary, ...repoRes.results]);
  assert.deepEqual(repoMerged, repoMergedReverse);

  const emptyMerged = mergeListings([...emptyRes.results, ...secondary]);
  const emptyMergedReverse = mergeListings([...secondary, ...emptyRes.results]);
  assert.deepEqual(emptyMerged, emptyMergedReverse);

  const findGroup = (groups, name) =>
    groups.find((group) => group.name === name);

  // Merged group never gains a top-level official property.
  for (const groups of [ownerMerged, repoMerged, emptyMerged]) {
    for (const group of groups) {
      assert.equal(Object.hasOwn(group, "official"), false);
    }
  }

  // Owner-wide merge: skills.sh entries carry official basis; catalog-two entries do not.
  for (const name of ["pdf-tool", "lint-helper"]) {
    const group = findGroup(ownerMerged, name);
    assert.deepEqual(group.foundOn, ["catalog-two", "skills.sh"]);
    const shEntry = group.listings.find((item) => item.source === "skills.sh");
    const otherEntry = group.listings.find(
      (item) => item.source === "catalog-two",
    );
    assert.deepEqual(shEntry.official, { basis: OFFICIAL_BASIS });
    assert.equal(Object.hasOwn(otherEntry, "official"), false);
  }

  // Repo-only merge: sibling-tools loses official basis on skills.sh, keeps installs, catalog-two stays unmarked.
  const repoPrimary = findGroup(repoMerged, "pdf-tool");
  assert.deepEqual(repoPrimary.foundOn, ["catalog-two", "skills.sh"]);
  assert.deepEqual(
    repoPrimary.listings.find((item) => item.source === "skills.sh").official,
    { basis: OFFICIAL_BASIS },
  );
  assert.equal(
    Object.hasOwn(
      repoPrimary.listings.find((item) => item.source === "catalog-two"),
      "official",
    ),
    false,
  );

  const repoSibling = findGroup(repoMerged, "lint-helper");
  assert.deepEqual(repoSibling.foundOn, ["catalog-two", "skills.sh"]);
  const repoSiblingSh = repoSibling.listings.find(
    (item) => item.source === "skills.sh",
  );
  assert.equal(Object.hasOwn(repoSiblingSh, "official"), false);
  assert.deepEqual(repoSiblingSh.scores, [{ label: SCORE_LABEL, value: 340 }]);
  assert.equal(
    Object.hasOwn(
      repoSibling.listings.find((item) => item.source === "catalog-two"),
      "official",
    ),
    false,
  );

  // Empty merge: no listing carries official basis and install counts are preserved.
  for (const [name, expectedInstalls] of [
    ["pdf-tool", 1200],
    ["lint-helper", 340],
  ]) {
    const group = findGroup(emptyMerged, name);
    assert.deepEqual(group.foundOn, ["catalog-two", "skills.sh"]);
    for (const entry of group.listings) {
      assert.equal(Object.hasOwn(entry, "official"), false);
    }
    assert.deepEqual(
      group.listings.find((item) => item.source === "skills.sh").scores,
      [{ label: SCORE_LABEL, value: expectedInstalls }],
    );
  }

  // Previous merged output kept its original evidence.
  assert.deepEqual(ownerMerged, ownerMergedSnapshot);
});

test("domain listing never inherits official label directly or through mergeListings", async () => {
  const { makeConnector } = createReplayHarness();

  const connector = makeConnector({
    owners: ["docs.example-org.test", "DOCS.EXAMPLE-ORG.TEST", "example-org"],
    repos: [
      "docs.example-org.test",
      "github.com/docs.example-org.test",
      "EXAMPLE-ORG/PRIMARY-SKILLS",
    ],
  });

  const res = await connector.search({ text: "tool", limit: 10 });
  assert.equal(res.ok, true);
  const domainItem = byName(res.results).get("org-docs");
  assert.equal(domainItem.listingUrl, "https://skills.sh/");
  assert.equal(Object.hasOwn(domainItem, "provider"), false);
  assert.equal(Object.hasOwn(domainItem, "repo"), false);
  assert.equal(Object.hasOwn(domainItem, "official"), false);
  assert.deepEqual(domainItem.scores, [{ label: SCORE_LABEL, value: 19 }]);

  // Even when merged alongside an official GitHub listing sharing the same name.
  const sameNameOfficial = {
    source: "skills.sh",
    name: "org-docs",
    listingUrl: "https://skills.sh/example-org/primary-skills/org-docs",
    provider: "example-org",
    repo: "github.com/example-org/primary-skills",
    scores: [{ label: SCORE_LABEL, value: 500 }],
    official: { basis: OFFICIAL_BASIS },
  };
  const merged = mergeListings([domainItem, sameNameOfficial]);
  assert.equal(merged.length, 2);

  const domainGroup = merged.find((group) => group.origin === null);
  assert.ok(domainGroup);
  assert.equal(Object.hasOwn(domainGroup, "official"), false);
  assert.equal(domainGroup.listings.length, 1);
  assert.equal(Object.hasOwn(domainGroup.listings[0], "official"), false);
  assert.deepEqual(domainGroup.listings[0].scores, [
    { label: SCORE_LABEL, value: 19 },
  ]);
});

test("handles casing and alternate repository notation strictly", async () => {
  const mixedResults = [
    {
      name: "short-match",
      source: "EXAMPLE-ORG/primary-skills@short-match",
      installs: 10,
    },
    {
      name: "prefixed-match",
      source: "example-org/SECOND-REPO@prefixed-match",
      installs: 20,
    },
    {
      name: "wrong-field-owner",
      source: "wrong-owner/some-repo@wrong-field-owner",
      installs: 30,
    },
    {
      name: "wrong-field-repo",
      source: "bare-owner/sibling@wrong-field-repo",
      installs: 40,
    },
  ];
  const fakeSearch = async () => mixedResults.map((item) => ({ ...item }));

  const connector = createSkillsShConnector({
    official: {
      // Putting a repo path inside owners must not match; neither must a bare owner inside repos.
      owners: ["github.com/wrong-owner/some-repo"],
      repos: [
        "example-org/PRIMARY-SKILLS",
        "GITHUB.COM/Example-Org/second-repo",
        "bare-owner",
      ],
    },
    loadSearch: async () => fakeSearch,
  });

  const res = await connector.search({ text: "match", limit: 10 });
  assert.equal(res.ok, true);
  assert.equal(res.dropped, 0);

  const map = byName(res.results);
  assert.equal(
    map.get("short-match").repo,
    "github.com/example-org/primary-skills",
  );
  assert.equal(map.get("short-match").provider, "EXAMPLE-ORG");
  assert.deepEqual(map.get("short-match").official, { basis: OFFICIAL_BASIS });

  assert.equal(
    map.get("prefixed-match").repo,
    "github.com/example-org/second-repo",
  );
  assert.equal(map.get("prefixed-match").provider, "example-org");
  assert.deepEqual(map.get("prefixed-match").official, {
    basis: OFFICIAL_BASIS,
  });

  assert.equal(Object.hasOwn(map.get("wrong-field-owner"), "official"), false);
  assert.equal(Object.hasOwn(map.get("wrong-field-repo"), "official"), false);
});
