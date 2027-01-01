import test from "node:test";
import assert from "node:assert/strict";
import {
  groupMixedVersionDirections,
  mixedVersionDirectionsSection,
} from "../packages/picker/src/notice-mixed-version-directions.ts";
import { buildNoticeSharedLinkFolderStatus } from "../packages/picker/src/notice-shared-link-folder-status.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const REPO = "github.com/acme/skills";
const OLD_COMMIT = "a".repeat(40);
const NEW_COMMIT = "b".repeat(40);
const FORWARD_URL = `https://${REPO}/compare/${OLD_COMMIT}...${NEW_COMMIT}`;
const REVERSE_URL = `https://${REPO}/compare/${NEW_COMMIT}...${OLD_COMMIT}`;
const CACHE_ROOT = "/synthetic/cache";

const softWarning = Object.freeze({
  outcome: "soft-warning",
  reason:
    "The approved item changed; updates remain covered with a soft warning.",
  requiresHumanApproval: false,
});

function skill(folder, name, previousVersion, currentVersion) {
  const identity = { kind: "skill", repo: REPO, path: folder };
  const itemId = `${REPO}/${folder}`;
  return {
    row: {
      id: JSON.stringify(["skill", REPO, folder]),
      kind: "skill",
      name,
      version: currentVersion,
      decision: { ...softWarning },
    },
    evidence: {
      identity,
      facts: {
        operation: "load",
        scope: "belt",
        scopeId: "belt:sample",
        setting: "one-time-plus-updates",
        itemId,
        currentVersion,
        isNewItem: false,
        scan: "passed",
        evidence: {
          valid: true,
          scope: "belt",
          scopeId: "belt:sample",
          setting: "one-time-plus-updates",
          operations: ["load"],
          itemId,
          approvedVersion: previousVersion,
        },
      },
      item: {
        kind: "skill",
        itemId,
        name,
        repository: REPO,
        currentCommit: currentVersion,
      },
    },
  };
}

function makeFixtures() {
  return {
    forwardA: skill("skills/alpha", "alpha-skill", OLD_COMMIT, NEW_COMMIT),
    forwardB: skill("skills/beta", "beta-skill", OLD_COMMIT, NEW_COMMIT),
    reverse: skill("skills/gamma", "gamma-skill", NEW_COMMIT, OLD_COMMIT),
  };
}

function createCallback(fixturesByFolder, requests) {
  return async ({ from, to, cacheRoot }) => {
    requests.push({ from, to, cacheRoot });
    const identities = { from, to };
    const entry = fixturesByFolder.get(from.folder);
    if (entry === undefined) {
      return { complete: false, identities, missing: [from, to] };
    }
    return {
      complete: true,
      identities,
      added: entry.added ?? [],
      removed: entry.removed ?? [],
      byteChanged: entry.byteChanged ?? [],
      executableOnly: entry.executableOnly ?? [],
      executableChanged: entry.executableChanged ?? [],
    };
  };
}

function toMixedDirectionEntries(result) {
  return result.comparisons.notices.map((item) => ({
    notice: item.notice,
    repository: item.repository,
    folder: item.folder,
  }));
}

async function runWithoutNetwork(fn) {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("Unexpected network fetch");
  };
  try {
    const value = await fn();
    assert.equal(fetchCalls, 0);
    return value;
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("keeps shared forward folder evidence isolated and preserves reverse direction across a second review", async () => {
  const { forwardA, forwardB, reverse } = makeFixtures();
  const rows = [forwardA.row, forwardB.row, reverse.row];
  const binding = {
    operation: "load",
    evidence: [forwardA.evidence, forwardB.evidence, reverse.evidence],
  };
  const originalRows = structuredClone(rows);
  const originalBinding = structuredClone(binding);

  const firstRequests = [];
  const firstFixtures = new Map([
    ["skills/alpha", { added: ["alpha-only.md"] }],
    ["skills/gamma", { removed: ["gamma-only.md"] }],
  ]);

  const first = await runWithoutNetwork(() =>
    buildNoticeSharedLinkFolderStatus({
      rows,
      binding,
      cacheRoot: CACHE_ROOT,
      compareRevisions: createCallback(firstFixtures, firstRequests),
    }),
  );

  // Two distinct directional links: forward link shared by alpha and beta, reverse link for gamma.
  assert.deepEqual(
    first.comparisons.targets.map((target) => target.changesUrl),
    [FORWARD_URL, REVERSE_URL],
  );
  assert.deepEqual(
    first.comparisons.targets[0].members.map((member) => [
      member.name,
      member.previousVersion,
      member.currentVersion,
    ]),
    [
      ["alpha-skill", OLD_COMMIT, NEW_COMMIT],
      ["beta-skill", OLD_COMMIT, NEW_COMMIT],
    ],
  );
  assert.deepEqual(
    first.comparisons.targets[1].members.map((member) => [
      member.name,
      member.previousVersion,
      member.currentVersion,
    ]),
    [["gamma-skill", NEW_COMMIT, OLD_COMMIT]],
  );

  // Callback received exact directional pins for all three folders.
  assert.equal(firstRequests.length, 3);
  assert.deepEqual(
    firstRequests.map(({ from, to, cacheRoot }) => [
      from.folder,
      from.commit,
      to.commit,
      cacheRoot,
    ]),
    [
      ["skills/alpha", OLD_COMMIT, NEW_COMMIT, CACHE_ROOT],
      ["skills/beta", OLD_COMMIT, NEW_COMMIT, CACHE_ROOT],
      ["skills/gamma", NEW_COMMIT, OLD_COMMIT, CACHE_ROOT],
    ],
  );

  // Cached evidence for alpha does not transfer to beta or collapse gamma's reverse evidence.
  const firstByFolder = new Map(
    first.folderEvidence.map(({ evidence }) => [evidence.folder, evidence]),
  );
  assert.equal(firstByFolder.get("skills/alpha").status, "changed");
  assert.deepEqual(firstByFolder.get("skills/alpha").added, ["alpha-only.md"]);
  assert.equal(firstByFolder.get("skills/alpha").changesUrl, FORWARD_URL);

  assert.equal(firstByFolder.get("skills/beta").status, "unavailable");
  assert.equal(
    firstByFolder.get("skills/beta").unavailableReason,
    "missing-pins",
  );
  assert.deepEqual(firstByFolder.get("skills/beta").added, []);
  assert.equal(firstByFolder.get("skills/beta").changesUrl, FORWARD_URL);

  assert.equal(firstByFolder.get("skills/gamma").status, "changed");
  assert.deepEqual(firstByFolder.get("skills/gamma").removed, [
    "gamma-only.md",
  ]);
  assert.equal(firstByFolder.get("skills/gamma").previousVersion, NEW_COMMIT);
  assert.equal(firstByFolder.get("skills/gamma").currentVersion, OLD_COMMIT);
  assert.equal(firstByFolder.get("skills/gamma").changesUrl, REVERSE_URL);

  // Mixed-direction grouping keeps all three items and both directional links intact.
  const firstEntries = toMixedDirectionEntries(first);
  const firstGrouped = groupMixedVersionDirections(firstEntries);
  assert.equal(firstGrouped.groups.length, 1);
  assert.equal(firstGrouped.individual.length, 0);
  assert.equal(firstGrouped.groups[0].repository, REPO);
  assert.deepEqual(
    firstGrouped.groups[0].items.map((item) => [
      item.name,
      item.folder,
      item.previousVersion,
      item.currentVersion,
      item.changesUrl,
    ]),
    [
      ["alpha-skill", "skills/alpha", OLD_COMMIT, NEW_COMMIT, FORWARD_URL],
      ["beta-skill", "skills/beta", OLD_COMMIT, NEW_COMMIT, FORWARD_URL],
      ["gamma-skill", "skills/gamma", NEW_COMMIT, OLD_COMMIT, REVERSE_URL],
    ],
  );

  // Rendered views display names, old/new pins, and both directional comparison links.
  const firstHtml = renderNodes(first.view.body);
  assert.equal([...firstHtml.matchAll(/<a\b/g)].length, 2);
  assert.ok(firstHtml.includes(FORWARD_URL));
  assert.ok(firstHtml.includes(REVERSE_URL));
  assert.ok(firstHtml.includes("alpha-skill"));
  assert.ok(firstHtml.includes("beta-skill"));
  assert.ok(firstHtml.includes("gamma-skill"));
  assert.ok(firstHtml.includes(OLD_COMMIT));
  assert.ok(firstHtml.includes(NEW_COMMIT));
  assert.match(firstHtml, /Folder evidence: changed\./);
  assert.match(firstHtml, /Folder evidence: unavailable\./);

  const firstMixedHtml = renderNodes([
    mixedVersionDirectionsSection(firstEntries),
  ]);
  assert.ok(firstMixedHtml.includes("alpha-skill"));
  assert.ok(firstMixedHtml.includes("beta-skill"));
  assert.ok(firstMixedHtml.includes("gamma-skill"));
  assert.ok(firstMixedHtml.includes(FORWARD_URL));
  assert.ok(firstMixedHtml.includes(REVERSE_URL));

  // Second review: fill cached evidence for beta without altering alpha or gamma.
  const secondRequests = [];
  const secondFixtures = new Map([
    ["skills/alpha", { added: ["alpha-only.md"] }],
    ["skills/beta", { byteChanged: ["beta-only.md"] }],
    ["skills/gamma", { removed: ["gamma-only.md"] }],
  ]);

  const second = await runWithoutNetwork(() =>
    buildNoticeSharedLinkFolderStatus({
      rows,
      binding,
      cacheRoot: CACHE_ROOT,
      compareRevisions: createCallback(secondFixtures, secondRequests),
    }),
  );

  assert.equal(secondRequests.length, 3);
  const secondByFolder = new Map(
    second.folderEvidence.map(({ evidence }) => [evidence.folder, evidence]),
  );
  assert.equal(secondByFolder.get("skills/alpha").status, "changed");
  assert.deepEqual(secondByFolder.get("skills/alpha").added, ["alpha-only.md"]);
  assert.deepEqual(secondByFolder.get("skills/alpha").edited, []);

  assert.equal(secondByFolder.get("skills/beta").status, "changed");
  assert.equal(secondByFolder.get("skills/beta").unavailableReason, null);
  assert.deepEqual(secondByFolder.get("skills/beta").added, []);
  assert.deepEqual(secondByFolder.get("skills/beta").edited, ["beta-only.md"]);

  assert.equal(secondByFolder.get("skills/gamma").status, "changed");
  assert.deepEqual(secondByFolder.get("skills/gamma").removed, [
    "gamma-only.md",
  ]);
  assert.equal(secondByFolder.get("skills/gamma").changesUrl, REVERSE_URL);

  const secondHtml = renderNodes(second.view.body);
  assert.equal([...secondHtml.matchAll(/<a\b/g)].length, 2);
  assert.doesNotMatch(secondHtml, /Folder evidence: unavailable\./);

  // Input rows and binding (including approval state) are never mutated.
  assert.deepEqual(rows, originalRows);
  assert.deepEqual(binding, originalBinding);
  for (const row of rows) {
    assert.equal(row.decision.outcome, "soft-warning");
    assert.equal(row.decision.requiresHumanApproval, false);
  }
});

test("preserves names, pins, directional links, and isolated evidence after reordering", async () => {
  const { forwardA, forwardB, reverse } = makeFixtures();
  const rows = [reverse.row, forwardB.row, forwardA.row];
  const binding = {
    operation: "load",
    evidence: [reverse.evidence, forwardB.evidence, forwardA.evidence],
  };
  const originalRows = structuredClone(rows);
  const originalBinding = structuredClone(binding);

  const firstRequests = [];
  const firstFixtures = new Map([
    ["skills/alpha", { added: ["alpha-only.md"] }],
    ["skills/gamma", { removed: ["gamma-only.md"] }],
  ]);

  const first = await runWithoutNetwork(() =>
    buildNoticeSharedLinkFolderStatus({
      rows,
      binding,
      cacheRoot: CACHE_ROOT,
      compareRevisions: createCallback(firstFixtures, firstRequests),
    }),
  );

  assert.deepEqual(
    first.comparisons.targets.map((target) => target.changesUrl),
    [REVERSE_URL, FORWARD_URL],
  );
  assert.deepEqual(
    first.comparisons.targets[1].members.map((member) => member.name),
    ["beta-skill", "alpha-skill"],
  );

  const firstByFolder = new Map(
    first.folderEvidence.map(({ evidence }) => [evidence.folder, evidence]),
  );
  assert.equal(firstByFolder.get("skills/beta").status, "unavailable");
  assert.equal(
    firstByFolder.get("skills/beta").unavailableReason,
    "missing-pins",
  );
  assert.equal(firstByFolder.get("skills/alpha").status, "changed");
  assert.deepEqual(firstByFolder.get("skills/alpha").added, ["alpha-only.md"]);
  assert.equal(firstByFolder.get("skills/gamma").status, "changed");
  assert.deepEqual(firstByFolder.get("skills/gamma").removed, [
    "gamma-only.md",
  ]);

  const firstEntries = toMixedDirectionEntries(first);
  const firstGrouped = groupMixedVersionDirections(firstEntries);
  assert.equal(firstGrouped.groups.length, 1);
  assert.equal(firstGrouped.individual.length, 0);
  assert.deepEqual(
    firstGrouped.groups[0].items.map((item) => [
      item.name,
      item.folder,
      item.previousVersion,
      item.currentVersion,
      item.changesUrl,
    ]),
    [
      ["gamma-skill", "skills/gamma", NEW_COMMIT, OLD_COMMIT, REVERSE_URL],
      ["beta-skill", "skills/beta", OLD_COMMIT, NEW_COMMIT, FORWARD_URL],
      ["alpha-skill", "skills/alpha", OLD_COMMIT, NEW_COMMIT, FORWARD_URL],
    ],
  );

  // Fill beta on the second review while keeping the reordered list.
  const secondRequests = [];
  const secondFixtures = new Map([
    ["skills/alpha", { added: ["alpha-only.md"] }],
    ["skills/beta", { byteChanged: ["beta-note.md"] }],
    ["skills/gamma", { removed: ["gamma-only.md"] }],
  ]);

  const second = await runWithoutNetwork(() =>
    buildNoticeSharedLinkFolderStatus({
      rows,
      binding,
      cacheRoot: CACHE_ROOT,
      compareRevisions: createCallback(secondFixtures, secondRequests),
    }),
  );

  assert.equal(secondRequests.length, 3);
  const secondByFolder = new Map(
    second.folderEvidence.map(({ evidence }) => [evidence.folder, evidence]),
  );
  assert.equal(secondByFolder.get("skills/beta").status, "changed");
  assert.deepEqual(secondByFolder.get("skills/beta").edited, ["beta-note.md"]);
  assert.deepEqual(secondByFolder.get("skills/alpha").added, ["alpha-only.md"]);
  assert.deepEqual(secondByFolder.get("skills/gamma").removed, [
    "gamma-only.md",
  ]);

  const secondMixedHtml = renderNodes([
    mixedVersionDirectionsSection(toMixedDirectionEntries(second)),
  ]);
  assert.ok(
    secondMixedHtml.indexOf("gamma-skill") <
      secondMixedHtml.indexOf("beta-skill"),
  );
  assert.ok(
    secondMixedHtml.indexOf("beta-skill") <
      secondMixedHtml.indexOf("alpha-skill"),
  );
  assert.ok(secondMixedHtml.includes(REVERSE_URL));
  assert.ok(secondMixedHtml.includes(FORWARD_URL));

  assert.deepEqual(rows, originalRows);
  assert.deepEqual(binding, originalBinding);
  for (const row of rows) {
    assert.equal(row.decision.outcome, "soft-warning");
    assert.equal(row.decision.requiresHumanApproval, false);
  }
});
