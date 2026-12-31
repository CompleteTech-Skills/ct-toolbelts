import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { noticeComparisonAvailability } from "../packages/picker/src/notice-comparison-availability.ts";

const decision = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function skill(name, oldCommit, newCommit, repository = "acme/skills") {
  return createUpdateNotice(decision, {
    kind: "skill",
    name,
    repository,
    previousCommit: oldCommit,
    currentCommit: newCommit,
  });
}

function tool(name, server, oldHash, newHash, changedFields = []) {
  return createUpdateNotice(decision, {
    kind: "tool",
    name,
    server,
    previousFingerprint: `sha256:${oldHash}`,
    currentFingerprint: `sha256:${newHash}`,
    changedFields,
  });
}

function flatten(node, output = []) {
  if (typeof node === "string") return output;
  output.push(node);
  for (const child of node.children) flatten(child, output);
  return output;
}

test("summarizes mixed comparison availability and keeps detail evidence", () => {
  const linked = skill("review", "a".repeat(40), "b".repeat(40));
  const fields = tool("check", "build-server", "1".repeat(64), "2".repeat(64), [
    "description",
    "inputSchema",
  ]);
  const evidence = tool(
    "audit",
    "security-server",
    "3".repeat(64),
    "4".repeat(64),
  );
  const view = noticeComparisonAvailability([linked, fields, evidence]);
  const nodes = flatten(view);
  const links = nodes.filter((node) => node.tag === "a");
  const text = nodes
    .flatMap((node) => node.children)
    .filter((child) => typeof child === "string")
    .join(" ");

  assert.equal(view.tag, "section");
  assert.ok(
    links.some((link) => link.attrs.href === "#repository-comparisons"),
  );
  assert.ok(links.some((link) => link.attrs.href === "#tool-field-changes"));
  assert.ok(links.some((link) => link.attrs.href === "#version-evidence-only"));
  assert.ok(links.some((link) => link.attrs.href === linked.changesUrl));
  assert.ok(nodes.some((node) => node.attrs.id === "notice-list"));
  assert.ok(nodes.some((node) => node.attrs.id === "notice-0"));
  assert.ok(nodes.some((node) => node.attrs.id === "notice-1"));
  assert.ok(nodes.some((node) => node.attrs.id === "notice-2"));
  assert.ok(
    nodes.some((node) =>
      node.children.includes("tool: check on server build-server"),
    ),
  );
  assert.ok(nodes.some((node) => node.children.includes("Changed fields: ")));
  assert.ok(
    nodes.some((node) => node.children.includes(fields.previousVersion)),
  );
  assert.ok(
    nodes.some((node) => node.children.includes(evidence.currentVersion)),
  );
  assert.ok(text.includes("Return to all notices"));
});

test("duplicate names retain separate details and unique jump targets", () => {
  const first = skill("same", "a".repeat(40), "b".repeat(40), "acme/one");
  const second = skill("same", "c".repeat(40), "d".repeat(40), "acme/two");
  const nodes = flatten(noticeComparisonAvailability([first, second]));
  const ids = nodes
    .map((node) => node.attrs.id)
    .filter((id) => /^notice-\d+$/.test(id));

  assert.deepEqual(ids, ["notice-0", "notice-1"]);
  const comparisonLinks = nodes
    .filter((node) => node.tag === "a")
    .map((node) => node.attrs.href);
  assert.ok(comparisonLinks.includes(first.changesUrl));
  assert.ok(comparisonLinks.includes(second.changesUrl));
});

test("shows empty categories when notices have no comparison links", () => {
  const notice = tool("check", "server", "1".repeat(64), "2".repeat(64));
  const nodes = flatten(noticeComparisonAvailability([notice]));

  assert.ok(
    nodes.some((node) =>
      node.children.includes("No notices in this category."),
    ),
  );
  assert.ok(
    nodes.some((node) => node.children.includes(notice.previousVersion)),
  );
  assert.ok(
    nodes.some((node) => node.children.includes(notice.currentVersion)),
  );
  assert.equal(
    nodes.filter(
      (node) => node.tag === "a" && node.attrs.href === notice.changesUrl,
    ).length,
    0,
  );
});

test("rebuilding after refresh drops a selected notice that disappeared", () => {
  const departed = skill("gone", "a".repeat(40), "b".repeat(40));
  const current = skill("still-here", "c".repeat(40), "d".repeat(40));
  const nodes = flatten(noticeComparisonAvailability([current]));
  const ids = nodes.map((node) => node.attrs.id);
  const hrefs = nodes
    .filter((node) => node.tag === "a")
    .map((node) => node.attrs.href);

  assert.ok(!ids.includes("notice-1"));
  assert.ok(!hrefs.includes("#notice-1"));
  assert.ok(!hrefs.includes(departed.changesUrl));
  assert.ok(hrefs.includes(current.changesUrl));
});

test("returns no summary for an empty list", () => {
  assert.equal(noticeComparisonAvailability([]), null);
  assert.equal(noticeComparisonAvailability(undefined), null);
});
