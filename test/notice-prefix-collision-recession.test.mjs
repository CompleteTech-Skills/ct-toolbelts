import assert from "node:assert/strict";
import test from "node:test";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { formatUpdateNoticeBatch } from "../packages/core/src/notice-batch-labels.ts";

const warning = Object.freeze({
  outcome: "soft-warning",
  reason: "The approved item changed.",
  requiresHumanApproval: false,
});

function expectedSkill(item, previousLabel, currentLabel) {
  const { name, repository, previousCommit, currentCommit } = item;
  const changesUrl = `https://${repository}/compare/${previousCommit}...${currentCommit}`;
  return {
    kind: "skill",
    name,
    server: null,
    previousVersion: previousCommit,
    currentVersion: currentCommit,
    previousLabel,
    currentLabel,
    changesUrl,
    changedFields: [],
    text: `${name} changed from ${previousLabel} to ${currentLabel}. Changes: ${changesUrl}`,
  };
}

function expectedTool(item, previousLabel, currentLabel) {
  const {
    name,
    server,
    previousFingerprint,
    currentFingerprint,
    changedFields,
  } = item;
  return {
    kind: "tool",
    name,
    server,
    previousVersion: previousFingerprint,
    currentVersion: currentFingerprint,
    previousLabel,
    currentLabel,
    changesUrl: null,
    changedFields,
    text: `${name} on server ${server} changed from ${previousLabel} to ${currentLabel}. Changed fields: ${changedFields.join(", ")}.`,
  };
}

test("skill and tool labels shorten independently when conflicts leave and expand again in reverse order", () => {
  const prefix = "a1b2c3d4e5f6";
  const site = {
    kind: "skill",
    name: "site-check",
    repository: "github.com/example-org/site-skills",
    previousCommit: prefix.padEnd(40, "1"),
    currentCommit: "a".repeat(40),
  };
  const docs = {
    kind: "skill",
    name: "docs-check",
    repository: "github.com/example-org/docs-skills",
    previousCommit: "b".repeat(40),
    currentCommit: prefix.padEnd(40, "2"),
  };
  const siteTool = {
    kind: "tool",
    name: "check_links",
    server: "site-tools",
    previousFingerprint: `sha256:${"c".repeat(64)}`,
    currentFingerprint: `sha256:${prefix.padEnd(64, "3")}`,
    changedFields: ["description", "inputSchema"],
  };
  const docsTool = {
    kind: "tool",
    name: "check_links",
    server: "docs-tools",
    previousFingerprint: `sha256:${prefix.padEnd(64, "4")}`,
    currentFingerprint: `sha256:${"d".repeat(64)}`,
    changedFields: ["annotations"],
  };

  const [siteNotice, docsNotice, siteLinks, docsLinks] = [
    site,
    docs,
    siteTool,
    docsTool,
  ].map((item) => {
    const notice = createUpdateNotice(warning, item);
    assert.ok(notice);
    return notice;
  });

  const shortSite = expectedSkill(site, prefix, "a".repeat(12));
  const longSite = expectedSkill(site, site.previousCommit, "a".repeat(12));
  const longDocs = expectedSkill(docs, "b".repeat(12), docs.currentCommit);
  const shortLinks = expectedTool(
    siteTool,
    `sha256:${"c".repeat(12)}`,
    `sha256:${prefix}`,
  );
  const longLinks = expectedTool(
    siteTool,
    `sha256:${"c".repeat(12)}`,
    siteTool.currentFingerprint,
  );
  const longDocsLinks = expectedTool(
    docsTool,
    docsTool.previousFingerprint,
    `sha256:${"d".repeat(12)}`,
  );

  const initial = formatUpdateNoticeBatch([siteNotice, siteLinks]);
  assert.deepEqual(initial, [shortSite, shortLinks]);

  // A commit and a fingerprint can share their hex prefix without a conflict.
  assert.deepEqual(
    formatUpdateNoticeBatch([siteNotice, siteLinks, docsNotice]),
    [longSite, shortLinks, longDocs],
  );
  const expanded = formatUpdateNoticeBatch([
    siteNotice,
    siteLinks,
    docsNotice,
    docsLinks,
  ]);
  assert.deepEqual(expanded, [longSite, longLinks, longDocs, longDocsLinks]);

  assert.deepEqual(
    formatUpdateNoticeBatch([siteNotice, siteLinks, docsLinks]),
    [shortSite, longLinks, longDocsLinks],
  );
  assert.deepEqual(formatUpdateNoticeBatch([siteNotice, siteLinks]), [
    shortSite,
    shortLinks,
  ]);

  const restored = formatUpdateNoticeBatch([
    docsLinks,
    docsNotice,
    siteLinks,
    siteNotice,
  ]);
  assert.deepEqual(restored, [longDocsLinks, longDocs, longLinks, longSite]);
  assert.deepEqual(initial, [shortSite, shortLinks]);
  assert.deepEqual(expanded, [longSite, longLinks, longDocs, longDocsLinks]);
});
