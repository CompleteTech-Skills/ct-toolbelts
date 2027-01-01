import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";

const COMMIT = "a".repeat(40);
const REPO = "github.com/example-org/skills";
const OTHER_REPO = "github.com/other-org/unrelated-skills";
const PATH_A = "skills/folder-a";
const PATH_B = "skills/folder-b";
const PATH_UNRELATED = "skills/unrelated-audit";

const HASH_SHARED = "sha256:synthetic-shared-content";
const HASH_A = "sha256:synthetic-folder-a-content";
const HASH_B = "sha256:synthetic-folder-b-content";
const HASH_UNRELATED = "sha256:synthetic-unrelated-content";
const HASH_STRANGER = "sha256:synthetic-stranger-content";

const URLS = {
  alpha: "https://alpha.example.test/skills/audit",
  beta: "https://beta.example.test/skills/audit",
  catalog: "https://catalog.example.test/skills/audit",
  unrelated: "https://unrelated.example.test/skills/audit",
  stranger: "https://stranger.example.test/skills/audit",
};

function guardNoNetwork(t) {
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    fetchCalls += 1;
    throw new Error(`unexpected remote fetch: ${String(url)}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    assert.equal(fetchCalls, 0, "expected no remote requests");
  });
}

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

function assertUnresolved(result, reason, foundOn, label) {
  assert.deepEqual(result, { status: "unresolved", reason, foundOn }, label);
  assert.equal("item" in result, false, label);
}

function stageListings(
  { alphaHash, betaHash, catalogHash },
  names = { alpha: "audit", beta: "audit", catalog: "audit" },
  extraListings = [],
) {
  return [
    listing("alpha", names.alpha, URLS.alpha, {
      repo: REPO,
      path: PATH_A,
      contentHash: alphaHash,
    }),
    listing("beta", names.beta, URLS.beta, {
      repo: REPO,
      path: PATH_B,
      contentHash: betaHash,
    }),
    listing("catalog", names.catalog, URLS.catalog, {
      ...(catalogHash === undefined ? {} : { contentHash: catalogHash }),
    }),
    ...extraListings,
  ];
}

const CONTENT_STAGES = [
  {
    label: "shared content matches both folders",
    hashes: {
      alphaHash: HASH_SHARED,
      betaHash: HASH_SHARED,
      catalogHash: HASH_SHARED,
    },
    expectedAlphaSources: ["alpha"],
    expectedBetaSources: ["beta"],
    catalogAttachedTo: null,
  },
  {
    label: "content split matches folder-a only",
    hashes: {
      alphaHash: HASH_SHARED,
      betaHash: HASH_B,
      catalogHash: HASH_SHARED,
    },
    expectedAlphaSources: ["alpha", "catalog"],
    expectedBetaSources: ["beta"],
    catalogAttachedTo: "alpha",
  },
  {
    label: "content evidence switches to folder-b",
    hashes: {
      alphaHash: HASH_A,
      betaHash: HASH_B,
      catalogHash: HASH_B,
    },
    expectedAlphaSources: ["alpha"],
    expectedBetaSources: ["beta", "catalog"],
    catalogAttachedTo: "beta",
  },
  {
    label: "content evidence removed from hidden-repo listing",
    hashes: {
      alphaHash: HASH_A,
      betaHash: HASH_B,
      catalogHash: undefined,
    },
    expectedAlphaSources: ["alpha"],
    expectedBetaSources: ["beta"],
    catalogAttachedTo: null,
  },
];

test("tracks discovery attribution as an identical content group splits between two folders, switches, and loses evidence", (t) => {
  guardNoNetwork(t);

  for (const stage of CONTENT_STAGES) {
    const input = stageListings(stage.hashes);
    const merged = mergeListings(input);
    const reversed = mergeListings([...input].reverse());

    assertAccounting(input, merged);
    assert.deepEqual(reversed, merged, stage.label);

    const alphaGroup = groupForUrl(merged, URLS.alpha);
    const betaGroup = groupForUrl(merged, URLS.beta);
    const catalogGroup = groupForUrl(merged, URLS.catalog);

    assert.equal(
      merged.length,
      stage.catalogAttachedTo === null ? 3 : 2,
      stage.label,
    );
    assert.notEqual(alphaGroup.id, betaGroup.id, stage.label);
    assert.deepEqual(alphaGroup.foundOn, stage.expectedAlphaSources);
    assert.deepEqual(betaGroup.foundOn, stage.expectedBetaSources);

    const alphaConverted = mergeOriginToBeltDiscovery(alphaGroup, COMMIT);
    const betaConverted = mergeOriginToBeltDiscovery(betaGroup, COMMIT);

    assertConvertedBelt(alphaConverted, {
      kind: "skill",
      name: "audit",
      repo: REPO,
      path: PATH_A,
      commit: COMMIT,
      found_on: stage.expectedAlphaSources,
    });
    assertConvertedBelt(betaConverted, {
      kind: "skill",
      name: "audit",
      repo: REPO,
      path: PATH_B,
      commit: COMMIT,
      found_on: stage.expectedBetaSources,
    });

    assert.deepEqual(
      mergeOriginToBeltDiscovery(groupForUrl(reversed, URLS.alpha), COMMIT),
      alphaConverted,
      stage.label,
    );
    assert.deepEqual(
      mergeOriginToBeltDiscovery(groupForUrl(reversed, URLS.beta), COMMIT),
      betaConverted,
      stage.label,
    );

    if (stage.catalogAttachedTo === "alpha") {
      assert.equal(catalogGroup.id, alphaGroup.id, stage.label);
      assert.notEqual(catalogGroup.id, betaGroup.id, stage.label);
    } else if (stage.catalogAttachedTo === "beta") {
      assert.equal(catalogGroup.id, betaGroup.id, stage.label);
      assert.notEqual(catalogGroup.id, alphaGroup.id, stage.label);
    } else {
      assert.notEqual(catalogGroup.id, alphaGroup.id, stage.label);
      assert.notEqual(catalogGroup.id, betaGroup.id, stage.label);
      assert.equal(catalogGroup.origin, null, stage.label);
      assert.deepEqual(catalogGroup.foundOn, ["catalog"], stage.label);

      const catalogResult = mergeOriginToBeltDiscovery(catalogGroup, COMMIT);
      assertUnresolved(
        catalogResult,
        "no-original-repository",
        ["catalog"],
        stage.label,
      );
      assert.deepEqual(
        mergeOriginToBeltDiscovery(groupForUrl(reversed, URLS.catalog), COMMIT),
        catalogResult,
        stage.label,
      );
    }
  }
});

test("keeps same-name unrelated skills isolated across content split stages in both site orders", (t) => {
  guardNoNetwork(t);

  const unrelatedKnown = listing("unrelated", "audit", URLS.unrelated, {
    repo: OTHER_REPO,
    path: PATH_UNRELATED,
    contentHash: HASH_UNRELATED,
  });
  const unrelatedHidden = listing("stranger", "audit", URLS.stranger, {
    contentHash: HASH_STRANGER,
  });

  for (const stage of CONTENT_STAGES) {
    const input = stageListings(stage.hashes, undefined, [
      unrelatedKnown,
      unrelatedHidden,
    ]);
    const merged = mergeListings(input);
    const reversed = mergeListings([...input].reverse());

    assertAccounting(input, merged);
    assert.deepEqual(reversed, merged, stage.label);
    assert.equal(
      merged.length,
      stage.catalogAttachedTo === null ? 5 : 4,
      stage.label,
    );

    const alphaGroup = groupForUrl(merged, URLS.alpha);
    const betaGroup = groupForUrl(merged, URLS.beta);
    const catalogGroup = groupForUrl(merged, URLS.catalog);
    const unrelatedGroup = groupForUrl(merged, URLS.unrelated);
    const strangerGroup = groupForUrl(merged, URLS.stranger);

    assertConvertedBelt(mergeOriginToBeltDiscovery(alphaGroup, COMMIT), {
      kind: "skill",
      name: "audit",
      repo: REPO,
      path: PATH_A,
      commit: COMMIT,
      found_on: stage.expectedAlphaSources,
    });
    assertConvertedBelt(mergeOriginToBeltDiscovery(betaGroup, COMMIT), {
      kind: "skill",
      name: "audit",
      repo: REPO,
      path: PATH_B,
      commit: COMMIT,
      found_on: stage.expectedBetaSources,
    });
    assertConvertedBelt(mergeOriginToBeltDiscovery(unrelatedGroup, COMMIT), {
      kind: "skill",
      name: "audit",
      repo: OTHER_REPO,
      path: PATH_UNRELATED,
      commit: COMMIT,
      found_on: ["unrelated"],
    });
    assertUnresolved(
      mergeOriginToBeltDiscovery(strangerGroup, COMMIT),
      "no-original-repository",
      ["stranger"],
      stage.label,
    );

    assert.notEqual(unrelatedGroup.id, alphaGroup.id, stage.label);
    assert.notEqual(unrelatedGroup.id, betaGroup.id, stage.label);
    assert.notEqual(unrelatedGroup.id, catalogGroup.id, stage.label);
    assert.notEqual(strangerGroup.id, alphaGroup.id, stage.label);
    assert.notEqual(strangerGroup.id, betaGroup.id, stage.label);
    assert.notEqual(strangerGroup.id, catalogGroup.id, stage.label);
    assert.notEqual(strangerGroup.id, unrelatedGroup.id, stage.label);

    if (stage.catalogAttachedTo === null) {
      assertUnresolved(
        mergeOriginToBeltDiscovery(catalogGroup, COMMIT),
        "no-original-repository",
        ["catalog"],
        stage.label,
      );
    }
  }
});

test("credits discovery sources independently of presentation name across content split stages", (t) => {
  guardNoNetwork(t);

  const distinctNames = {
    alpha: "audit-alpha-label",
    beta: "audit-beta-label",
    catalog: "audit-catalog-label",
  };

  for (const stage of CONTENT_STAGES) {
    const input = stageListings(stage.hashes, distinctNames);
    const merged = mergeListings(input);
    const reversed = mergeListings([...input].reverse());

    assertAccounting(input, merged);
    assert.deepEqual(reversed, merged, stage.label);

    const alphaGroup = groupForUrl(merged, URLS.alpha);
    const betaGroup = groupForUrl(merged, URLS.beta);
    const catalogGroup = groupForUrl(merged, URLS.catalog);

    assert.deepEqual(
      alphaGroup.foundOn,
      stage.expectedAlphaSources,
      stage.label,
    );
    assert.deepEqual(betaGroup.foundOn, stage.expectedBetaSources, stage.label);

    assertConvertedBelt(mergeOriginToBeltDiscovery(alphaGroup, COMMIT), {
      kind: "skill",
      name: alphaGroup.name,
      repo: REPO,
      path: PATH_A,
      commit: COMMIT,
      found_on: stage.expectedAlphaSources,
    });
    assertConvertedBelt(mergeOriginToBeltDiscovery(betaGroup, COMMIT), {
      kind: "skill",
      name: betaGroup.name,
      repo: REPO,
      path: PATH_B,
      commit: COMMIT,
      found_on: stage.expectedBetaSources,
    });

    if (stage.catalogAttachedTo === "alpha") {
      assert.equal(catalogGroup.id, alphaGroup.id, stage.label);
      assert.equal(alphaGroup.name, distinctNames.alpha, stage.label);
      assert.deepEqual(alphaGroup.foundOn, ["alpha", "catalog"], stage.label);
    } else if (stage.catalogAttachedTo === "beta") {
      assert.equal(catalogGroup.id, betaGroup.id, stage.label);
      assert.equal(betaGroup.name, distinctNames.beta, stage.label);
      assert.deepEqual(betaGroup.foundOn, ["beta", "catalog"], stage.label);
    } else {
      assert.equal(catalogGroup.name, distinctNames.catalog, stage.label);
      assertUnresolved(
        mergeOriginToBeltDiscovery(catalogGroup, COMMIT),
        "no-original-repository",
        ["catalog"],
        stage.label,
      );
    }
  }
});

test("never manufactures a portable item when merged origin evidence is unresolved", (t) => {
  guardNoNetwork(t);

  const cases = [
    {
      label: "no original repository",
      group: {
        id: "unresolved-no-repo",
        name: "audit",
        origin: null,
        foundOn: ["catalog"],
        listings: [listing("catalog", "audit", URLS.catalog)],
      },
      reason: "no-original-repository",
      foundOn: ["catalog"],
    },
    {
      label: "multiple repositories",
      group: {
        id: "unresolved-multi-repo",
        name: "audit",
        origin: null,
        foundOn: ["alpha", "unrelated"],
        listings: [
          listing("alpha", "audit", URLS.alpha, { repo: REPO, path: PATH_A }),
          listing("unrelated", "audit", URLS.unrelated, {
            repo: OTHER_REPO,
            path: PATH_A,
          }),
        ],
      },
      reason: "multiple-repositories",
      foundOn: ["alpha", "unrelated"],
    },
    {
      label: "no explicit folder",
      group: {
        id: "unresolved-no-folder",
        name: "audit",
        origin: { repo: REPO },
        foundOn: ["catalog"],
        listings: [listing("catalog", "audit", URLS.catalog, { repo: REPO })],
      },
      reason: "no-explicit-folder",
      foundOn: ["catalog"],
    },
    {
      label: "multiple folders",
      group: {
        id: "unresolved-multi-folder",
        name: "audit",
        origin: { repo: REPO },
        foundOn: ["beta", "alpha"],
        listings: [
          listing("alpha", "audit", URLS.alpha, { repo: REPO, path: PATH_A }),
          listing("beta", "audit", URLS.beta, { repo: REPO, path: PATH_B }),
        ],
      },
      reason: "multiple-folders",
      foundOn: ["alpha", "beta"],
    },
  ];

  for (const entry of cases) {
    const result = mergeOriginToBeltDiscovery(entry.group, COMMIT);
    assertUnresolved(result, entry.reason, entry.foundOn, entry.label);
  }
});
