import test from "node:test";
import assert from "node:assert/strict";
import { buildNoticeSharedLinkFolderStatus } from "../packages/picker/src/notice-shared-link-folder-status.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const softWarning = Object.freeze({
  outcome: "soft-warning",
  reason:
    "The approved item changed; updates remain covered with a soft warning.",
  requiresHumanApproval: false,
});

function skill(repo, folder, name, previous, current) {
  const identity = { kind: "skill", repo, path: folder };
  const itemId = `${repo}/${folder}`;
  return {
    row: {
      id: JSON.stringify(["skill", repo, folder]),
      kind: "skill",
      name,
      version: current,
      decision: softWarning,
    },
    evidence: {
      identity,
      facts: {
        operation: "load",
        scope: "belt",
        scopeId: "belt:sample",
        setting: "one-time-plus-updates",
        itemId,
        currentVersion: current,
        isNewItem: false,
        scan: "passed",
        evidence: {
          valid: true,
          scope: "belt",
          scopeId: "belt:sample",
          setting: "one-time-plus-updates",
          operations: ["load"],
          itemId,
          approvedVersion: previous,
        },
      },
      item: {
        kind: "skill",
        itemId,
        name,
        repository: repo,
        currentCommit: current,
      },
    },
  };
}

function tool(server, name, previous, current) {
  const itemId = `${server}/${name}`;
  return {
    row: {
      id: JSON.stringify(["tool", server, name]),
      kind: "tool",
      name,
      version: current,
      decision: softWarning,
    },
    evidence: {
      identity: { kind: "tool", server, name },
      facts: {
        operation: "load",
        scope: "belt",
        scopeId: "belt:sample",
        setting: "one-time-plus-updates",
        itemId,
        currentVersion: current,
        isNewItem: false,
        scan: "passed",
        evidence: {
          valid: true,
          scope: "belt",
          scopeId: "belt:sample",
          setting: "one-time-plus-updates",
          operations: ["load"],
          itemId,
          approvedVersion: previous,
        },
      },
      item: {
        kind: "tool",
        itemId,
        name,
        server,
        currentFingerprint: current,
        changedFields: ["description"],
      },
    },
  };
}

test("composes distinct links with per-folder status, direction, and soft warnings", async () => {
  const previous = "a".repeat(40);
  const current = "b".repeat(40);
  const repo = "github.com/acme/skills";
  const changed = skill(repo, "skills/check", "shared", previous, current);
  const unchanged = skill(repo, "skills/format", "shared", previous, current);
  const missing = skill(repo, "skills/missing", "shared", previous, current);
  const reverse = skill(repo, "skills/reverse", "reverse", current, previous);
  const unrelatedTool = tool(
    "other-server",
    "shared",
    `sha256:${"c".repeat(64)}`,
    `sha256:${"d".repeat(64)}`,
  );
  const requests = [];
  const compareRevisions = async ({ from, to, cacheRoot }) => {
    requests.push({ from, to, cacheRoot });
    const identities = { from, to };
    if (from.folder === "skills/missing") {
      return { complete: false, identities, missing: [to] };
    }
    return {
      complete: true,
      identities,
      added: from.folder === "skills/check" ? ["new.md"] : [],
      removed: [],
      byteChanged: [],
      executableOnly: [],
      executableChanged: [],
    };
  };

  const result = await buildNoticeSharedLinkFolderStatus({
    rows: [
      changed.row,
      unchanged.row,
      missing.row,
      reverse.row,
      unrelatedTool.row,
    ],
    binding: {
      operation: "load",
      evidence: [
        changed.evidence,
        unchanged.evidence,
        missing.evidence,
        reverse.evidence,
        unrelatedTool.evidence,
      ],
    },
    cacheRoot: "/synthetic/cache",
    compareRevisions,
  });

  assert.deepEqual(
    result.comparisons.targets.map((target) => target.changesUrl),
    [
      `https://github.com/acme/skills/compare/${previous}...${current}`,
      `https://github.com/acme/skills/compare/${current}...${previous}`,
    ],
  );
  assert.deepEqual(
    result.comparisons.targets[0].members.map((member) => [
      member.name,
      member.previousVersion,
      member.currentVersion,
    ]),
    [
      ["shared", previous, current],
      ["shared", previous, current],
      ["shared", previous, current],
    ],
  );
  assert.deepEqual(
    result.folderEvidence.map(({ evidence }) => evidence.status),
    ["changed", "unchanged", "unavailable", "unchanged"],
  );
  assert.equal(result.folderEvidence[0].evidence.folder, "skills/check");
  assert.equal(result.folderEvidence[0].evidence.previousVersion, previous);
  assert.equal(result.folderEvidence[0].evidence.currentVersion, current);
  assert.equal(
    result.folderEvidence[2].evidence.warningText,
    result.comparisons.notices.find((item) => item.id === missing.row.id).notice
      .text,
  );
  assert.equal(
    result.folderEvidence[2].evidence.unavailableReason,
    "missing-pins",
  );
  assert.equal(requests.length, 4);
  assert.ok(
    requests.some(
      ({ from, to }) => from.commit === current && to.commit === previous,
    ),
  );

  const html = renderNodes(result.view.body);
  assert.equal([...html.matchAll(/<a\b/g)].length, 2);
  assert.match(html, /Compare versions for 3 items/);
  assert.match(html, /Previous version:/);
  assert.match(html, /Folder evidence: changed\./);
  assert.match(html, /Folder evidence: unchanged\./);
  assert.match(html, /Folder evidence: unavailable\./);
  assert.match(html, /shared changed from aaaaaaaaaaaa to bbbbbbbbbbbb/);
  assert.match(html, /tool: shared on server other-server/);
});
