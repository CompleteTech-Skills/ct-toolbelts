import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  mergeResultSplitNavigation,
  renderMergeResultSplitNavigationText,
} from "../packages/picker/src/merge-result-split-navigation.ts";

function listing(source, key, overrides = {}) {
  return {
    source,
    name: "shared-skill",
    listingUrl: `https://${source}.example/catalog/${key}`,
    contentHash: "same-content",
    ...overrides,
  };
}

function makeView(originalListings, freshListings) {
  const [original] = mergeListings(originalListings);
  return {
    original,
    html: renderNodes([
      mergeResultSplitNavigation(original, mergeListings(freshListings)),
    ]),
    text: renderMergeResultSplitNavigationText(
      original,
      mergeListings(freshListings),
    ),
  };
}

test("maps a three-site unresolved group to the refreshed repo and folders", () => {
  const entries = [
    listing("alpha", "a", {
      repo: "github.com/example/skills",
      path: "one/shared-skill",
    }),
    listing("beta", "b", {
      repo: "github.com/example/skills",
      path: "two/shared-skill",
    }),
    listing("gamma", "c", {
      repo: "github.com/other/skills",
      path: "shared-skill",
    }),
  ];
  const { original, html, text } = makeView(
    entries.map(({ source, name, listingUrl, contentHash }) => ({
      source,
      name,
      listingUrl,
      contentHash,
    })),
    entries,
  );
  assert.match(html, /3 results/);
  assert.match(html, /alpha/);
  assert.match(html, /beta/);
  assert.match(html, /gamma/);
  assert.match(text, /github\.com\/example\/skills/);
  assert.match(text, /one\/shared-skill/);
  assert.match(text, /two\/shared-skill/);
  assert.match(text, /github\.com\/other\/skills/);
  assert.equal(original.listings.length, 3);
});

test("keeps identical content from two origins associated by listing witness", () => {
  const original = mergeListings([
    listing("alpha", "same"),
    listing("beta", "same"),
  ])[0];
  const fresh = mergeListings([
    listing("beta", "same", { repo: "github.com/b/skills", path: "skill" }),
    listing("alpha", "same", { repo: "github.com/a/skills", path: "skill" }),
  ]);
  const text = renderMergeResultSplitNavigationText(original, fresh);
  assert.match(text, /github\.com\/a\/skills.*Original sites: alpha/s);
  assert.match(text, /github\.com\/b\/skills.*Original sites: beta/s);
  assert.doesNotMatch(text, /Automatically selected/);
});

test("reports witnesses that disappeared from the fresh merge", () => {
  const originalEntries = [listing("alpha", "a"), listing("beta", "b")];
  const [original] = mergeListings(originalEntries);
  const text = renderMergeResultSplitNavigationText(
    original,
    mergeListings([
      listing("alpha", "a", { repo: "github.com/a/skills", path: "a" }),
    ]),
  );
  assert.match(text, /Disappeared/);
  assert.match(text, /beta/);
});

test("retains an unresolved fresh result without inventing a repository or folder", () => {
  const [original] = mergeListings([
    listing("alpha", "a"),
    listing("beta", "b"),
  ]);
  const text = renderMergeResultSplitNavigationText(
    original,
    mergeListings([listing("alpha", "a"), listing("beta", "b")]),
  );
  assert.match(text, /Repository and folder unresolved/);
  assert.match(text, /Original sites: alpha, beta/);
});

test("flags duplicated witness matches as ambiguous and labels identical-name candidates accessibly", () => {
  const [original] = mergeListings([
    listing("alpha", "a"),
    listing("beta", "b"),
  ]);
  const duplicate = listing("alpha", "a", {
    repo: "github.com/a/skills",
    path: "a",
  });
  const fresh = mergeListings([
    duplicate,
    { ...duplicate, repo: "github.com/b/skills", path: "b" },
    listing("beta", "b", { repo: "github.com/c/skills", path: "c" }),
  ]);
  const html = renderNodes([mergeResultSplitNavigation(original, fresh)]);
  assert.match(html, /ambiguous/i);
  assert.match(html, /aria-label="shared-skill.*github.com\/a\/skills/);
  assert.match(html, /aria-label="shared-skill.*github.com\/b\/skills/);
});

test("is invariant to reversed page arrival", () => {
  const oldRows = [
    listing("alpha", "a"),
    listing("beta", "b"),
    listing("gamma", "c"),
  ];
  const freshRows = [
    listing("alpha", "a", { repo: "github.com/a/skills", path: "a" }),
    listing("beta", "b", { repo: "github.com/b/skills", path: "b" }),
    listing("gamma", "c", { repo: "github.com/c/skills", path: "c" }),
  ];
  const [original] = mergeListings(oldRows);
  const baseline = renderMergeResultSplitNavigationText(
    original,
    mergeListings(freshRows),
  );
  assert.equal(
    renderMergeResultSplitNavigationText(
      original,
      mergeListings([...freshRows].reverse()),
    ),
    baseline,
  );
});
