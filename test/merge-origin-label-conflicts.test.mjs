import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import {
  describeMergeOriginLabelConflicts,
  explainMergeOriginLabelConflicts,
} from "../packages/core/src/merge-origin-label-conflicts.ts";

const SHARED_REPO = "github.com/example-org/skills";
const SHARED_PATH = "skills/audit-check";

function listing(source, name, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${encodeURIComponent(name)}`,
    ...overrides,
  };
}

function permutations(items) {
  if (items.length <= 1) return [items];
  const result = [];
  for (let i = 0; i < items.length; i += 1) {
    const current = items[i];
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) {
      result.push([current, ...tail]);
    }
  }
  return result;
}

function assertDeepFrozen(value, seen = new Set()) {
  if (value === null || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  assert.equal(Object.isFrozen(value), true);
  for (const child of Object.values(value)) {
    assertDeepFrozen(child, seen);
  }
}

test("returns a read-only alias list that keeps the merger's primary name and origin", () => {
  const input = [
    listing("alpha", "audit-check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
    }),
    listing("beta", "Audit Check", {
      repo: SHARED_REPO.toUpperCase(),
      path: SHARED_PATH,
    }),
    listing("gamma", "audit_check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
    }),
  ];
  const merged = mergeListings(input);
  const snapshot = structuredClone(merged);
  const results = explainMergeOriginLabelConflicts(merged);

  assert.equal(results.length, 1);
  assert.deepEqual(merged, snapshot);
  assertDeepFrozen(results);

  const summary = results[0];
  assert.equal(summary.id, merged[0].id);
  assert.equal(summary.primaryName, merged[0].name);
  assert.deepEqual(summary.origin, merged[0].origin);
  assert.deepEqual(summary.foundOn, ["alpha", "beta", "gamma"]);
  assert.equal(summary.hasConflicts, true);
  assert.deepEqual(summary.primarySources, ["alpha"]);
  assert.deepEqual(summary.aliases, [
    {
      name: "Audit Check",
      sources: ["beta"],
      siteCount: 1,
      listingCount: 1,
      repeatedWithinSite: false,
      listingUrls: ["https://beta.example/Audit%20Check"],
      listings: [
        {
          source: "beta",
          listingUrl: "https://beta.example/Audit%20Check",
        },
      ],
    },
    {
      name: "audit_check",
      sources: ["gamma"],
      siteCount: 1,
      listingCount: 1,
      repeatedWithinSite: false,
      listingUrls: ["https://gamma.example/audit_check"],
      listings: [
        {
          source: "gamma",
          listingUrl: "https://gamma.example/audit_check",
        },
      ],
    },
  ]);

  assert.throws(() => {
    results[0].aliases.push({});
  }, TypeError);
  assert.throws(() => {
    results[0].aliases[0].sources.push("other");
  }, TypeError);
});

test("distinguishes one site repeating an alias from two sites independently using it", () => {
  const merged = mergeListings([
    listing("alpha", "audit-check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
    }),
    listing("beta", "same-site-repeat", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://beta.example/first",
    }),
    listing("beta", "same-site-repeat", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://beta.example/second",
    }),
    listing("gamma", "two-site-alias", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://gamma.example/alias",
    }),
    listing("delta", "two-site-alias", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://delta.example/alias",
    }),
    listing("beta", "mixed-alias", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://beta.example/mixed-1",
    }),
    listing("beta", "mixed-alias", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://beta.example/mixed-2",
    }),
    listing("gamma", "mixed-alias", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://gamma.example/mixed",
    }),
  ]);

  assert.equal(merged.length, 1);
  const [summary] = explainMergeOriginLabelConflicts(merged);
  const byName = new Map(summary.aliases.map((alias) => [alias.name, alias]));

  assert.deepEqual(byName.get("same-site-repeat"), {
    name: "same-site-repeat",
    sources: ["beta"],
    siteCount: 1,
    listingCount: 2,
    repeatedWithinSite: true,
    listingUrls: ["https://beta.example/first", "https://beta.example/second"],
    listings: [
      { source: "beta", listingUrl: "https://beta.example/first" },
      { source: "beta", listingUrl: "https://beta.example/second" },
    ],
  });

  assert.deepEqual(byName.get("two-site-alias"), {
    name: "two-site-alias",
    sources: ["delta", "gamma"],
    siteCount: 2,
    listingCount: 2,
    repeatedWithinSite: false,
    listingUrls: ["https://delta.example/alias", "https://gamma.example/alias"],
    listings: [
      { source: "delta", listingUrl: "https://delta.example/alias" },
      { source: "gamma", listingUrl: "https://gamma.example/alias" },
    ],
  });

  assert.deepEqual(byName.get("mixed-alias"), {
    name: "mixed-alias",
    sources: ["beta", "gamma"],
    siteCount: 2,
    listingCount: 3,
    repeatedWithinSite: true,
    listingUrls: [
      "https://beta.example/mixed-1",
      "https://beta.example/mixed-2",
      "https://gamma.example/mixed",
    ],
    listings: [
      { source: "beta", listingUrl: "https://beta.example/mixed-1" },
      { source: "beta", listingUrl: "https://beta.example/mixed-2" },
      { source: "gamma", listingUrl: "https://gamma.example/mixed" },
    ],
  });
});

test("preserves exact case and punctuation variants as separate aliases", () => {
  const input = [
    listing("alpha", "lint-check", { repo: SHARED_REPO, path: SHARED_PATH }),
    listing("beta", "Lint-Check", { repo: SHARED_REPO, path: SHARED_PATH }),
    listing("gamma", "lint_check", { repo: SHARED_REPO, path: SHARED_PATH }),
    listing("delta", "lint.check!", { repo: SHARED_REPO, path: SHARED_PATH }),
    listing("epsilon", "lint check", { repo: SHARED_REPO, path: SHARED_PATH }),
  ];
  const merged = mergeListings(input);
  const [summary] = explainMergeOriginLabelConflicts(merged);

  assert.equal(summary.primaryName, "lint-check");
  assert.deepEqual(
    summary.aliases.map((alias) => alias.name),
    ["Lint-Check", "lint check", "lint.check!", "lint_check"],
  );
  for (const alias of summary.aliases) {
    assert.equal(alias.siteCount, 1);
    assert.equal(alias.listingCount, 1);
    assert.equal(alias.repeatedWithinSite, false);
  }
});

test("stays stable across shuffled input orders", () => {
  const input = [
    listing("alpha", "skill-alpha", { repo: SHARED_REPO, path: SHARED_PATH }),
    listing("beta", "Skill-Alpha", { repo: SHARED_REPO, path: SHARED_PATH }),
    listing("gamma", "skill_alpha", { repo: SHARED_REPO, path: SHARED_PATH }),
    listing("delta", "skill-alpha!", { repo: SHARED_REPO, path: SHARED_PATH }),
  ];
  const expected = explainMergeOriginLabelConflicts(mergeListings(input));

  for (const order of permutations(input)) {
    const actual = explainMergeOriginLabelConflicts(mergeListings(order));
    assert.deepEqual(actual, expected);
  }
});

test("keeps unrelated folders with identical aliases separate and preserves ranking", () => {
  const input = [
    listing("alpha", "primary-one", {
      repo: "github.com/org-a/skills",
      path: "skills/one",
    }),
    listing("beta", "shared-alias", {
      repo: "github.com/org-a/skills",
      path: "skills/one",
    }),
    listing("gamma", "common-label", {
      repo: "github.com/org-a/skills",
      path: "skills/one",
    }),
    listing("alpha", "primary-two", {
      repo: "github.com/org-b/skills",
      path: "skills/two",
    }),
    listing("beta", "shared-alias", {
      repo: "github.com/org-b/skills",
      path: "skills/two",
    }),
    listing("delta", "common-label", {
      repo: "github.com/org-b/skills",
      path: "skills/two",
    }),
  ];
  const merged = mergeListings(input);
  const results = explainMergeOriginLabelConflicts(merged);

  assert.equal(merged.length, 2);
  assert.equal(results.length, 2);
  assert.deepEqual(
    results.map((item) => item.id),
    merged.map((item) => item.id),
  );
  assert.deepEqual(
    results.map((item) => item.primaryName),
    merged.map((item) => item.name),
  );

  const first = results.find((item) => item.origin?.path === "skills/one");
  const second = results.find((item) => item.origin?.path === "skills/two");
  assert.ok(first);
  assert.ok(second);
  assert.deepEqual(first.origin, {
    repo: "github.com/org-a/skills",
    path: "skills/one",
  });
  assert.deepEqual(second.origin, {
    repo: "github.com/org-b/skills",
    path: "skills/two",
  });
  assert.deepEqual(
    first.aliases.map((alias) => ({
      name: alias.name,
      sources: alias.sources,
    })),
    [
      { name: "common-label", sources: ["gamma"] },
      { name: "shared-alias", sources: ["beta"] },
    ],
  );
  assert.deepEqual(
    second.aliases.map((alias) => ({
      name: alias.name,
      sources: alias.sources,
    })),
    [
      { name: "common-label", sources: ["delta"] },
      { name: "shared-alias", sources: ["beta"] },
    ],
  );
});

test("handles content-only matches without inventing a repository", () => {
  const input = [
    listing("catalog-a", "content-skill", { contentHash: "sha256:abc123" }),
    listing("catalog-b", "Content Skill", { contentHash: "sha256:abc123" }),
    listing("catalog-b", "Content Skill", {
      contentHash: "sha256:abc123",
      listingUrl: "https://catalog-b.example/mirror",
    }),
  ];
  const merged = mergeListings(input);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].origin, null);

  const [summary] = explainMergeOriginLabelConflicts(merged);
  assert.equal(summary.origin, null);
  assert.equal(summary.primaryName, "content-skill");
  assert.deepEqual(summary.foundOn, ["catalog-a", "catalog-b"]);
  assert.equal(summary.hasConflicts, true);
  assert.deepEqual(summary.primarySources, ["catalog-a"]);
  assert.deepEqual(summary.aliases, [
    {
      name: "Content Skill",
      sources: ["catalog-b"],
      siteCount: 1,
      listingCount: 2,
      repeatedWithinSite: true,
      listingUrls: [
        "https://catalog-b.example/Content%20Skill",
        "https://catalog-b.example/mirror",
      ],
      listings: [
        {
          source: "catalog-b",
          listingUrl: "https://catalog-b.example/Content%20Skill",
        },
        {
          source: "catalog-b",
          listingUrl: "https://catalog-b.example/mirror",
        },
      ],
    },
  ]);
});

test("reports no conflicts when every listing uses the primary name", () => {
  const merged = mergeListings([
    listing("alpha", "same-name", { repo: SHARED_REPO, path: SHARED_PATH }),
    listing("beta", "same-name", { repo: SHARED_REPO, path: SHARED_PATH }),
  ]);
  const [summary] = explainMergeOriginLabelConflicts(merged);

  assert.equal(summary.hasConflicts, false);
  assert.deepEqual(summary.primarySources, ["alpha", "beta"]);
  assert.deepEqual(summary.aliases, []);
});

test("sorts unsorted manual merge entries deterministically and handles empty input", () => {
  assert.deepEqual(explainMergeOriginLabelConflicts([]), []);

  const manual = {
    id: "listing-manual",
    name: "primary",
    origin: null,
    foundOn: ["zeta", "alpha"],
    listings: [
      listing("zeta", "b-alias", { listingUrl: "https://zeta.example/2" }),
      listing("alpha", "a-alias", { listingUrl: "https://alpha.example/2" }),
      listing("alpha", "a-alias", { listingUrl: "https://alpha.example/1" }),
      listing("beta", "primary"),
    ],
  };
  const summary = describeMergeOriginLabelConflicts(manual);

  assertDeepFrozen(summary);
  assert.deepEqual(summary.foundOn, ["alpha", "zeta"]);
  assert.deepEqual(summary.primarySources, ["beta"]);
  assert.deepEqual(
    summary.aliases.map((alias) => alias.name),
    ["a-alias", "b-alias"],
  );
  assert.deepEqual(summary.aliases[0].listingUrls, [
    "https://alpha.example/1",
    "https://alpha.example/2",
  ]);
});
