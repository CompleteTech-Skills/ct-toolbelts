import test from "node:test";
import assert from "node:assert/strict";
import {
  buildNoticeFolderCopySelection,
  noticeFolderCopySelectionView,
} from "../packages/picker/src/notice-folder-copy-selection.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const softWarning = {
  outcome: "soft-warning",
  reason:
    "The approved item changed; updates remain covered with a soft warning.",
  requiresHumanApproval: false,
};

const allowed = {
  outcome: "allowed",
  reason: "The exact approved version matches.",
  requiresHumanApproval: false,
};

const commitA = `abcdef012345${"1".repeat(28)}`;
const commitB = `abcdef012345${"2".repeat(28)}`;
const commitC = `abcdef012345${"3".repeat(28)}`;
const fpOld = `sha256:0123456789ab${"a".repeat(52)}`;
const fpNew = `sha256:0123456789ab${"b".repeat(52)}`;

function makeFacts(itemId, currentVersion, approvedVersion) {
  return {
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time-plus-updates",
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:demo",
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId,
      approvedVersion,
    },
  };
}

function makeFixture() {
  const repo = "github.com/acme/skills";
  const folderOne = "skills/alpha/review";
  const folderTwo = "skills/beta/review";
  const server = "ops-mcp-server";
  const sharedName = "review";

  const skillOneId = JSON.stringify(["skill", repo, folderOne]);
  const skillTwoId = JSON.stringify(["skill", repo, folderTwo]);
  const toolId = JSON.stringify(["tool", server, sharedName]);

  const rows = [
    {
      id: skillOneId,
      kind: "skill",
      name: sharedName,
      version: commitB,
      decision: softWarning,
    },
    {
      id: skillTwoId,
      kind: "skill",
      name: sharedName,
      version: commitB,
      decision: softWarning,
    },
    {
      id: toolId,
      kind: "tool",
      name: sharedName,
      version: fpNew,
      decision: softWarning,
    },
  ];

  const binding = {
    operation: "load",
    evidence: [
      {
        identity: { kind: "skill", repo, path: folderOne },
        facts: makeFacts(`${repo}/${folderOne}`, commitB, commitA),
        item: {
          kind: "skill",
          itemId: `${repo}/${folderOne}`,
          name: sharedName,
          repository: repo,
          currentCommit: commitB,
        },
      },
      {
        identity: { kind: "skill", repo, path: folderTwo },
        facts: makeFacts(`${repo}/${folderTwo}`, commitB, commitA),
        item: {
          kind: "skill",
          itemId: `${repo}/${folderTwo}`,
          name: sharedName,
          repository: repo,
          currentCommit: commitB,
        },
      },
      {
        identity: { kind: "tool", server, name: sharedName },
        facts: makeFacts(`${server}/${sharedName}`, fpNew, fpOld),
        item: {
          kind: "tool",
          itemId: `${server}/${sharedName}`,
          name: sharedName,
          server,
          currentFingerprint: fpNew,
          changedFields: ["description", "inputSchema"],
        },
      },
    ],
  };

  return {
    repo,
    folderOne,
    folderTwo,
    server,
    sharedName,
    skillOneId,
    skillTwoId,
    toolId,
    rows,
    binding,
  };
}

function parseBlocks(text) {
  return text.length === 0 ? [] : text.split("\n\n").map((b) => b.split("\n"));
}

test("distinguishes two folders with identical names and commit pairs plus a tool sharing their label", () => {
  const f = makeFixture();
  const expectedUrl = `https://github.com/acme/skills/compare/${commitA}...${commitB}`;

  const onlyFirst = buildNoticeFolderCopySelection(f.rows, f.binding, [
    f.skillOneId,
  ]);
  assert.equal(onlyFirst.status, "ready");
  const firstBlocks = parseBlocks(onlyFirst.text);
  assert.equal(firstBlocks.length, 1);
  assert.deepEqual(firstBlocks[0], [
    "Comparison 1 of 1",
    `Item: ${f.sharedName} (skill)`,
    `Repository: ${f.repo}`,
    `Folder: ${f.folderOne}`,
    `Previous version: ${commitA}`,
    `Current version: ${commitB}`,
    `Comparison link: ${expectedUrl}`,
  ]);

  const onlySecond = buildNoticeFolderCopySelection(f.rows, f.binding, [
    f.skillTwoId,
  ]);
  assert.equal(onlySecond.status, "ready");
  assert.ok(onlySecond.text.includes(`Folder: ${f.folderTwo}`));
  assert.ok(!onlySecond.text.includes(`Folder: ${f.folderOne}`));

  const allThree = buildNoticeFolderCopySelection(f.rows, f.binding, [
    f.skillOneId,
    f.skillTwoId,
    f.toolId,
  ]);
  assert.equal(allThree.status, "ready");
  const blocks = parseBlocks(allThree.text);
  assert.equal(blocks.length, 3);

  assert.equal(blocks[0][0], "Comparison 1 of 3");
  assert.ok(blocks[0].includes(`Repository: ${f.repo}`));
  assert.ok(blocks[0].includes(`Folder: ${f.folderOne}`));
  assert.ok(blocks[0].includes(`Comparison link: ${expectedUrl}`));

  assert.equal(blocks[1][0], "Comparison 2 of 3");
  assert.ok(blocks[1].includes(`Repository: ${f.repo}`));
  assert.ok(blocks[1].includes(`Folder: ${f.folderTwo}`));
  assert.ok(blocks[1].includes(`Comparison link: ${expectedUrl}`));

  assert.equal(blocks[2][0], "Comparison 3 of 3");
  assert.ok(blocks[2].includes(`Item: ${f.sharedName} (tool)`));
  assert.ok(blocks[2].includes(`Server: ${f.server}`));
  assert.ok(blocks[2].includes(`Previous version: ${fpOld}`));
  assert.ok(blocks[2].includes(`Current version: ${fpNew}`));
  assert.ok(blocks[2].includes("Changed fields: description, inputSchema"));
  assert.ok(blocks[2].includes("Comparison link: Not available."));
  assert.ok(!blocks[2].some((line) => line.startsWith("Repository:")));
  assert.ok(!blocks[2].some((line) => line.startsWith("Folder:")));
});

test("produces identical output when review rows and binding evidence are reordered", () => {
  const f = makeFixture();
  const selectedIds = [f.toolId, f.skillTwoId, f.skillOneId];

  const original = buildNoticeFolderCopySelection(
    f.rows,
    f.binding,
    selectedIds,
  );
  const reordered = buildNoticeFolderCopySelection(
    [...f.rows].reverse(),
    { ...f.binding, evidence: [...f.binding.evidence].reverse() },
    selectedIds,
  );

  assert.equal(original.status, "ready");
  assert.equal(reordered.status, "ready");
  assert.equal(reordered.text, original.text);
  assert.deepEqual(
    reordered.items.map((item) => ({
      id: item.id,
      repository: item.repository,
      folder: item.folder,
      server: item.server,
    })),
    original.items.map((item) => ({
      id: item.id,
      repository: item.repository,
      folder: item.folder,
      server: item.server,
    })),
  );
});

test("fails closed when a selected revision was replaced", () => {
  const f = makeFixture();
  const replacedRows = f.rows.map((row) =>
    row.id === f.skillOneId ? { ...row, version: commitC } : row,
  );

  const result = buildNoticeFolderCopySelection(replacedRows, f.binding, [
    f.skillOneId,
    f.toolId,
  ]);
  assert.equal(result.status, "rejected");
  assert.equal(result.text, "");
  assert.equal(result.items.length, 0);
  assert.equal(result.rejected.length, 1);
  assert.equal(result.rejected[0].id, f.skillOneId);
  assert.equal(result.rejected[0].reason, "unbound-evidence");

  const html = renderNodes([
    noticeFolderCopySelectionView(replacedRows, f.binding, [
      f.skillOneId,
      f.toolId,
    ]),
  ]);
  assert.doesNotMatch(html, /<pre>/i);
  assert.match(html, /unavailable/i);
  assert.match(html, /class="error"/);
});

test("rejects ambiguous rows, duplicate evidence, duplicate selections, missing rows, and non-warning rows", () => {
  const f = makeFixture();

  const dupRow = buildNoticeFolderCopySelection(
    [...f.rows, { ...f.rows[0] }],
    f.binding,
    [f.skillOneId],
  );
  assert.equal(dupRow.status, "rejected");
  assert.equal(dupRow.text, "");
  assert.equal(dupRow.rejected[0].reason, "ambiguous-row");

  const dupEvidence = buildNoticeFolderCopySelection(
    f.rows,
    { ...f.binding, evidence: [...f.binding.evidence, f.binding.evidence[0]] },
    [f.skillOneId],
  );
  assert.equal(dupEvidence.status, "rejected");
  assert.equal(dupEvidence.text, "");
  assert.equal(dupEvidence.rejected[0].reason, "ambiguous-evidence");

  const dupSelection = buildNoticeFolderCopySelection(f.rows, f.binding, [
    f.skillOneId,
    f.skillOneId,
  ]);
  assert.equal(dupSelection.status, "rejected");
  assert.equal(dupSelection.text, "");
  assert.equal(dupSelection.rejected[0].reason, "duplicate-selection");

  const missingRow = buildNoticeFolderCopySelection(f.rows, f.binding, [
    JSON.stringify(["skill", f.repo, "skills/missing"]),
  ]);
  assert.equal(missingRow.status, "rejected");
  assert.equal(missingRow.text, "");
  assert.equal(missingRow.rejected[0].reason, "missing-row");

  const allowedRows = f.rows.map((row) =>
    row.id === f.skillTwoId ? { ...row, decision: allowed } : row,
  );
  const notWarning = buildNoticeFolderCopySelection(allowedRows, f.binding, [
    f.skillTwoId,
  ]);
  assert.equal(notWarning.status, "rejected");
  assert.equal(notWarning.text, "");
  assert.equal(notWarning.rejected[0].reason, "not-soft-warning");
});

test("handles an empty selection without creating a note block", () => {
  const f = makeFixture();

  for (const empty of [[], null, undefined]) {
    const result = buildNoticeFolderCopySelection(f.rows, f.binding, empty);
    assert.equal(result.status, "empty");
    assert.equal(result.text, "");
    assert.equal(result.items.length, 0);
    assert.equal(result.rejected.length, 0);

    const html = renderNodes([
      noticeFolderCopySelectionView(f.rows, f.binding, empty),
    ]);
    assert.match(html, /No comparisons are selected/i);
    assert.doesNotMatch(html, /<pre>/i);
  }
});

test("renders selectable plain text without links, forms, clipboard hooks, or approval controls", () => {
  const f = makeFixture();
  const view = noticeFolderCopySelectionView(f.rows, f.binding, [
    f.skillOneId,
    f.toolId,
  ]);
  const html = renderNodes([view]);

  assert.match(html, /<pre>[\s\S]*<\/pre>/);
  assert.ok(html.includes(`Repository: ${f.repo}`));
  assert.ok(html.includes(`Folder: ${f.folderOne}`));
  assert.ok(html.includes(`Server: ${f.server}`));
  assert.ok(html.includes(commitA));
  assert.ok(html.includes(commitB));
  assert.ok(html.includes(fpOld));
  assert.ok(html.includes(fpNew));

  assert.doesNotMatch(html, /<a\b/i);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<input\b/i);
  assert.doesNotMatch(html, /clipboard|approve|accept/i);
});
