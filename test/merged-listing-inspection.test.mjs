import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { listingOriginSourceKey } from "../packages/core/src/listing-origin-to-source-lookup.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  MERGED_LISTING_BACK_TO_LIST_ACTION,
  MERGED_LISTING_EXPAND_ACTION,
  MERGED_LISTING_INSPECT_SOURCE_ACTION,
  MERGED_LISTING_RETURN_ACTION,
  createMergedListingInspection,
  inspectMergedListing,
  mergedListingInspectionView,
  renderMergedListingInspectionText,
  resolveReturnTargetFromSource,
} from "../packages/picker/src/merged-listing-inspection.ts";

function listing(source, overrides = {}) {
  return {
    source,
    name: "shared-skill",
    listingUrl: `https://${source}.example/catalog/shared-skill`,
    ...overrides,
  };
}

function renderPickerView(view) {
  return renderNodes(view.body);
}

test("expands one merged result with three sources for one folder and identifies where the folder came from", () => {
  const input = [
    listing("alpha", { repo: "github.com/Owner/Repo", path: "skills/shared" }),
    listing("beta", { repo: "github.com/owner/repo", path: "skills/shared" }),
    listing("gamma", { repo: "github.com/OWNER/REPO", path: "skills/shared" }),
  ];
  const merged = mergeListings(input);
  assert.equal(merged.length, 1);

  const inspection = inspectMergedListing(merged[0], merged);
  assert.equal(inspection.resultId, merged[0].id);
  assert.deepEqual(inspection.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(inspection.folderOriginSites, ["alpha", "beta", "gamma"]);
  assert.equal(inspection.sources.length, 3);
  assert.equal(inspection.entries.length, 3);
  for (const entry of inspection.entries) {
    assert.equal(entry.basis, "explicit-origin");
    assert.equal(entry.identifiesOriginalFolder, true);
    assert.equal(entry.statedRepo, "github.com/owner/repo");
    assert.equal(entry.statedFolder, "skills/shared");
  }

  const text = renderMergedListingInspectionText(inspection);
  assert.match(
    text,
    /Original folder: skills\/shared in github\.com\/owner\/repo/,
  );
  assert.match(text, /identified by: alpha, beta, gamma/);
  assert.match(text, /Original repository and folder/);
  assert.match(text, /Source: alpha/);
  assert.match(text, /Source: beta/);
  assert.match(text, /Source: gamma/);
  assert.doesNotMatch(text, /<\/?[a-z]/i);

  const html = renderNodes([mergedListingInspectionView(inspection)]);
  assert.match(html, /data-inspected-result-id="/);
  assert.match(html, /data-origin-status="resolved"/);
  assert.match(html, /Repository: github\.com\/owner\/repo/);
  assert.match(html, /Folder: skills\/shared/);
  assert.match(html, /Found on: alpha, beta, gamma/);
  assert.doesNotMatch(html, /<a\b/i);
  assert.doesNotMatch(html, /\bhref=/i);
});

test("keeps identical names in distinct folders separate when expanding and returning from a source row", () => {
  const input = [
    listing("site-a", {
      repo: "github.com/example/skills",
      path: "team-a/shared-skill",
    }),
    listing("site-b", {
      repo: "github.com/example/skills",
      path: "team-b/shared-skill",
    }),
    listing("site-c", {
      repo: "github.com/EXAMPLE/skills",
      path: "team-a/shared-skill",
    }),
  ];
  const merged = mergeListings(input);
  assert.equal(merged.length, 2);

  const teamA = merged.find(
    (item) => item.origin?.path === "team-a/shared-skill",
  );
  const teamB = merged.find(
    (item) => item.origin?.path === "team-b/shared-skill",
  );
  assert.ok(teamA && teamB);
  assert.notEqual(teamA.id, teamB.id);

  const controller = createMergedListingInspection(merged);
  const detailView = controller.handle({
    action: [MERGED_LISTING_EXPAND_ACTION],
    resultId: [teamA.id],
  });
  const detailHtml = renderPickerView(detailView);
  assert.match(detailHtml, /team-a\/shared-skill/);
  assert.doesNotMatch(detailHtml, /team-b\/shared-skill/);
  assert.equal(controller.state().mode, "detail");
  assert.equal(controller.state().expandedResultId, teamA.id);

  const siteCKey = listingOriginSourceKey("site-c", input[2].listingUrl);
  const sourceView = controller.handle({
    action: [MERGED_LISTING_INSPECT_SOURCE_ACTION],
    resultId: [teamA.id],
    sourceKey: [siteCKey],
  });
  assert.equal(controller.state().mode, "source");
  assert.equal(controller.state().activeSourceKey, siteCKey);
  assert.match(renderPickerView(sourceView), /Source row: site-c/);

  const returnedView = controller.handle({
    action: [MERGED_LISTING_RETURN_ACTION],
    sourceKey: [siteCKey],
  });
  assert.equal(controller.state().mode, "list");
  assert.equal(controller.state().focusedResultId, teamA.id);
  assert.equal(controller.state().lastOutcome, "returned-to-result");
  assert.match(
    renderPickerView(returnedView),
    new RegExp(`data-result-id="${teamA.id}" data-focused-result="true"`),
  );
});

test("handles content-only evidence without treating listing URLs or repo-less paths as the original folder", () => {
  const repoLessPair = mergeListings([
    listing("catalog-a", {
      contentHash: "hash-only",
      path: "fake/catalog/folder",
    }),
    listing("catalog-b", {
      contentHash: "hash-only",
      listingUrl: "https://catalog-b.example/skills/fake/path",
    }),
  ]);
  assert.equal(repoLessPair.length, 1);

  const pairInspection = inspectMergedListing(repoLessPair[0], repoLessPair);
  assert.equal(pairInspection.origin.status, "unresolved");
  assert.equal(pairInspection.origin.reason, "no-original-repository");
  assert.deepEqual(pairInspection.folderOriginSites, []);
  for (const entry of pairInspection.entries) {
    assert.equal(entry.identifiesOriginalFolder, false);
    assert.equal(entry.statedRepo, null);
    assert.equal(entry.statedFolder, null);
    assert.equal(entry.basis, "unassociated");
  }
  const pairText = renderMergedListingInspectionText(pairInspection);
  assert.match(
    pairText,
    /Original folder: unresolved \(original repository unknown\)/,
  );
  assert.match(pairText, /Origin unresolved: Original repository unknown/);
  assert.doesNotMatch(pairText, /fake\/catalog\/folder/);

  const mixed = mergeListings([
    listing("origin-site", {
      repo: "github.com/example/content-repo",
      path: "skills/real-folder",
      contentHash: "shared-hash",
    }),
    listing("mirror-site", {
      contentHash: "shared-hash",
      path: "fake/mirror/folder",
    }),
  ]);
  assert.equal(mixed.length, 1);

  const mixedInspection = inspectMergedListing(mixed[0], mixed);
  assert.equal(mixedInspection.origin.status, "resolved");
  assert.deepEqual(mixedInspection.folderOriginSites, ["origin-site"]);
  const originEntry = mixedInspection.entries.find(
    (entry) => entry.source === "origin-site",
  );
  const mirrorEntry = mixedInspection.entries.find(
    (entry) => entry.source === "mirror-site",
  );
  assert.ok(originEntry && mirrorEntry);
  assert.equal(originEntry.basis, "explicit-origin");
  assert.equal(originEntry.identifiesOriginalFolder, true);
  assert.equal(mirrorEntry.basis, "content-match");
  assert.equal(mirrorEntry.identifiesOriginalFolder, false);
  assert.equal(mirrorEntry.statedFolder, null);

  const mixedText = renderMergedListingInspectionText(mixedInspection);
  assert.match(mixedText, /identified by: origin-site/);
  assert.match(mixedText, /Matched by content hash only/);
  assert.doesNotMatch(mixedText, /fake\/mirror\/folder/);
});

test("returns from a source row to the exact owning result after a refreshed set splits one ambiguous group into two", () => {
  const initialListings = [
    listing("site-one", {
      repo: "github.com/example/skills",
      contentHash: "shared-hash",
    }),
    listing("site-two", {
      repo: "github.com/example/skills",
      contentHash: "shared-hash",
    }),
  ];
  const initialMerged = mergeListings(initialListings);
  assert.equal(initialMerged.length, 1);

  const siteTwoKey = listingOriginSourceKey(
    "site-two",
    initialListings[1].listingUrl,
  );
  const controller = createMergedListingInspection(initialMerged);
  controller.expand(initialMerged[0].id);
  controller.focusSource(initialMerged[0].id, siteTwoKey);
  assert.equal(controller.state().mode, "source");

  // Refresh reveals that the two listings actually belong to two distinct folders.
  const refreshedMerged = mergeListings([
    listing("site-one", {
      repo: "github.com/example/skills",
      path: "folder-one/shared-skill",
      contentHash: "shared-hash",
    }),
    listing("site-two", {
      repo: "github.com/example/skills",
      path: "folder-two/shared-skill",
      contentHash: "shared-hash",
    }),
  ]);
  assert.equal(refreshedMerged.length, 2);

  const expectedOwner = refreshedMerged.find(
    (item) => item.origin?.path === "folder-two/shared-skill",
  );
  assert.ok(expectedOwner);

  controller.refresh(refreshedMerged);
  const returned = controller.returnFromSource(siteTwoKey);
  assert.equal(controller.state().mode, "list");
  assert.equal(controller.state().focusedResultId, expectedOwner.id);
  assert.equal(controller.state().lastOutcome, "returned-to-result");
  assert.match(
    renderPickerView(returned),
    new RegExp(
      `data-result-id="${expectedOwner.id}" data-focused-result="true"`,
    ),
  );
});

test("returns to the list without selecting a namesake when a listing is withdrawn between views", () => {
  const original = [
    listing("alpha", {
      repo: "github.com/example/skills",
      path: "folder-a/shared-skill",
    }),
    listing("beta", {
      repo: "github.com/example/skills",
      path: "folder-b/shared-skill",
    }),
  ];
  const mergedBefore = mergeListings(original);
  const alphaGroup = mergedBefore.find(
    (item) => item.origin?.path === "folder-a/shared-skill",
  );
  assert.ok(alphaGroup);

  const alphaKey = listingOriginSourceKey("alpha", original[0].listingUrl);
  const controller = createMergedListingInspection(mergedBefore);
  controller.expand(alphaGroup.id);
  controller.focusSource(alphaGroup.id, alphaKey);

  // Alpha is withdrawn; only the namesake in folder-b remains.
  const mergedAfter = mergeListings([original[1]]);
  assert.equal(mergedAfter.length, 1);

  const refreshedView = controller.refresh(mergedAfter);
  assert.equal(controller.state().mode, "list");
  assert.equal(controller.state().expandedResultId, null);
  assert.equal(controller.state().focusedResultId, null);
  assert.match(refreshedView.announcement ?? "", /withdrawn/i);
  assert.doesNotMatch(
    renderPickerView(refreshedView),
    /data-focused-result="true"/,
  );

  const resolution = resolveReturnTargetFromSource(mergedAfter, alphaKey);
  assert.equal(resolution.status, "list");
  assert.equal(resolution.resultId, null);
  assert.equal(resolution.reason, "withdrawn");
});

test("returns to the list without selecting a namesake when one source key is claimed by multiple results", () => {
  const sharedListing = listing("dup-site", {
    repo: "github.com/example/skills",
    path: "one/shared-skill",
  });
  const otherListing = listing("dup-site", {
    repo: "github.com/example/skills",
    path: "two/shared-skill",
  });
  const [groupOne] = mergeListings([sharedListing]);
  const [groupTwoBase] = mergeListings([otherListing]);
  const duplicateClaim = [
    groupOne,
    {
      ...groupTwoBase,
      listings: [...groupTwoBase.listings, sharedListing],
    },
  ];

  const key = listingOriginSourceKey(
    sharedListing.source,
    sharedListing.listingUrl,
  );
  const resolution = resolveReturnTargetFromSource(duplicateClaim, key);
  assert.equal(resolution.status, "list");
  assert.equal(resolution.resultId, null);
  assert.equal(resolution.reason, "ambiguous-source");
  assert.equal(resolution.candidateCount, 2);

  const controller = createMergedListingInspection(duplicateClaim);
  controller.returnFromSource(key);
  assert.equal(controller.state().mode, "list");
  assert.equal(controller.state().focusedResultId, null);
  assert.equal(controller.state().lastOutcome, "returned-to-list");
});

test("renders supplied labels as plain text with HTML escaping and no clickable links", () => {
  const evilName = 'skill<script>alert("x")</script>\nline';
  const evilSource = "site<b>one</b>\ttwo";
  const evilUrl = 'https://evil.example/a?x="1"&y=<b>';
  const merged = mergeListings([
    {
      source: evilSource,
      name: evilName,
      listingUrl: evilUrl,
      repo: "github.com/example/skills",
      path: "safe/dir",
    },
  ]);

  const inspection = inspectMergedListing(merged[0], merged);
  const html = renderNodes([mergedListingInspectionView(inspection)]);
  const text = renderMergedListingInspectionText(inspection);

  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /<b>one<\/b>/i);
  assert.doesNotMatch(html, /<a\b/i);
  assert.doesNotMatch(html, /\bhref=/i);
  assert.match(
    html,
    /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; line/,
  );
  assert.match(html, /site&lt;b&gt;one&lt;\/b&gt; two/);

  assert.doesNotMatch(text, /<\/?(section|h2|h3|h4|ul|li|strong|code|p)\b/i);
  assert.match(text, /skill<script>alert\("x"\)<\/script> line/);
  assert.match(text, /site<b>one<\/b> two/);
});

test("refuses unknown result, unknown source, and missing parameters without side effects", () => {
  const input = [
    listing("alpha", { repo: "github.com/example/skills", path: "one/skill" }),
  ];
  const merged = mergeListings(input);
  const controller = createMergedListingInspection(merged);

  controller.expand(merged[0].id);
  const validExpandedId = controller.state().expandedResultId;
  const validFocusedId = controller.state().focusedResultId;

  controller.handle({
    action: [MERGED_LISTING_EXPAND_ACTION],
    resultId: ["does-not-exist"],
  });
  assert.equal(controller.state().lastOutcome, "refused-unknown-result");
  assert.equal(controller.state().expandedResultId, validExpandedId);
  assert.equal(controller.state().focusedResultId, validFocusedId);

  controller.handle({
    action: [MERGED_LISTING_INSPECT_SOURCE_ACTION],
    resultId: [merged[0].id],
    sourceKey: [listingOriginSourceKey("ghost", "https://ghost.example/x")],
  });
  assert.equal(controller.state().lastOutcome, "refused-unknown-source");
  assert.equal(controller.state().expandedResultId, validExpandedId);
  assert.equal(controller.state().mode, "detail");

  controller.handle({
    action: [MERGED_LISTING_RETURN_ACTION],
  });
  assert.equal(controller.state().lastOutcome, "refused-unknown-source");
  assert.equal(controller.state().expandedResultId, validExpandedId);

  controller.handle({ action: [MERGED_LISTING_BACK_TO_LIST_ACTION] });
  assert.equal(controller.state().mode, "list");
  assert.equal(controller.state().expandedResultId, null);
});

test("does not mutate input merged results or listings", () => {
  const input = [
    listing("alpha", { repo: "github.com/example/skills", path: "one/skill" }),
    listing("beta", { contentHash: "abc" }),
  ];
  const merged = mergeListings(input);
  const snapshot = structuredClone(merged);

  inspectMergedListing(merged[0], merged);
  const controller = createMergedListingInspection(merged);
  controller.expand(merged[0].id);
  controller.refresh(merged);

  assert.deepEqual(merged, snapshot);
});
