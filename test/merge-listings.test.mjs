import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const listing = (source, overrides = {}) => ({
  source,
  name: "shared-skill",
  listingUrl: `https://${source}/shared-skill`,
  ...overrides,
});

test("merges one skill listed on three sites and sorts its sites", () => {
  const result = mergeListings([
    listing("zeta", { repo: "github.com/Owner/Repo", path: "skills/a" }),
    listing("alpha", { repo: "github.com/owner/repo", path: "skills/a" }),
    listing("middle", { repo: "github.com/OWNER/REPO", path: "skills/a" }),
  ]);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].foundOn, ["alpha", "middle", "zeta"]);
  assert.deepEqual(result[0].origin, {
    repo: "github.com/owner/repo",
    path: "skills/a",
  });
});

test("canonicalizes the origin repo when the only listing uses mixed case", () => {
  const result = mergeListings([
    listing("site", { repo: "github.com/Owner/Repo", path: "skills/a" }),
  ]);
  assert.deepEqual(result[0].origin, {
    repo: "github.com/owner/repo",
    path: "skills/a",
  });
});

test("canonicalizes the origin repo when a mixed-case listing sorts first", () => {
  const input = [
    listing("alpha", { repo: "github.com/OWNER/REPO", path: "skills/a" }),
    listing("zeta", { repo: "github.com/owner/repo", path: "skills/a" }),
  ];
  const result = mergeListings(input);
  assert.deepEqual(result[0].origin, {
    repo: "github.com/owner/repo",
    path: "skills/a",
  });
  assert.deepEqual(result, mergeListings([...input].reverse()));
});

test("does not merge the same name from different repos", () => {
  const result = mergeListings([
    listing("one", { repo: "github.com/a/skills", path: "x" }),
    listing("two", { repo: "github.com/b/skills", path: "x" }),
  ]);
  assert.equal(result.length, 2);
  assert.notEqual(result[0].id, result[1].id);
});

test("does not merge two folders with the same name", () => {
  const result = mergeListings([
    listing("one", { repo: "github.com/a/skills", path: "first" }),
    listing("two", { repo: "github.com/a/skills", path: "second" }),
    listing("unknown", { repo: "github.com/a/skills" }),
  ]);
  assert.equal(result.length, 3);
});

test("uses the longest path suffix for a branch containing a slash", () => {
  const result = mergeListings([
    listing("short", { repo: "github.com/a/skills", path: "skills" }),
    listing("nested", { repo: "github.com/a/skills", path: "skills/pdf" }),
    listing("branch-ref", {
      repo: "github.com/a/skills",
      refAndPath: "feature/release/skills/pdf",
    }),
  ]);
  assert.equal(result.length, 2);
  assert.deepEqual(
    result.find((group) => group.foundOn.includes("branch-ref")).origin,
    {
      repo: "github.com/a/skills",
      path: "skills/pdf",
    },
  );
});

test("leaves refs unjoined when multiple folder suffixes match", () => {
  const repo = "github.com/a/skills";
  const input = [
    listing("tools-folder", { repo, path: "tools/pdf" }),
    listing("pdf-folder", { repo, path: "pdf" }),
    listing("branch-ref", { repo, refAndPath: "release/tools/pdf" }),
  ];
  for (const ordered of [input, [...input].reverse()]) {
    const result = mergeListings(ordered);
    assert.equal(result.length, 3);
    assert.deepEqual(
      result.map((group) => group.foundOn),
      [["branch-ref"], ["pdf-folder"], ["tools-folder"]],
    );
    assert.deepEqual(result, mergeListings([...ordered].reverse()));
  }
});

test("does not match a branch path suffix to a differently named skill", () => {
  const input = [
    listing("docs-site", {
      name: "docs",
      repo: "github.com/a/b",
      path: "docs",
    }),
    listing("api-site", {
      name: "api",
      repo: "github.com/a/b",
      refAndPath: "feature/docs",
    }),
  ];
  for (const ordered of [input, [...input].reverse()]) {
    const result = mergeListings(ordered);
    assert.equal(result.length, 2);
    assert.deepEqual(
      result.map((group) => [group.name, group.foundOn]),
      [
        ["api", ["api-site"]],
        ["docs", ["docs-site"]],
      ],
    );
  }
});

test("matches a shared ref suffix only for the right skill in every input order", () => {
  const repo = "github.com/a/b";
  const docs = listing("docs-site", { repo, name: "docs", path: "x" });
  const apiRef = listing("api-site", {
    repo,
    name: "api",
    refAndPath: "feature/x",
  });
  const docsRef = listing("docs-ref", {
    repo,
    name: "docs",
    refAndPath: "feature/x",
  });
  const result = mergeListings([apiRef, docsRef, docs]);
  assert.deepEqual(
    result.map(({ name, foundOn }) => [name, foundOn]),
    [
      ["api", ["api-site"]],
      ["docs", ["docs-ref", "docs-site"]],
    ],
  );
  for (const input of [
    [docsRef, apiRef, docs],
    [apiRef, docs, docsRef],
    [docsRef, docs, apiRef],
    [docs, apiRef, docsRef],
    [docs, docsRef, apiRef],
  ]) {
    assert.deepEqual(mergeListings(input), result);
  }
});

test("chooses the longest matching suffix separately for each name on a shared ref", () => {
  const repo = "github.com/a/b";
  const refAndPath = "feature/skills/x";
  const input = [
    listing("api-ref", { repo, name: "api", refAndPath }),
    listing("docs-ref", { repo, name: "docs", refAndPath }),
    listing("api-site", { repo, name: "api", path: "skills/x" }),
    listing("docs-site", { repo, name: "docs", path: "x" }),
  ];
  const result = mergeListings(input);
  assert.deepEqual(
    result.map(({ origin, foundOn }) => [origin.path, foundOn]),
    [
      ["skills/x", ["api-ref", "api-site"]],
      ["x", ["docs-ref", "docs-site"]],
    ],
  );
  assert.deepEqual(mergeListings([...input].reverse()), result);
});

test("joins repo-less hashes when exactly one known group matches", () => {
  const result = mergeListings([
    listing("repo", {
      repo: "github.com/a/skills",
      path: "folder",
      contentHash: "equal",
    }),
    listing("hidden", { contentHash: "equal" }),
  ]);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].origin, {
    repo: "github.com/a/skills",
    path: "folder",
  });
});

test("leaves repo-less hash ambiguous when two known groups match", () => {
  const result = mergeListings([
    listing("repo-a", {
      repo: "github.com/a/skills",
      path: "a",
      contentHash: "equal",
    }),
    listing("repo-b", {
      repo: "github.com/b/skills",
      path: "b",
      contentHash: "equal",
    }),
    listing("hidden", { contentHash: "equal" }),
  ]);
  assert.equal(result.length, 3);
  assert.equal(
    result.find((group) => group.foundOn.includes("hidden")).origin,
    null,
  );
});

test("joins repo-less equal hashes when no known repo has that hash", () => {
  const result = mergeListings([
    listing("hidden-b", { contentHash: "only-hidden" }),
    listing("hidden-a", { contentHash: "only-hidden" }),
    listing("without-hash"),
  ]);
  assert.equal(result.length, 2);
  assert.deepEqual(
    result.find((group) => group.foundOn.includes("hidden-a")).foundOn,
    ["hidden-a", "hidden-b"],
  );
  assert.equal(
    result.find((group) => group.foundOn.includes("hidden-a")).origin,
    null,
  );
});

test("joins no-path same-name listings only when one repo group has that name", () => {
  const unique = mergeListings([
    listing("known", { repo: "github.com/a/skills", path: "only" }),
    listing("no-path", { repo: "github.com/a/skills" }),
  ]);
  assert.equal(unique.length, 1);

  const ambiguous = mergeListings([
    listing("first", { repo: "github.com/a/skills", path: "one" }),
    listing("second", { repo: "github.com/a/skills", path: "two" }),
    listing("no-path", { repo: "github.com/a/skills" }),
  ]);
  assert.equal(ambiguous.length, 3);
});

test("shuffled input produces identical output and does not mutate inputs", () => {
  const input = [
    listing("repo-less", { contentHash: "hash" }),
    listing("site-b", {
      repo: "github.com/a/skills",
      path: "folder",
      contentHash: "hash",
    }),
    listing("site-a", {
      repo: "github.com/a/skills",
      path: "folder",
      contentHash: "hash",
    }),
  ];
  const before = structuredClone(input);
  const forward = mergeListings(input);
  const reverse = mergeListings([...input].reverse());
  assert.deepEqual(forward, reverse);
  assert.deepEqual(input, before);
});

test("keeps multiple pathless listings separate when their name is ambiguous", () => {
  const repo = "github.com/a/skills";
  const input = [
    listing("first", { repo, path: "one" }),
    listing("second", { repo, path: "two" }),
    listing("unknown-a", { repo }),
    listing("unknown-b", { repo }),
  ];
  assert.equal(mergeListings(input).length, 4);
  assert.deepEqual(mergeListings(input), mergeListings([...input].reverse()));
  assert.equal(mergeListings(input.slice(2)).length, 1);
});

test("orders absent and empty optional fields consistently with IDs", () => {
  for (const field of ["contentHash", "refAndPath"]) {
    const input = [
      listing("site", { repo: "github.com/a/skills", path: "folder" }),
      listing("site", {
        repo: "github.com/a/skills",
        path: "folder",
        [field]: "",
      }),
    ];
    assert.deepEqual(mergeListings(input), mergeListings([...input].reverse()));
  }
});

test("orders preserved extra listing data deterministically", () => {
  const input = [
    listing("site", {
      repo: "github.com/a/skills",
      path: "folder",
      extra: { z: 1, a: 2 },
    }),
    listing("site", {
      repo: "github.com/a/skills",
      path: "folder",
      extra: { a: 3 },
    }),
  ];
  assert.deepEqual(mergeListings(input), mergeListings([...input].reverse()));
});

test("keeps multiple repo-less listings separate when their hash is ambiguous", () => {
  const input = [
    listing("known-a", {
      repo: "github.com/a/skills",
      path: "a",
      contentHash: "same",
    }),
    listing("known-b", {
      repo: "github.com/b/skills",
      path: "b",
      contentHash: "same",
    }),
    listing("hidden-a", { contentHash: "same" }),
    listing("hidden-b", { contentHash: "same" }),
  ];
  assert.equal(mergeListings(input).length, 4);
  assert.deepEqual(mergeListings(input), mergeListings([...input].reverse()));
});

test("assigns duplicate signature IDs consistently with preserved data", () => {
  const input = [
    listing("site", { extra: "one" }),
    listing("site", { extra: "two" }),
  ];
  assert.deepEqual(mergeListings(input), mergeListings([...input].reverse()));
});

test("resolves root branch refs only when no non-root path also matches", () => {
  const repo = "github.com/a/skills";
  for (const refAndPath of ["main", "feature/release"]) {
    const input = [
      listing("root", { repo, path: "." }),
      listing("ref", { repo, refAndPath }),
    ];
    const result = mergeListings(input);
    assert.equal(result.length, 1);
    assert.deepEqual(result[0].foundOn, ["ref", "root"]);
    assert.equal(result[0].origin.path, ".");
    assert.deepEqual(result, mergeListings([...input].reverse()));
  }
  const ambiguous = [
    listing("root", { repo, path: "." }),
    listing("nested", { repo, path: "release" }),
    listing("ref", { repo, refAndPath: "feature/release" }),
  ];
  assert.equal(mergeListings(ambiguous).length, 3);
  assert.deepEqual(
    mergeListings(ambiguous),
    mergeListings([...ambiguous].reverse()),
  );
});

test("does not resolve a root branch ref to a differently named skill", () => {
  const repo = "github.com/a/skills";
  const input = [
    listing("root", { repo, path: ".", name: "shared" }),
    listing("ref", {
      repo,
      refAndPath: "release/x",
      name: "other",
    }),
  ];
  const result = mergeListings(input);
  assert.equal(result.length, 2);
  assert.deepEqual(result, mergeListings([...input].reverse()));
  assert.deepEqual(
    result.map((group) => group.foundOn),
    [["ref"], ["root"]],
  );
});

test("resolves mixed-name root refs independently within a ref bucket", () => {
  const repo = "github.com/a/skills";
  const input = [
    listing("root", { repo, path: ".", name: "shared" }),
    listing("matching-ref", { repo, refAndPath: "release/x", name: "shared" }),
    listing("other-ref", { repo, refAndPath: "release/x", name: "other" }),
  ];
  const result = mergeListings(input);
  assert.equal(result.length, 2);
  assert.deepEqual(result, mergeListings([...input].reverse()));
  assert.deepEqual(
    result.find((group) => group.foundOn.includes("root")).foundOn,
    ["matching-ref", "root"],
  );
  assert.deepEqual(
    result.find((group) => group.foundOn.includes("other-ref")).foundOn,
    ["other-ref"],
  );
});

test("takes origin paths only from listings identifying the repo", () => {
  for (const knownPath of ["skills/skill", undefined]) {
    const hidden = listing("hidden", {
      path: "bundled/skill",
      contentHash: "same",
    });
    const known = listing("known", {
      repo: "github.com/a/b",
      ...(knownPath === undefined ? {} : { path: knownPath }),
      contentHash: "same",
    });
    const result = mergeListings([known, hidden]);
    assert.equal(result.length, 1);
    assert.deepEqual(result[0].origin, {
      repo: "github.com/a/b",
      ...(knownPath === undefined ? {} : { path: knownPath }),
    });
    assert.equal(
      result[0].listings.find((item) => item.source === "hidden").path,
      "bundled/skill",
    );
  }
});

test("distinguishes preserved arrays and objects within and across groups", () => {
  for (const common of [{ repo: "github.com/a/b", path: "folder" }, {}]) {
    for (const [a, b] of [
      [[], {}],
      [[{}], [[]]],
      [{ nested: [] }, { nested: {} }],
    ]) {
      const input = [
        listing("site", { ...common, extra: a }),
        listing("site", { ...common, extra: b }),
      ];
      assert.deepEqual(
        mergeListings(input),
        mergeListings([...input].reverse()),
      );
    }
  }
});

test("empty hashes never provide content matching evidence", () => {
  const hidden = [
    listing("one", { contentHash: "" }),
    listing("two", { contentHash: "" }),
  ];
  assert.equal(mergeListings(hidden).length, 2);
  const known = listing("known", {
    repo: "github.com/a/b",
    path: "folder",
    contentHash: "",
  });
  assert.equal(mergeListings([known, ...hidden]).length, 3);
  assert.equal(
    mergeListings([known, listing("hidden", { contentHash: "" })]).length,
    2,
  );
});

test("distinguishes signed zero in preserved data within and across groups", () => {
  for (const common of [{ repo: "github.com/a/b", path: "folder" }, {}]) {
    const input = [
      listing("site", { ...common, extra: { value: 0 } }),
      listing("site", { ...common, extra: { value: -0 } }),
    ];
    assert.deepEqual(mergeListings(input), mergeListings([...input].reverse()));
  }
});

test("orders original listing fields by code unit within and across groups", () => {
  for (const common of [{ repo: "github.com/a/b", path: "folder" }, {}]) {
    const input = [
      listing("site", { ...common, name: "A" }),
      listing("site", { ...common, name: '"' }),
    ];
    const result = mergeListings(input);
    assert.deepEqual(
      result.flatMap((group) => group.listings.map((item) => item.name)),
      ['"', "A"],
    );
    assert.deepEqual(result, mergeListings([...input].reverse()));
  }
});

test("orders preserved dates within groups and assigns duplicate IDs consistently", () => {
  for (const common of [{ repo: "github.com/a/b", path: "folder" }, {}]) {
    const input = [
      listing("site", {
        ...common,
        extra: { updated: new Date("2021-01-01") },
      }),
      listing("site", {
        ...common,
        extra: { updated: new Date("2020-01-01") },
      }),
    ];
    const forward = mergeListings(input);
    assert.deepEqual(forward, mergeListings([...input].reverse()));
    assert.equal(forward.length, common.repo ? 1 : 2);
    if (!common.repo) assert.notEqual(forward[0].id, forward[1].id);
  }
});

test("rejects unsupported preserved values even in a single listing", () => {
  const cyclic = {};
  cyclic.self = cyclic;
  const sparse = Array(1);
  const getter = Object.defineProperty({}, "value", {
    enumerable: true,
    get() {
      throw Error("getter called");
    },
  });
  for (const extra of [
    new Map(),
    new Set(),
    /x/,
    () => {},
    Symbol("x"),
    cyclic,
    sparse,
    getter,
    { [Symbol("key")]: 1 },
  ]) {
    assert.throws(() => mergeListings([listing("site", { extra })]), TypeError);
  }
});

test("distinguishes supported special data values", () => {
  for (const common of [{ repo: "github.com/a/b", path: "folder" }, {}]) {
    for (const [a, b] of [
      [new Date(NaN), new Date(0)],
      [Object.create(null), {}],
      [NaN, "NaN"],
      [undefined, null],
      [1n, "1"],
    ]) {
      const input = [
        listing("site", { ...common, extra: a }),
        listing("site", { ...common, extra: b }),
      ];
      assert.deepEqual(
        mergeListings(input),
        mergeListings([...input].reverse()),
      );
    }
  }
});
