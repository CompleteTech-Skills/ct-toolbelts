import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../../packages/core/src/update-notice.ts";
import { runScanners } from "../../packages/core/src/scan-runner.ts";
import {
  fakeScanner,
  fakeScannerRun,
  markerSkill,
  tempDir,
  writeSkillFolder,
} from "./samples.mjs";

const oldCommit = "1".repeat(40);
const newCommit = "2".repeat(40);
const skillId = "skill:test-single-skill";
const beltId = "belt:test-approval-belt";

async function scanEvidence(t, text = "# Harmless synthetic skill\n") {
  const parent = await tempDir(t);
  const folder = await writeSkillFolder(parent, "test-skill", text);
  const report = await runScanners(folder, [fakeScanner()], fakeScannerRun());
  return report.evidence;
}

function approval({
  scope = "skill",
  scopeId = skillId,
  setting = "one-time",
  itemId = skillId,
  approvedVersion = oldCommit,
  observedVersions,
  operations = ["load", "download"],
} = {}) {
  return {
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
    itemId,
    approvedVersion,
    observedVersions,
  };
}

function loadFacts({
  scope = "skill",
  scopeId = skillId,
  setting = "one-time",
  itemId = skillId,
  currentVersion = newCommit,
  isNewItem = false,
  scan,
  evidence,
} = {}) {
  return {
    operation: "load",
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion,
    isNewItem,
    scan,
    evidence,
  };
}

test("one time asks again", async (t) => {
  const scan = await scanEvidence(t);
  const evidence = approval();
  const result = decideApproval(loadFacts({ scan, evidence }));

  assert.equal(result.outcome, "approval-required");
  assert.equal(result.requiresHumanApproval, true);
  assert.equal(
    createUpdateNotice(result, {
      kind: "skill",
      name: "test-single-skill",
      repository: "example-org/test-single-skill",
      previousCommit: oldCommit,
      currentCommit: newCommit,
    }),
    null,
  );
});

test("one time plus updates gives a soft warning", async (t) => {
  const scan = await scanEvidence(t);
  const result = decideApproval(
    loadFacts({
      setting: "one-time-plus-updates",
      scan,
      evidence: approval({ setting: "one-time-plus-updates" }),
    }),
  );
  const notice = createUpdateNotice(result, {
    kind: "skill",
    name: "test-single-skill",
    repository: "example-org/test-single-skill",
    previousCommit: oldCommit,
    currentCommit: newCommit,
  });

  assert.equal(result.outcome, "soft-warning");
  assert.equal(result.requiresHumanApproval, false);
  assert.ok(notice);
  assert.equal(notice.name, "test-single-skill");
  assert.equal(notice.previousVersion, oldCommit);
  assert.equal(notice.currentVersion, newCommit);
  assert.equal(
    notice.changesUrl,
    `https://github.com/example-org/test-single-skill/compare/${oldCommit}...${newCommit}`,
  );
  assert.match(notice.text, /test-single-skill/);
  assert.ok(notice.text.includes(oldCommit));
  assert.ok(notice.text.includes(newCommit));
  assert.ok(notice.text.includes(notice.changesUrl));
});

test("never ask gives a soft warning inside a belt", async (t) => {
  const scan = await scanEvidence(t);
  const evidence = approval({
    scope: "belt",
    scopeId: beltId,
    setting: "never-ask",
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: skillId, version: oldCommit }],
  });
  const result = decideApproval(
    loadFacts({
      scope: "belt",
      scopeId: beltId,
      setting: "never-ask",
      scan,
      evidence,
    }),
  );

  assert.equal(result.outcome, "soft-warning");
  assert.equal(result.requiresHumanApproval, false);
});

test("never ask is not offered for a single skill", async (t) => {
  const scan = await scanEvidence(t);
  const result = decideApproval(
    loadFacts({
      setting: "never-ask",
      scan,
      evidence: approval({ setting: "never-ask" }),
    }),
  );

  assert.equal(result.outcome, "unverified");
  assert.equal(result.requiresHumanApproval, true);
});

test("the unchanged version loads without a question", async (t) => {
  const scan = await scanEvidence(t);
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const scope = setting === "never-ask" ? "belt" : "skill";
    const scopeId = scope === "belt" ? beltId : skillId;
    const itemApproval = approval({
      scope,
      scopeId,
      setting,
      itemId: setting === "never-ask" ? undefined : skillId,
      approvedVersion: setting === "never-ask" ? undefined : oldCommit,
      observedVersions:
        setting === "never-ask"
          ? [{ itemId: skillId, version: oldCommit }]
          : undefined,
    });
    const result = decideApproval(
      loadFacts({
        scope,
        scopeId,
        setting,
        currentVersion: oldCommit,
        scan,
        evidence: itemApproval,
      }),
    );
    assert.equal(result.outcome, "allowed", setting);
    assert.equal(result.requiresHumanApproval, false, setting);
  }
});

test("a failed scan pauses the update under every setting", async (t) => {
  const scan = await scanEvidence(t, markerSkill("malware"));
  assert.equal(scan, "failed");

  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const scope = setting === "never-ask" ? "belt" : "skill";
    const scopeId = scope === "belt" ? beltId : skillId;
    const result = decideApproval(
      loadFacts({
        scope,
        scopeId,
        setting,
        scan,
        evidence: approval({
          scope,
          scopeId,
          setting,
          itemId: setting === "never-ask" ? undefined : skillId,
          approvedVersion: setting === "never-ask" ? undefined : oldCommit,
          observedVersions:
            setting === "never-ask"
              ? [{ itemId: skillId, version: oldCommit }]
              : undefined,
        }),
      }),
    );
    assert.equal(result.outcome, "paused", setting);
    assert.equal(result.requiresHumanApproval, true, setting);
  }
});

test("no scanner means every new version asks", async (t) => {
  const scan = await scanEvidence(t);
  // An empty scanner list is a real disabled report from runScanners.
  const parent = await tempDir(t);
  const folder = await writeSkillFolder(
    parent,
    "unscanned-skill",
    "# Synthetic\n",
  );
  const disabled = await runScanners(folder, [], fakeScannerRun());
  assert.equal(disabled.evidence, "disabled");
  assert.equal(scan, "passed");

  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const scope = setting === "never-ask" ? "belt" : "skill";
    const scopeId = scope === "belt" ? beltId : skillId;
    const result = decideApproval(
      loadFacts({
        scope,
        scopeId,
        setting,
        scan: disabled.evidence,
        evidence: approval({
          scope,
          scopeId,
          setting,
          itemId: setting === "never-ask" ? undefined : skillId,
          approvedVersion: setting === "never-ask" ? undefined : oldCommit,
          observedVersions:
            setting === "never-ask"
              ? [{ itemId: skillId, version: oldCommit }]
              : undefined,
        }),
      }),
    );
    assert.equal(result.outcome, "approval-required", setting);
    assert.equal(result.requiresHumanApproval, true, setting);
  }
});

test("a new item in a belt asks, except under never ask", async (t) => {
  const scan = await scanEvidence(t);
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const result = decideApproval(
      loadFacts({
        scope: "belt",
        scopeId: beltId,
        setting,
        itemId: "skill:new-belt-item",
        isNewItem: true,
        scan,
        evidence: approval({
          scope: "belt",
          scopeId: beltId,
          setting,
          itemId: undefined,
          approvedVersion: undefined,
          observedVersions: [],
        }),
      }),
    );
    const expected = setting === "never-ask" ? "allowed" : "approval-required";
    assert.equal(result.outcome, expected, setting);
    assert.equal(
      result.requiresHumanApproval,
      expected === "approval-required",
      setting,
    );
  }
});

test("download and load are decided separately", async (t) => {
  const scan = await scanEvidence(t);
  const downloadOnly = approval({ operations: ["download"] });
  const sharedFacts = {
    ...loadFacts({
      currentVersion: oldCommit,
      scan,
      evidence: downloadOnly,
    }),
  };
  const download = decideApproval({ ...sharedFacts, operation: "download" });
  const result = decideApproval(sharedFacts);

  assert.equal(download.outcome, "allowed");
  assert.equal(download.requiresHumanApproval, false);
  assert.equal(result.outcome, "approval-required");
  assert.equal(result.requiresHumanApproval, true);
});
