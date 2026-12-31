import assert from "node:assert/strict";
import test from "node:test";
import {
  cancelExportPortabilityReview,
  reviewExportPortability,
} from "../packages/picker/src/export-portability-preflight.ts";
import {
  buildExportWarningVersionComparisonView,
  compareExportWarningVersions,
  renderExportWarningVersionComparison,
} from "../packages/picker/src/export-warning-version-comparison.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_1 = "1111111111111111111111111111111111111111";
const COMMIT_2 = "2222222222222222222222222222222222222222";
const COMMIT_3 = "3333333333333333333333333333333333333333";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;
const FP_D = `sha256:${"d".repeat(64)}`;

function makeReview({
  id,
  name = "sample-belt",
  version = "1.0.0",
  storedAt = "2026-12-30T10:00:00.000Z",
  items,
  visibility = {},
}) {
  return reviewExportPortability({
    entry: {
      id,
      origin: "saved",
      name,
      version,
      storedAt,
      belt: {
        format_version: 1,
        name,
        version,
        items,
      },
    },
    repositoryVisibility: visibility,
  });
}

test("identifies shared warnings, warnings introduced by additions, and warnings lost by removal", () => {
  const previous = makeReview({
    id: "a".repeat(64),
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "shared-private",
        repo: "github.com/example-org/shared-priv",
        path: "skills/shared",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "removed-private",
        repo: "github.com/example-org/removed-priv",
        path: "skills/old",
        commit: COMMIT_1,
      },
      {
        kind: "tool",
        server: "removed-server",
        tools: [{ name: "old_tool", fingerprint: FP_A }],
      },
    ],
    visibility: {
      "github.com/example-org/shared-priv": "private",
      "github.com/example-org/removed-priv": "private",
    },
  });

  const current = makeReview({
    id: "b".repeat(64),
    version: "1.1.0",
    storedAt: "2026-12-30T11:00:00.000Z",
    items: [
      {
        kind: "skill",
        name: "shared-private",
        repo: "github.com/example-org/shared-priv",
        path: "skills/shared",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "added-private",
        repo: "github.com/example-org/added-priv",
        path: "skills/new",
        commit: COMMIT_2,
      },
      {
        kind: "tool",
        server: "added-server",
        tools: [{ name: "new_tool", fingerprint: FP_B }],
      },
    ],
    visibility: {
      "github.com/example-org/shared-priv": "private",
      "github.com/example-org/added-priv": "private",
    },
  });

  const prevSnapshot = structuredClone(previous);
  const currSnapshot = structuredClone(current);
  const result = compareExportWarningVersions(previous, current);

  assert.equal(result.status, "comparable");
  assert.equal(result.cancelledSide, null);
  assert.equal(result.readOnly, true);
  assert.equal(result.exported, false);
  assert.equal(result.contactedRepositories, false);
  assert.equal(result.addressesRevealed, false);
  assert.equal(result.hasDifferences, true);
  assert.equal(result.counts.shared, 1);
  assert.equal(result.counts.changed, 0);
  assert.equal(result.counts.introduced, 2);
  assert.equal(result.counts.introducedByAddition, 2);
  assert.equal(result.counts.lost, 2);
  assert.equal(result.counts.lostByRemoval, 2);
  assert.equal(result.counts.removedPrivateSkills, 1);
  assert.equal(result.counts.retainedSkillsNowPublic, 0);

  assert.equal(result.sharedWarnings[0].kind, "skill");
  assert.equal(result.sharedWarnings[0].path, "skills/shared");
  assert.deepEqual(
    result.introducedWarnings.map((w) => [w.kind, w.reason]),
    [
      ["skill", "item_added"],
      ["server", "item_added"],
    ],
  );
  assert.deepEqual(
    result.lostWarnings.map((w) => [w.kind, w.reason]),
    [
      ["skill", "item_removed"],
      ["server", "item_removed"],
    ],
  );

  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.sharedWarnings), true);
  assert.deepEqual(previous, prevSnapshot);
  assert.deepEqual(current, currSnapshot);
});

test("distinguishes a removed private skill from a retained skill whose repository is now public", () => {
  const previous = makeReview({
    id: "1".repeat(64),
    items: [
      {
        kind: "skill",
        name: "dropped-secret",
        repo: "github.com/example-org/dropped",
        path: "skills/dropped",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "opened-skill",
        repo: "github.com/example-org/now-public",
        path: "skills/opened",
        commit: COMMIT_1,
      },
    ],
    visibility: {
      "github.com/example-org/dropped": "private",
      "github.com/example-org/now-public": "private",
    },
  });

  const current = makeReview({
    id: "2".repeat(64),
    items: [
      {
        kind: "skill",
        name: "opened-skill",
        repo: "github.com/example-org/now-public",
        path: "skills/opened",
        commit: COMMIT_2,
      },
    ],
    visibility: {
      "github.com/example-org/now-public": "public",
    },
  });

  const result = compareExportWarningVersions(previous, current);
  assert.equal(result.counts.lost, 2);
  assert.equal(result.counts.lostByRemoval, 1);
  assert.equal(result.counts.lostByResolution, 1);
  assert.equal(result.counts.removedPrivateSkills, 1);
  assert.equal(result.counts.retainedSkillsNowPublic, 1);

  const dropped = result.skills.find((s) => s.path === "skills/dropped");
  const opened = result.skills.find((s) => s.path === "skills/opened");

  assert.equal(dropped.presence, "removed");
  assert.equal(dropped.visibilityOutcome, "removed_private");
  assert.equal(dropped.warningReason, "item_removed");

  assert.equal(opened.presence, "retained");
  assert.equal(opened.visibilityOutcome, "became_public_from_private");
  assert.equal(opened.warningReason, "visibility_became_public");
  assert.equal(opened.commitChanged, true);

  const removedWarning = result.lostWarnings.find(
    (w) => w.kind === "skill" && w.path === "skills/dropped",
  );
  const resolvedWarning = result.lostWarnings.find(
    (w) => w.kind === "skill" && w.path === "skills/opened",
  );
  assert.match(removedWarning.message, /was removed/i);
  assert.match(resolvedWarning.message, /not removed/i);
  assert.match(resolvedWarning.message, /now known to be public/i);
});

test("keeps unknown visibility explicit across all transitions", () => {
  const previous = makeReview({
    id: "3".repeat(64),
    items: [
      {
        kind: "skill",
        name: "still-unknown",
        repo: "github.com/example-org/u-stay",
        path: "skills/stay",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "unknown-to-public",
        repo: "github.com/example-org/u-pub",
        path: "skills/to-pub",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "unknown-to-private",
        repo: "github.com/example-org/u-priv",
        path: "skills/to-priv",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "private-to-unknown",
        repo: "github.com/example-org/priv-u",
        path: "skills/from-priv",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "public-to-unknown",
        repo: "github.com/example-org/pub-u",
        path: "skills/from-pub",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "removed-unknown",
        repo: "github.com/example-org/u-rem",
        path: "skills/rem",
        commit: COMMIT_1,
      },
    ],
    visibility: {
      "github.com/example-org/priv-u": "private",
      "github.com/example-org/pub-u": "public",
    },
  });

  const current = makeReview({
    id: "4".repeat(64),
    items: [
      {
        kind: "skill",
        name: "still-unknown",
        repo: "github.com/example-org/u-stay",
        path: "skills/stay",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "unknown-to-public",
        repo: "github.com/example-org/u-pub",
        path: "skills/to-pub",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "unknown-to-private",
        repo: "github.com/example-org/u-priv",
        path: "skills/to-priv",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "private-to-unknown",
        repo: "github.com/example-org/priv-u",
        path: "skills/from-priv",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "public-to-unknown",
        repo: "github.com/example-org/pub-u",
        path: "skills/from-pub",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "added-unknown",
        repo: "github.com/example-org/u-add",
        path: "skills/add",
        commit: COMMIT_2,
      },
    ],
    visibility: {
      "github.com/example-org/u-pub": "public",
      "github.com/example-org/u-priv": "private",
    },
  });

  const result = compareExportWarningVersions(previous, current);

  assert.deepEqual(result.unknownVisibility, {
    previous: 4,
    current: 4,
    shared: 1,
    added: 1,
    removed: 1,
    becameUnknownFromPublic: 1,
    becameUnknownFromPrivate: 1,
    resolvedToPublic: 1,
    resolvedToPrivate: 1,
  });

  assert.equal(result.changedWarnings.length, 2);
  assert.deepEqual(result.changedWarnings.map((w) => w.reason).sort(), [
    "visibility_changed_private_to_unknown",
    "visibility_changed_unknown_to_private",
  ]);
  assert.equal(result.counts.introducedByTransition, 1);
  assert.equal(
    result.skills.find((s) => s.path === "skills/from-pub").warningReason,
    "visibility_became_unknown",
  );
  assert.equal(
    result.skills.find((s) => s.path === "skills/to-pub").warningReason,
    "visibility_became_public",
  );
  assert.equal(
    result.skills.find((s) => s.path === "skills/stay").warningOutcome,
    "shared",
  );
});

test("matches retained skills across commit changes, renamed labels, and case differences in repo", () => {
  const previous = makeReview({
    id: "5".repeat(64),
    items: [
      {
        kind: "skill",
        name: "old-label",
        repo: "github.com/Example-Org/Private-Repo",
        path: "skills/audit",
        commit: COMMIT_1,
      },
    ],
    visibility: {
      "github.com/example-org/private-repo": "private",
    },
  });

  const current = makeReview({
    id: "6".repeat(64),
    items: [
      {
        kind: "skill",
        name: "new-label",
        repo: "github.com/example-org/private-repo",
        path: "skills/audit",
        commit: COMMIT_3,
      },
    ],
    visibility: {
      "github.com/example-org/private-repo": "private",
    },
  });

  const result = compareExportWarningVersions(previous, current);
  assert.equal(result.counts.shared, 1);
  assert.equal(result.counts.introduced, 0);
  assert.equal(result.counts.lost, 0);
  assert.equal(result.hasDifferences, true);

  const skill = result.skills[0];
  assert.equal(skill.presence, "retained");
  assert.equal(skill.previousName, "old-label");
  assert.equal(skill.currentName, "new-label");
  assert.equal(skill.nameChanged, true);
  assert.equal(skill.previousCommit, COMMIT_1);
  assert.equal(skill.currentCommit, COMMIT_3);
  assert.equal(skill.commitChanged, true);
  assert.equal(result.sharedWarnings[0].nameChanged, true);
  assert.equal(result.sharedWarnings[0].commitChanged, true);
  assert.match(result.sharedWarnings[0].message, /renamed from "old-label"/);
  assert.match(result.sharedWarnings[0].message, new RegExp(COMMIT_3));
});

test("treats reordered groups and tools as shared warnings while flagging reorder", () => {
  const previous = makeReview({
    id: "7".repeat(64),
    items: [
      {
        kind: "skill",
        name: "first-skill",
        repo: "github.com/example-org/priv-a",
        path: "skills/a",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "second-skill",
        repo: "github.com/example-org/priv-b",
        path: "skills/b",
        commit: COMMIT_1,
      },
      {
        kind: "tool",
        server: "srv-alpha",
        tools: [
          { name: "tool_one", fingerprint: FP_A },
          { name: "tool_two", fingerprint: FP_B },
        ],
      },
      {
        kind: "tool",
        server: "srv-beta",
        tools: [{ name: "tool_three", fingerprint: FP_C }],
      },
    ],
    visibility: {
      "github.com/example-org/priv-a": "private",
      "github.com/example-org/priv-b": "private",
    },
  });

  const current = makeReview({
    id: "8".repeat(64),
    items: [
      {
        kind: "tool",
        server: "srv-beta",
        tools: [{ name: "tool_three", fingerprint: FP_C }],
      },
      {
        kind: "skill",
        name: "second-skill",
        repo: "github.com/example-org/priv-b",
        path: "skills/b",
        commit: COMMIT_1,
      },
      {
        kind: "tool",
        server: "srv-alpha",
        tools: [
          { name: "tool_two", fingerprint: FP_B },
          { name: "tool_one", fingerprint: FP_A },
        ],
      },
      {
        kind: "skill",
        name: "first-skill",
        repo: "github.com/example-org/priv-a",
        path: "skills/a",
        commit: COMMIT_1,
      },
    ],
    visibility: {
      "github.com/example-org/priv-a": "private",
      "github.com/example-org/priv-b": "private",
    },
  });

  const result = compareExportWarningVersions(previous, current);
  assert.equal(result.reordered, true);
  assert.equal(result.counts.shared, 4);
  assert.equal(result.counts.changed, 0);
  assert.equal(result.counts.introduced, 0);
  assert.equal(result.counts.lost, 0);
  assert.equal(result.hasDifferences, false);
});

test("reports partially replaced tools within a retained server", () => {
  const previous = makeReview({
    id: "9".repeat(64),
    items: [
      {
        kind: "tool",
        server: "local-suite",
        tools: [
          { name: "keep_me", fingerprint: FP_A },
          { name: "old_helper", fingerprint: FP_B },
        ],
      },
    ],
  });

  const current = makeReview({
    id: "a".repeat(63) + "1",
    items: [
      {
        kind: "tool",
        server: "local-suite",
        tools: [
          { name: "keep_me", fingerprint: FP_A },
          { name: "new_helper", fingerprint: FP_C },
          { name: "extra_helper", fingerprint: FP_D },
        ],
      },
    ],
  });

  const result = compareExportWarningVersions(previous, current);
  assert.equal(result.counts.shared, 1);
  assert.equal(result.counts.introduced, 0);
  assert.equal(result.counts.lost, 0);
  assert.equal(result.counts.partiallyReplacedToolServers, 1);

  const server = result.servers[0];
  assert.equal(server.presence, "retained");
  assert.equal(server.toolsPartiallyReplaced, true);
  assert.deepEqual(server.retainedTools, ["keep_me"]);
  assert.deepEqual(server.removedTools, ["old_helper"]);
  assert.deepEqual(server.addedTools, ["extra_helper", "new_helper"]);
  assert.match(result.sharedWarnings[0].message, /retained tools: keep_me/);
  assert.match(
    result.sharedWarnings[0].message,
    /added tools: extra_helper, new_helper/,
  );
  assert.match(result.sharedWarnings[0].message, /removed tools: old_helper/);
});

test("distinguishes addressless servers gaining a portable origin from removed servers", () => {
  const previous = makeReview({
    id: "c".repeat(64),
    items: [
      {
        kind: "tool",
        server: "now-package",
        tools: [{ name: "pkg_tool", fingerprint: FP_A }],
      },
      {
        kind: "tool",
        server: "now-https",
        tools: [{ name: "url_tool", fingerprint: FP_B }],
      },
      {
        kind: "tool",
        server: "dropped-server",
        tools: [{ name: "gone_tool", fingerprint: FP_C }],
      },
      {
        kind: "tool",
        server: "lost-origin",
        package: "npm:@example-org/lost@1.0.0",
        tools: [{ name: "broken_tool", fingerprint: FP_D }],
      },
    ],
  });

  const current = makeReview({
    id: "d".repeat(64),
    items: [
      {
        kind: "tool",
        server: "now-package",
        package: "npm:@example-org/now-pkg@1.2.3",
        tools: [{ name: "pkg_tool", fingerprint: FP_A }],
      },
      {
        kind: "tool",
        server: "now-https",
        url: "https://mcp.example.org/tools?token=NEVER-SHOW-ME",
        tools: [{ name: "url_tool", fingerprint: FP_B }],
      },
      {
        kind: "tool",
        server: "lost-origin",
        tools: [{ name: "broken_tool", fingerprint: FP_D }],
      },
    ],
  });

  const result = compareExportWarningVersions(previous, current);
  assert.equal(result.counts.lost, 3);
  assert.equal(result.counts.lostByRemoval, 1);
  assert.equal(result.counts.lostByResolution, 2);
  assert.equal(result.counts.serversGainedPortableOrigin, 2);
  assert.equal(result.counts.introducedByTransition, 1);

  const nowPkg = result.servers.find((s) => s.server === "now-package");
  const nowHttps = result.servers.find((s) => s.server === "now-https");
  const dropped = result.servers.find((s) => s.server === "dropped-server");
  const lostOrigin = result.servers.find((s) => s.server === "lost-origin");

  assert.equal(nowPkg.warningOutcome, "lost");
  assert.equal(nowPkg.warningReason, "origin_became_portable");
  assert.equal(nowHttps.warningOutcome, "lost");
  assert.equal(nowHttps.warningReason, "origin_became_portable");
  assert.equal(dropped.warningOutcome, "lost");
  assert.equal(dropped.warningReason, "item_removed");
  assert.equal(lostOrigin.warningOutcome, "introduced");
  assert.equal(lostOrigin.warningReason, "origin_became_non_portable");

  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /NEVER-SHOW-ME/);
  assert.doesNotMatch(serialized, /https:\/\//i);
});

test("tracks missing to conflicting server origin transitions as changed warnings", () => {
  const previous = makeReview({
    id: "e".repeat(64),
    items: [
      {
        kind: "tool",
        server: "dual-srv",
        tools: [{ name: "run", fingerprint: FP_A }],
      },
    ],
  });

  const current = makeReview({
    id: "f".repeat(64),
    items: [
      {
        kind: "tool",
        server: "dual-srv",
        package: "npm:@example-org/dual@1.0.0",
        url: "https://mcp.example.org/dual?secret=TOP-SECRET",
        tools: [{ name: "run", fingerprint: FP_A }],
      },
    ],
  });

  const result = compareExportWarningVersions(previous, current);
  assert.equal(result.counts.changed, 1);
  assert.equal(result.counts.introduced, 0);
  assert.equal(result.counts.lost, 0);
  assert.equal(result.changedWarnings[0].kind, "server");
  assert.equal(result.changedWarnings[0].reason, "origin_kind_changed");
  assert.equal(result.changedWarnings[0].previousOriginKind, "missing");
  assert.equal(result.changedWarnings[0].currentOriginKind, "conflicting");
  assert.doesNotMatch(JSON.stringify(result), /TOP-SECRET/);
});

test("cancelled reviews produce an unavailable comparison instead of false removals or additions", () => {
  const active = makeReview({
    id: "1".repeat(63) + "a",
    items: [
      {
        kind: "skill",
        name: "priv",
        repo: "github.com/example-org/priv",
        path: "skills/priv",
        commit: COMMIT_1,
      },
    ],
    visibility: { "github.com/example-org/priv": "private" },
  });
  const cancelled = cancelExportPortabilityReview(active);

  const prevCancelled = compareExportWarningVersions(cancelled, active);
  assert.equal(prevCancelled.status, "unavailable");
  assert.equal(prevCancelled.cancelledSide, "previous");
  assert.equal(prevCancelled.lostWarnings.length, 0);
  assert.equal(prevCancelled.introducedWarnings.length, 0);

  const currCancelled = compareExportWarningVersions(active, cancelled);
  assert.equal(currCancelled.status, "unavailable");
  assert.equal(currCancelled.cancelledSide, "current");
  assert.equal(currCancelled.lostWarnings.length, 0);

  const bothCancelled = compareExportWarningVersions(cancelled, cancelled);
  assert.equal(bothCancelled.status, "unavailable");
  assert.equal(bothCancelled.cancelledSide, "both");

  const view = renderExportWarningVersionComparison(bothCancelled);
  const html = renderPage(view);
  assert.match(html, /cancelled/i);
  assert.doesNotMatch(html, /<form|<input|<button|<select|<a\b/i);
});

test("renders a read-only picker view without interactive controls, addresses, or secrets", () => {
  const previous = makeReview({
    id: "2".repeat(63) + "a",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "private-old",
        repo: "github.com/example-org/private-old",
        path: "skills/private-old",
        commit: COMMIT_1,
      },
      {
        kind: "skill",
        name: "now-public",
        repo: "github.com/example-org/now-public",
        path: "skills/now-public",
        commit: COMMIT_1,
      },
      {
        kind: "tool",
        server: "local-tool",
        tools: [{ name: "run_local", fingerprint: FP_A }],
      },
    ],
    visibility: {
      "github.com/example-org/private-old": "private",
      "github.com/example-org/now-public": "private",
    },
  });

  const current = makeReview({
    id: "2".repeat(63) + "b",
    version: "2.0.0",
    items: [
      {
        kind: "skill",
        name: "now-public",
        repo: "github.com/example-org/now-public",
        path: "skills/now-public",
        commit: COMMIT_2,
      },
      {
        kind: "skill",
        name: "unknown-new",
        repo: "github.com/example-org/unknown-new",
        path: "skills/unknown-new",
        commit: COMMIT_2,
      },
      {
        kind: "tool",
        server: "local-tool",
        url: "https://internal.example.org/mcp?api_key=DO-NOT-LEAK-999",
        tools: [{ name: "run_local", fingerprint: FP_A }],
      },
    ],
    visibility: {
      "github.com/example-org/now-public": "public",
    },
  });

  const bundle = buildExportWarningVersionComparisonView(previous, current);
  assert.equal(bundle.readOnly, true);
  assert.equal(bundle.exported, false);
  assert.equal(bundle.contactedRepositories, false);
  assert.equal(bundle.addressesRevealed, false);

  const html = renderPage(bundle.view);
  assert.match(html, /Compare export portability warnings/);
  assert.match(html, /Warnings introduced by additions/);
  assert.match(html, /Warnings lost because items were removed/);
  assert.match(html, /Warnings resolved on retained items/);
  assert.match(html, /Unknown visibility/);
  assert.match(html, /not removed/i);
  assert.match(
    html,
    /No addresses shown, nothing exported, and no repositories contacted/i,
  );
  assert.doesNotMatch(html, /<form|<input|<button|<select|<a\b/i);
  assert.doesNotMatch(html, /DO-NOT-LEAK-999/);
  assert.doesNotMatch(html, /https:\/\//i);
  assert.doesNotMatch(html, /internal\.example\.org/);
});
