import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

function compileStrictValidators() {
  const ajv = new Ajv2020({ strict: true });
  addFormats(ajv);
  const local = ajv.compile(schema);
  const portable = ajv.compile({
    $ref: `${schema.$id}#/$defs/portableBelt`,
  });
  return { local, portable };
}

const validators = compileStrictValidators();

const REPO = "github.com/example-org/sample-skills";
const COMMIT_40 = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_64 =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function listing(source, name, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${encodeURIComponent(name)}`,
    ...overrides,
  };
}

function makeMinimalBelt(item, overrides = {}) {
  return {
    format_version: 1,
    name: "discovery-handoff",
    version: "1.0.0",
    items: [item],
    ...overrides,
  };
}

function makeValidSkill(overrides = {}) {
  return {
    kind: "skill",
    name: "site-audit",
    repo: REPO,
    path: "skills/site-audit",
    commit: COMMIT_40,
    ...overrides,
  };
}

function assertValidInStrictAjv(belt, label) {
  assert.equal(
    validators.local(belt),
    true,
    `${label}: local schema rejected belt: ${JSON.stringify(validators.local.errors)}`,
  );
  assert.equal(
    validators.portable(belt),
    true,
    `${label}: portable schema rejected belt: ${JSON.stringify(validators.portable.errors)}`,
  );
}

function assertRejectedInStrictAjv(belt, instancePath, label) {
  for (const mode of ["local", "portable"]) {
    const validate = validators[mode];
    assert.equal(
      validate(belt),
      false,
      `${label}: ${mode} schema unexpectedly accepted belt`,
    );
    assert.ok(
      validate.errors?.some((error) => error.instancePath === instancePath),
      `${label}: ${mode} schema errors did not include ${instancePath}: ${JSON.stringify(validate.errors)}`,
    );
  }
}

function assertRoundTripsReadBelt(belt, label) {
  const parsed = readBelt(JSON.stringify(belt), belt.name);
  assert.equal(
    parsed.ok,
    true,
    `${label}: readBelt failed: ${JSON.stringify(parsed)}`,
  );
  assert.deepEqual(
    parsed.belt,
    belt,
    `${label}: readBelt changed belt contents`,
  );
}

function assertConvertedHandoff(merged, commit, expectedItem, label) {
  const result = mergeOriginToBeltDiscovery(merged, commit);
  assert.equal(
    result.status,
    "converted",
    `${label}: ${JSON.stringify(result)}`,
  );
  assert.deepEqual(
    result.item,
    expectedItem,
    `${label}: converted item mismatch`,
  );
  const belt = makeMinimalBelt(result.item);
  assertValidInStrictAjv(belt, label);
  assertRoundTripsReadBelt(belt, label);
  return result.item;
}

test("source deduplication keeps repeated listings at the five-source limit valid", () => {
  const merged = mergeListings([
    listing("zeta-dir", "site-audit", {
      repo: REPO,
      path: "skills/site-audit",
      listingUrl: "https://zeta-dir.example/site-audit?page=1",
    }),
    listing("alpha.example", "site-audit", {
      repo: REPO.toUpperCase(),
      path: "skills/site-audit",
      listingUrl: "https://alpha.example/site-audit?page=1",
    }),
    listing("alpha.example", "site-audit", {
      repo: REPO,
      path: "skills/site-audit",
      listingUrl: "https://alpha.example/site-audit?page=2",
    }),
    listing("gamma-2", "site-audit", {
      repo: REPO,
      path: "skills/site-audit",
      listingUrl: "https://gamma-2.example/site-audit?a=1",
    }),
    listing("delta.io", "site-audit", {
      repo: REPO,
      path: "skills/site-audit",
      listingUrl: "https://delta.io.example/site-audit",
    }),
    listing("beta", "site-audit", {
      repo: REPO,
      path: "skills/site-audit",
      listingUrl: "https://beta.example/site-audit?ref=1",
    }),
    listing("beta", "site-audit", {
      repo: REPO,
      path: "skills/site-audit",
      listingUrl: "https://beta.example/site-audit?ref=2",
    }),
    listing("zeta-dir", "site-audit", {
      repo: REPO,
      path: "skills/site-audit",
      listingUrl: "https://zeta-dir.example/site-audit?page=2",
    }),
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].listings.length, 8);

  const expectedSources = [
    "alpha.example",
    "beta",
    "delta.io",
    "gamma-2",
    "zeta-dir",
  ];
  assertConvertedHandoff(
    merged[0],
    COMMIT_40,
    makeValidSkill({ found_on: expectedSources }),
    "five deduplicated sources",
  );
});

test("six distinct sources exceed the five-source limit even when repeated", () => {
  const distinctSources = [
    "source-a",
    "source-b",
    "source-c",
    "source-d",
    "source-e",
    "source-f",
  ];
  const merged = mergeListings([
    ...distinctSources.map((source) =>
      listing(source, "site-audit", {
        repo: REPO,
        path: "skills/site-audit",
        listingUrl: `https://${source}.example/site-audit?page=1`,
      }),
    ),
    listing("source-a", "site-audit", {
      repo: REPO,
      path: "skills/site-audit",
      listingUrl: "https://source-a.example/site-audit?page=2",
    }),
    listing("source-f", "site-audit", {
      repo: REPO,
      path: "skills/site-audit",
      listingUrl: "https://source-f.example/site-audit?page=2",
    }),
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].listings.length, 8);

  assert.deepEqual(mergeOriginToBeltDiscovery(merged[0], COMMIT_40), {
    status: "too-many-sources",
    count: 6,
    limit: 5,
  });

  const invalidBelt = makeMinimalBelt(
    makeValidSkill({ found_on: distinctSources }),
  );
  assertRejectedInStrictAjv(
    invalidBelt,
    "/items/0/found_on",
    "six found_on entries",
  );
  assert.equal(
    readBelt(JSON.stringify(invalidBelt), invalidBelt.name).ok,
    false,
  );
});

test("root and nested paths convert with both 40-char and 64-char commits", async (t) => {
  const maxPath = `${"a".repeat(119)}/${"b".repeat(120)}`;
  assert.equal(maxPath.length, 240);

  const cases = [
    { label: "root path with 40-char commit", path: ".", commit: COMMIT_40 },
    { label: "root path with 64-char commit", path: ".", commit: COMMIT_64 },
    {
      label: "nested path with 40-char commit",
      path: "skills/web/site-audit",
      commit: COMMIT_40,
    },
    {
      label: "deep nested path with 64-char commit",
      path: "packages/skills/v2/site_audit.beta",
      commit: COMMIT_64,
    },
    {
      label: "max-length path with 64-char commit",
      path: maxPath,
      commit: COMMIT_64,
    },
  ];

  for (const item of cases) {
    await t.test(item.label, () => {
      const merged = mergeListings([
        listing("catalog-one", "site-audit", {
          repo: REPO,
          path: item.path,
        }),
      ])[0];
      assertConvertedHandoff(
        merged,
        item.commit,
        makeValidSkill({
          path: item.path,
          commit: item.commit,
          found_on: ["catalog-one"],
        }),
        item.label,
      );
    });
  }
});

test("empty foundOn omits found_on and validates in both schema modes", () => {
  const merged = {
    id: "synthetic-empty-sources",
    name: "site-audit",
    origin: { repo: REPO, path: "skills/site-audit" },
    foundOn: [],
    listings: [
      listing("catalog", "site-audit", {
        repo: REPO,
        path: "skills/site-audit",
      }),
    ],
  };
  const converted = assertConvertedHandoff(
    merged,
    COMMIT_40,
    makeValidSkill(),
    "empty foundOn",
  );
  assert.equal(Object.hasOwn(converted, "found_on"), false);
});

test("long names at the 64-character boundary convert and round-trip", () => {
  const longName = `s${"a1._-".repeat(12)}xyz`;
  assert.equal(longName.length, 64);

  const merged = mergeListings([
    listing("catalog", longName, {
      repo: REPO,
      path: "skills/long-name",
    }),
  ])[0];
  assertConvertedHandoff(
    merged,
    COMMIT_64,
    makeValidSkill({
      name: longName,
      path: "skills/long-name",
      commit: COMMIT_64,
      found_on: ["catalog"],
    }),
    "64-char skill name",
  );
});

test("hidden-origin contentHash match with repeated labels keeps lowercase repo and full source set", () => {
  const contentHash = "sha256:synthetic-match-hash";
  const merged = mergeListings([
    listing("gamma", "audit", {
      repo: "GITHUB.COM/Example-Org/Sample-Skills",
      path: "skills/audit",
      contentHash,
      listingUrl: "https://gamma.example/audit?page=1",
    }),
    listing("alpha", "audit", {
      repo: REPO,
      path: "skills/audit",
      listingUrl: "https://alpha.example/audit",
    }),
    listing("gamma", "audit", {
      repo: REPO,
      path: "skills/audit",
      listingUrl: "https://gamma.example/audit?page=2",
    }),
    listing("beta", "audit", {
      contentHash,
      listingUrl: "https://beta.example/hidden-audit",
    }),
  ]);
  assert.equal(merged.length, 1);

  assertConvertedHandoff(
    merged[0],
    COMMIT_40,
    makeValidSkill({
      name: "audit",
      path: "skills/audit",
      found_on: ["alpha", "beta", "gamma"],
    }),
    "hidden-origin contentHash merge",
  );
});

test("rejected conversions report the expected reason and fail strict Ajv on the matching field", async (t) => {
  await t.test("invalid commits", () => {
    const merged = mergeListings([
      listing("catalog", "site-audit", {
        repo: REPO,
        path: "skills/site-audit",
      }),
    ])[0];
    const invalidCommits = [
      "a".repeat(39),
      "a".repeat(50),
      "a".repeat(65),
      "A".repeat(40),
      "g".repeat(40),
    ];
    for (const commit of invalidCommits) {
      assert.deepEqual(mergeOriginToBeltDiscovery(merged, commit), {
        status: "invalid-commit",
      });
      const invalidBelt = makeMinimalBelt(
        makeValidSkill({ commit, found_on: ["catalog"] }),
      );
      assertRejectedInStrictAjv(
        invalidBelt,
        "/items/0/commit",
        `invalid commit ${commit}`,
      );
      assert.equal(
        readBelt(JSON.stringify(invalidBelt), invalidBelt.name).ok,
        false,
      );
    }
  });

  await t.test("unrepresentable skill names", () => {
    const invalidNames = ["_leading", "has space", "n".repeat(65)];
    for (const name of invalidNames) {
      const merged = mergeListings([
        listing("catalog", name, { repo: REPO, path: "skills/site-audit" }),
      ])[0];
      assert.deepEqual(mergeOriginToBeltDiscovery(merged, COMMIT_40), {
        status: "unrepresentable-skill",
        field: "name",
      });
      const invalidBelt = makeMinimalBelt(
        makeValidSkill({ name, found_on: ["catalog"] }),
      );
      assertRejectedInStrictAjv(
        invalidBelt,
        "/items/0/name",
        `invalid name ${name}`,
      );
      assert.equal(
        readBelt(JSON.stringify(invalidBelt), invalidBelt.name).ok,
        false,
      );
    }
  });

  await t.test("unrepresentable repositories", () => {
    const invalidRepos = [
      "gitlab.com/example-org/sample-skills",
      "github.com/example-org/..",
      `github.com/example-org/${"r".repeat(180)}`,
    ];
    for (const repo of invalidRepos) {
      const merged = mergeListings([
        listing("catalog", "site-audit", { repo, path: "skills/site-audit" }),
      ])[0];
      assert.deepEqual(mergeOriginToBeltDiscovery(merged, COMMIT_40), {
        status: "unrepresentable-skill",
        field: "repo",
      });
      const invalidBelt = makeMinimalBelt(
        makeValidSkill({ repo, found_on: ["catalog"] }),
      );
      assertRejectedInStrictAjv(
        invalidBelt,
        "/items/0/repo",
        `invalid repo ${repo}`,
      );
      assert.equal(
        readBelt(JSON.stringify(invalidBelt), invalidBelt.name).ok,
        false,
      );
    }
  });

  await t.test("unrepresentable paths", () => {
    const invalidPaths = [
      "skills//site-audit",
      "skills/./site-audit",
      "../outside",
      "skills/bad name",
      "p".repeat(241),
    ];
    for (const path of invalidPaths) {
      const merged = mergeListings([
        listing("catalog", "site-audit", { repo: REPO, path }),
      ])[0];
      assert.deepEqual(mergeOriginToBeltDiscovery(merged, COMMIT_40), {
        status: "unrepresentable-skill",
        field: "path",
      });
      const invalidBelt = makeMinimalBelt(
        makeValidSkill({ path, found_on: ["catalog"] }),
      );
      assertRejectedInStrictAjv(
        invalidBelt,
        "/items/0/path",
        `invalid path ${path}`,
      );
      assert.equal(
        readBelt(JSON.stringify(invalidBelt), invalidBelt.name).ok,
        false,
      );
    }
  });

  await t.test("unrepresentable sources", () => {
    const invalidSources = ["Upper", "bad_source", "-leading", "s".repeat(65)];
    for (const source of invalidSources) {
      const merged = mergeListings([
        listing(source, "site-audit", {
          repo: REPO,
          path: "skills/site-audit",
          listingUrl: "https://invalid-source.example/site-audit",
        }),
      ])[0];
      assert.deepEqual(mergeOriginToBeltDiscovery(merged, COMMIT_40), {
        status: "unrepresentable-source",
        source,
      });
      const invalidBelt = makeMinimalBelt(
        makeValidSkill({ found_on: [source] }),
      );
      assertRejectedInStrictAjv(
        invalidBelt,
        "/items/0/found_on/0",
        `invalid source ${source}`,
      );
      assert.equal(
        readBelt(JSON.stringify(invalidBelt), invalidBelt.name).ok,
        false,
      );
    }
  });
});

test("unresolved results preserve deduplicated sorted foundOn without producing an item", async (t) => {
  const cases = [
    {
      label: "no-original-repository with repeated labels",
      merged: {
        id: "unresolved-no-repo",
        name: "mystery",
        origin: null,
        foundOn: ["zeta", "alpha", "zeta", "beta"],
        listings: [
          listing("zeta", "mystery"),
          listing("alpha", "mystery"),
          listing("beta", "mystery"),
        ],
      },
      reason: "no-original-repository",
      foundOn: ["alpha", "beta", "zeta"],
    },
    {
      label: "multiple-repositories with six distinct labels",
      merged: {
        id: "unresolved-multi-repo",
        name: "shared",
        origin: null,
        foundOn: ["f", "e", "d", "c", "b", "a", "f"],
        listings: [
          listing("a", "shared", { repo: REPO, path: "skills/shared" }),
          listing("b", "shared", {
            repo: "github.com/other-org/sample-skills",
            path: "skills/shared",
          }),
        ],
      },
      reason: "multiple-repositories",
      foundOn: ["a", "b", "c", "d", "e", "f"],
    },
    {
      label: "unresolved-branch-path",
      merged: mergeListings([
        listing("catalog", "branched", {
          repo: REPO,
          refAndPath: "main/skills/branched",
        }),
      ])[0],
      reason: "unresolved-branch-path",
      foundOn: ["catalog"],
    },
    {
      label: "no-explicit-folder",
      merged: mergeListings([
        listing("beta", "repo-only", { repo: REPO }),
        listing("alpha", "repo-only", { repo: REPO }),
        listing("beta", "repo-only", {
          repo: REPO,
          listingUrl: "https://beta.example/repo-only?page=2",
        }),
      ])[0],
      reason: "no-explicit-folder",
      foundOn: ["alpha", "beta"],
    },
    {
      label: "multiple-folders",
      merged: {
        id: "unresolved-multi-folder",
        name: "split",
        origin: { repo: REPO },
        foundOn: ["beta", "alpha", "alpha"],
        listings: [
          listing("beta", "split", { repo: REPO, path: "skills/one" }),
          listing("alpha", "split", { repo: REPO, path: "skills/two" }),
        ],
      },
      reason: "multiple-folders",
      foundOn: ["alpha", "beta"],
    },
  ];

  for (const item of cases) {
    await t.test(item.label, () => {
      const result = mergeOriginToBeltDiscovery(item.merged, COMMIT_40);
      assert.deepEqual(result, {
        status: "unresolved",
        reason: item.reason,
        foundOn: item.foundOn,
      });
      assert.equal(Object.hasOwn(result, "item"), false);
    });
  }
});
