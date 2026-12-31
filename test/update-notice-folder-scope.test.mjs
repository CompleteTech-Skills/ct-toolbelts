import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { noticeFolderChangeScopeSection } from "../packages/picker/src/update-notice-folder-scope.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function evidence(name, folder, previousVersion, currentVersion, status) {
  const repository = "github.com/example-org/skills";
  const notice = createUpdateNotice(decision, {
    kind: "skill",
    name,
    repository,
    previousCommit: previousVersion,
    currentCommit: currentVersion,
  });
  assert.ok(notice);
  return {
    status,
    name,
    repository,
    folder,
    previousVersion,
    currentVersion,
    warningText: notice.text,
    changesUrl: notice.changesUrl,
    notice,
    added: [],
    removed: [],
    edited: [],
    modeOnly: [],
    contentAndMode: [],
    missing:
      status === "unavailable"
        ? [{ repository, folder, commit: previousVersion }]
        : [],
    unavailableReason: status === "unavailable" ? "missing-pins" : null,
    counts: { added: 0, removed: 0, edited: 0, modeOnly: 0, contentAndMode: 0 },
    summaryText:
      status === "changed"
        ? `Cached changes in ${folder}.`
        : status === "unchanged"
          ? `No cached changes in ${folder}.`
          : "Cached evidence unavailable.",
  };
}

test("shows distinct folder scope per comparison and keeps every soft warning visible", () => {
  const a = "a".repeat(40);
  const b = "b".repeat(40);
  const c = "c".repeat(40);
  const rows = [
    evidence("root-skill", ".", a, b, "changed"),
    evidence("nested-skill", "skills/nested", a, b, "unchanged"),
    evidence("root-skill", ".", a, b, "changed"),
    evidence("root-skill", ".", b, c, "unavailable"),
    evidence("nested-skill", "skills/nested", c, b, "changed"),
  ];

  const html = renderNodes([noticeFolderChangeScopeSection(rows)]);
  assert.match(html, /Folder scope for update comparisons/);
  assert.match(html, /This comparison covers 2 distinct folders/);
  assert.match(html, /skills\/nested/);
  assert.match(html, /Folder has confirmed cached changes/);
  assert.match(html, /No changes in the cached folder snapshots/);
  assert.match(html, /Cached folder evidence is unavailable/);
  assert.match(html, /root-skill/g);
  assert.match(html, /nested-skill/g);
  assert.match(html, new RegExp(`${a}[^<]*${b}`));
  assert.match(html, new RegExp(`${c}[^<]*${b}`));
  assert.match(html, /3 warnings in this comparison/);
  assert.match(html, /1 warning in this comparison/);
});

test("returns null when no supplied soft warning has a repository comparison link", () => {
  assert.equal(noticeFolderChangeScopeSection([]), null);
});
