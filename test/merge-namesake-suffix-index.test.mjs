import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { disambiguateMergedListingNames } from "../packages/core/src/merge-name-disambiguation.ts";

const suffixes = (path) => {
  if (path === ".") return ["."];
  const parts = path.split("/");
  return parts.map((_, index) => parts.slice(index).join("/")).reverse();
};

function reference(merged) {
  const groups = new Map();
  for (const item of merged) {
    const group = groups.get(item.name) ?? [];
    group.push(item);
    groups.set(item.name, group);
  }
  return merged.map((item) => {
    const group = groups.get(item.name);
    if (group.length === 1)
      return { ...item, label: item.name, disambiguation: "none" };
    const resolved = group.filter(
      (candidate) =>
        candidate.origin !== null && candidate.origin.path !== undefined,
    );
    const distinct = [
      ...new Set(resolved.map((candidate) => candidate.origin.path)),
    ];
    const paths = new Map(
      distinct.map((path) => [
        path,
        suffixes(path).find(
          (candidate) =>
            distinct.filter((other) => suffixes(other).includes(candidate))
              .length === 1,
        ) ?? path,
      ]),
    );
    if (item.origin !== null && item.origin.path !== undefined) {
      const path = item.origin.path;
      const pathLabel =
        path === "." ? "(repository root)" : (paths.get(path) ?? path);
      const collision = resolved.some(
        (other) =>
          other.id !== item.id &&
          other.origin.path === path &&
          other.origin.repo.toLowerCase() !== item.origin.repo.toLowerCase(),
      );
      return {
        ...item,
        label: collision
          ? `${item.name} — ${pathLabel} (${item.origin.repo})`
          : `${item.name} — ${pathLabel}`,
        disambiguation: "origin",
      };
    }
    return {
      ...item,
      label: `${item.name} — uncertain origin (${item.id})`,
      disambiguation: "uncertain",
    };
  });
}

const listing = (source, path, repo = "github.com/example/skills") => ({
  source,
  name: "same-name",
  listingUrl: `https://${source}.example/skill`,
  repo,
  path,
});

test("matches the simple suffix reference across small input permutations", async (t) => {
  const inputs = [
    [
      listing("a", "teams/alpha/tool"),
      listing("b", "teams/beta/tool"),
      listing("c", "tool", "github.com/other/skills"),
    ],
    [
      listing("a", "."),
      listing("b", "Skills/tool"),
      listing("c", "skills/tool"),
    ],
    [
      listing("a", "a/shared/end"),
      listing("b", "b/shared/end"),
      listing("c", "c/unique/end"),
    ],
  ];
  for (const input of inputs) {
    for (const permutation of [
      input,
      [...input].reverse(),
      [input[1], input[2], input[0]],
    ]) {
      await t.test(permutation.map((item) => item.path).join(","), () => {
        const merged = mergeListings(permutation);
        assert.deepEqual(
          disambiguateMergedListingNames(merged),
          reference(merged),
        );
      });
    }
  }
});

test("indexes deep shared endings and reads each namesake origin once", () => {
  const input = Array.from({ length: 320 }, (_, index) =>
    listing(
      `site-${index}`,
      `groups/group-${index}/packages/skills/shared/ending/tool`,
      index % 2 === 0 ? "github.com/example/skills" : "github.com/other/skills",
    ),
  );
  const merged = mergeListings(input);
  const reads = new Map();
  for (const item of merged) {
    const origin = item.origin;
    let count = 0;
    Object.defineProperty(item, "origin", {
      enumerable: true,
      get() {
        count += 1;
        reads.set(item.id, count);
        return origin;
      },
    });
  }

  const explained = disambiguateMergedListingNames(merged);
  assert.equal(explained.length, 320);
  assert.ok(explained.every((item) => item.disambiguation === "origin"));
  assert.ok(explained.every((item) => reads.get(item.id) === 1));
  assert.equal(new Set(explained.map((item) => item.label)).size, 320);
});
