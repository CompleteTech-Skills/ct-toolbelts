import assert from "node:assert/strict";
import test from "node:test";
import {
  compareListingAddressHistory,
  reusedListingAddressKey,
} from "../packages/core/src/merge-address-history.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const listing = (source, listingUrl, name, overrides = {}) => ({
  source,
  listingUrl,
  name,
  ...overrides,
});

test("detects a same-name folder switch between two single-result snapshots", () => {
  const source = "catalog";
  const listingUrl = "https://catalog.example/skills/deploy";
  const previous = [
    listing(source, listingUrl, "deploy", {
      repo: "github.com/team/toolbox",
      path: "skills/deploy",
    }),
  ];
  const current = [
    listing(source, listingUrl, "deploy", {
      repo: "github.com/team/toolbox",
      path: "skills/deploy-v2",
    }),
  ];

  const changes = compareListingAddressHistory(previous, current);
  const entry = changes.get(reusedListingAddressKey(source, listingUrl));
  assert.ok(entry);
  assert.equal(entry.status, "folder-switch");
  assert.deepEqual(entry.previousFolder, {
    repo: "github.com/team/toolbox",
    path: "skills/deploy",
  });
  assert.deepEqual(entry.currentFolder, {
    repo: "github.com/team/toolbox",
    path: "skills/deploy-v2",
  });
  assert.deepEqual(entry.previous.names, ["deploy"]);
  assert.deepEqual(entry.current.names, ["deploy"]);
});

test("detects path case differences as a folder switch while ignoring repo case", () => {
  const source = "catalog";
  const pathCaseUrl = "https://catalog.example/skills/case-path";
  const repoCaseUrl = "https://catalog.example/skills/case-repo";

  const previous = [
    listing(source, pathCaseUrl, "helper", {
      repo: "github.com/Team/Skills",
      path: "skills/Helper",
    }),
    listing(source, repoCaseUrl, "linter", {
      repo: "github.com/Team/Skills",
      path: "skills/linter",
    }),
  ];
  const current = [
    listing(source, pathCaseUrl, "helper", {
      repo: "github.com/team/skills",
      path: "skills/helper",
    }),
    listing(source, repoCaseUrl, "linter", {
      repo: "github.com/team/skills",
      path: "skills/linter",
    }),
  ];

  const changes = compareListingAddressHistory(previous, current);
  const pathEntry = changes.get(reusedListingAddressKey(source, pathCaseUrl));
  assert.ok(pathEntry);
  assert.equal(pathEntry.status, "folder-switch");
  assert.deepEqual(pathEntry.previousFolder, {
    repo: "github.com/team/skills",
    path: "skills/Helper",
  });
  assert.deepEqual(pathEntry.currentFolder, {
    repo: "github.com/team/skills",
    path: "skills/helper",
  });

  assert.equal(
    changes.has(reusedListingAddressKey(source, repoCaseUrl)),
    false,
  );
});

test("distinguishes an alias change from a folder switch", () => {
  const source = "catalog";
  const listingUrl = "https://catalog.example/skills/renamed";
  const previous = [
    listing(source, listingUrl, "old-name", {
      repo: "github.com/team/skills",
      path: "skills/tool",
    }),
  ];
  const current = [
    listing(source, listingUrl, "new-name", {
      repo: "github.com/team/skills",
      path: "skills/tool",
    }),
  ];

  const changes = compareListingAddressHistory(previous, current);
  const entry = changes.get(reusedListingAddressKey(source, listingUrl));
  assert.ok(entry);
  assert.equal(entry.status, "alias-change");
  assert.deepEqual(entry.previousFolder, {
    repo: "github.com/team/skills",
    path: "skills/tool",
  });
  assert.deepEqual(entry.currentFolder, {
    repo: "github.com/team/skills",
    path: "skills/tool",
  });
  assert.deepEqual(entry.previous.names, ["old-name"]);
  assert.deepEqual(entry.current.names, ["new-name"]);
});

test("keys identical listing URLs separately across sites", () => {
  const url = "https://shared.example/item";
  const previous = [
    listing("site-a", url, "alpha", {
      repo: "github.com/team/skills",
      path: "skills/alpha",
    }),
    listing("site-b", url, "beta", {
      repo: "github.com/team/skills",
      path: "skills/beta",
    }),
  ];
  const current = [
    listing("site-a", url, "alpha", {
      repo: "github.com/team/skills",
      path: "skills/alpha",
    }),
    listing("site-b", url, "beta", {
      repo: "github.com/team/skills",
      path: "skills/beta-moved",
    }),
  ];

  const changes = compareListingAddressHistory(previous, current);
  assert.equal(changes.size, 1);
  assert.equal(changes.has(reusedListingAddressKey("site-a", url)), false);

  const siteB = changes.get(reusedListingAddressKey("site-b", url));
  assert.ok(siteB);
  assert.equal(siteB.status, "folder-switch");
  assert.deepEqual(siteB.previousFolder, {
    repo: "github.com/team/skills",
    path: "skills/beta",
  });
  assert.deepEqual(siteB.currentFolder, {
    repo: "github.com/team/skills",
    path: "skills/beta-moved",
  });
});

test("reports a previously ambiguous listing becoming clear without picking an old target", () => {
  const source = "catalog";
  const listingUrl = "https://catalog.example/skills/clarified";
  const previous = [
    listing(source, listingUrl, "tool-a", {
      repo: "github.com/team/skills",
      path: "skills/one",
    }),
    listing(source, listingUrl, "tool-b", {
      repo: "github.com/team/skills",
      path: "skills/two",
    }),
  ];
  const current = [
    listing(source, listingUrl, "tool-b", {
      repo: "github.com/team/skills",
      path: "skills/two",
    }),
  ];

  const changes = compareListingAddressHistory(previous, current);
  const entry = changes.get(reusedListingAddressKey(source, listingUrl));
  assert.ok(entry);
  assert.equal(entry.status, "clarified");
  assert.equal(entry.previous.state, "multiple-folders");
  assert.equal(entry.current.state, "resolved");
  assert.equal(entry.previousFolder, null);
  assert.deepEqual(entry.currentFolder, {
    repo: "github.com/team/skills",
    path: "skills/two",
  });
  assert.deepEqual(entry.previous.folders, [
    { repo: "github.com/team/skills", path: "skills/one" },
    { repo: "github.com/team/skills", path: "skills/two" },
  ]);
});

test("distinguishes unresolved evidence and multiple possible folders without picking a target", () => {
  const source = "catalog";
  const unresolvedUrl = "https://catalog.example/skills/unresolved";
  const multiUrl = "https://catalog.example/skills/multi";

  const previous = [
    listing(source, unresolvedUrl, "mystery", {
      repo: "github.com/team/skills",
    }),
    listing(source, multiUrl, "shared", {
      repo: "github.com/team/skills",
      path: "skills/one",
    }),
  ];
  const current = [
    listing(source, unresolvedUrl, "mystery"),
    listing(source, multiUrl, "shared-a", {
      repo: "github.com/team/skills",
      path: "skills/one",
    }),
    listing(source, multiUrl, "shared-b", {
      repo: "github.com/team/skills",
      path: "skills/two",
    }),
  ];

  const changes = compareListingAddressHistory(previous, current);

  const unresolved = changes.get(
    reusedListingAddressKey(source, unresolvedUrl),
  );
  assert.ok(unresolved);
  assert.equal(unresolved.status, "unresolved");
  assert.equal(unresolved.previousFolder, null);
  assert.equal(unresolved.currentFolder, null);

  const multi = changes.get(reusedListingAddressKey(source, multiUrl));
  assert.ok(multi);
  assert.equal(multi.status, "multiple-folders");
  assert.deepEqual(multi.previousFolder, {
    repo: "github.com/team/skills",
    path: "skills/one",
  });
  assert.equal(multi.currentFolder, null);
  assert.deepEqual(multi.current.folders, [
    { repo: "github.com/team/skills", path: "skills/one" },
    { repo: "github.com/team/skills", path: "skills/two" },
  ]);
});

test("preserves mergeListings output and is deterministic across input order", () => {
  const previous = [
    listing("catalog", "https://catalog.example/a", "a", {
      repo: "github.com/team/skills",
      path: "skills/a-old",
    }),
    listing("catalog", "https://catalog.example/b", "b", {
      repo: "github.com/team/skills",
      path: "skills/b",
    }),
  ];
  const current = [
    listing("catalog", "https://catalog.example/a", "a", {
      repo: "github.com/team/skills",
      path: "skills/a-new",
    }),
    listing("catalog", "https://catalog.example/b", "b-alias", {
      repo: "github.com/team/skills",
      path: "skills/b",
    }),
  ];

  const mergedPrevBefore = mergeListings(previous);
  const mergedCurrBefore = mergeListings(current);

  const forward = [...compareListingAddressHistory(previous, current)];
  const reversed = [
    ...compareListingAddressHistory(
      [...previous].reverse(),
      [...current].reverse(),
    ),
  ];

  assert.deepEqual(reversed, forward);
  assert.deepEqual(mergeListings(previous), mergedPrevBefore);
  assert.deepEqual(mergeListings(current), mergedCurrBefore);
});
