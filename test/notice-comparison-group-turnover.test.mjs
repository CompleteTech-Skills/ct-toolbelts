import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { buildFolderSpecificUpdateNotices } from "../packages/picker/src/folder-specific-update-notices.ts";
import {
  groupSharedCommitNotices,
  sharedCommitGroupsSection,
} from "../packages/picker/src/notice-shared-commit-groups.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const REPO = "github.com/acme/shared-skills";
const SCOPE_ID = "belt:group-turnover";

const V0 = "1".repeat(40);
const V1 = "2".repeat(40);
const V2 = "3".repeat(40);
const TOOL_PREV_HEX = "a".repeat(64);
const TOOL_CURR_HEX = "b".repeat(64);

function compareUrl(previousCommit, currentCommit, repo = REPO) {
  const ownerAndRepo = repo.slice("github.com/".length);
  return `https://github.com/${ownerAndRepo}/compare/${previousCommit}...${currentCommit}`;
}

function unescapeHtml(value) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

function extractLinks(html) {
  return [...html.matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)].map((match) => {
    const attrs = {};
    for (const attr of match[1].matchAll(/([a-z][a-z0-9:_-]*)="([^"]*)"/gi)) {
      attrs[attr[1].toLowerCase()] = unescapeHtml(attr[2]);
    }
    return {
      attrs,
      text: unescapeHtml(match[2]),
      accessibleName: attrs["aria-label"] ?? unescapeHtml(match[2]),
    };
  });
}

function extractTopLevelRows(html) {
  const section = html.match(
    /<section><h2>[\s\S]*?<\/h2><ul>([\s\S]*)<\/ul><\/section>/,
  );
  assert.ok(section !== null, "expected rendered section with top-level list");
  const inner = section[1];
  const rows = [];
  let depth = 0;
  let start = -1;
  const tagPattern = /<\/?(?:li|ul)\b[^>]*>/g;
  for (const match of inner.matchAll(tagPattern)) {
    const token = match[0];
    if (token === "<li>" || token.startsWith("<li ")) {
      if (depth === 0) start = match.index;
      depth += 1;
    } else if (token === "</li>") {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        rows.push(inner.slice(start, match.index + token.length));
        start = -1;
      }
    }
  }
  return rows;
}

function makeSkill({ repo = REPO, path, name, currentCommit }) {
  return {
    kind: "skill",
    name,
    repo,
    path,
    commit: currentCommit,
  };
}

function makeSkillEvidence({
  repo = REPO,
  path,
  name,
  previousCommit,
  currentCommit,
  setting = "one-time-plus-updates",
  scan = "passed",
  isNewItem = false,
}) {
  const itemId = `${repo}/${path}`;
  return createUpdateNoticeFromEvidence(
    {
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      itemId,
      currentVersion: currentCommit,
      isNewItem,
      scan,
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: SCOPE_ID,
        setting,
        operations: ["load"],
        itemId,
        approvedVersion: previousCommit,
      },
    },
    {
      kind: "skill",
      itemId,
      name,
      repository: repo,
      currentCommit,
    },
  );
}

function makeToolNotice(
  name,
  server,
  previousHex,
  currentHex,
  changedFields = ["description"],
) {
  const result = createUpdateNoticeFromEvidence(
    {
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "one-time-plus-updates",
      itemId: `${server}/${name}`,
      currentVersion: `sha256:${currentHex}`,
      isNewItem: false,
      scan: "passed",
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: SCOPE_ID,
        setting: "one-time-plus-updates",
        operations: ["load"],
        itemId: `${server}/${name}`,
        approvedVersion: `sha256:${previousHex}`,
      },
    },
    {
      kind: "tool",
      itemId: `${server}/${name}`,
      name,
      server,
      currentFingerprint: `sha256:${currentHex}`,
      changedFields,
    },
  );
  assert.equal(result.decision.outcome, "soft-warning");
  assert.ok(result.notice !== null);
  return result.notice;
}

function runRefresh(skillSpecs, extraIndividual = []) {
  const skills = skillSpecs.map((spec) => makeSkill(spec));
  const evidence = skillSpecs.map((spec) => makeSkillEvidence(spec));
  const folderNotices = buildFolderSpecificUpdateNotices(skills, evidence);
  const groupingInput = [
    ...folderNotices.notices.map(({ notice, folder }) => ({
      notice,
      folder,
    })),
    ...extraIndividual,
  ];
  const inputJsonBefore = JSON.stringify(groupingInput);
  const grouped = groupSharedCommitNotices(groupingInput);
  const section = sharedCommitGroupsSection(groupingInput);
  assert.ok(section !== null, "expected rendered shared commit groups section");
  assert.deepEqual(
    accessibilityProblems({
      title: "Updates",
      body: [section],
      announcement: null,
    }),
    [],
  );
  const html = renderNodes([section]);
  assert.equal(JSON.stringify(groupingInput), inputJsonBefore);

  const summary = {
    unattributed: folderNotices.unattributed.map((entry) => ({
      itemId: entry.itemId,
      reason: entry.reason,
    })),
    groups: grouped.groups.map((group) => ({
      repository: group.repository,
      previousVersion: group.previousVersion,
      currentVersion: group.currentVersion,
      changesUrl: group.changesUrl,
      items: group.items.map((item) => ({
        name: item.name,
        folder: item.folder,
      })),
    })),
    individual: grouped.individual.map((entry) => ({
      kind: entry.notice.kind,
      name: entry.notice.name,
      server: entry.notice.server,
      folder: entry.folder,
      previousVersion: entry.notice.previousVersion,
      currentVersion: entry.notice.currentVersion,
      changesUrl: entry.notice.changesUrl,
    })),
    rows: extractTopLevelRows(html),
    links: extractLinks(html),
    html,
  };

  return Object.freeze({
    folderNotices,
    grouped,
    html,
    summary,
    serialized: JSON.stringify(summary),
  });
}

function assertSnapshotIntact(snapshot, label) {
  assert.equal(
    JSON.stringify(snapshot.summary),
    snapshot.serialized,
    `earlier snapshot "${label}" must remain intact`,
  );
}

test("tracks shared comparison links as three folders split, shift pairs, drop a warning, and converge", () => {
  const snapshots = [];

  // Refresh 1: all three folders share V0 -> V1.
  const r1 = runRefresh([
    {
      path: "skills/alpha",
      name: "alpha",
      previousCommit: V0,
      currentCommit: V1,
    },
    {
      path: "skills/beta",
      name: "beta",
      previousCommit: V0,
      currentCommit: V1,
    },
    {
      path: "skills/gamma",
      name: "gamma",
      previousCommit: V0,
      currentCommit: V1,
    },
  ]);
  snapshots.push(["r1", r1]);

  assert.deepEqual(r1.summary.unattributed, []);
  assert.deepEqual(r1.summary.individual, []);
  assert.deepEqual(r1.summary.groups, [
    {
      repository: REPO,
      previousVersion: V0,
      currentVersion: V1,
      changesUrl: compareUrl(V0, V1),
      items: [
        { name: "alpha", folder: "skills/alpha" },
        { name: "beta", folder: "skills/beta" },
        { name: "gamma", folder: "skills/gamma" },
      ],
    },
  ]);
  assert.equal(r1.summary.rows.length, 1);
  assert.equal(r1.summary.links.length, 1);
  assert.equal(r1.summary.links[0].attrs.href, compareUrl(V0, V1));
  assert.equal(
    r1.summary.links[0].accessibleName,
    `Compare versions for ${REPO} from ${V0.slice(0, 12)} to ${V1.slice(0, 12)} (3 skills)`,
  );
  assert.ok(r1.summary.rows[0].includes(V0));
  assert.ok(r1.summary.rows[0].includes(V1));
  assert.ok(r1.summary.rows[0].includes("alpha"));
  assert.ok(r1.summary.rows[0].includes("skills/alpha"));
  assert.ok(r1.summary.rows[0].includes("beta"));
  assert.ok(r1.summary.rows[0].includes("skills/beta"));
  assert.ok(r1.summary.rows[0].includes("gamma"));
  assert.ok(r1.summary.rows[0].includes("skills/gamma"));

  // Refresh 2: gamma advances to V2 while alpha and beta remain on V1.
  const r2 = runRefresh([
    {
      path: "skills/alpha",
      name: "alpha",
      previousCommit: V0,
      currentCommit: V1,
    },
    {
      path: "skills/beta",
      name: "beta",
      previousCommit: V0,
      currentCommit: V1,
    },
    {
      path: "skills/gamma",
      name: "gamma",
      previousCommit: V0,
      currentCommit: V2,
    },
  ]);
  snapshots.push(["r2", r2]);

  assert.deepEqual(r2.summary.unattributed, []);
  assert.deepEqual(r2.summary.individual, []);
  assert.deepEqual(r2.summary.groups, [
    {
      repository: REPO,
      previousVersion: V0,
      currentVersion: V1,
      changesUrl: compareUrl(V0, V1),
      items: [
        { name: "alpha", folder: "skills/alpha" },
        { name: "beta", folder: "skills/beta" },
      ],
    },
    {
      repository: REPO,
      previousVersion: V0,
      currentVersion: V2,
      changesUrl: compareUrl(V0, V2),
      items: [{ name: "gamma", folder: "skills/gamma" }],
    },
  ]);
  assert.equal(r2.summary.rows.length, 2);
  assert.deepEqual(
    r2.summary.links.map((link) => link.attrs.href),
    [compareUrl(V0, V1), compareUrl(V0, V2)],
  );
  assert.equal(
    new Set(r2.summary.links.map((link) => link.accessibleName)).size,
    2,
  );
  assert.ok(r2.summary.rows[0].includes("skills/alpha"));
  assert.ok(r2.summary.rows[0].includes("skills/beta"));
  assert.ok(!r2.summary.rows[0].includes("skills/gamma"));
  assert.ok(r2.summary.rows[0].includes(V1));
  assert.ok(!r2.summary.rows[0].includes(V2));
  assert.ok(r2.summary.rows[1].includes("skills/gamma"));
  assert.ok(!r2.summary.rows[1].includes("skills/alpha"));
  assert.ok(!r2.summary.rows[1].includes("skills/beta"));
  assert.ok(r2.summary.rows[1].includes(V2));

  // Refresh 3: beta catches up to V2 so the shared link moves to beta + gamma.
  const r3 = runRefresh([
    {
      path: "skills/alpha",
      name: "alpha",
      previousCommit: V0,
      currentCommit: V1,
    },
    {
      path: "skills/beta",
      name: "beta",
      previousCommit: V0,
      currentCommit: V2,
    },
    {
      path: "skills/gamma",
      name: "gamma",
      previousCommit: V0,
      currentCommit: V2,
    },
  ]);
  snapshots.push(["r3", r3]);

  assert.deepEqual(r3.summary.unattributed, []);
  assert.deepEqual(r3.summary.individual, []);
  assert.deepEqual(r3.summary.groups, [
    {
      repository: REPO,
      previousVersion: V0,
      currentVersion: V1,
      changesUrl: compareUrl(V0, V1),
      items: [{ name: "alpha", folder: "skills/alpha" }],
    },
    {
      repository: REPO,
      previousVersion: V0,
      currentVersion: V2,
      changesUrl: compareUrl(V0, V2),
      items: [
        { name: "beta", folder: "skills/beta" },
        { name: "gamma", folder: "skills/gamma" },
      ],
    },
  ]);
  assert.equal(r3.summary.rows.length, 2);
  assert.deepEqual(
    r3.summary.links.map((link) => link.attrs.href),
    [compareUrl(V0, V1), compareUrl(V0, V2)],
  );
  assert.ok(r3.summary.rows[0].includes("skills/alpha"));
  assert.ok(!r3.summary.rows[0].includes("skills/beta"));
  assert.ok(!r3.summary.rows[0].includes("skills/gamma"));
  assert.ok(r3.summary.rows[1].includes("skills/beta"));
  assert.ok(r3.summary.rows[1].includes("skills/gamma"));
  assert.ok(!r3.summary.rows[1].includes("skills/alpha"));
  assert.equal(
    r3.summary.links[1].accessibleName,
    `Compare versions for ${REPO} from ${V0.slice(0, 12)} to ${V2.slice(0, 12)} (2 skills)`,
  );

  // Refresh 4: gamma's warning is removed because it is now approved at V2.
  const r4 = runRefresh([
    {
      path: "skills/alpha",
      name: "alpha",
      previousCommit: V0,
      currentCommit: V1,
    },
    {
      path: "skills/beta",
      name: "beta",
      previousCommit: V0,
      currentCommit: V2,
    },
    {
      path: "skills/gamma",
      name: "gamma",
      previousCommit: V2,
      currentCommit: V2,
    },
  ]);
  snapshots.push(["r4", r4]);

  assert.deepEqual(r4.summary.unattributed, []);
  assert.deepEqual(r4.summary.individual, []);
  assert.deepEqual(r4.summary.groups, [
    {
      repository: REPO,
      previousVersion: V0,
      currentVersion: V1,
      changesUrl: compareUrl(V0, V1),
      items: [{ name: "alpha", folder: "skills/alpha" }],
    },
    {
      repository: REPO,
      previousVersion: V0,
      currentVersion: V2,
      changesUrl: compareUrl(V0, V2),
      items: [{ name: "beta", folder: "skills/beta" }],
    },
  ]);
  assert.equal(r4.summary.rows.length, 2);
  assert.ok(!r4.html.includes("gamma"));
  assert.ok(!r4.html.includes("skills/gamma"));
  assert.deepEqual(
    r4.summary.links.map((link) => link.attrs.href),
    [compareUrl(V0, V1), compareUrl(V0, V2)],
  );

  // Refresh 5: remaining folders converge on V0 -> V2 and reunite in one group.
  const r5 = runRefresh([
    {
      path: "skills/alpha",
      name: "alpha",
      previousCommit: V0,
      currentCommit: V2,
    },
    {
      path: "skills/beta",
      name: "beta",
      previousCommit: V0,
      currentCommit: V2,
    },
    {
      path: "skills/gamma",
      name: "gamma",
      previousCommit: V2,
      currentCommit: V2,
    },
  ]);
  snapshots.push(["r5", r5]);

  assert.deepEqual(r5.summary.unattributed, []);
  assert.deepEqual(r5.summary.individual, []);
  assert.deepEqual(r5.summary.groups, [
    {
      repository: REPO,
      previousVersion: V0,
      currentVersion: V2,
      changesUrl: compareUrl(V0, V2),
      items: [
        { name: "alpha", folder: "skills/alpha" },
        { name: "beta", folder: "skills/beta" },
      ],
    },
  ]);
  assert.equal(r5.summary.rows.length, 1);
  assert.equal(r5.summary.links.length, 1);
  assert.equal(r5.summary.links[0].attrs.href, compareUrl(V0, V2));
  assert.ok(r5.summary.rows[0].includes("skills/alpha"));
  assert.ok(r5.summary.rows[0].includes("skills/beta"));
  assert.ok(!r5.html.includes("skills/gamma"));
  assert.ok(!r5.html.includes(compareUrl(V0, V1)));

  // All earlier snapshots remain identical after subsequent refreshes.
  for (const [label, snapshot] of snapshots) {
    assertSnapshotIntact(snapshot, label);
  }
});

test("keeps same-name folders distinct and preserves individual tool and unlinked notices across turnover", () => {
  const tool = makeToolNotice(
    "check_links",
    "site-tools",
    TOOL_PREV_HEX,
    TOOL_CURR_HEX,
    ["description", "inputSchema"],
  );
  const unlinked = {
    notice: {
      kind: "skill",
      name: "offline-skill",
      server: null,
      previousVersion: "4".repeat(40),
      currentVersion: "5".repeat(40),
      changesUrl: null,
      changedFields: [],
      text: "offline-skill changed. No comparison is available.",
    },
    folder: "skills/offline",
  };
  const extras = [tool, unlinked];

  const r1 = runRefresh(
    [
      {
        path: "skills/alpha",
        name: "shared-skill",
        previousCommit: V0,
        currentCommit: V1,
      },
      {
        path: "skills/beta",
        name: "shared-skill",
        previousCommit: V0,
        currentCommit: V1,
      },
      {
        path: "skills/gamma",
        name: "shared-skill",
        previousCommit: V0,
        currentCommit: V1,
      },
    ],
    extras,
  );

  // One-time approval on gamma removes its warning instead of generating a notice.
  const r2 = runRefresh(
    [
      {
        path: "skills/alpha",
        name: "shared-skill",
        previousCommit: V0,
        currentCommit: V1,
      },
      {
        path: "skills/beta",
        name: "shared-skill",
        previousCommit: V0,
        currentCommit: V2,
      },
      {
        path: "skills/gamma",
        name: "shared-skill",
        previousCommit: V0,
        currentCommit: V2,
        setting: "one-time",
      },
    ],
    extras,
  );

  assert.equal(r1.summary.groups.length, 1);
  assert.equal(r1.summary.groups[0].items.length, 3);
  assert.deepEqual(
    r1.summary.groups[0].items.map((item) => item.folder),
    ["skills/alpha", "skills/beta", "skills/gamma"],
  );
  assert.equal(r1.summary.individual.length, 2);
  assert.equal(r1.summary.rows.length, 3);

  assert.equal(r2.summary.groups.length, 2);
  assert.deepEqual(
    r2.summary.groups.map((group) => ({
      currentVersion: group.currentVersion,
      changesUrl: group.changesUrl,
      folders: group.items.map((item) => item.folder),
    })),
    [
      {
        currentVersion: V1,
        changesUrl: compareUrl(V0, V1),
        folders: ["skills/alpha"],
      },
      {
        currentVersion: V2,
        changesUrl: compareUrl(V0, V2),
        folders: ["skills/beta"],
      },
    ],
  );
  assert.equal(r2.summary.individual.length, 2);
  assert.equal(r2.summary.rows.length, 4);

  for (const snapshot of [r1, r2]) {
    assert.deepEqual(
      snapshot.summary.individual.map((entry) => ({
        kind: entry.kind,
        name: entry.name,
        server: entry.server,
        folder: entry.folder,
        previousVersion: entry.previousVersion,
        currentVersion: entry.currentVersion,
        changesUrl: entry.changesUrl,
      })),
      [
        {
          kind: "tool",
          name: "check_links",
          server: "site-tools",
          folder: null,
          previousVersion: `sha256:${TOOL_PREV_HEX}`,
          currentVersion: `sha256:${TOOL_CURR_HEX}`,
          changesUrl: null,
        },
        {
          kind: "skill",
          name: "offline-skill",
          server: null,
          folder: "skills/offline",
          previousVersion: "4".repeat(40),
          currentVersion: "5".repeat(40),
          changesUrl: null,
        },
      ],
    );
    assert.match(snapshot.html, /tool: check_links on server site-tools/);
    assert.match(snapshot.html, /Changed fields: description, inputSchema\./);
    assert.ok(snapshot.html.includes(`sha256:${TOOL_PREV_HEX}`));
    assert.ok(snapshot.html.includes(`sha256:${TOOL_CURR_HEX}`));
    assert.match(snapshot.html, /skill: offline-skill \(skills\/offline\)/);
    assert.match(snapshot.html, /No comparison is available\./);
  }

  assert.ok(!r2.html.includes("skills/gamma"));
  assertSnapshotIntact(r1, "r1-same-name");
  assertSnapshotIntact(r2, "r2-same-name");
});

test("excludes revision-mismatched evidence from grouped comparisons", () => {
  const skills = [
    makeSkill({ path: "skills/alpha", name: "alpha", currentCommit: V1 }),
    makeSkill({ path: "skills/beta", name: "beta", currentCommit: V2 }),
  ];
  const evidence = [
    makeSkillEvidence({
      path: "skills/alpha",
      name: "alpha",
      previousCommit: V0,
      currentCommit: V1,
    }),
    makeSkillEvidence({
      path: "skills/beta",
      name: "beta",
      previousCommit: V0,
      currentCommit: V1,
    }),
  ];

  const folderNotices = buildFolderSpecificUpdateNotices(skills, evidence);
  assert.equal(folderNotices.notices.length, 1);
  assert.equal(folderNotices.notices[0].folder, "skills/alpha");
  assert.equal(folderNotices.unattributed.length, 1);
  assert.equal(folderNotices.unattributed[0].reason, "revision-mismatch");

  const groupingInput = folderNotices.notices.map(({ notice, folder }) => ({
    notice,
    folder,
  }));
  const grouped = groupSharedCommitNotices(groupingInput);
  assert.equal(grouped.groups.length, 1);
  assert.deepEqual(
    grouped.groups[0].items.map((item) => item.folder),
    ["skills/alpha"],
  );
  assert.equal(grouped.individual.length, 0);

  const html = renderNodes([sharedCommitGroupsSection(groupingInput)]);
  assert.ok(html.includes("skills/alpha"));
  assert.ok(!html.includes("skills/beta"));
  assert.equal(extractLinks(html).length, 1);
  assert.equal(extractLinks(html)[0].attrs.href, compareUrl(V0, V1));
});
