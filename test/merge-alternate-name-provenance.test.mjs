import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import {
  collectAlternateNameProvenance,
  describeAlternateNameProvenance,
} from "../packages/core/src/merge-alternate-name-provenance.ts";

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

/**
 * Verify every reported (name, source, listingUrl) association is backed by
 * at least one preserved listing in the corresponding mergeListings result,
 * and every preserved listing is represented in the provenance output.
 */
function assertProvenanceMatchesPreservedListings(mergedResults, provenance) {
  assert.equal(provenance.length, mergedResults.length);

  for (let i = 0; i < mergedResults.length; i += 1) {
    const merged = mergedResults[i];
    const entry = provenance[i];
    assert.equal(entry.id, merged.id);
    assert.equal(entry.name, merged.name);
    assert.deepEqual(entry.origin, merged.origin);
    assert.deepEqual(
      entry.foundOn,
      [...new Set(merged.foundOn)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    );

    const countedListings = entry.names.reduce(
      (sum, item) => sum + item.listingCount,
      0,
    );
    assert.equal(countedListings, merged.listings.length);

    for (const nameEntry of entry.names) {
      const matching = merged.listings.filter(
        (item) => item.name === nameEntry.name,
      );
      assert.equal(nameEntry.listingCount, matching.length);
      assert.ok(matching.length > 0);
      assert.equal(nameEntry.isCanonical, nameEntry.name === merged.name);

      for (const source of nameEntry.sources) {
        assert.ok(
          matching.some((item) => item.source === source),
          `source ${source} for name ${nameEntry.name} has no preserved listing`,
        );
      }

      for (const url of nameEntry.listingUrls) {
        assert.ok(
          matching.some((item) => item.listingUrl === url),
          `url ${url} for name ${nameEntry.name} has no preserved listing`,
        );
      }
    }

    for (const preserved of merged.listings) {
      const found = entry.names.find((item) => item.name === preserved.name);
      assert.ok(found, `missing name ${preserved.name} from provenance`);
      assert.ok(found.sources.includes(preserved.source));
      assert.ok(found.listingUrls.includes(preserved.listingUrl));
    }
  }
}

test("three sites using two names reports both names and exact sources", () => {
  const merged = mergeListings([
    listing("alpha", "audit-check", { repo: SHARED_REPO, path: SHARED_PATH }),
    listing("beta", "Audit Check", {
      repo: SHARED_REPO.toUpperCase(),
      path: SHARED_PATH,
    }),
    listing("gamma", "audit-check", { repo: SHARED_REPO, path: SHARED_PATH }),
  ]);
  const snapshot = structuredClone(merged);
  const provenance = collectAlternateNameProvenance(merged);

  assert.equal(merged.length, 1);
  assert.deepEqual(merged, snapshot);
  assertDeepFrozen(provenance);
  assertProvenanceMatchesPreservedListings(merged, provenance);

  assert.deepEqual(provenance[0].names, [
    {
      name: "Audit Check",
      isCanonical: false,
      sources: ["beta"],
      listingCount: 1,
      listingUrls: ["https://beta.example/Audit%20Check"],
    },
    {
      name: "audit-check",
      isCanonical: true,
      sources: ["alpha", "gamma"],
      listingCount: 2,
      listingUrls: [
        "https://alpha.example/audit-check",
        "https://gamma.example/audit-check",
      ],
    },
  ]);

  assert.throws(() => {
    provenance[0].names.push({});
  }, TypeError);
  assert.throws(() => {
    provenance[0].names[0].sources.push("other");
  }, TypeError);
});

test("one site using multiple names keeps each distinct spelling under that source", () => {
  const merged = mergeListings([
    listing("catalog", "lint-check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://catalog.example/lint-check",
    }),
    listing("catalog", "Lint-Check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://catalog.example/Lint-Check",
    }),
    listing("catalog", "lint_check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://catalog.example/lint_check",
    }),
    listing("catalog", " lint-check ", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://catalog.example/lint-check-spaced",
    }),
  ]);
  const provenance = collectAlternateNameProvenance(merged);

  assert.equal(merged.length, 1);
  assertProvenanceMatchesPreservedListings(merged, provenance);

  assert.deepEqual(provenance[0].foundOn, ["catalog"]);
  assert.deepEqual(
    provenance[0].names.map((item) => ({
      name: item.name,
      isCanonical: item.isCanonical,
      sources: item.sources,
      listingCount: item.listingCount,
    })),
    [
      {
        name: " lint-check ",
        isCanonical: true,
        sources: ["catalog"],
        listingCount: 1,
      },
      {
        name: "Lint-Check",
        isCanonical: false,
        sources: ["catalog"],
        listingCount: 1,
      },
      {
        name: "lint-check",
        isCanonical: false,
        sources: ["catalog"],
        listingCount: 1,
      },
      {
        name: "lint_check",
        isCanonical: false,
        sources: ["catalog"],
        listingCount: 1,
      },
    ],
  );
});

test("repeated pagination rows deduplicate sources and URLs while counting preserved rows", () => {
  const row = listing("alpha", "audit-check", {
    repo: SHARED_REPO,
    path: SHARED_PATH,
    listingUrl: "https://alpha.example/page-1/audit-check",
  });
  const merged = mergeListings([
    row,
    { ...row },
    listing("alpha", "audit-check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://alpha.example/page-2/audit-check",
    }),
    listing("beta", "Audit-Check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://beta.example/audit-check",
    }),
    listing("beta", "Audit-Check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://beta.example/audit-check",
    }),
  ]);
  const provenance = collectAlternateNameProvenance(merged);

  assert.equal(merged.length, 1);
  assertProvenanceMatchesPreservedListings(merged, provenance);

  assert.deepEqual(provenance[0].names, [
    {
      name: "Audit-Check",
      isCanonical: false,
      sources: ["beta"],
      listingCount: 2,
      listingUrls: ["https://beta.example/audit-check"],
    },
    {
      name: "audit-check",
      isCanonical: true,
      sources: ["alpha"],
      listingCount: 3,
      listingUrls: [
        "https://alpha.example/page-1/audit-check",
        "https://alpha.example/page-2/audit-check",
      ],
    },
  ]);
});

test("unresolved origins preserve alternate names without inventing a repository", () => {
  const merged = mergeListings([
    listing("site-a", "content-skill", { contentHash: "sha256:deadbeef" }),
    listing("site-b", "Content Skill", { contentHash: "sha256:deadbeef" }),
    listing("site-c", "content_skill", { contentHash: "sha256:deadbeef" }),
  ]);
  const provenance = collectAlternateNameProvenance(merged);

  assert.equal(merged.length, 1);
  assert.equal(merged[0].origin, null);
  assertProvenanceMatchesPreservedListings(merged, provenance);

  assert.equal(provenance[0].origin, null);
  assert.deepEqual(provenance[0].foundOn, ["site-a", "site-b", "site-c"]);
  assert.deepEqual(
    provenance[0].names.map((item) => [item.name, item.sources]),
    [
      ["Content Skill", ["site-b"]],
      ["content-skill", ["site-a"]],
      ["content_skill", ["site-c"]],
    ],
  );
});

test("a listing that gains a repository updates provenance strictly from the new merge", () => {
  const before = mergeListings([
    listing("site-a", "helper-skill", { contentHash: "sha256:feedface" }),
    listing("site-b", "Helper Skill", { contentHash: "sha256:feedface" }),
  ]);
  const beforeProvenance = collectAlternateNameProvenance(before);
  assert.equal(beforeProvenance[0].origin, null);
  assertProvenanceMatchesPreservedListings(before, beforeProvenance);

  const after = mergeListings([
    listing("site-a", "helper-skill", { contentHash: "sha256:feedface" }),
    listing("site-b", "Helper Skill", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      contentHash: "sha256:feedface",
    }),
    listing("site-c", "helper_skill", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
    }),
  ]);
  const afterProvenance = collectAlternateNameProvenance(after);

  assert.equal(after.length, 1);
  assert.deepEqual(afterProvenance[0].origin, {
    repo: SHARED_REPO,
    path: SHARED_PATH,
  });
  assertProvenanceMatchesPreservedListings(after, afterProvenance);
  assert.deepEqual(
    afterProvenance[0].names.map((item) => [
      item.name,
      item.isCanonical,
      item.sources,
    ]),
    [
      ["Helper Skill", false, ["site-b"]],
      ["helper-skill", true, ["site-a"]],
      ["helper_skill", false, ["site-c"]],
    ],
  );
});

test("keeps identical names on unrelated folders separate and preserves ranking", () => {
  const merged = mergeListings([
    listing("alpha", "common-name", {
      repo: "github.com/org-a/skills",
      path: "skills/one",
    }),
    listing("beta", "shared-alias", {
      repo: "github.com/org-a/skills",
      path: "skills/one",
    }),
    listing("gamma", "common-name", {
      repo: "github.com/org-b/skills",
      path: "skills/two",
    }),
    listing("delta", "shared-alias", {
      repo: "github.com/org-b/skills",
      path: "skills/two",
    }),
  ]);
  const provenance = collectAlternateNameProvenance(merged);

  assert.equal(merged.length, 2);
  assertProvenanceMatchesPreservedListings(merged, provenance);

  const first = provenance.find(
    (item) => item.origin?.repo === "github.com/org-a/skills",
  );
  const second = provenance.find(
    (item) => item.origin?.repo === "github.com/org-b/skills",
  );
  assert.ok(first);
  assert.ok(second);
  assert.deepEqual(
    first.names.map((item) => [item.name, item.sources]),
    [
      ["common-name", ["alpha"]],
      ["shared-alias", ["beta"]],
    ],
  );
  assert.deepEqual(
    second.names.map((item) => [item.name, item.sources]),
    [
      ["common-name", ["gamma"]],
      ["shared-alias", ["delta"]],
    ],
  );
});

test("stays deterministic across all input permutations and handles empty input", () => {
  assert.deepEqual(collectAlternateNameProvenance([]), []);

  const input = [
    listing("alpha", "skill-alpha", { repo: SHARED_REPO, path: SHARED_PATH }),
    listing("beta", "Skill-Alpha", { repo: SHARED_REPO, path: SHARED_PATH }),
    listing("gamma", "skill_alpha", { repo: SHARED_REPO, path: SHARED_PATH }),
    listing("delta", "skill-alpha!", { repo: SHARED_REPO, path: SHARED_PATH }),
  ];
  const expected = collectAlternateNameProvenance(mergeListings(input));

  for (const order of permutations(input)) {
    const actual = collectAlternateNameProvenance(mergeListings(order));
    assert.deepEqual(actual, expected);
  }
});

test("describeAlternateNameProvenance handles unsorted manual merged entries", () => {
  const manual = {
    id: "listing-manual",
    name: "primary",
    origin: { repo: SHARED_REPO },
    foundOn: ["zeta", "alpha", "alpha"],
    listings: [
      listing("zeta", "b-alias", { listingUrl: "https://zeta.example/2" }),
      listing("alpha", "a-alias", { listingUrl: "https://alpha.example/2" }),
      listing("alpha", "a-alias", { listingUrl: "https://alpha.example/1" }),
      listing("beta", "primary"),
    ],
  };
  const result = describeAlternateNameProvenance(manual);

  assertDeepFrozen(result);
  assertProvenanceMatchesPreservedListings([manual], [result]);
  assert.deepEqual(result.foundOn, ["alpha", "zeta"]);
  assert.deepEqual(
    result.names.map((item) => item.name),
    ["a-alias", "b-alias", "primary"],
  );
});
