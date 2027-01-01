import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const REPO_A = "github.com/example-org/skills-a";
const REPO_A_UPPER = "github.com/Example-Org/Skills-A";
const REPO_B = "github.com/example-org/skills-b";

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

function key(...parts) {
  return JSON.stringify(parts);
}

function listingFields(item) {
  return [
    item.source,
    item.name,
    item.listingUrl,
    item.repo ?? null,
    item.path ?? null,
    item.refAndPath ?? null,
    item.contentHash ?? null,
  ];
}

function compareFieldArrays(a, b) {
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index];
    const y = b[index];
    const order =
      x === null ? (y === null ? 0 : -1) : y === null ? 1 : compare(x, y);
    if (order !== 0) return order;
  }
  return 0;
}

function stableId(value) {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x85ebca6b) >>> 0;
  }
  return `listing-${first.toString(16).padStart(8, "0")}${second
    .toString(16)
    .padStart(8, "0")}`;
}

// Reference implementation preserving the original suffix-enumeration semantics
// so small fixture permutations can compare complete merged output directly.
function referenceMergeListings(listings) {
  const fieldsByIndex = listings.map((item) => listingFields(item));
  const parent = listings.map((_, index) => index);
  const find = (index) => {
    let root = index;
    while (parent[root] !== root) root = parent[root];
    while (parent[index] !== index) {
      const next = parent[index];
      parent[index] = root;
      index = next;
    }
    return root;
  };
  const join = (left, right) => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) {
      parent[Math.max(leftRoot, rightRoot)] = Math.min(leftRoot, rightRoot);
    }
  };
  const groupBy = (indices, getKey) => {
    const groups = new Map();
    for (const index of indices) {
      const itemKey = getKey(index);
      if (itemKey === undefined) continue;
      const group = groups.get(itemKey) ?? [];
      group.push(index);
      groups.set(itemKey, group);
    }
    return groups;
  };
  const joinBuckets = (buckets) => {
    for (const bucket of buckets.values()) {
      for (let offset = 1; offset < bucket.length; offset += 1) {
        join(bucket[0], bucket[offset]);
      }
    }
  };
  const allIndices = listings.map((_, index) => index);

  joinBuckets(
    groupBy(allIndices, (index) => {
      const item = listings[index];
      return item.repo !== undefined && item.path !== undefined
        ? key(item.repo.toLowerCase(), item.path)
        : undefined;
    }),
  );

  const byRepoPathName = new Map();
  for (let index = 0; index < listings.length; index += 1) {
    const item = listings[index];
    if (item.repo === undefined || item.path === undefined) continue;
    byRepoPathName.set(
      key(item.repo.toLowerCase(), item.path, item.name),
      index,
    );
  }
  const refBuckets = groupBy(allIndices, (index) => {
    const item = listings[index];
    return item.repo !== undefined &&
      item.path === undefined &&
      item.refAndPath !== undefined
      ? key(item.repo.toLowerCase(), item.refAndPath, item.name)
      : undefined;
  });
  joinBuckets(refBuckets);
  for (const [refKey, bucket] of refBuckets) {
    const [repo, ref, name] = JSON.parse(refKey);
    const refParts = ref.split("/");
    const suffixMatches = new Set();
    for (let start = 1; start < refParts.length; start += 1) {
      const path = refParts.slice(start).join("/");
      const suffixMatch = byRepoPathName.get(key(repo, path, name));
      if (suffixMatch !== undefined) suffixMatches.add(suffixMatch);
    }
    const rootMatch = ref
      ? byRepoPathName.get(key(repo, ".", name))
      : undefined;
    if (
      rootMatch !== undefined &&
      suffixMatches.size > 0 &&
      [...suffixMatches].some((suffixMatch) => rootMatch !== suffixMatch)
    ) {
      continue;
    }
    const match = suffixMatches.size === 1 ? [...suffixMatches][0] : rootMatch;
    if (match !== undefined) join(bucket[0], match);
  }

  const noPathByRepoName = groupBy(allIndices, (index) => {
    const item = listings[index];
    return item.repo !== undefined &&
      item.path === undefined &&
      item.refAndPath === undefined
      ? key(item.repo.toLowerCase(), item.name)
      : undefined;
  });
  const knownByRepoName = new Map();
  for (let index = 0; index < listings.length; index += 1) {
    const item = listings[index];
    if (
      item.repo === undefined ||
      (item.path === undefined && item.refAndPath === undefined)
    ) {
      continue;
    }
    const itemKey = key(item.repo.toLowerCase(), item.name);
    const roots = knownByRepoName.get(itemKey) ?? new Set();
    roots.add(find(index));
    knownByRepoName.set(itemKey, roots);
  }
  for (const [repoNameKey, bucket] of noPathByRepoName) {
    const roots = knownByRepoName.get(repoNameKey) ?? new Set();
    if (roots.size === 1) {
      const candidate = roots.values().next().value;
      for (const index of bucket) join(index, candidate);
    } else if (roots.size === 0) {
      for (let offset = 1; offset < bucket.length; offset += 1) {
        join(bucket[0], bucket[offset]);
      }
    }
  }

  const repoLessHashes = groupBy(allIndices, (index) => {
    const item = listings[index];
    return item.repo === undefined &&
      item.contentHash !== undefined &&
      item.contentHash !== ""
      ? item.contentHash
      : undefined;
  });
  const knownByHash = new Map();
  for (let index = 0; index < listings.length; index += 1) {
    const item = listings[index];
    if (
      item.repo === undefined ||
      item.contentHash === undefined ||
      item.contentHash === ""
    ) {
      continue;
    }
    const roots = knownByHash.get(item.contentHash) ?? new Set();
    roots.add(find(index));
    knownByHash.set(item.contentHash, roots);
  }
  for (const [hash, bucket] of repoLessHashes) {
    const knownRoots = knownByHash.get(hash) ?? new Set();
    if (knownRoots.size === 1) {
      const candidate = knownRoots.values().next().value;
      for (const index of bucket) join(index, candidate);
    } else if (knownRoots.size === 0) {
      for (let offset = 1; offset < bucket.length; offset += 1) {
        join(bucket[0], bucket[offset]);
      }
    }
  }

  const groups = new Map();
  for (let index = 0; index < listings.length; index += 1) {
    const root = find(index);
    const group = groups.get(root) ?? [];
    group.push(index);
    groups.set(root, group);
  }

  const merged = [...groups.values()].map((indices) => {
    const sortedIndices = indices
      .slice()
      .sort((left, right) =>
        compareFieldArrays(fieldsByIndex[left], fieldsByIndex[right]),
      );
    const sortedListings = sortedIndices.map((index) => listings[index]);
    const sortedFields = sortedIndices.map((index) => fieldsByIndex[index]);
    const known = sortedListings.find((item) => item.repo !== undefined);
    const paths = new Set(
      sortedListings.flatMap((item) =>
        item.repo === undefined ||
        item.repo.toLowerCase() !== known?.repo?.toLowerCase() ||
        item.path === undefined
          ? []
          : [item.path],
      ),
    );
    const origin =
      known === undefined
        ? null
        : {
            repo: known.repo.toLowerCase(),
            ...(paths.size === 1 ? { path: paths.values().next().value } : {}),
          };
    const sources = [
      ...new Set(sortedListings.map((item) => item.source)),
    ].sort(compare);
    const name = sortedListings[0].name;
    const signature = JSON.stringify(sortedFields);
    return {
      fields: sortedFields,
      value: {
        id: stableId(signature),
        name,
        origin,
        foundOn: sources,
        listings: sortedListings,
      },
    };
  });
  merged.sort((left, right) => {
    const a = left.fields;
    const b = right.fields;
    for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
      const order = compareFieldArrays(a[index], b[index]);
      if (order !== 0) return order;
    }
    return a.length - b.length;
  });
  const usedIds = new Map();
  return merged.map(({ value }) => {
    const count = usedIds.get(value.id) ?? 0;
    usedIds.set(value.id, count + 1);
    return count === 0 ? value : { ...value, id: `${value.id}-${count + 1}` };
  });
}

function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const result = [];
  for (let index = 0; index < items.length; index += 1) {
    const head = items[index];
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutations(rest)) {
      result.push([head, ...tail]);
    }
  }
  return result;
}

function findGroupBySource(groups, source) {
  const group = groups.find((item) => item.foundOn.includes(source));
  assert.ok(group, `expected group containing source ${source}`);
  return group;
}

test("requires a branch prefix and preserves nested branch names", () => {
  const listings = [
    {
      source: "exact-folder",
      name: "deploy",
      listingUrl: "https://one.example/deploy",
      repo: REPO_A,
      path: "skills/deploy",
    },
    {
      source: "no-branch-prefix",
      name: "deploy",
      listingUrl: "https://two.example/deploy",
      repo: REPO_A_UPPER,
      refAndPath: "skills/deploy",
    },
    {
      source: "nested-branch",
      name: "deploy",
      listingUrl: "https://three.example/deploy",
      repo: REPO_A,
      refAndPath: "release/2027/v1/skills/deploy",
    },
    {
      source: "empty-ref",
      name: "deploy",
      listingUrl: "https://four.example/deploy",
      repo: REPO_A,
      refAndPath: "",
    },
  ];

  const merged = mergeListings(listings);
  assert.deepEqual(merged, referenceMergeListings(listings));
  assert.deepEqual(findGroupBySource(merged, "exact-folder").foundOn, [
    "exact-folder",
    "nested-branch",
  ]);
  assert.deepEqual(findGroupBySource(merged, "exact-folder").origin, {
    repo: REPO_A,
    path: "skills/deploy",
  });
  assert.deepEqual(findGroupBySource(merged, "no-branch-prefix").foundOn, [
    "no-branch-prefix",
  ]);
  assert.deepEqual(findGroupBySource(merged, "no-branch-prefix").origin, {
    repo: REPO_A,
  });
  assert.deepEqual(findGroupBySource(merged, "empty-ref").foundOn, [
    "empty-ref",
  ]);
  assert.deepEqual(findGroupBySource(merged, "empty-ref").origin, {
    repo: REPO_A,
  });
});

test("refuses competing suffixes with shared trailing segments", () => {
  const listings = [
    {
      source: "short-suffix",
      name: "lint",
      listingUrl: "https://short.example/lint",
      repo: REPO_A,
      path: "shared/lint",
    },
    {
      source: "long-suffix",
      name: "lint",
      listingUrl: "https://long.example/lint",
      repo: REPO_A,
      path: "team/shared/lint",
    },
    {
      source: "ambiguous-ref",
      name: "lint",
      listingUrl: "https://ambig.example/lint",
      repo: REPO_A,
      refAndPath: "release/2027/team/shared/lint",
    },
    {
      source: "unique-ref",
      name: "lint",
      listingUrl: "https://uniq.example/lint",
      repo: REPO_A,
      refAndPath: "release/2027/shared/lint",
    },
    {
      source: "other-branch-suffix",
      name: "lint",
      listingUrl: "https://other.example/lint",
      repo: REPO_A,
      path: "packages/other/shared/lint",
    },
  ];

  const merged = mergeListings(listings);
  assert.deepEqual(merged, referenceMergeListings(listings));
  assert.deepEqual(findGroupBySource(merged, "ambiguous-ref").foundOn, [
    "ambiguous-ref",
  ]);
  assert.deepEqual(findGroupBySource(merged, "ambiguous-ref").origin, {
    repo: REPO_A,
  });
  assert.deepEqual(findGroupBySource(merged, "unique-ref").foundOn, [
    "short-suffix",
    "unique-ref",
  ]);
  assert.deepEqual(findGroupBySource(merged, "long-suffix").foundOn, [
    "long-suffix",
  ]);
  assert.deepEqual(findGroupBySource(merged, "other-branch-suffix").foundOn, [
    "other-branch-suffix",
  ]);
});

test("preserves root candidate matching and root-plus-non-root ambiguity", () => {
  const listings = [
    {
      source: "root-folder",
      name: "guide",
      listingUrl: "https://root.example/guide",
      repo: REPO_A_UPPER,
      path: ".",
    },
    {
      source: "nested-folder",
      name: "guide",
      listingUrl: "https://nested.example/guide",
      repo: REPO_A,
      path: "skills/guide",
    },
    {
      source: "branch-only-root",
      name: "guide",
      listingUrl: "https://branch.example/guide",
      repo: REPO_A,
      refAndPath: "feature/docs",
    },
    {
      source: "dot-suffix-root",
      name: "guide",
      listingUrl: "https://dot.example/guide",
      repo: REPO_A,
      refAndPath: "main/.",
    },
    {
      source: "ambig-root-and-nested",
      name: "guide",
      listingUrl: "https://ambig.example/guide",
      repo: REPO_A,
      refAndPath: "release/skills/guide",
    },
  ];

  const merged = mergeListings(listings);
  assert.deepEqual(merged, referenceMergeListings(listings));
  assert.deepEqual(findGroupBySource(merged, "root-folder").foundOn, [
    "branch-only-root",
    "dot-suffix-root",
    "root-folder",
  ]);
  assert.deepEqual(findGroupBySource(merged, "root-folder").origin, {
    repo: REPO_A,
    path: ".",
  });
  assert.deepEqual(findGroupBySource(merged, "ambig-root-and-nested").foundOn, [
    "ambig-root-and-nested",
  ]);
  assert.deepEqual(findGroupBySource(merged, "ambig-root-and-nested").origin, {
    repo: REPO_A,
  });
});

test("handles aliases, identical names across repos, content hashes, and pathless rules", () => {
  const listings = [
    {
      source: "repo-a-primary",
      name: "check-skill",
      listingUrl: "https://a1.example/check",
      repo: REPO_A,
      path: "tools/check",
      contentHash: "hash-a",
    },
    {
      source: "repo-a-alias",
      name: "check-alias",
      listingUrl: "https://a2.example/check",
      repo: REPO_A_UPPER,
      path: "tools/check",
    },
    {
      source: "repo-a-ref-by-alias",
      name: "check-alias",
      listingUrl: "https://a3.example/check",
      repo: REPO_A,
      refAndPath: "release/2027/tools/check",
    },
    {
      source: "repo-b-same-name",
      name: "check-skill",
      listingUrl: "https://b1.example/check",
      repo: REPO_B,
      path: "tools/check",
      contentHash: "hash-b",
    },
    {
      source: "repo-b-ref",
      name: "check-skill",
      listingUrl: "https://b2.example/check",
      repo: REPO_B,
      refAndPath: "main/tools/check",
    },
    {
      source: "repo-a-pathless",
      name: "check-skill",
      listingUrl: "https://a4.example/check",
      repo: REPO_A,
    },
    {
      source: "no-repo-hash-b",
      name: "renamed-external",
      listingUrl: "https://ext.example/check",
      contentHash: "hash-b",
    },
  ];

  const merged = mergeListings(listings);
  assert.deepEqual(merged, referenceMergeListings(listings));
  assert.deepEqual(findGroupBySource(merged, "repo-a-primary").foundOn, [
    "repo-a-alias",
    "repo-a-pathless",
    "repo-a-primary",
    "repo-a-ref-by-alias",
  ]);
  assert.deepEqual(findGroupBySource(merged, "repo-b-same-name").foundOn, [
    "no-repo-hash-b",
    "repo-b-ref",
    "repo-b-same-name",
  ]);
});

test("matches prototype-like path segment names safely", () => {
  const listings = [
    {
      source: "proto-folder",
      name: "proto-skill",
      listingUrl: "https://proto.example/1",
      repo: REPO_A,
      path: "__proto__/constructor/toString",
    },
    {
      source: "proto-ref",
      name: "proto-skill",
      listingUrl: "https://proto.example/2",
      repo: REPO_A_UPPER,
      refAndPath: "refs/heads/main/__proto__/constructor/toString",
    },
  ];

  const merged = mergeListings(listings);
  assert.deepEqual(merged, referenceMergeListings(listings));
  assert.deepEqual(merged[0].foundOn, ["proto-folder", "proto-ref"]);
  assert.deepEqual(merged[0].origin, {
    repo: REPO_A,
    path: "__proto__/constructor/toString",
  });
});

test("matches complete reference merged output across all permutations of small fixtures", () => {
  const fixtures = [
    [
      {
        source: "root",
        name: "dup",
        listingUrl: "https://f1.example/root",
        repo: REPO_A,
        path: ".",
      },
      {
        source: "nested",
        name: "dup",
        listingUrl: "https://f1.example/nested",
        repo: REPO_A,
        path: "a/dup",
      },
      {
        source: "deep",
        name: "dup",
        listingUrl: "https://f1.example/deep",
        repo: REPO_A_UPPER,
        path: "x/a/dup",
      },
      {
        source: "ref-ambig",
        name: "dup",
        listingUrl: "https://f1.example/ref-ambig",
        repo: REPO_A,
        refAndPath: "main/x/a/dup",
      },
      {
        source: "ref-root",
        name: "dup",
        listingUrl: "https://f1.example/ref-root",
        repo: REPO_A,
        refAndPath: "main/.",
      },
    ],
    [
      {
        source: "p1",
        name: "same",
        listingUrl: "https://f2.example/p1",
        repo: REPO_A,
        path: "dir/same",
        contentHash: "h1",
      },
      {
        source: "alias",
        name: "other",
        listingUrl: "https://f2.example/alias",
        repo: REPO_A,
        path: "dir/same",
      },
      {
        source: "ref",
        name: "other",
        listingUrl: "https://f2.example/ref",
        repo: REPO_A,
        refAndPath: "branch/sub/dir/same",
      },
      {
        source: "pathless",
        name: "same",
        listingUrl: "https://f2.example/pathless",
        repo: REPO_A,
      },
      {
        source: "ext",
        name: "external",
        listingUrl: "https://f2.example/ext",
        contentHash: "h1",
      },
    ],
    [
      {
        source: "a-path",
        name: "tool",
        listingUrl: "https://f3.example/a-path",
        repo: REPO_A,
        path: "s/tool",
      },
      {
        source: "b-path",
        name: "tool",
        listingUrl: "https://f3.example/b-path",
        repo: REPO_B,
        path: "s/tool",
      },
      {
        source: "a-ref",
        name: "tool",
        listingUrl: "https://f3.example/a-ref",
        repo: REPO_A_UPPER,
        refAndPath: "main/s/tool",
      },
      {
        source: "b-ref",
        name: "tool",
        listingUrl: "https://f3.example/b-ref",
        repo: REPO_B,
        refAndPath: "main/other",
      },
      {
        source: "root-b",
        name: "tool",
        listingUrl: "https://f3.example/root-b",
        repo: REPO_B,
        path: ".",
      },
    ],
  ];

  for (const fixture of fixtures) {
    const baseline = referenceMergeListings(fixture);
    for (const order of permutations(fixture)) {
      assert.deepEqual(mergeListings(order), baseline);
    }
  }
});

test("handles a deep common suffix workload without quadratic suffix construction", () => {
  const suffixDepth = 1500;
  const branchDepth = 1500;
  const sharedSuffix = Array.from(
    { length: suffixDepth },
    (_, index) => `seg-${index}`,
  ).join("/");
  const deepBranch = Array.from(
    { length: branchDepth },
    (_, index) => `b-${index}`,
  ).join("/");

  const listings = [
    {
      source: "folder-alpha",
      name: "deep-skill",
      listingUrl: "https://deep.example/alpha",
      repo: REPO_A,
      path: `alpha/${sharedSuffix}`,
    },
    {
      source: "folder-beta",
      name: "deep-skill",
      listingUrl: "https://deep.example/beta",
      repo: REPO_A,
      path: `beta/${sharedSuffix}`,
    },
    {
      source: "folder-short",
      name: "deep-skill",
      listingUrl: "https://deep.example/short",
      repo: REPO_A,
      path: sharedSuffix,
    },
    {
      source: "ref-ambiguous-deep",
      name: "deep-skill",
      listingUrl: "https://deep.example/ref-ambig",
      repo: REPO_A_UPPER,
      refAndPath: `${deepBranch}/alpha/${sharedSuffix}`,
    },
    {
      source: "ref-unique-deep",
      name: "deep-skill",
      listingUrl: "https://deep.example/ref-uniq",
      repo: REPO_A,
      refAndPath: `${deepBranch}/gamma/${sharedSuffix}`,
    },
    {
      source: "ref-unmatched-deep",
      name: "deep-skill",
      listingUrl: "https://deep.example/ref-miss",
      repo: REPO_A,
      refAndPath: `${deepBranch}/gamma/${sharedSuffix}/leaf`,
    },
  ];

  const merged = mergeListings(listings);
  assert.deepEqual(findGroupBySource(merged, "ref-ambiguous-deep").foundOn, [
    "ref-ambiguous-deep",
  ]);
  assert.deepEqual(findGroupBySource(merged, "ref-ambiguous-deep").origin, {
    repo: REPO_A,
  });
  assert.deepEqual(findGroupBySource(merged, "ref-unique-deep").foundOn, [
    "folder-short",
    "ref-unique-deep",
  ]);
  assert.deepEqual(findGroupBySource(merged, "ref-unique-deep").origin, {
    repo: REPO_A,
    path: sharedSuffix,
  });
  assert.deepEqual(findGroupBySource(merged, "ref-unmatched-deep").foundOn, [
    "ref-unmatched-deep",
  ]);
  assert.deepEqual(findGroupBySource(merged, "folder-alpha").foundOn, [
    "folder-alpha",
  ]);
  assert.deepEqual(findGroupBySource(merged, "folder-beta").foundOn, [
    "folder-beta",
  ]);
});
