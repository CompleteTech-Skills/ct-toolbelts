import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareRecoveredSourceNameChanges,
  recoveredSourceNameChangeView,
  renderRecoveredSourceNameChangeText,
} from "../packages/picker/src/picker-recovered-source-name-change.ts";

function merge(listings) {
  return mergeListings(listings);
}

test("recognizes selected skill when recovered source returns with a different name for the same origin", () => {
  const previousListings = merge([
    {
      source: "site-z",
      name: "zeta-helper",
      listingUrl: "https://site-z.example/zeta-helper",
      repo: "github.com/example-org/sample-skills",
      path: "skills/helper",
    },
  ]);
  const currentListings = merge([
    {
      source: "site-z",
      name: "zeta-helper",
      listingUrl: "https://site-z.example/zeta-helper",
      repo: "github.com/example-org/sample-skills",
      path: "skills/helper",
    },
    {
      source: "site-a",
      name: "alpha-helper",
      listingUrl: "https://site-a.example/alpha-helper",
      repo: "github.com/example-org/sample-skills",
      path: "skills/helper",
    },
  ]);

  const selectedId = previousListings[0].id;
  assert.notEqual(
    selectedId,
    currentListings[0].id,
    "merged ID changes when a new listing joins",
  );

  const input = {
    previous: {
      query: "helper",
      listings: previousListings,
      skipped: [{ source: "site-a", reason: "timeout" }],
    },
    current: {
      query: "helper",
      listings: currentListings,
      skipped: [],
    },
    selectedIds: [selectedId],
  };

  const view = recoveredSourceNameChangeView(input);
  assert.equal(view.comparison.comparable, true);
  assert.equal(view.comparison.selectionChanged, false);
  assert.equal(view.comparison.requestsInitiated, false);
  assert.equal(view.comparison.items.length, 1);

  const item = view.comparison.items[0];
  assert.equal(item.status, "name-changed-on-recovery");
  assert.equal(item.selectedId, selectedId);
  assert.equal(item.currentId, currentListings[0].id);
  assert.equal(item.formerName, "zeta-helper");
  assert.equal(item.currentName, "alpha-helper");
  assert.equal(item.repo, "github.com/example-org/sample-skills");
  assert.equal(item.path, "skills/helper");
  assert.deepEqual(item.newlyContributingSites, [
    {
      source: "site-a",
      previousReason: "timeout",
      aliases: ["alpha-helper"],
    },
  ]);

  const html = renderNodes([view.section]);
  assert.match(html, /zeta-helper/);
  assert.match(html, /alpha-helper/);
  assert.match(html, /site-a/);
  assert.match(html, /github\.com\/example-org\/sample-skills/);
  assert.match(html, /skills\/helper/);

  const text = renderRecoveredSourceNameChangeText(input);
  assert.match(text, /zeta-helper/);
  assert.match(text, /alpha-helper/);
  assert.match(text, /site-a/);
  assert.match(text, /github\.com\/example-org\/sample-skills/);
  assert.match(text, /skills\/helper/);
  assert.match(view.announcement, /1 selected skill changed name/);
});

test("does not match a same-name result from a different folder", () => {
  const previousListings = merge([
    {
      source: "site-a",
      name: "shared-name",
      listingUrl: "https://site-a.example/shared-name",
      repo: "github.com/example-org/sample-skills",
      path: "skills/original",
    },
  ]);
  const currentListings = merge([
    {
      source: "site-b",
      name: "shared-name",
      listingUrl: "https://site-b.example/shared-name",
      repo: "github.com/example-org/sample-skills",
      path: "skills/different-folder",
    },
  ]);

  const comparison = compareRecoveredSourceNameChanges({
    previous: {
      query: "shared",
      listings: previousListings,
      skipped: [{ source: "site-b", reason: "offline" }],
    },
    current: {
      query: "shared",
      listings: currentListings,
      skipped: [],
    },
    selectedIds: [previousListings[0].id],
  });

  assert.equal(comparison.comparable, true);
  assert.equal(comparison.selectionChanged, false);
  assert.equal(comparison.requestsInitiated, false);
  assert.equal(comparison.items.length, 1);

  const item = comparison.items[0];
  assert.equal(item.status, "unresolved");
  assert.equal(item.reason, "origin-not-found-in-current");
  assert.equal(item.formerName, "shared-name");
  assert.equal(item.repo, "github.com/example-org/sample-skills");
  assert.equal(item.path, "skills/original");
});

test("distinguishes a changed name with no new source from a recovery name change", () => {
  const previousListings = merge([
    {
      source: "site-a",
      name: "old-name",
      listingUrl: "https://site-a.example/old-name",
      repo: "github.com/example-org/sample-skills",
      path: "skills/helper",
    },
  ]);
  const currentListings = merge([
    {
      source: "site-a",
      name: "new-name",
      listingUrl: "https://site-a.example/new-name",
      repo: "github.com/example-org/sample-skills",
      path: "skills/helper",
    },
  ]);

  const input = {
    previous: {
      query: "helper",
      listings: previousListings,
      skipped: [{ source: "site-b", reason: "error" }],
    },
    current: {
      query: "helper",
      listings: currentListings,
      skipped: [],
    },
    selectedIds: [previousListings[0].id],
  };

  const view = recoveredSourceNameChangeView(input);
  assert.equal(view.comparison.comparable, true);
  const item = view.comparison.items[0];
  assert.equal(item.status, "name-changed-without-new-source");
  assert.equal(item.formerName, "old-name");
  assert.equal(item.currentName, "new-name");
  assert.deepEqual(item.newlyContributingSites, []);
  assert.deepEqual(item.addedSources, []);

  const html = renderNodes([view.section]);
  assert.match(html, /no newly contributing recovered site/i);
  assert.match(html, /old-name/);
  assert.match(html, /new-name/);
});

test("does not attribute a rename to a recovered site that still lists the former name", () => {
  const previousListings = merge([
    {
      source: "site-z",
      name: "zeta-tool",
      listingUrl: "https://site-z.example/zeta-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
  ]);
  const currentListings = merge([
    {
      source: "site-z",
      name: "zeta-tool",
      listingUrl: "https://site-z.example/zeta-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
    {
      source: "site-b",
      name: "zeta-tool",
      listingUrl: "https://site-b.example/zeta-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
    {
      source: "site-a",
      name: "alpha-tool",
      listingUrl: "https://site-a.example/alpha-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
  ]);
  const input = {
    previous: {
      query: "tool",
      listings: previousListings,
      skipped: [{ source: "site-b", reason: "timeout" }],
    },
    current: { query: "tool", listings: currentListings, skipped: [] },
    selectedIds: [previousListings[0].id],
  };

  const view = recoveredSourceNameChangeView(input);
  const item = view.comparison.items[0];
  assert.equal(item.status, "name-changed-without-new-source");
  assert.equal(item.formerName, "zeta-tool");
  assert.equal(item.currentName, "alpha-tool");
  assert.deepEqual(item.addedSources, ["site-a", "site-b"]);
  assert.deepEqual(item.newlyContributingSites, []);
  assert.match(
    renderNodes([view.section]),
    /no newly contributing recovered site/i,
  );
  assert.equal(
    view.announcement,
    "No selected skills changed name after a source recovered.",
  );
});

test("names only recovered sites that list the merged current name as causes of a rename", () => {
  const previousListings = merge([
    {
      source: "site-z",
      name: "zeta-tool",
      listingUrl: "https://site-z.example/zeta-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
  ]);
  const currentListings = merge([
    {
      source: "site-z",
      name: "zeta-tool",
      listingUrl: "https://site-z.example/zeta-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
    {
      source: "site-b",
      name: "zeta-tool",
      listingUrl: "https://site-b.example/zeta-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
    {
      source: "site-a",
      name: "alpha-tool",
      listingUrl: "https://site-a.example/alpha-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
    {
      source: "site-c",
      name: "beta-tool",
      listingUrl: "https://site-c.example/beta-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
  ]);
  const comparison = compareRecoveredSourceNameChanges({
    previous: {
      query: "tool",
      listings: previousListings,
      skipped: [
        { source: "site-a", reason: "timeout" },
        { source: "site-b", reason: "offline" },
        { source: "site-c", reason: "error" },
      ],
    },
    current: { query: "tool", listings: currentListings, skipped: [] },
    selectedIds: [previousListings[0].id],
  });

  const item = comparison.items[0];
  assert.equal(item.status, "name-changed-on-recovery");
  assert.deepEqual(item.addedSources, ["site-a", "site-b", "site-c"]);
  assert.deepEqual(item.newlyContributingSites, [
    { source: "site-a", previousReason: "timeout", aliases: ["alpha-tool"] },
  ]);
});

test("does not blame a recovered third-name alias for a non-recovered winning name", () => {
  const previousListings = merge([
    {
      source: "site-z",
      name: "mid-tool",
      listingUrl: "https://site-z.example/mid-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
  ]);
  const currentListings = merge([
    {
      source: "site-z",
      name: "mid-tool",
      listingUrl: "https://site-z.example/mid-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
    {
      source: "site-b",
      name: "zeta-tool",
      listingUrl: "https://site-b.example/zeta-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
    {
      source: "site-a",
      name: "alpha-tool",
      listingUrl: "https://site-a.example/alpha-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
  ]);

  const comparison = compareRecoveredSourceNameChanges({
    previous: {
      query: "tool",
      listings: previousListings,
      skipped: [{ source: "site-b", reason: "timeout" }],
    },
    current: { query: "tool", listings: currentListings, skipped: [] },
    selectedIds: [previousListings[0].id],
  });

  const item = comparison.items[0];
  assert.equal(item.status, "name-changed-without-new-source");
  assert.equal(item.formerName, "mid-tool");
  assert.equal(item.currentName, "alpha-tool");
  assert.deepEqual(item.addedSources, ["site-a", "site-b"]);
  assert.deepEqual(item.newlyContributingSites, []);
});

test("matches recovered aliases against the trimmed merged current name", () => {
  const previousListings = merge([
    {
      source: "site-z",
      name: "mid-tool",
      listingUrl: "https://site-z.example/mid-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
  ]);
  const mergedCurrent = merge([
    {
      source: "site-z",
      name: "mid-tool",
      listingUrl: "https://site-z.example/mid-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
    {
      source: "site-a",
      name: "alpha-tool",
      listingUrl: "https://site-a.example/alpha-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
  ]);
  const currentListings = mergedCurrent.map((entry) =>
    entry.foundOn.includes("site-a")
      ? { ...entry, name: " alpha-tool " }
      : entry,
  );

  const comparison = compareRecoveredSourceNameChanges({
    previous: {
      query: "tool",
      listings: previousListings,
      skipped: [{ source: "site-a", reason: "timeout" }],
    },
    current: { query: "tool", listings: currentListings, skipped: [] },
    selectedIds: [previousListings[0].id],
  });

  assert.equal(comparison.items[0].status, "name-changed-on-recovery");
  assert.deepEqual(comparison.items[0].newlyContributingSites, [
    { source: "site-a", previousReason: "timeout", aliases: ["alpha-tool"] },
  ]);
});

test("handles a second failure of a previously unavailable source", () => {
  const previousListings = merge([
    {
      source: "site-a",
      name: "helper",
      listingUrl: "https://site-a.example/helper",
      repo: "github.com/example-org/sample-skills",
      path: "skills/helper",
    },
  ]);
  const currentListings = merge([
    {
      source: "site-a",
      name: "helper",
      listingUrl: "https://site-a.example/helper",
      repo: "github.com/example-org/sample-skills",
      path: "skills/helper",
    },
  ]);

  const input = {
    previous: {
      query: "helper",
      listings: previousListings,
      skipped: [{ source: "site-b", reason: "timeout" }],
    },
    current: {
      query: "helper",
      listings: currentListings,
      skipped: [{ source: "site-b", reason: "limit-reached" }],
    },
    selectedIds: [previousListings[0].id],
  };

  const view = recoveredSourceNameChangeView(input);
  assert.equal(view.comparison.comparable, true);
  assert.deepEqual(view.comparison.recoveredSources, []);
  assert.deepEqual(view.comparison.stillUnavailableSources, [
    {
      source: "site-b",
      previousReason: "timeout",
      currentReason: "limit-reached",
    },
  ]);

  const item = view.comparison.items[0];
  assert.equal(item.status, "unchanged");
  assert.deepEqual(item.newlyContributingSites, []);

  const html = renderNodes([view.section]);
  assert.match(html, /site-b/);
  assert.match(html, /Still unavailable/);
  assert.match(html, /Rate limit reached/);
});

test("reports a recovered site contributing several aliases for the same origin", () => {
  const previousListings = merge([
    {
      source: "site-z",
      name: "zeta-tool",
      listingUrl: "https://site-z.example/zeta-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
  ]);
  const currentListings = merge([
    {
      source: "site-z",
      name: "zeta-tool",
      listingUrl: "https://site-z.example/zeta-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
    {
      source: "site-a",
      name: "mid-alias",
      listingUrl: "https://site-a.example/mid-alias",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
    {
      source: "site-a",
      name: "alpha-alias",
      listingUrl: "https://site-a.example/alpha-alias",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
    {
      source: "site-a",
      name: "alpha-alias",
      listingUrl: "https://site-a.example/alpha-alias-duplicate",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
  ]);

  const input = {
    previous: {
      query: "tool",
      listings: previousListings,
      skipped: [{ source: "site-a", reason: "bad-response" }],
    },
    current: {
      query: "tool",
      listings: currentListings,
      skipped: [],
    },
    selectedIds: [previousListings[0].id],
  };

  const view = recoveredSourceNameChangeView(input);
  assert.equal(view.comparison.comparable, true);
  assert.equal(view.comparison.items.length, 1);

  const item = view.comparison.items[0];
  assert.equal(item.status, "name-changed-on-recovery");
  assert.equal(item.formerName, "zeta-tool");
  assert.equal(item.currentName, "alpha-alias");
  assert.deepEqual(item.newlyContributingSites, [
    {
      source: "site-a",
      previousReason: "bad-response",
      aliases: ["alpha-alias", "mid-alias"],
    },
  ]);

  const html = renderNodes([view.section]);
  assert.match(html, /alpha-alias/);
  assert.match(html, /mid-alias/);
  assert.match(html, /site-a/);
});

test("reports recovered aliases even when merged display name stays the same", () => {
  const previousListings = merge([
    {
      source: "site-a",
      name: "zeta-tool",
      listingUrl: "https://site-a.example/zeta-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
  ]);
  const currentListings = merge([
    {
      source: "site-a",
      name: "zeta-tool",
      listingUrl: "https://site-a.example/zeta-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
    {
      source: "site-b",
      name: "alpha-alias",
      listingUrl: "https://site-b.example/alpha-alias",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
  ]);

  const view = recoveredSourceNameChangeView({
    previous: {
      query: "tool",
      listings: previousListings,
      skipped: [{ source: "site-b", reason: "timeout" }],
    },
    current: {
      query: "tool",
      listings: currentListings,
      skipped: [],
    },
    selectedIds: [previousListings[0].id],
  });

  assert.equal(view.comparison.comparable, true);
  const item = view.comparison.items[0];
  assert.equal(item.status, "recovered-same-name");
  assert.equal(item.formerName, "zeta-tool");
  assert.equal(item.currentName, "zeta-tool");
  assert.deepEqual(item.newlyContributingSites, [
    {
      source: "site-b",
      previousReason: "timeout",
      aliases: ["alpha-alias"],
    },
  ]);
});

test("does not count a source that is still skipped as recovered even if it appears in current listings", () => {
  const previousListings = merge([
    {
      source: "site-z",
      name: "zeta-tool",
      listingUrl: "https://site-z.example/zeta-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
  ]);
  const currentListings = merge([
    {
      source: "site-z",
      name: "zeta-tool",
      listingUrl: "https://site-z.example/zeta-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
    {
      source: "site-a",
      name: "alpha-tool",
      listingUrl: "https://site-a.example/alpha-tool",
      repo: "github.com/example-org/sample-skills",
      path: "skills/tool",
    },
  ]);

  const comparison = compareRecoveredSourceNameChanges({
    previous: {
      query: "tool",
      listings: previousListings,
      skipped: [{ source: "site-a", reason: "timeout" }],
    },
    current: {
      query: "tool",
      listings: currentListings,
      skipped: [{ source: "site-a", reason: "timeout" }],
    },
    selectedIds: [previousListings[0].id],
  });

  assert.equal(comparison.comparable, true);
  assert.equal(comparison.items[0].status, "name-changed-without-new-source");
  assert.deepEqual(comparison.items[0].newlyContributingSites, []);
  assert.deepEqual(comparison.items[0].addedSources, ["site-a"]);
});

test("keeps selections unresolved when origin evidence is insufficient and avoids name matching", () => {
  const previousListings = merge([
    {
      source: "site-a",
      name: "ambiguous-skill",
      listingUrl: "https://site-a.example/ambiguous-skill",
      repo: "github.com/example-org/sample-skills",
      // No explicit path
    },
  ]);
  const currentListings = merge([
    {
      source: "site-a",
      name: "ambiguous-skill",
      listingUrl: "https://site-a.example/ambiguous-skill",
      repo: "github.com/example-org/sample-skills",
      path: "skills/ambiguous",
    },
    {
      source: "site-b",
      name: "ambiguous-skill",
      listingUrl: "https://site-b.example/ambiguous-skill",
      repo: "github.com/example-org/sample-skills",
      path: "skills/ambiguous",
    },
  ]);

  const comparison = compareRecoveredSourceNameChanges({
    previous: {
      query: "ambiguous",
      listings: previousListings,
      skipped: [{ source: "site-b", reason: "error" }],
    },
    current: {
      query: "ambiguous",
      listings: currentListings,
      skipped: [],
    },
    selectedIds: [previousListings[0].id, "missing-id"],
  });

  assert.equal(comparison.comparable, true);
  assert.equal(comparison.items.length, 2);

  assert.equal(comparison.items[0].status, "unresolved");
  assert.equal(comparison.items[0].reason, "previous-origin-unresolved");
  assert.equal(comparison.items[0].originReason, "no-explicit-folder");
  assert.equal(comparison.items[0].formerName, "ambiguous-skill");

  assert.equal(comparison.items[1].status, "unresolved");
  assert.equal(comparison.items[1].reason, "selection-not-in-previous");
});

test("keeps selection unresolved when duplicate previous IDs or multiple current entries match the same origin", () => {
  const base = merge([
    {
      source: "site-a",
      name: "dup-skill",
      listingUrl: "https://site-a.example/dup-skill",
      repo: "github.com/example-org/sample-skills",
      path: "skills/dup",
    },
  ])[0];

  const dupPreviousComparison = compareRecoveredSourceNameChanges({
    previous: {
      query: "dup",
      listings: [base, { ...base }],
      skipped: [],
    },
    current: {
      query: "dup",
      listings: [base],
      skipped: [],
    },
    selectedIds: [base.id],
  });

  assert.equal(dupPreviousComparison.comparable, true);
  assert.equal(dupPreviousComparison.items[0].status, "unresolved");
  assert.equal(
    dupPreviousComparison.items[0].reason,
    "ambiguous-previous-selection",
  );

  const dupCurrentComparison = compareRecoveredSourceNameChanges({
    previous: {
      query: "dup",
      listings: [base],
      skipped: [],
    },
    current: {
      query: "dup",
      listings: [
        base,
        {
          ...base,
          id: `${base.id}-copy`,
          name: "dup-skill-alias",
        },
      ],
      skipped: [],
    },
    selectedIds: [base.id],
  });

  assert.equal(dupCurrentComparison.comparable, true);
  assert.equal(dupCurrentComparison.items[0].status, "unresolved");
  assert.equal(
    dupCurrentComparison.items[0].reason,
    "ambiguous-current-origin",
  );
});

test("omits comparison when the search query changes", () => {
  const previousListings = merge([
    {
      source: "site-a",
      name: "helper",
      listingUrl: "https://site-a.example/helper",
      repo: "github.com/example-org/sample-skills",
      path: "skills/helper",
    },
  ]);

  const input = {
    previous: {
      query: "helper",
      listings: previousListings,
      skipped: [{ source: "site-b", reason: "timeout" }],
    },
    current: {
      query: "other query",
      listings: previousListings,
      skipped: [],
    },
    selectedIds: [previousListings[0].id],
  };

  const view = recoveredSourceNameChangeView(input);
  assert.equal(view.comparison.comparable, false);
  assert.equal(view.comparison.reason, "query-changed");
  assert.equal(view.comparison.selectionChanged, false);
  assert.equal(view.comparison.requestsInitiated, false);
  assert.equal(view.section, null);
  assert.equal(view.announcement, null);
  assert.equal(renderRecoveredSourceNameChangeText(input), "");
});

test("matches repositories case-insensitively while keeping folder matching exact", () => {
  const previousListings = merge([
    {
      source: "site-z",
      name: "zeta-helper",
      listingUrl: "https://site-z.example/zeta-helper",
      repo: "github.com/Example-Org/Sample-Skills",
      path: "skills/Helper",
    },
  ]);
  const wrongCaseFolder = merge([
    {
      source: "site-b",
      name: "alpha-helper",
      listingUrl: "https://site-b.example/alpha-helper",
      repo: "github.com/example-org/sample-skills",
      path: "skills/helper",
    },
  ]);

  const noMatch = compareRecoveredSourceNameChanges({
    previous: {
      query: "helper",
      listings: previousListings,
      skipped: [{ source: "site-b", reason: "timeout" }],
    },
    current: {
      query: "helper",
      listings: wrongCaseFolder,
      skipped: [],
    },
    selectedIds: [previousListings[0].id],
  });
  assert.equal(noMatch.comparable, true);
  assert.equal(noMatch.items[0].status, "unresolved");
  assert.equal(noMatch.items[0].reason, "origin-not-found-in-current");

  const exactCaseFolder = merge([
    {
      source: "site-z",
      name: "zeta-helper",
      listingUrl: "https://site-z.example/zeta-helper",
      repo: "github.com/example-org/sample-skills",
      path: "skills/Helper",
    },
    {
      source: "site-a",
      name: "alpha-helper",
      listingUrl: "https://site-a.example/alpha-helper",
      repo: "github.com/example-org/sample-skills",
      path: "skills/Helper",
    },
  ]);

  const matched = compareRecoveredSourceNameChanges({
    previous: {
      query: "helper",
      listings: previousListings,
      skipped: [{ source: "site-a", reason: "timeout" }],
    },
    current: {
      query: "helper",
      listings: exactCaseFolder,
      skipped: [],
    },
    selectedIds: [previousListings[0].id],
  });
  assert.equal(matched.comparable, true);
  assert.equal(matched.items[0].status, "name-changed-on-recovery");
  assert.equal(matched.items[0].repo, "github.com/example-org/sample-skills");
  assert.equal(matched.items[0].path, "skills/Helper");
});

test("renders hostile names and sites as escaped plain text without mutating inputs", () => {
  const previousListings = merge([
    {
      source: "site-a",
      name: 'old <script>alert("x")</script>',
      listingUrl: "https://site-a.example/old",
      repo: "github.com/example-org/sample-skills",
      path: "skills/safe",
    },
  ]);
  const currentListings = merge([
    {
      source: "site-a",
      name: 'old <script>alert("x")</script>',
      listingUrl: "https://site-a.example/old",
      repo: "github.com/example-org/sample-skills",
      path: "skills/safe",
    },
    {
      source: "site-b & co",
      name: "<b>alpha</b>",
      listingUrl: "https://site-b.example/new",
      repo: "github.com/example-org/sample-skills",
      path: "skills/safe",
    },
  ]);

  const selectedIds = [previousListings[0].id, previousListings[0].id];
  const snapshotBefore = JSON.stringify({
    previousListings,
    currentListings,
    selectedIds,
  });

  const view = recoveredSourceNameChangeView({
    previous: {
      query: "safe",
      listings: previousListings,
      skipped: [{ source: "site-b & co", reason: "sign-in-needed" }],
    },
    current: {
      query: "safe",
      listings: currentListings,
      skipped: [],
    },
    selectedIds,
  });

  assert.equal(
    JSON.stringify({ previousListings, currentListings, selectedIds }),
    snapshotBefore,
  );
  assert.equal(view.comparison.comparable, true);
  assert.equal(view.comparison.items.length, 1);

  const html = renderNodes([view.section]);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /<b>alpha<\/b>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&lt;b&gt;alpha&lt;\/b&gt;/);
  assert.match(html, /site-b &amp; co/);
});

test("renders CRLF in recovered names as a single space", () => {
  const previousListings = merge([
    {
      source: "site-a",
      name: "old\r\nhelper",
      listingUrl: "https://site-a.example/old",
      repo: "github.com/example-org/sample-skills",
      path: "skills/safe",
    },
  ]);
  const currentListings = merge([
    {
      source: "site-a",
      name: "old\r\nhelper",
      listingUrl: "https://site-a.example/old",
      repo: "github.com/example-org/sample-skills",
      path: "skills/safe",
    },
    {
      source: "site-b",
      name: "alpha\r\nhelper",
      listingUrl: "https://site-b.example/new",
      repo: "github.com/example-org/sample-skills",
      path: "skills/safe",
    },
  ]);
  const input = {
    previous: {
      query: "safe",
      listings: previousListings,
      skipped: [{ source: "site-b", reason: "timeout" }],
    },
    current: { query: "safe", listings: currentListings, skipped: [] },
    selectedIds: [previousListings[0].id],
  };

  const view = recoveredSourceNameChangeView(input);
  const html = renderNodes([view.section]);
  const text = renderRecoveredSourceNameChangeText(input);

  assert.match(html, /old helper/);
  assert.match(html, /alpha helper/);
  assert.doesNotMatch(html, /[\r\n]/);
  assert.match(text, /old helper/);
  assert.match(text, /alpha helper/);
  assert.doesNotMatch(text, /\r/);
});
