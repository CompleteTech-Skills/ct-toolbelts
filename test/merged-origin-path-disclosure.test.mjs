import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  mergedOriginPathDisclosure,
  renderMergedOriginPathDisclosureText,
} from "../packages/picker/src/merged-origin-path-disclosure.ts";

function listing(source, overrides = {}) {
  return {
    source,
    name: "shared-skill",
    listingUrl: `https://${source}.example/catalog/shared-skill`,
    ...overrides,
  };
}

function renderHtml(results) {
  return renderNodes([mergedOriginPathDisclosure(results)]);
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

test("shows three sites describing one skill once with original repo, folder, and all sources", () => {
  const input = [
    listing("alpha", { repo: "github.com/Owner/Repo", path: "skills/shared" }),
    listing("beta", { repo: "github.com/owner/repo", path: "skills/shared" }),
    listing("gamma", { repo: "github.com/OWNER/REPO", path: "skills/shared" }),
  ];
  const merged = mergeListings(input);
  assert.equal(merged.length, 1);

  const html = renderHtml(merged);
  const text = renderMergedOriginPathDisclosureText(merged);

  assert.equal(countOccurrences(html, "Repository: github.com/owner/repo"), 1);
  assert.match(html, new RegExp(`data-result-id="${merged[0].id}"`));
  assert.match(html, /Folder: skills\/shared/);
  assert.match(html, /Found on: alpha, beta, gamma/);
  assert.doesNotMatch(html, /https:\/\/alpha\.example/);
  assert.doesNotMatch(html, /https:\/\/beta\.example/);
  assert.doesNotMatch(html, /https:\/\/gamma\.example/);

  assert.equal(countOccurrences(text, "Repository: github.com/owner/repo"), 1);
  assert.match(
    text,
    new RegExp(
      `shared-skill \\(id: ${merged[0].id}\\) \\| Folder: skills/shared \\| Found on: alpha, beta, gamma`,
    ),
  );
  assert.doesNotMatch(text, /https:\/\//);
});

test("shows common repository once for two sibling folders with the same skill name", () => {
  const input = [
    listing("site-a", {
      repo: "github.com/example/skills",
      path: "team-a/shared-skill",
    }),
    listing("site-b", {
      repo: "github.com/EXAMPLE/skills",
      path: "team-b/shared-skill",
    }),
    listing("site-c", {
      repo: "github.com/example/skills",
      path: "team-a/shared-skill",
    }),
  ];
  const merged = mergeListings(input);
  assert.equal(merged.length, 2);

  const html = renderHtml(merged);
  const text = renderMergedOriginPathDisclosureText(merged);

  assert.equal(
    countOccurrences(html, "Repository: github.com/example/skills"),
    1,
  );
  assert.equal(
    countOccurrences(text, "Repository: github.com/example/skills"),
    1,
  );

  for (const item of merged) {
    assert.match(html, new RegExp(`data-result-id="${item.id}"`));
    assert.match(text, new RegExp(`id: ${item.id}`));
  }
  assert.notEqual(merged[0].id, merged[1].id);
  assert.match(
    text,
    /Folder: team-a\/shared-skill \| Found on: site-a, site-c/,
  );
  assert.match(text, /Folder: team-b\/shared-skill \| Found on: site-b/);
});

test("displays a repository root folder explicitly", () => {
  const merged = mergeListings([
    listing("root-index", {
      repo: "github.com/example/root-skill",
      path: ".",
    }),
  ]);

  const html = renderHtml(merged);
  const text = renderMergedOriginPathDisclosureText(merged);

  assert.match(html, /Repository: github\.com\/example\/root-skill/);
  assert.match(html, /Folder: \. \(repository root\)/);
  assert.match(html, /Found on: root-index/);

  assert.match(text, /Repository: github\.com\/example\/root-skill/);
  assert.match(text, /Folder: \. \(repository root\)/);
  assert.match(text, /Found on: root-index/);
});

test("labels content-only matches as unresolved and never uses a listing URL or repo-less path as the folder", () => {
  const repoLessPair = mergeListings([
    listing("catalog-a", { contentHash: "hash-only" }),
    listing("catalog-b", { contentHash: "hash-only" }),
  ]);
  assert.equal(repoLessPair.length, 1);

  const pairHtml = renderHtml(repoLessPair);
  const pairText = renderMergedOriginPathDisclosureText(repoLessPair);

  assert.match(pairHtml, /Unresolved origins/);
  assert.match(pairHtml, /Origin unresolved: Original repository unknown/);
  assert.match(pairHtml, /Found on: catalog-a, catalog-b/);
  assert.doesNotMatch(pairHtml, /catalog-a\.example/);
  assert.doesNotMatch(pairHtml, /catalog-b\.example/);
  assert.match(pairText, /Origin unresolved: Original repository unknown/);
  assert.match(pairText, /Found on: catalog-a, catalog-b/);
  assert.doesNotMatch(pairText, /https:\/\//);

  const repoWithoutFolder = mergeListings([
    listing("known-repo", {
      repo: "github.com/example/content-repo",
      contentHash: "shared-hash",
    }),
    listing("hidden-repo", {
      path: "fake/listing/folder",
      contentHash: "shared-hash",
    }),
  ]);
  assert.equal(repoWithoutFolder.length, 1);

  const folderHtml = renderHtml(repoWithoutFolder);
  const folderText = renderMergedOriginPathDisclosureText(repoWithoutFolder);

  assert.match(folderHtml, /Repository: github\.com\/example\/content-repo/);
  assert.match(folderHtml, /Origin unresolved: Original folder unknown/);
  assert.doesNotMatch(folderHtml, /fake\/listing\/folder/);
  assert.doesNotMatch(folderHtml, /hidden-repo\.example/);
  assert.match(folderText, /Repository: github\.com\/example\/content-repo/);
  assert.match(folderText, /Origin unresolved: Original folder unknown/);
  assert.doesNotMatch(folderText, /fake\/listing\/folder/);
  assert.doesNotMatch(folderText, /https:\/\//);
});

test("clearly labels a source whose repository is unknown without presenting its listing URL as a folder", () => {
  const merged = mergeListings([
    listing("unknown-catalog", {
      listingUrl: "https://unknown-catalog.example/skills/path/to/shared-skill",
    }),
  ]);

  const html = renderHtml(merged);
  const text = renderMergedOriginPathDisclosureText(merged);

  assert.match(html, /data-origin-status="unresolved"/);
  assert.match(html, /Origin unresolved: Original repository unknown/);
  assert.match(html, /Found on: unknown-catalog/);
  assert.doesNotMatch(html, /unknown-catalog\.example/);
  assert.doesNotMatch(html, /skills\/path\/to\/shared-skill/);

  assert.match(text, /Origin unresolved: Original repository unknown/);
  assert.match(text, /Found on: unknown-catalog/);
  assert.doesNotMatch(text, /unknown-catalog\.example/);
  assert.doesNotMatch(text, /skills\/path\/to\/shared-skill/);
});

test("labels an unresolved branch path without inventing a folder", () => {
  const merged = mergeListings([
    listing("branch-site", {
      repo: "github.com/example/skills",
      refAndPath: "feature/new/shared-skill",
    }),
  ]);

  const html = renderHtml(merged);
  const text = renderMergedOriginPathDisclosureText(merged);

  assert.match(html, /Repository: github\.com\/example\/skills/);
  assert.match(
    html,
    /Origin unresolved: Original folder unresolved from branch path/,
  );
  assert.match(html, /Found on: branch-site/);
  assert.doesNotMatch(html, /Folder:/);

  assert.match(text, /Repository: github\.com\/example\/skills/);
  assert.match(
    text,
    /Origin unresolved: Original folder unresolved from branch path/,
  );
  assert.doesNotMatch(text, /Folder:/);
});

test("keeps plain-text output free of HTML and preserves associations under input reordering", () => {
  const baseInput = [
    listing("alpha", {
      name: "tool<one>\nline",
      repo: "github.com/example/skills",
      path: "first/tool-one",
    }),
    listing("beta", {
      name: "tool<one>\nline",
      repo: "github.com/EXAMPLE/skills",
      path: "first/tool-one",
    }),
    listing("gamma", {
      name: "tool<one>\nline",
      repo: "github.com/example/skills",
      path: "second/tool-one",
    }),
    listing("delta", {
      name: "mystery-skill",
      contentHash: "only-hash",
    }),
    listing("epsilon", {
      name: "mystery-skill",
      contentHash: "only-hash",
    }),
  ];

  const baselineMerged = mergeListings(baseInput);
  const snapshotBefore = structuredClone(baselineMerged);
  const baselineHtml = renderHtml(baselineMerged);
  const baselineText = renderMergedOriginPathDisclosureText(baselineMerged);

  assert.deepEqual(baselineMerged, snapshotBefore);
  assert.doesNotMatch(baselineText, /<\/?(section|h3|h4|ul|li|strong|p)\b/i);
  assert.match(baselineHtml, /tool&lt;one&gt; line/);
  assert.match(baselineText, /tool<one> line/);
  assert.equal(
    countOccurrences(baselineText, "Repository: github.com/example/skills"),
    1,
  );

  const reversed = [...baseInput].reverse();
  const rotated = [...baseInput.slice(2), ...baseInput.slice(0, 2)];

  for (const variant of [reversed, rotated]) {
    const mergedVariant = mergeListings(variant);
    assert.deepEqual(mergedVariant, baselineMerged);
    assert.equal(renderHtml(mergedVariant), baselineHtml);
    assert.equal(
      renderMergedOriginPathDisclosureText(mergedVariant),
      baselineText,
    );
  }
});

test("renders an empty state cleanly when there are no merged results", () => {
  const html = renderHtml([]);
  const text = renderMergedOriginPathDisclosureText([]);

  assert.match(html, /No merged skill results\./);
  assert.equal(
    text,
    "Original repository and folder\nNo merged skill results.",
  );
});
