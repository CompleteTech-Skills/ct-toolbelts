import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { noticeComparisonAvailability } from "../packages/picker/src/notice-comparison-availability.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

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

function renderView(notices) {
  const section = noticeComparisonAvailability(notices);
  const view = {
    title: "Update notices",
    body: section === null ? [] : [section],
    announcement: null,
  };
  return {
    section,
    page: renderPage(view),
    update: renderUpdate(view),
  };
}

function assertNoHashLinks(html, nodes) {
  assert.doesNotMatch(html, /href=["']#/i);
  const links = nodes.filter((node) => node.tag === "a");
  for (const link of links) {
    assert.equal(typeof link.attrs.href, "string");
    assert.ok(
      link.attrs.href.startsWith("https://"),
      `unexpected href: ${link.attrs.href}`,
    );
  }
}

test("renders mixed comparison availability and keeps detail evidence", () => {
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
  const { section, page, update } = renderView([linked, fields, evidence]);
  assert.ok(section !== null);
  const nodes = flatten(section);

  assert.equal(section.tag, "section");
  assert.ok(page.includes(`<main id="main">${update.main}</main>`));
  assert.equal(update.title, "Update notices");
  assert.equal(update.announcement, null);

  assertNoHashLinks(page, nodes);
  assertNoHashLinks(update.main, nodes);

  for (const html of [page, update.main]) {
    assert.ok(html.includes("Update comparison availability"));
    assert.ok(html.includes("Repository comparison links: 1"));
    assert.ok(html.includes("Tool changes with field details: 1"));
    assert.ok(html.includes("Version evidence only: 1"));
    assert.ok(html.includes('id="repository-comparisons"'));
    assert.ok(html.includes('id="tool-field-changes"'));
    assert.ok(html.includes('id="version-evidence-only"'));
    assert.ok(html.includes('id="notice-list"'));
    assert.ok(html.includes('id="notice-0"'));
    assert.ok(html.includes('id="notice-1"'));
    assert.ok(html.includes('id="notice-2"'));
    assert.ok(
      html.includes(
        `<a href="${linked.changesUrl}" rel="noopener noreferrer" target="_blank">Compare versions</a>`,
      ),
    );
    assert.ok(html.includes("tool: check on server build-server"));
    assert.ok(html.includes("tool: audit on server security-server"));
    assert.ok(html.includes("Changed fields: description, inputSchema."));
    assert.ok(html.includes(`<code>${linked.previousVersion}</code>`));
    assert.ok(html.includes(`<code>${linked.currentVersion}</code>`));
    assert.ok(html.includes(`<code>${fields.previousVersion}</code>`));
    assert.ok(html.includes(`<code>${fields.currentVersion}</code>`));
    assert.ok(html.includes(`<code>${evidence.previousVersion}</code>`));
    assert.ok(html.includes(`<code>${evidence.currentVersion}</code>`));
    assert.ok(!html.includes("Return to all notices"));
  }
});

test("repeated names stay distinct across repositories and tool servers", () => {
  const firstSkill = skill("same", "a".repeat(40), "b".repeat(40), "acme/one");
  const secondSkill = skill("same", "c".repeat(40), "d".repeat(40), "acme/two");
  const firstTool = tool(
    "inspect",
    "alpha-server",
    "1".repeat(64),
    "2".repeat(64),
    ["description"],
  );
  const secondTool = tool(
    "inspect",
    "beta-server",
    "3".repeat(64),
    "4".repeat(64),
    ["inputSchema"],
  );
  const { section, page, update } = renderView([
    firstSkill,
    secondSkill,
    firstTool,
    secondTool,
  ]);
  assert.ok(section !== null);
  const nodes = flatten(section);
  const ids = nodes
    .map((node) => node.attrs.id)
    .filter((id) => /^notice-\d+$/.test(id));

  assert.deepEqual(ids, ["notice-0", "notice-1", "notice-2", "notice-3"]);
  assertNoHashLinks(page, nodes);
  assertNoHashLinks(update.main, nodes);

  for (const html of [page, update.main]) {
    assert.ok(html.includes(`href="${firstSkill.changesUrl}"`));
    assert.ok(html.includes(`href="${secondSkill.changesUrl}"`));
    assert.ok(html.includes("tool: inspect on server alpha-server"));
    assert.ok(html.includes("tool: inspect on server beta-server"));
    assert.ok(html.includes(`<code>${firstTool.previousVersion}</code>`));
    assert.ok(html.includes(`<code>${firstTool.currentVersion}</code>`));
    assert.ok(html.includes(`<code>${secondTool.previousVersion}</code>`));
    assert.ok(html.includes(`<code>${secondTool.currentVersion}</code>`));
    assert.ok(html.includes("Changed fields: description."));
    assert.ok(html.includes("Changed fields: inputSchema."));
  }
});

test("renders empty categories when notices have no comparison links", () => {
  const notice = tool("check", "server", "1".repeat(64), "2".repeat(64));
  const { section, page, update } = renderView([notice]);
  assert.ok(section !== null);
  const nodes = flatten(section);

  assertNoHashLinks(page, nodes);
  assertNoHashLinks(update.main, nodes);
  assert.equal(nodes.filter((node) => node.tag === "a").length, 0);

  for (const html of [page, update.main]) {
    assert.ok(html.includes("Repository comparison links: 0"));
    assert.ok(html.includes("Tool changes with field details: 0"));
    assert.ok(html.includes("Version evidence only: 1"));
    assert.ok(html.includes("No notices in this category."));
    assert.ok(html.includes(`<code>${notice.previousVersion}</code>`));
    assert.ok(html.includes(`<code>${notice.currentVersion}</code>`));
    assert.ok(!html.includes("<a "));
  }
});

test("rebuilding after refresh drops a selected notice that disappeared", () => {
  const departed = skill("gone", "a".repeat(40), "b".repeat(40));
  const current = skill("still-here", "c".repeat(40), "d".repeat(40));
  const { section, page, update } = renderView([current]);
  assert.ok(section !== null);
  const nodes = flatten(section);

  assertNoHashLinks(page, nodes);
  assertNoHashLinks(update.main, nodes);

  for (const html of [page, update.main]) {
    assert.ok(!html.includes('id="notice-1"'));
    assert.ok(!html.includes(departed.changesUrl));
    assert.ok(html.includes(`href="${current.changesUrl}"`));
    assert.ok(html.includes("skill: still-here"));
  }
});

test("returns no summary for empty or missing notices and renders cleanly", () => {
  assert.equal(noticeComparisonAvailability([]), null);
  assert.equal(noticeComparisonAvailability(null), null);
  assert.equal(noticeComparisonAvailability(undefined), null);

  for (const input of [[], null, undefined]) {
    const { section, page, update } = renderView(input);
    assert.equal(section, null);
    assert.equal(update.main, "");
    assert.ok(page.includes(`<main id="main"></main>`));
    assert.doesNotMatch(page, /href=["']#/i);
  }
});
