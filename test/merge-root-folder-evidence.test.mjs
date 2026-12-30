import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const REPO = "github.com/example-org/multi-skills";
const REPO_MIXED = "github.com/Example-Org/Multi-Skills";
const ROOT_HASH = "a".repeat(64);
const NESTED_HASH = "b".repeat(64);
const AMBIGUOUS_HASH = "c".repeat(64);

function listing(source, name, listingUrl, overrides = {}) {
  return { source, name, listingUrl, scores: [], ...overrides };
}

function batchFromPages(pagesBySource, order) {
  return {
    found: order
      .filter((source) => pagesBySource.has(source))
      .map((source) => ({
        source,
        results: [...pagesBySource.get(source).results],
        more: pagesBySource.get(source).more,
      })),
    skipped: [],
  };
}

function summarizeOrigins(groups) {
  return groups.map((group) => ({
    id: group.id,
    name: group.name,
    foundOn: group.foundOn,
    origin: group.origin,
    resolved: resolveMergedSkillOrigin(group),
  }));
}

function findBySource(groups, source) {
  const group = groups.find((item) => item.foundOn.includes(source));
  assert.ok(group, `expected group containing source ${source}`);
  return group;
}

function runCumulative(pageSequence, order) {
  const tracker = new CrossPageListings();
  const cumulative = new Map();
  let snapshot;
  for (let index = 0; index < pageSequence.length; index += 1) {
    const page = pageSequence[index];
    const isLast = index === pageSequence.length - 1;
    for (const [source, data] of page) {
      const prior = cumulative.get(source)?.results ?? [];
      cumulative.set(source, {
        results: [...prior, ...data.results],
        more: isLast ? false : data.more,
      });
    }
    snapshot = tracker.add(batchFromPages(cumulative, order));
  }
  return { snapshot, cumulative };
}

test("keeps root, nested, repo-only, and ambiguous ref listings separate for the same name", () => {
  const input = [
    listing("root-site", "guide", "https://root-site.example/guide", {
      repo: REPO_MIXED,
      path: ".",
    }),
    listing("nested-site", "guide", "https://nested-site.example/guide", {
      repo: REPO,
      path: "skills/guide",
    }),
    listing("repo-only-site", "guide", "https://repo-only-site.example/guide", {
      repo: REPO,
    }),
    listing("ref-site", "guide", "https://ref-site.example/guide", {
      repo: REPO,
      refAndPath: "release/skills/guide",
    }),
  ];

  const forward = mergeListings(input);
  const reversed = mergeListings([...input].reverse());
  const rotated = mergeListings([...input.slice(2), ...input.slice(0, 2)]);

  assert.equal(forward.length, 4);
  assert.deepEqual(reversed, forward);
  assert.deepEqual(rotated, forward);

  assert.deepEqual(
    resolveMergedSkillOrigin(findBySource(forward, "root-site")),
    {
      status: "resolved",
      repo: REPO,
      path: ".",
      foundOn: ["root-site"],
    },
  );
  assert.deepEqual(
    resolveMergedSkillOrigin(findBySource(forward, "nested-site")),
    {
      status: "resolved",
      repo: REPO,
      path: "skills/guide",
      foundOn: ["nested-site"],
    },
  );
  assert.deepEqual(
    resolveMergedSkillOrigin(findBySource(forward, "repo-only-site")),
    {
      status: "unresolved",
      reason: "no-explicit-folder",
      foundOn: ["repo-only-site"],
    },
  );
  assert.deepEqual(
    resolveMergedSkillOrigin(findBySource(forward, "ref-site")),
    {
      status: "unresolved",
      reason: "unresolved-branch-path",
      foundOn: ["ref-site"],
    },
  );
});

test("re-evaluates root-matched incomplete evidence once a nested same-name folder arrives", () => {
  const page1 = new Map([
    [
      "alpha",
      {
        results: [
          listing("alpha", "guide", "https://alpha.example/root", {
            repo: REPO_MIXED,
            path: ".",
          }),
        ],
        more: true,
      },
    ],
    [
      "beta",
      {
        results: [
          listing("beta", "guide", "https://beta.example/repo-only", {
            repo: REPO,
          }),
        ],
        more: false,
      },
    ],
    [
      "gamma",
      {
        results: [
          listing("gamma", "guide", "https://gamma.example/ref", {
            repo: REPO,
            refAndPath: "release/skills/guide",
          }),
        ],
        more: false,
      },
    ],
  ]);

  const page2 = new Map([
    [
      "alpha",
      {
        results: [
          listing("alpha", "guide", "https://alpha.example/nested", {
            repo: REPO,
            path: "skills/guide",
          }),
        ],
        more: false,
      },
    ],
  ]);

  const tracker = new CrossPageListings();
  const initialSnapshot = tracker.add(
    batchFromPages(page1, ["alpha", "beta", "gamma"]),
  );
  assert.equal(initialSnapshot.results.length, 1);
  assert.deepEqual(initialSnapshot.results[0].foundOn, [
    "alpha",
    "beta",
    "gamma",
  ]);
  assert.deepEqual(resolveMergedSkillOrigin(initialSnapshot.results[0]), {
    status: "resolved",
    repo: REPO,
    path: ".",
    foundOn: ["alpha", "beta", "gamma"],
  });

  const combinedAfterPage2 = new Map([
    [
      "alpha",
      {
        results: [...page1.get("alpha").results, ...page2.get("alpha").results],
        more: false,
      },
    ],
    ["beta", page1.get("beta")],
    ["gamma", page1.get("gamma")],
  ]);

  const finalSnapshot = tracker.add(
    batchFromPages(combinedAfterPage2, ["gamma", "beta", "alpha"]),
  );
  const singleBatch = combineSearchResults(
    batchFromPages(combinedAfterPage2, ["alpha", "beta", "gamma"]),
  );

  assert.equal(finalSnapshot.results.length, 4);
  assert.deepEqual(finalSnapshot, singleBatch);
  assert.deepEqual(
    summarizeOrigins(finalSnapshot.results),
    summarizeOrigins(singleBatch.results),
  );
  assert.deepEqual(
    resolveMergedSkillOrigin(findBySource(finalSnapshot.results, "beta")),
    {
      status: "unresolved",
      reason: "no-explicit-folder",
      foundOn: ["beta"],
    },
  );
  assert.deepEqual(
    resolveMergedSkillOrigin(findBySource(finalSnapshot.results, "gamma")),
    {
      status: "unresolved",
      reason: "unresolved-branch-path",
      foundOn: ["gamma"],
    },
  );
});

test("matches later-page corroborating content evidence to root and nested origins like a single batch", () => {
  const page1 = new Map([
    [
      "catalog-root",
      {
        results: [
          listing("catalog-root", "guide", "https://catalog-root.example/g", {
            contentHash: ROOT_HASH,
            path: "bundled/copy",
          }),
        ],
        more: true,
      },
    ],
    [
      "catalog-nested",
      {
        results: [
          listing(
            "catalog-nested",
            "guide",
            "https://catalog-nested.example/g",
            {
              contentHash: NESTED_HASH,
            },
          ),
        ],
        more: true,
      },
    ],
    [
      "catalog-ambiguous",
      {
        results: [
          listing(
            "catalog-ambiguous",
            "guide",
            "https://catalog-ambiguous.example/g",
            {
              contentHash: AMBIGUOUS_HASH,
            },
          ),
        ],
        more: false,
      },
    ],
    [
      "repo-only",
      {
        results: [
          listing("repo-only", "guide", "https://repo-only.example/g", {
            repo: REPO,
          }),
        ],
        more: false,
      },
    ],
    [
      "branch-ref",
      {
        results: [
          listing("branch-ref", "guide", "https://branch-ref.example/g", {
            repo: REPO,
            refAndPath: "release/skills/guide",
          }),
        ],
        more: false,
      },
    ],
  ]);

  const page2 = new Map([
    [
      "catalog-root",
      {
        results: [
          listing("root-origin", "guide", "https://root-origin.example/g", {
            repo: REPO_MIXED,
            path: ".",
            contentHash: ROOT_HASH,
          }),
        ],
        more: false,
      },
    ],
    [
      "catalog-nested",
      {
        results: [
          listing("nested-origin", "guide", "https://nested-origin.example/g", {
            repo: REPO,
            path: "skills/guide",
            contentHash: NESTED_HASH,
          }),
        ],
        more: false,
      },
    ],
  ]);

  const page3 = new Map([
    [
      "shared-hash-sources",
      {
        results: [
          listing("ambig-root", "guide", "https://ambig-root.example/g", {
            repo: REPO,
            path: ".",
            contentHash: AMBIGUOUS_HASH,
          }),
          listing("ambig-nested", "guide", "https://ambig-nested.example/g", {
            repo: REPO,
            path: "skills/guide",
            contentHash: AMBIGUOUS_HASH,
          }),
        ],
        more: false,
      },
    ],
  ]);

  const sourceOrderForward = [
    "catalog-root",
    "catalog-nested",
    "catalog-ambiguous",
    "repo-only",
    "branch-ref",
    "shared-hash-sources",
  ];
  const sourceOrderReverse = [...sourceOrderForward].reverse();

  const forwardRun = runCumulative([page1, page2, page3], sourceOrderForward);
  const reverseRun = runCumulative([page1, page2, page3], sourceOrderReverse);
  const reorderedPagesRun = runCumulative(
    [page3, page2, page1],
    sourceOrderReverse,
  );
  const singleBatch = combineSearchResults(
    batchFromPages(forwardRun.cumulative, sourceOrderForward),
  );

  assert.deepEqual(forwardRun.snapshot, singleBatch);
  assert.deepEqual(reverseRun.snapshot, singleBatch);
  assert.deepEqual(reorderedPagesRun.snapshot, singleBatch);
  assert.deepEqual(
    summarizeOrigins(forwardRun.snapshot.results),
    summarizeOrigins(singleBatch.results),
  );

  const rootGroup = findBySource(forwardRun.snapshot.results, "root-origin");
  assert.deepEqual(rootGroup.foundOn, [
    "ambig-root",
    "catalog-root",
    "root-origin",
  ]);
  assert.deepEqual(resolveMergedSkillOrigin(rootGroup), {
    status: "resolved",
    repo: REPO,
    path: ".",
    foundOn: ["ambig-root", "catalog-root", "root-origin"],
  });
  assert.equal(
    rootGroup.listings.find((item) => item.source === "catalog-root").path,
    "bundled/copy",
  );

  const nestedGroup = findBySource(
    forwardRun.snapshot.results,
    "nested-origin",
  );
  assert.deepEqual(nestedGroup.foundOn, [
    "ambig-nested",
    "catalog-nested",
    "nested-origin",
  ]);
  assert.deepEqual(resolveMergedSkillOrigin(nestedGroup), {
    status: "resolved",
    repo: REPO,
    path: "skills/guide",
    foundOn: ["ambig-nested", "catalog-nested", "nested-origin"],
  });

  const ambigHashGroup = findBySource(
    forwardRun.snapshot.results,
    "catalog-ambiguous",
  );
  assert.equal(ambigHashGroup.origin, null);
  assert.deepEqual(resolveMergedSkillOrigin(ambigHashGroup), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["catalog-ambiguous"],
  });

  assert.deepEqual(
    resolveMergedSkillOrigin(
      findBySource(forwardRun.snapshot.results, "repo-only"),
    ),
    {
      status: "unresolved",
      reason: "no-explicit-folder",
      foundOn: ["repo-only"],
    },
  );
  assert.deepEqual(
    resolveMergedSkillOrigin(
      findBySource(forwardRun.snapshot.results, "branch-ref"),
    ),
    {
      status: "unresolved",
      reason: "unresolved-branch-path",
      foundOn: ["branch-ref"],
    },
  );
});

test("scopes ref resolution by skill name when root and nested folders share a repository", () => {
  const input = [
    listing("root-alpha", "alpha-skill", "https://root-alpha.example/a", {
      repo: REPO,
      path: ".",
    }),
    listing("nested-beta", "beta-skill", "https://nested-beta.example/b", {
      repo: REPO,
      path: "skills/beta",
    }),
    listing("ref-beta", "beta-skill", "https://ref-beta.example/b", {
      repo: REPO,
      refAndPath: "main/skills/beta",
    }),
    listing("ref-alpha", "alpha-skill", "https://ref-alpha.example/a", {
      repo: REPO,
      refAndPath: "main/skills/beta",
    }),
  ];

  const forward = mergeListings(input);
  const reverse = mergeListings([...input].reverse());

  assert.deepEqual(reverse, forward);
  assert.equal(forward.length, 2);

  assert.deepEqual(
    resolveMergedSkillOrigin(findBySource(forward, "root-alpha")),
    {
      status: "resolved",
      repo: REPO,
      path: ".",
      foundOn: ["ref-alpha", "root-alpha"],
    },
  );
  assert.deepEqual(
    resolveMergedSkillOrigin(findBySource(forward, "nested-beta")),
    {
      status: "resolved",
      repo: REPO,
      path: "skills/beta",
      foundOn: ["nested-beta", "ref-beta"],
    },
  );
});
